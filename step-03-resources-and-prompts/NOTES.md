# Step 03 notes

**Live MCP URL:** https://learn-mcp-step-03.maira-mcp.workers.dev/mcp

The step 02 notes server, now offering all three MCP primitives over the same notes (KV namespace `learn-mcp-step-03-notes`, bound as `NOTES`, so step 02 keeps its own notes):

- **Tools** (unchanged): `list_notes`, `get_note`, `create_note`, `delete_note`.
- **Resources:** a resource template `note://{id}` (`src/resources.ts`). `resources/list` shows up to 50 notes, one entry per note with its title; `resources/read` returns the note as Markdown (title, category, date, ID, body). A missing or made-up ID returns the standard "resource not found" error, which points to `list_notes`.
- **Prompt:** `summarize_notes` with one optional argument, `tag` (`call`, `meeting`, `follow_up` or `general`; spaces and capitals are accepted) (`src/prompts.ts`). It only builds a message that tells the model to call `list_notes`, read each note with `get_note` or the attached `note://` resources, and write a short weekly update with open follow-ups. It reads and changes nothing itself.
- **List-changed notification:** `create_note` and `delete_note` call `mcpHandler.notify.resourcesChanged()`, which sends `notifications/resources/list_changed` to clients listening.

## Who controls what

| Primitive | Who picks it | In this server |
| --- | --- | --- |
| Tool | The **model**, from its name and description | the four notes tools |
| Resource | The **app or user**, who attaches it on purpose | each note at `note://{id}` |
| Prompt | The **user**, from a slash or "+" menu | `summarize_notes` |

## Why the notification only reaches some clients

The server is stateless: every request gets a fresh `McpServer`, and there are no protocol sessions in the 2026-07-28 spec. A notification can only travel on a stream the client keeps open, the `subscriptions/listen` request. `notify` publishes on the handler's in-memory event bus, so it reaches only listen streams open on the **same running copy** of the Worker. Cloudflare may run several copies, and a client listening on another copy won't hear it. That is fine for this step: the notification is only a hint to refresh, clients re-read `resources/list` whenever they open the attach menu anyway, and missing one loses no data. (A Durable Object could fan notifications out to every copy; that comes later in the bootcamp.)

### Watching it arrive

Two terminals against the server (`npm run dev` on `http://localhost:8787/mcp`, or the deployed URL, since `wrangler dev` can't run on my laptop). Terminal 1 holds the stream open:

```
curl.exe -N https://learn-mcp-step-03.maira-mcp.workers.dev/mcp -H "content-type: application/json" -H "accept: application/json, text/event-stream" -H "mcp-protocol-version: 2026-07-28" -H "mcp-method: subscriptions/listen" -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"subscriptions/listen\",\"params\":{\"notifications\":{\"resourcesListChanged\":true},\"_meta\":{\"io.modelcontextprotocol/protocolVersion\":\"2026-07-28\",\"io.modelcontextprotocol/clientCapabilities\":{}}}}'
```

Terminal 2 creates a note while it is open:

```
curl.exe https://learn-mcp-step-03.maira-mcp.workers.dev/mcp -H "content-type: application/json" -H "accept: application/json, text/event-stream" -H "mcp-protocol-version: 2026-07-28" -H "mcp-method: tools/call" -H "mcp-name: create_note" -d '{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"create_note\",\"arguments\":{\"title\":\"Curl test\",\"body\":\"hello\"},\"_meta\":{\"io.modelcontextprotocol/protocolVersion\":\"2026-07-28\",\"io.modelcontextprotocol/clientCapabilities\":{}}}}'
```

Terminal 1 first prints `notifications/subscriptions/acknowledged`, then `notifications/resources/list_changed` when the note is created. Checked locally with `wrangler dev` in a cloud environment: both arrived. On the deployed URL the two requests can land on different copies of the Worker, so if nothing arrives, run terminal 2 again.

## Why MCP prompts are rarely used today, and how a skill differs

A prompt only works if the client shows it (a slash or "+" menu) and the user remembers to pick it. Support is uneven: some clients show prompts, some don't, and the model itself can't choose one. So few servers ship them.

A **skill served over MCP** (step 10) is a `skill://` resource with instructions the **model** loads when a task needs it, not something the user has to pick. It loads only when relevant (its short description is always visible, the full text is read on demand), so it costs little context, and because it is read with plain `resources/read`, it works in any client that supports resources, without a special menu. For reusable procedures like "summarize the week's notes", a skill is now the better choice; this step keeps one small prompt to learn the primitive.

## Tool, resource or prompt? (review of the whole server)

- `list_notes`: **tool.** The model decides when it needs it, and it takes parameters (category, limit, cursor). Keep.
- `get_note`: **tool**, and also available as the `note://{id}` **resource**. The tool is for the model to fetch a note mid-task; the resource is for the user to attach one on purpose. Both are worth keeping, because clients that don't show resources still need the tool.
- `create_note`, `delete_note`: **tools.** They have side effects, so they must never be resources or prompts. Keep.
- Each note: **resource**, because a rep wants to attach a specific note to the chat.
- `summarize_notes`: **prompt**, a task the user starts. Suggested move: in step 10 turn it into a skill, so the model can use it without the user picking it.

## Run, test and deploy

```
npm install
npx tsc              # type-check (prints nothing when it passes)
npm test             # 11 tests: 5 tools tests + 6 resources and prompt tests
npm run deploy       # wrangler deploy
```

As in steps 01 and 02, `workerd` can't run on my laptop's CPU, so the tests were run in a cloud environment (11 of 11 passed).

## Tested in

- **MCP Inspector** (v2.13.0, Streamable HTTP, deployed URL): `inspector-resource.png` shows the `note://{id}` template ("Account note") and one note listed and read as Markdown; `inspector-prompt.png` shows `summarize_notes` run with `tag = call`.
- **Claude (claude.ai):** the tools work (`create_note` from one plain request), but claude.ai's "+" menu today only shows an on/off switch per connector, with no list of the server's resources or prompts, so a note can't be attached and the prompt can't be picked there yet. That is why the resource and prompt were tested in the Inspector. `claude.png` shows `create_note` in Claude; the note it created (ID `a5e46923…`) is the same one read as `note://a5e46923…` in `inspector-resource.png`, so Claude was talking to the step 03 server.
- **ChatGPT** (custom MCP server plugin): `chatgpt.png` shows `create_note` working. ChatGPT uses the server's tools, but its chat shows no menu to attach the server's resources or pick its prompts, so the same note is reachable there through `list_notes` and `get_note`.

## Reflection

- What I learned: I learned the difference between MCP Tools, Resources, and Prompts, and how each one is used in an MCP server.
- What was hard and how I got past it: Understanding when to use a Tool, Resource, or Prompt was challenging. I practiced with examples to understand their differences.
- What I will learn next on my own: I want to learn more about MCP Resources, Skills, and MCP Apps, and how to use them in real-world projects.
