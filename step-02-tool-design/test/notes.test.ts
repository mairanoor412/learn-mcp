import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Every request in the 2026-07-28 spec carries its protocol version and the
// client's capabilities in _meta, and repeats the method in headers.
type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

let nextId = 1;

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
      // The handler only accepts known host names (localhost, workers.dev).
      host: "localhost",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { result?: ToolResult; error?: unknown };
  if (!body.result) throw new Error(`No result: ${JSON.stringify(body)}`);
  return body.result;
}

describe("notes tools", () => {
  it("creates, lists, reads and deletes a note through KV", async () => {
    const created = await callTool("create_note", {
      title: "Karachi Foods: price list",
      body: "Called Ali, wants a price list on Friday.",
      category: "call",
    });
    expect(created.isError).toBeFalsy();
    const id = created.structuredContent!.id as string;

    // A separate request (a fresh server) still sees the note: it lives in KV.
    const listed = await callTool("list_notes", {});
    const notes = listed.structuredContent!.notes as { id: string }[];
    expect(notes.map((n) => n.id)).toContain(id);

    const read = await callTool("get_note", { id });
    expect(read.structuredContent!.body).toBe("Called Ali, wants a price list on Friday.");

    const deleted = await callTool("delete_note", { id });
    expect(deleted.structuredContent).toEqual({ id, deleted: true });

    const gone = await callTool("get_note", { id });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]!.text).toContain("list_notes");
  });

  it("filters list_notes by category", async () => {
    await callTool("create_note", { title: "Meet", body: "Demo meeting", category: "meeting" });
    const listed = await callTool("list_notes", { category: "meeting" });
    const notes = listed.structuredContent!.notes as { category: string }[];
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((n) => n.category === "meeting")).toBe(true);
  });

  it("returns a recoverable error for a missing note", async () => {
    const result = await callTool("delete_note", { id: crypto.randomUUID() });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("nothing was deleted");
  });

  it("rejects bad input before touching KV", async () => {
    const badId = await callTool("get_note", { id: "abc" });
    expect(badId.isError).toBe(true);
    expect(badId.content[0]!.text).toContain("call list_notes");

    const badCategory = await callTool("create_note", { title: "x", body: "y", category: "urgent" });
    expect(badCategory.isError).toBe(true);

    const emptyTitle = await callTool("create_note", { title: "   ", body: "y" });
    expect(emptyTitle.isError).toBe(true);
  });

  it("returns 404 outside /mcp", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(404);
  });
});
