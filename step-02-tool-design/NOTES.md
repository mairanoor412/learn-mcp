# Step 02 notes

**Live MCP URL:** https://learn-mcp-step-02.maira-mcp.workers.dev/mcp

The step 01 server, refactored into a notes toolset for Stockroom's sales reps, with the notes stored in Workers KV (namespace `learn-mcp-step-02-notes`, bound as `NOTES`):

- `list_notes` (read-only): optional `category`, `limit` 1 to 50 (default 20) and `cursor` for the next page. Returns IDs, titles, categories and dates, not the full text.
- `get_note` (read-only): one note in full by its UUID.
- `create_note`: `title` 1 to 100 characters, `body` 1 to 2,000, `category` one of `call`, `meeting`, `follow_up`, `general` (default `general`). Returns the new ID.
- `delete_note` (destructive): deletes one note by its UUID.

Every tool returns a short text summary plus `structuredContent` checked by an `outputSchema`, carries `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint` annotations, and returns `isError` results that say what to do next (for example "call list_notes to see the IDs") instead of throwing.

The notes are in KV, not in memory, because Cloudflare runs many copies of the Worker and can stop any of them: a note in one copy's memory would be missing on the next request.

`src/bad-tool.ts` is a deliberately bad version of `create_note` (not registered), compared with the good one in `TOOL-DESIGN.md`.

The MCP Inspector flagged `nextCursor` as a portability warning (a `["string","null"]` type that some clients reject), so I made it optional instead of nullable.

## Run, test and deploy

```
npm install
npx tsc              # type-check (prints nothing when it passes)
npm test             # 5 tests: create, list, read, delete, filter, recoverable errors
npm run deploy       # wrangler deploy
```

**My laptop's limit:** as in step 01, `workerd` can't run on my CPU, so the 5 Vitest tests were run in a cloud environment (5 of 5 passed) and I tested the deployed URL with the MCP Inspector.

## Tested in

- Claude (custom connector): `claude.png` (create_note, list_notes, get_note from one plain request), `claude-2.png`, `claude-delete.png` (delete_note after Claude asked first)
- ChatGPT (custom MCP server plugin): `chatgpt.png` (create_note and list_notes)

## Reflection

- What I learned: I learned how to build MCP tools, use KV storage to save notes, and connect my MCP server with Claude and ChatGPT.
- What was hard and how I got past it: Testing the server locally was difficult because my laptop's processor does not support the required instructions. I used cloud testing and deployed the server to Cloudflare to test it successfully.
- What I will learn next on my own: I want to learn more about MCP Apps, improve my tool design skills, and build more useful AI-powered applications.
