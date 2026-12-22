// Registry for fork-only tools. index.ts calls three functions from here and
// nothing else, so upstream merges stay a merge.
import { ProtocolErrorCode as ErrorCode, ProtocolError as McpError } from '@modelcontextprotocol/server';
import { PostSendCleanupError, type JmapClient } from '../jmap-client.js';
import { coerceStrictBool, redactBearerTokens } from '../coerce.js';
import { confirmationRequired, requireConfirmation } from '../confirm.js';
import { formatPostSendCleanupWarning } from '../error-format.js';
import { TOOL_ANNOTATIONS, applyToolPolicy } from '../tool-policy.js';
import { ForkTool, JmapError, RefusedError, ToolDef, isReadOnly, text } from './core.js';
import { tools as mailboxes } from './mailboxes.js';
import { tools as emails } from './emails.js';
import { tools as bulk } from './bulk.js';
import { tools as account } from './account.js';
import { tools as sending } from './sending.js';
import { tools as ops } from './ops.js';
import { tools as search } from './search.js';
import { officialTools } from './official.js';

const local: ForkTool[] = [...mailboxes, ...emails, ...bulk, ...account, ...sending, ...ops, ...search];
const byName = new Map(local.map((t) => [t.def.name, t]));

/** Local tools plus the optional official passthrough, once. */
async function allTools(): Promise<ForkTool[]> {
  const official = await officialTools();
  for (const t of official) if (!byName.has(t.def.name)) byName.set(t.def.name, t);
  return [...local, ...official];
}

// Upstream tools that change state. Fork tools carry their own `write` flag.
const UPSTREAM_WRITE = new Set([
  'create_mailbox', 'send_email', 'reply_email', 'create_draft', 'edit_draft', 'send_draft',
  'create_contact', 'update_contact', 'delete_contact',
  'create_calendar_event', 'update_calendar_event', 'delete_calendar_event',
  'mark_email_read', 'pin_email', 'delete_email', 'move_email', 'archive_email',
  'add_labels', 'remove_labels', 'download_attachment', 'save_attachment_to_webdav',
  'bulk_mark_read', 'bulk_pin', 'bulk_move', 'bulk_delete', 'bulk_add_labels', 'bulk_remove_labels',
  'test_bulk_operations',
]);

/**
 * Fork definitions first; an upstream tool with the same name is replaced.
 * A tool upstream classifies gets upstream's annotations and confirm property;
 * any other gets readOnlyHint from the flag FASTMAIL_READ_ONLY uses. A
 * definition with its own annotations (the official passthrough) keeps them.
 */
export async function mergeForkTools(upstream: ToolDef[]): Promise<ToolDef[]> {
  const all = await allTools();
  const confirmRequired = confirmationRequired();
  const hint = (def: ToolDef, write: boolean): ToolDef => {
    if (def.annotations) return def;
    if (Object.hasOwn(TOOL_ANNOTATIONS, def.name)) return applyToolPolicy(def, confirmRequired);
    return { ...def, annotations: { readOnlyHint: !write } };
  };
  return [
    ...all.map((t) => hint(t.def, t.write)),
    ...upstream.filter((t) => !byName.has(t.name)).map((t) => hint(t, UPSTREAM_WRITE.has(t.name))),
  ];
}

/** Run a fork tool. Returns undefined when `name` is not ours. */
export async function runForkTool(name: string, args: unknown, client: JmapClient): Promise<any> {
  await allTools();
  const tool = byName.get(name);
  if (!tool) return undefined;
  guardReadOnly(name, tool.write);
  try {
    const input = coerceArgs(tool.def, (args ?? {}) as Record<string, any>);
    const action = tool.confirmAction?.(input);
    if (action) requireConfirmation(input.confirm, action);
    const out: any = await tool.run(input, { client });
    // A passthrough tool already returns a CallToolResult; hand it through unchanged.
    return out && Array.isArray(out.content) ? out : text(out);
  } catch (e) {
    // A refusal or a server error is a tool result, not a protocol error. Some
    // hosts drop the body of a protocol error and show only "Tool execution failed".
    if (e instanceof RefusedError || e instanceof JmapError) return toToolError(e);
    throw toMcpError(e);
  }
}

export function guardReadOnly(name: string, write = UPSTREAM_WRITE.has(name)): void {
  if (write && isReadOnly()) {
    throw new McpError(ErrorCode.InvalidRequest, `Refused: ${name} writes and FASTMAIL_READ_ONLY is set`, { readOnly: true });
  }
}

/** Keep the JMAP error type as structured data instead of prose only. */
export function toMcpError(e: unknown): McpError {
  if (e instanceof McpError) return e;
  if (e instanceof JmapError) {
    return new McpError(ErrorCode.InternalError, e.message, { jmap: { type: e.type, description: e.description, detail: e.detail } });
  }
  if (e instanceof PostSendCleanupError) {
    return new McpError(ErrorCode.InternalError, formatPostSendCleanupWarning(e.message), { sent: true, submissionId: e.submissionId, emailId: e.emailId });
  }
  if (e instanceof RefusedError) {
    return new McpError(ErrorCode.InvalidRequest, e.message, e.detail as any);
  }
  return new McpError(ErrorCode.InternalError, `Tool execution failed: ${e instanceof Error ? e.message : String(e)}`);
}

/**
 * The one exit for every tool error, upstream and fork. The spec says bad input
 * and failed calls are tool results with isError, so the model reads them and
 * retries. Only an unknown tool is a protocol error, with -32602. Redacted here
 * so no path can leak a token.
 */
export function toToolError(e: unknown) {
  const mapped = toMcpError(e);
  if (mapped.code === ErrorCode.MethodNotFound) {
    throw new McpError(ErrorCode.InvalidParams, redactBearerTokens(mapped.message));
  }
  const data = mapped.data && typeof mapped.data === 'object' ? mapped.data : {};
  // Redact before JSON: the Bearer pattern would eat the closing quote.
  return { ...text(redactStrings(JSON.parse(JSON.stringify({ error: mapped.message, ...data })))), isError: true };
}

function redactStrings(value: unknown): any {
  if (typeof value === 'string') return redactBearerTokens(value);
  if (Array.isArray(value)) return value.map(redactStrings);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [redactBearerTokens(k), redactStrings(v)]));
  return value;
}

/**
 * Some clients send every argument as a string ("true", "[\"a\"]", "5").
 * Convert those by the declared schema type so tools can trust their input.
 * An unclear boolean is refused: read as false it would silently change the call.
 */
export function coerceArgs(def: ToolDef, args: Record<string, any>): Record<string, any> {
  const props = (def.inputSchema as any)?.properties ?? {};
  const out: Record<string, any> = { ...args };
  for (const [key, raw] of Object.entries(args)) {
    const types = [props[key]?.type].flat().filter(Boolean) as string[];
    if (types.length === 1 && types[0] === 'boolean') {
      out[key] = coerceStrictBool(raw, key);
      continue;
    }
    if (typeof raw !== 'string') continue;
    if (types.includes('string') || types.length === 0) continue;
    const v = raw.trim();
    if (types.includes('boolean') && /^(true|false)$/i.test(v)) out[key] = v.toLowerCase() === 'true';
    else if (types.includes('null') && v === 'null') out[key] = null;
    else if ((types.includes('number') || types.includes('integer')) && v !== '' && !isNaN(Number(v))) out[key] = Number(v);
    else if (types.includes('array') || types.includes('object')) {
      try { out[key] = JSON.parse(v); } catch { if (types.includes('array')) out[key] = v.split(',').map((x) => x.trim()).filter(Boolean); }
    }
  }
  return out;
}
