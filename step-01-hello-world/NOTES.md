# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.maira-mcp.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers with two read-only tools:

- `greet`: takes a required `name` and returns a greeting.
- `get_time`: takes an optional IANA `timezone` (default UTC) and returns the current time, or a clear error for an unknown zone.

The handler (`createMcpHandler`) is created once in `src/index.ts`. For every request it calls `createServer()` in `src/server.ts`, which builds a fresh `McpServer`, so no request data is kept in memory.

## Run, test and deploy

```
npm install
npx tsc              # type-check (prints nothing when it passes)
npm run dev          # local server at http://localhost:8787/mcp
npm test             # 20 concurrent greet calls, each must get its own name
npm run deploy       # wrangler deploy
```

Test the live server with the MCP Inspector: `npx @modelcontextprotocol/inspector`, add a Streamable HTTP server with the URL above, then list and run the tools.

**My laptop's limit:** its CPU (AMD A4-3305M) lacks the instructions Cloudflare's local runtime `workerd` needs, so `npm run dev`, `npm test` and the runtime-types part of `npm run typecheck` crash on it (exit code -1073741795, illegal instruction). I worked around it: `worker-configuration.d.ts` was generated on another machine so `npx tsc` works locally, I tested the deployed URL with the MCP Inspector instead of a local server, and the Vitest test was run in a cloud environment (2 of 2 passed).

## Tested in

- Claude (custom connector): `claude.png`
- ChatGPT (custom MCP server plugin): `chatgpt.png`

## Reflection

- What I learned: I learned how to build a remote MCP server and connect the same server with both Claude and ChatGPT.
- What was hard and how I got past it: Testing the server in different environments was challenging, but I solved it by using the cloud environment and testing the tools again.
- What I will learn next on my own: I want to learn more about building MCP tools, connecting external APIs, and creating useful MCP applications.
