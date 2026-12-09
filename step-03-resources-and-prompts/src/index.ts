import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// for each request it calls createServer() to get a fresh McpServer.
//
// When a tool creates or deletes a note, the server calls the listener below,
// which publishes notifications/resources/list_changed through the handler's
// notify controls. It reaches every client holding a subscriptions/listen
// stream open on THIS handler (the same running copy of the Worker). Other
// copies don't hear it, which is fine here: clients also re-read the list
// whenever they open the attach menu, and nothing is lost if they miss one.
const mcpHandler = createMcpHandler(
  () => createServer(() => mcpHandler.notify.resourcesChanged()),
  { route: "/mcp" },
);

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
