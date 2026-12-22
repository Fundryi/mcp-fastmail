# AGENTS.md

## Local checkout for development and validation

Always develop and validate this MCP server against the local checkout, using its configured local MCP entry. Rebuild when needed and reconnect after code changes.

If that local server fails or is unavailable, report the local error. You may use its deployed MCP Hub counterpart for read-only information or debugging. Clearly state that Hub was used, why, and which findings came from it. Hub results do not validate the local build: keep the local failure unresolved until it is fixed and retested locally, or explicitly handed back as blocked. Never report local success based on Hub results.

This exception permits no Hub writes and does not bypass existing account, sandbox, permission or deliberate-disable restrictions. Other Hub services remain available under their normal rules.

Rules for working in this repo. Private notes with local paths and account
details live in CLAUDE.local.md, which is gitignored.

## What this is

An independent merge fork of [MadLlama25/fastmail-mcp](https://github.com/MadLlama25/fastmail-mcp),
an unofficial MCP server for Fastmail over JMAP, CalDAV and WebDAV. It is not a
GitHub fork: it is a repo of its own with upstream's history underneath, so it
merges upstream cleanly.

- `origin` is our repo. Push here.
- `upstream` is read only. Never push to it.

## Repository policy

Public repo, merge fork. `origin` is ours; `upstream` is read only (see What
this is). Releases and tags come from upstream only (see CI).

Owner of each file: **vendor** files come from upstream unchanged; **ours**
are files upstream does not have (`src/fork/`, `skills/`, `llms.txt`,
`AGENTS.md`, `CLAUDE.md`, `docs/TOOLS.md`, `docs/REMOTE-FILES.md`,
`docs/UPSTREAM-README.md`, `.env.example`, `.mcp.json.example`,
`scripts/check-upstream.mjs`, `scripts/gen-tool-docs.mjs`); **mixed** are
vendor files we edited, listed in `FORK_TOUCHED`.

### Upstream merges

`npm run check:upstream` fetches upstream and writes UPSTREAM-UPDATE.md when
there are new commits. VS Code runs it on folder open.

Keep our changes to upstream files additive. New behaviour goes in new files
where possible, so a merge stays a merge and not a rewrite. When you do edit an
upstream file, add it to `FORK_TOUCHED` in `scripts/check-upstream.mjs` so the
next merge flags it.

## Secrets and placeholders

This repo is public: everything committed is published.

- Credentials live in `.env` (gitignored). `.env.example` documents the names
  and never holds a value.
- No real email address, mailbox id, domain or token in code, tests, comments
  or committed docs. Use `user@example.com`.
- This covers comments, examples, test fixtures, commit messages and docs.
  A real domain in a code comment is a leak. Use `example.com`, `Work/Receipts`,
  `user@example.com`.
- `npm run scan:secrets` runs upstream's scanner. Run it before every push.
  It only knows the owner's own names when `.secret-scan-local.txt` (gitignored)
  exists; keep that file filled with every personal domain, address and path.
  A personal denylist goes in `.secret-scan-local.txt` (gitignored); copy
  `.secret-scan-local.txt.example` to start one.
  `git config core.hooksPath .githooks` makes the same scan run on every commit.
- A leak can sit in history, not only the tree. Grep the whole history:
  `git log --all -p | grep -i <term>`. A leak found there needs
  `git filter-repo --replace-text <file> --refs <upstream-tip>..main`, limited
  to our own commits so upstream's hashes stay and merges keep working, then a
  push with `--force-with-lease`, then delete every remote branch that still
  points at the old history.

## Safety rules

What the server refuses and how writes are gated:

- `FASTMAIL_READ_ONLY=1` makes every write-classified tool refuse with
  `{ readOnly }`, its `dryRun` preview, `validate_sieve` (it uploads a
  temporary blob) and `download_attachment` included. The
  tool list stays the same; `readOnlyHint` marks each local tool, and
  `official_*` tools keep Fastmail's annotations.
- The six email bulk tools preview with `dryRun: true` (count and up to 200
  ids, no `operationId`); `maxEmails` (default 1000) applies to previews too.
  Above `FASTMAIL_BULK_CONFIRM_THRESHOLD` (default 100) a real run needs
  `confirm: true`. A real run returns an `operationId`; `undo_operation`
  restores that snapshot; with `FASTMAIL_AUDIT_LOG` set it is also appended
  to that file. `bulk_update_mailboxes` previews, with no threshold or undo.
- `empty_mailbox`, `delete_mailbox`, `merge_mailbox`, a Sieve overwrite or
  activation, and a one-click `unsubscribe` refuse until `confirm: true`.
- `FASTMAIL_REQUIRE_CONFIRM=1` makes every send, delete and file overwrite
  refuse until `confirm: true`. A fork tool joins through `confirmAction` plus
  its name in `CONFIRM_GATED_TOOLS` (`src/tool-policy.ts`). Without the setting,
  contact and calendar deletes have no confirm gate (upstream behaviour);
  deleting a whole event series always needs `confirmRecurring: true`.
- A send checks everything that can refuse before it writes anything, so a
  refused send leaves no draft and no new sending identity behind.

### Safe writes

A tool must never change more than the caller asked for, and never hide how
much it destroys.

- Read, merge, write for a partial update. A missing field must not become a
  wiped field.
- Echo back what was stored, not what was sent. The server may rewrite a value
  on the way in, and the caller cannot see it otherwise.
- Size the friction to the blast radius: `dryRun` for anything driven by a
  query, an explicit confirm for a named target whose cost is hidden, nothing
  for an ordinary single write.

### No permanent delete

Move to Trash, never destroy. Trash can be undone; a JMAP `destroy` cannot.
Any tool that would permanently remove mail, a calendar event or a file needs a
deliberate decision, not a default.

## The API

Fastmail publishes no API changelog. For token scopes and which protocols are
open, read https://www.fastmail.com/dev/. For new features, read the blog
feed https://www.fastmail.com/blog/feed.xml.

## Always the latest version

- Runtime: Node on the current LTS, checked on the day at
  https://nodejs.org/dist/index.json. Today that is Node 26: `engines.node`
  `>=26`, `@types/node` on the same major, CI on 26 only. This floor is ours;
  upstream keeps an older floor and matrix, so a merge must not pull ours
  back down.
- Every dependency on its latest release, checked on the day with
  `npm outdated`.
- Exception: `manifest.json` keeps upstream's Node floor, so the vendor file
  merges cleanly.

## MCP protocol and SDK

The server speaks MCP 2026-07-28 (stateless, no `initialize`) and the older
revisions 2024-10-07 to 2025-11-25, on one stdio command. That needs SDK v2.

- Use `@modelcontextprotocol/server` and `@modelcontextprotocol/client`. Never
  add `@modelcontextprotocol/sdk`; v1 cannot speak 2026-07-28. Upstream is on
  v2 too, but with one `Server` object on the 2025 handshake; keep ours.
- `serveStdio(buildServer)` may build more than one server per process (a
  probe it throws away, then the real one). Keep state at module level, never
  on the server object.
- Tool errors become `isError` results with a JSON body. The outer handler
  maps thrown errors through `toToolError` in `src/fork/index.ts`, and
  `runForkTool` sends fork refusals and `JmapError` through it too. It redacts
  every string and key in the body, nested `jmap` fields included, keeping
  `toJSON` serialization. The API token, the CalDAV and WebDAV credentials
  and `FASTMAIL_MCP_TOKEN` are registered secrets. Only an unknown
  tool name is a protocol error (-32602).
  A tool throws; it does not build its own error result.
- A fork tool's `write` flag drives `FASTMAIL_READ_ONLY` and the
  `readOnlyHint` annotation. A tool in upstream's `TOOL_ANNOTATIONS` gets all
  four hints from there instead. An upstream write tool also goes in
  `UPSTREAM_WRITE`. A wrong flag tells hosts a write is safe.
- The server refuses a parameter the tool's schema does not declare, and a
  boolean that is not true or false. Declare every argument a handler reads.
- `npm run docs:tools` connects with `versionNegotiation: 'auto'`, so a docs
  run is also a live check of the 2026-07-28 path.
- The server serves the repo's `skills/` folder through the Skills extension
  (`io.modelcontextprotocol/skills`, SDK `ext/skills`, wired in
  `src/fork/skills.ts` and passed as `extensions`). That is why `buildServer`
  makes an `McpServer` and sets the raw tool handlers on `server.server`. Everything in `skills/` is
  published to every client, so it holds public-safe method only; account
  facts stay in the owner's private skill copy outside the repo. A skill that
  fails to load is skipped with a stderr line; the tools keep working.
- The connect instructions live in `src/fork/instructions.ts` and stay under
  4000 characters (Claude Code cuts at 4096); a test enforces it. They are an
  orientation, never a tool catalog; recipes go in the skill.

## Code rules

- Fork tools live in `src/fork/`, one file per area, registered through
  `src/fork/index.ts`. Upstream tools stay in `src/index.ts`.
- A fork tool's `write` flag is its read-only annotation (see MCP protocol and
  SDK). Arguments are coerced by schema type in `coerceArgs`; a tool validates
  what it reads and throws `RefusedError` with structured detail.
- No code comments, except a one-line guard where removing it would break
  something critical. Names, types and tests carry the meaning.
- After a change to a tool name, description or schema: `npm run build`, then
  `npm run docs:tools`.

## Tests

`npm test` runs the node test runner over `src/*.test.ts` and
`src/fork/*.test.ts`. Those tests mock the transport, so they prove the shape
of a call and nothing more. A green suite is not evidence a tool works against
Fastmail. Extend the test file of the area you change; the agent-text guards
live in `src/fork/index.test.ts`.

Anything that touches the network needs a live smoke run against a real account
before it is called done. Say plainly which of the two actually happened.

On Windows without symlink rights, the upstream tests that create a symlink
fail with `EPERM ... syscall: 'symlink'`. Creating one needs Developer Mode or
an elevated shell. They pass on Linux and in CI. Everything else must be green.

## Agent texts are part of every change

Every change runs the mcp-blueprint change workflow.

| Text | Path | Kind | Owner | Guarded by |
|---|---|---|---|---|
| Tool definitions, annotations | `src/fork/*.ts`, `src/index.ts` | hand-written | ours, mixed | domain tests, `src/fork/index.test.ts` |
| Error bodies and hints | `src/fork/index.ts` (`toToolError`), `src/fork/core.ts`, handlers | hand-written | ours, mixed | `src/fork/index.test.ts`, domain tests |
| Connect instructions | `src/fork/instructions.ts` | hand-written | ours | name guard, budget, keyword smoke check |
| Served skill | `skills/fastmail-mcp/` | hand-written | ours | name guard, source-tree skill served, keyword smoke check |
| Runtime catalog | `check_function_availability`, `get_session` (`src/index.ts`, `src/fork/account.ts`) | runtime | mixed | domain tests |
| Optional passthrough tools | `src/fork/official.ts` (`official_*`, from Fastmail's MCP) | runtime | ours | `src/fork/official.test.ts` |
| Tool reference | `docs/TOOLS.md` | generated by `scripts/gen-tool-docs.mjs` | ours | `npm run docs:check`, name guard |
| Agent index | `llms.txt` | hand-written | ours | name guard |
| README, docs | `README.md`, `docs/REMOTE-FILES.md`, `docs/UPSTREAM-README.md` (vendor copy) | hand-written | mixed, ours | name guard |
| Settings and config samples | `.env.example`, `.mcp.json.example` | hand-written | ours | secret scan |
| Package metadata | `package.json`, `manifest.json`, `.mcpbignore` | hand-written | mixed, vendor | packaging-exclusion check in the skill test |
| Rules | `AGENTS.md`, `CLAUDE.md` stub, `CONTRIBUTING.md` (vendor, human setup) | hand-written | ours, vendor | none |
| Outside the repo | the owner's private Fastmail skill, KB project notes, the harness MCP entry | hand-written | owner | none |

- README.md is ours. Upstream's README lives verbatim in docs/UPSTREAM-README.md;
  on a merge, diff upstream's new README against that file and carry over
  what matters, then refresh the copy.
- docs/TOOLS.md is generated. After any tool or description change run
  `npm run docs:tools` and commit the result. Never edit it by hand.
  After `npm run build`, `npm run docs:check` fails when the rendered default
  catalog differs from `docs/TOOLS.md`.
- llms.txt indexes what an agent should read. Add a line when a doc file is
  added or moved.
- A number in a doc (tool counts, test counts) goes stale. Check it against
  the code before you repeat it.

## CI

Upstream ships release automation. In our repo it cut a `v1.13.4` tag and a
release at the wrong commit, which then fought with upstream's real tag on
every pull. **Create Tag** is disabled on GitHub, as a switch rather than a file
edit. `.github/workflows/build-mcpb.yml` is left out of this repo: it publishes a
release on the first push to main whose version has no tag on origin, and origin
has no tags. Leave it out on every merge.
`test`, `Secret & PII scan` and `npx smoke` stay on.

`gh` resolves this checkout to upstream. Pass `-R Fundryi/mcp-fastmail`.

- `test` (`.github/workflows/test.yml`): on Node 26, `npm ci`, `npm run build`,
  `npm test`, then `npm run docs:check`.
- `npx smoke` packs the repo with `npm pack` and runs the CLI from the
  tarball on Node 26. `Secret & PII scan` runs the scanner on pushes and pull
  requests to main.
- The local gate is the same: `npm ci && npm run build && npm test &&
  npm run docs:check && npm run scan:secrets`.

Tags come from `upstream` only. Never run `git fetch --prune-tags` against
`origin`: origin holds no tags, so it deletes every upstream tag you have.
Restore with `git fetch upstream --tags`.

## House style

TypeScript, npm, Node 26. `npm ci`, `npm run build`, `npm test`,
`npm run docs:check`, `npm run scan:secrets`. Match upstream's conventions in
files we add. After a build, reconnect the local MCP entry; an open session
keeps the old tool list and skill.

## Shared knowledge base

If the shared KB is configured and `../../knowledge-base/AGENTS.md` exists, search it before domain answers or code changes and follow its operating rules.

- Project knowledge: `../../knowledge-base/wiki/projects/mcp-fastmail/`
- Freshness: when a registered source path changes, follow `../../knowledge-base/wiki/meta/knowledge-freshness.md`.

If the shared KB is unavailable, state that access is unavailable and do not invent its contents.
