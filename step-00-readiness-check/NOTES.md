# Step 00: Readiness Check Notes

## Tool versions

Checked on 2026-12-07 in PowerShell on Windows.

| Tool | Version |
| --- | --- |
| Node.js | v24.23.0 (updated from v24.18.0, which was below the 24.22.1 minimum) |
| npm | 11.16.0 |
| Git | 2.43.0.windows.1 |
| Wrangler (`npx wrangler`) | 4.171.0 |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes: forked and cloned with GitHub Desktop; this commit, the `step-00-done` tag and the push complete it | Nothing needed |
| 2. The terminal | Yes: all four versions print; `$env:STOCKROOM_ENV` printed `dev`, and a new window printed nothing because the variable only lives in the session that set it | Nothing needed |
| 3. Reading TypeScript | Yes: all three `checkStock` answers correct | Nothing needed |
| 4. HTTP, JSON and APIs | Yes: `200 OK`, `application/json; charset=utf-8`, `default_branch` is `main`, a missing repo gives `404` | Nothing needed |
| 5. SQL basics | Yes: one row, `Karachi Foods \| 500`; `customers.id` is the primary key and `orders.customer_id` the foreign key | Nothing needed |
| 6. Keeping secrets safe | Yes: `.dev.vars` and `.dev.vars.*` are ignored (`!.dev.vars.example` allowed); locally `.dev.vars`, in production `wrangler secret put NEON_URL`; a leaked key is rotated first | Nothing needed |
| 7. Working with Claude in a Claude project | Yes: project has my local folder, my fork and a "never commit or push" rule; `build-mcp-server` answered "remote server over Streamable HTTP" without editing files; Claude's list of what it can reach matched my settings; no commits I didn't make | Nothing needed |

## Reflection

- **What I learned:** I learned more about HTTP APIs, SQL queries, primary and foreign keys, environment variables, and keeping secrets safe. I also explored how Claude skills work and understood the difference between instructions and actual permissions.
- **What was hard and how I got past it:** The main challenge was understanding how the different tools, permissions, and project settings work together. I explored the settings, checked the project files, and followed the practical steps to understand everything.
- **What I will learn next on my own:** I want to explore MCP servers and MCP Apps in more depth. I also want to learn how to build, connect, and deploy remote MCP servers independently.
