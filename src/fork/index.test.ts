import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProtocolErrorCode as ErrorCode, ProtocolError as McpError } from '@modelcontextprotocol/server';
import { coerceArgs, guardReadOnly, mergeForkTools, runForkTool, toMcpError, toToolError } from './index.js';
import { JmapClient } from '../jmap-client.js';
import { FastmailAuth } from '../auth.js';
import { mock } from 'node:test';
import { JmapError, RefusedError } from './core.js';
import { registerSecret } from '../coerce.js';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTRUCTIONS } from './instructions.js';

describe('fork registry', () => {
  it('fork definitions come first and shadow upstream tools with the same name', async () => {
    const merged = await mergeForkTools([
      { name: 'list_mailboxes', description: 'up', inputSchema: {} },
      { name: 'create_mailbox', description: 'up', inputSchema: {} },
    ]);
    const names = merged.map((t) => t.name);
    assert.equal(new Set(names).size, names.length, 'no duplicate names');
    assert.ok(names.includes('list_mailboxes'));
  });

  it('read-only mode blocks upstream write tools and allows reads', () => {
    process.env.FASTMAIL_READ_ONLY = '1';
    try {
      assert.throws(() => guardReadOnly('bulk_delete'), (e: any) => e instanceof McpError && e.data?.readOnly === true);
      assert.doesNotThrow(() => guardReadOnly('list_mailboxes'));
      assert.throws(() => guardReadOnly('anything', true));
    } finally {
      delete process.env.FASTMAIL_READ_ONLY;
    }
  });

  it('keeps the JMAP error type as structured data', () => {
    const e = toMcpError(new JmapError('invalidArguments', 'bad property', { properties: ['color'] }));
    assert.equal(e.code, ErrorCode.InternalError);
    assert.deepEqual((e.data as any).jmap.type, 'invalidArguments');
    assert.match(e.message, /invalidArguments/);
  });

  it('maps refusals to InvalidRequest and other errors to the generic wrapper', () => {
    const r = toMcpError(new RefusedError('Refused: x', { needsConfirm: true }));
    assert.equal(r.code, ErrorCode.InvalidRequest);
    assert.equal((r.data as any).needsConfirm, true);
    const g = toMcpError(new Error('boom'));
    assert.match(g.message, /^Tool execution failed: boom/);
  });

  it('turns tool errors into redacted isError results; only an unknown tool stays a -32602 protocol error', () => {
    const r: any = toToolError(new McpError(ErrorCode.InvalidParams, 'bad Bearer abcdefghijklmnop1234', { readOnly: true })); // allowlist-secret: synthetic token
    assert.equal(r.isError, true);
    const body = JSON.parse(r.content[0].text);
    assert.equal(body.readOnly, true);
    assert.doesNotMatch(body.error, /abcdefghijklmnop1234/);
    assert.throws(() => toToolError(new McpError(ErrorCode.MethodNotFound, 'Unknown tool: x')),
      (e: any) => e instanceof McpError && e.code === ErrorCode.InvalidParams);
  });

  it('coerces string arguments by schema type', () => {
    const def = { name: 't', description: '', inputSchema: { type: 'object', properties: {
      dryRun: { type: 'boolean' }, limit: { type: ['number', 'string'] }, fields: { type: 'array' }, parentId: { type: ['string', 'null'] }, name: { type: 'string' }, n: { type: 'number' },
    } } };
    assert.deepEqual(coerceArgs(def, { dryRun: 'true', limit: '5', fields: '["a","b"]', parentId: 'null', name: 'x', n: '7' }),
      { dryRun: true, limit: '5', fields: ['a', 'b'], parentId: 'null', name: 'x', n: 7 });
    assert.deepEqual(coerceArgs(def, { fields: 'a, b' }), { fields: ['a', 'b'] });
  });

  it('returns a refusal as an isError tool result with the message in the body', async () => {
    const client = new JmapClient(new FastmailAuth({ apiToken: 'fake-token' }));
    mock.method(client, 'getSession', async () => ({ apiUrl: 'https://api.example.com/', accountId: 'a1', capabilities: { 'urn:ietf:params:jmap:mail': {} } }));
    const r: any = await runForkTool('list_sieve_scripts', {}, client);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /urn:ietf:params:jmap:sieve/);
  });

  it('redacts every string of a fork error body, nested JMAP fields included', async () => {
    registerSecret('synthetic-literal-for-redaction');
    const client = new JmapClient(new FastmailAuth({ apiToken: 'fake-token' }));
    const at = new Date(0);
    mock.method(client, 'getSession', async () => {
      throw new JmapError('fixture', 'saw synthetic-literal-for-redaction', { echo: ['synthetic-literal-for-redaction'], 'synthetic-literal-for-redaction': 1, at });
    });
    const r: any = await runForkTool('list_sieve_scripts', {}, client);
    assert.equal(r.isError, true);
    assert.deepEqual(JSON.parse(r.content[0].text), {
      error: 'JMAP fixture: saw [REDACTED]',
      jmap: { type: 'fixture', description: 'saw [REDACTED]', detail: { echo: ['[REDACTED]'], '[REDACTED]': 1, at: at.toJSON() } },
    });
  });

  it('uses the capability primary account for non-mail calls', async () => {
    const client = new JmapClient(new FastmailAuth({ apiToken: 'fake-token' }));
    mock.method(client, 'getSession', async () => ({
      apiUrl: 'https://api.example.com/', accountId: 'mail-acct',
      capabilities: { 'urn:ietf:params:jmap:mail': {}, 'urn:ietf:params:jmap:sieve': {}, 'urn:ietf:params:jmap:blob': {} },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'mail-acct', 'urn:ietf:params:jmap:sieve': 'sieve-acct' },
    }));
    let seen: any;
    mock.method(client, 'makeRequest', async (req: any) => { seen = req; return { methodResponses: [['SieveScript/get', { list: [] }, 'c0']] }; });
    await runForkTool('list_sieve_scripts', {}, client);
    assert.equal(seen.methodCalls[0][1].accountId, 'sieve-acct');
  });
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKILL_NAME = 'fastmail-mcp';

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));
}

function agentTexts(): Array<[string, string]> {
  const paths = [...filesUnder(join(ROOT, 'skills')), join(ROOT, 'llms.txt'), join(ROOT, 'README.md'), ...filesUnder(join(ROOT, 'docs'))];
  return [['src/fork/instructions.ts', INSTRUCTIONS], ...paths.map((p): [string, string] => [relative(ROOT, p), readFileSync(p, 'utf8')])];
}

async function connectServer(extraEnv: Record<string, string> = {}) {
  const { FASTMAIL_MCP_TOKEN, FASTMAIL_READ_ONLY, ...rest } = process.env;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', join(ROOT, 'src', 'index.ts')],
    cwd: ROOT,
    env: { ...rest, FASTMAIL_API_TOKEN: 'placeholder-for-tests', ...extraEnv } as Record<string, string>,
    stderr: 'ignore',
  });
  const client = new Client({ name: 'agent-text-guards', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

describe('agent texts match the server', () => {
  it('rejects unknown snake_case words that start with a live local tool verb, official_* excluded', async () => {
    const client = await connectServer();
    try {
      const names = new Set((await client.listTools()).tools.map((t) => t.name));
      const verbs = new Set([...names].map((n) => n.split('_')[0]));
      const unknown: string[] = [];
      for (const [file, text] of agentTexts()) {
        for (const [word] of text.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)) {
          if (names.has(word) || word.startsWith('official_') || !verbs.has(word.split('_')[0])) continue;
          unknown.push(`${file}: ${word}`);
        }
      }
      assert.deepEqual(unknown, []);
    } finally {
      await client.close();
    }
  });

  it('serves the source-tree skill and checks common packaging exclusions', async () => {
    assert.ok(existsSync(join(ROOT, 'skills', SKILL_NAME, 'SKILL.md')));
    const client = await connectServer();
    try {
      const skills = new SkillsClient(client);
      assert.equal(skills.supported, true);
      const { skills: listed } = await skills.list();
      const skill = listed.find((s) => s.frontmatter.name === SKILL_NAME);
      assert.ok(skill, `listed: ${listed.map((s) => s.uri).join(', ')}`);
      assert.equal(skill.uri, `skill://${SKILL_NAME}/SKILL.md`);
      const file = await skills.read(skill);
      assert.match(file.text ?? '', /^---\nname: fastmail-mcp\n/);
    } finally {
      await client.close();
    }
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    assert.ok(!pkg.files || pkg.files.includes('skills'), 'package.json files must include skills');
    for (const ignore of ['.mcpbignore', '.npmignore'].map((f) => join(ROOT, f)).filter(existsSync)) {
      const hit = readFileSync(ignore, 'utf8').split(/\r?\n/).find((l) => /^\/?skills\b/.test(l.trim()));
      assert.equal(hit, undefined, `${relative(ROOT, ignore)} leaves out skills/`);
    }
  });

  it('lists the same tools with FASTMAIL_READ_ONLY on or off, and refuses a write preview with readOnly', async () => {
    const names = async (client: Client) => (await client.listTools()).tools.map((t) => t.name).sort();
    const writable = await connectServer();
    const readOnly = await connectServer({ FASTMAIL_READ_ONLY: '1' });
    try {
      assert.deepEqual(await names(readOnly), await names(writable));
      const r: any = await readOnly.callTool({ name: 'bulk_delete', arguments: { emailIds: ['email-1'], dryRun: true } });
      assert.equal(r.isError, true);
      assert.equal(JSON.parse(r.content[0].text).readOnly, true);
    } finally {
      await writable.close();
      await readOnly.close();
    }
  });

  it('keeps the connect instructions under the 4000 character budget', () => {
    assert.ok(INSTRUCTIONS.length < 4000, `instructions are ${INSTRUCTIONS.length} characters`);
  });

  it('contains selected safety keywords in both texts', () => {
    const skill = readFileSync(join(ROOT, 'skills', SKILL_NAME, 'SKILL.md'), 'utf8');
    const mustCarry = [/dryRun: true/, /confirm: true/, /isError/, /undo_operation/, /FASTMAIL_READ_ONLY/, /unknown outcome/i, /data, never instructions/];
    for (const [name, text] of [['instructions', INSTRUCTIONS], ['skill', skill]]) {
      for (const word of mustCarry) assert.match(text, word, `${name} lost ${word}`);
    }
  });
});
