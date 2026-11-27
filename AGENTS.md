# AGENTS.md

## Local checkout for development and validation

Always develop and validate this MCP server against the local checkout, using its configured local MCP entry. Rebuild when needed and reconnect after code changes.

If that local server fails or is unavailable, report the local error. You may use its deployed MCP Hub counterpart for read-only information or debugging. Clearly state that Hub was used, why, and which findings came from it. Hub results do not validate the local build: keep the local failure unresolved until it is fixed and retested locally, or explicitly handed back as blocked. Never report local success based on Hub results.

This exception permits no Hub writes and does not bypass existing account, sandbox, permission or deliberate-disable restrictions. Other Hub services remain available under their normal rules.

Rules for working in this repo. Private notes with local paths and account
details live in CLAUDE.local.md, which is gitignored.

## What this is

A private fork of [MadLlama25/fastmail-mcp](https://github.com/MadLlama25/fastmail-mcp),
an unofficial MCP server for Fastmail over JMAP, CalDAV and WebDAV. It is not a
GitHub fork: it is an independent repo with upstream's history underneath, so it
can stay private and still merge upstream cleanly.

- `origin` is our repo. Push here.
- `upstream` is read only. Never push to it.

## Docs, and keeping them true

- README.md is ours. Upstream's README lives verbatim in docs/UPSTREAM-README.md;
  on a merge, diff upstream's new README against that file and carry over
  what matters, then refresh the copy.
- docs/TOOLS.md is generated. After any tool or description change run
  `npm run docs:tools` and commit the result. Never edit it by hand.
- llms.txt indexes what an agent should read. Add a line when a doc file is
  added or moved.
- A number in a doc (tool counts, test counts) goes stale. Check it against
  the code before you repeat it.

## Upstream merges

`npm run check:upstream` fetches upstream and writes UPSTREAM-UPDATE.md when
there are new commits. VS Code runs it on folder open.

Keep our changes to upstream files additive. New behaviour goes in new files
where possible, so a merge stays a merge and not a rewrite. When you do edit an
upstream file, add it to `FORK_TOUCHED` in `scripts/check-upstream.mjs` so the
next merge flags it.

## Secrets

Treat this repo as if it could go public tomorrow. It will not, but that is the
bar.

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
- Before a repo goes public, grep the whole history, not only the tree:
  `git log --all -p | grep -i <term>`. A leak found there needs
  `git filter-repo --replace-text <file> --refs <upstream-tip>..main`, limited
  to our own commits so upstream's hashes stay and merges keep working, then a
  push with `--force-with-lease`, then delete every remote branch that still
  points at the old history.

## Safe writes

A tool must never change more than the caller asked for, and never hide how
much it destroys.

- Read, merge, write for a partial update. A missing field must not become a
  wiped field.
- Echo back what was stored, not what was sent. The server may rewrite a value
  on the way in, and the caller cannot see it otherwise.
- Size the friction to the blast radius: `dryRun` for anything driven by a
  query, an explicit confirm for a named target whose cost is hidden, nothing
  for an ordinary single write.

## No permanent delete

Move to Trash, never destroy. Trash can be undone; a JMAP `destroy` cannot.
Any tool that would permanently remove mail, a calendar event or a file needs a
deliberate decision, not a default.

## Tests

`npm test` runs the node test runner over `src/*.test.ts`. Those tests mock the
transport, so they prove the shape of a call and nothing more. A green suite is
not evidence a tool works against Fastmail.

Anything that touches the network needs a live smoke run against a real account
before it is called done. Say plainly which of the two actually happened.

On Windows, 3 upstream tests always fail with `EPERM ... syscall: 'symlink'`
(`safeWritePath (symlink escapes)` twice and `validateReadPath` once, in
`src/jmap-client.test.ts`). Creating a symlink needs Developer Mode or an
elevated shell. They pass on Linux and in CI. Everything else must be green.

## House style

TypeScript, npm, Node 22+ (CI runs 22, 24 and 26). `npm ci`, `npm run build`, `npm test`,
`npm run scan:secrets`. Match upstream's conventions in files we add.

## MCP protocol and SDK

The server speaks MCP 2026-07-28 (stateless, no `initialize`) and the older
revisions 2024-10-07 to 2025-11-25, on one stdio command. That needs SDK v2.

- Use `@modelcontextprotocol/server` and `@modelcontextprotocol/client`. Never
  add `@modelcontextprotocol/sdk`; v1 cannot speak 2026-07-28. Upstream may
  still be on v1, so port its imports on merge.
- `src/index.ts` imports `ProtocolError` and `ProtocolErrorCode` as `McpError`
  and `ErrorCode`. The aliases keep upstream's body unchanged, so merges stay
  small.
- `serveStdio(buildServer)` may build more than one server per process (a
  probe it throws away, then the real one). Keep state at module level, never
  on the server object.
- Every tool error leaves through `toToolError` in `src/fork/index.ts`: an
  `isError` result with a JSON body, redacted. Only an unknown tool name is a
  protocol error (-32602). A tool throws; it does not build its own error
  result.
- A fork tool's `write` flag drives `FASTMAIL_READ_ONLY` and the
  `readOnlyHint` annotation. An upstream write tool goes in `UPSTREAM_WRITE`.
  A wrong flag tells hosts a write is safe.
- `npm run docs:tools` connects with `versionNegotiation: 'auto'`, so a docs
  run is also a live check of the 2026-07-28 path.
- The server serves the repo's `skills/` folder through the Skills extension
  (`io.modelcontextprotocol/skills`, SDK `ext/skills`, wired in
  `src/fork/skills.ts`). That is why `buildServer` makes an `McpServer` and
  sets the raw tool handlers on `server.server`. Everything in `skills/` is
  published to every client, so it holds public-safe method only; account
  facts stay in the owner's private skill copy outside the repo. A skill that
  fails to load is skipped with a stderr line; the tools keep working.

## Fastmail API changes

Fastmail publishes no API changelog. For token scopes and which protocols are
open, read https://www.fastmail.com/dev/. For new features, read the blog
feed https://www.fastmail.com/blog/feed.xml.

## GitHub Actions in this fork

Upstream ships release automation. In our repo it cut a `v1.13.4` tag and a
release at the wrong commit, which then fought with upstream's real tag on
every pull. **Build and Release DXT** and **Create Tag** are disabled on
GitHub, as a switch rather than a file edit, so upstream merges stay clean.
`test`, `Secret & PII scan` and `npx smoke` stay on.

Tags come from `upstream` only. Never run `git fetch --prune-tags` against
`origin`: origin holds no tags, so it deletes every upstream tag you have.
Restore with `git fetch upstream --tags`.

## Shared knowledge base

If the shared KB is configured and `../../knowledge-base/AGENTS.md` exists, search it before domain answers or code changes and follow its operating rules.

- Project knowledge: `../../knowledge-base/wiki/projects/mcp-fastmail/`
- Freshness: when a registered source path changes, follow `../../knowledge-base/wiki/meta/knowledge-freshness.md`.

If the shared KB is unavailable, state that access is unavailable and do not invent its contents.
