import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Every request in the 2026-07-28 spec carries its protocol version and the
// client's capabilities in _meta, and repeats the method in headers.
// localhost is one of the host names the handler accepts by default.
function callGreet(name: string, id: number): Promise<Response> {
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": "greet",
      // The handler only accepts known host names (localhost, workers.dev).
      host: "localhost",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

describe("stateless server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User${i + 1}`);

    // Fire all 20 at once, so they overlap inside the Worker.
    const responses = await Promise.all(names.map((name, i) => callGreet(name, i + 1)));

    for (const [i, response] of responses.entries()) {
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        id: number;
        result: { structuredContent: { greeting: string } };
      };
      expect(body.id).toBe(i + 1);
      // Each reply must contain its OWN name, never another request's.
      expect(body.result.structuredContent.greeting).toBe(
        `Hello, ${names[i]}! Welcome to Stockroom's MCP server.`,
      );
    }
  });

  it("returns 404 outside /mcp", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(404);
  });
});
