import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// A small JSON-RPC helper for the 2026-07-28 spec: the protocol version and
// client capabilities ride in _meta, and the method (and the name or URI) are
// repeated in the Mcp-Method and Mcp-Name headers.
let nextId = 1000;

function mcpRequest(method: string, params: Record<string, unknown>): Request {
  const name = (params.name ?? params.uri) as string | undefined;
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name !== undefined && { "mcp-name": name }),
      host: "localhost",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

async function rpc(method: string, params: Record<string, unknown> = {}) {
  const response = await exports.default.fetch(mcpRequest(method, params));
  expect(response.status).toBe(200);
  return (await response.json()) as { result?: any; error?: { code: number; message: string } };
}

async function createNote(title: string, category = "general"): Promise<string> {
  const body = await rpc("tools/call", {
    name: "create_note",
    arguments: { title, body: `Body of ${title}`, category },
  });
  return body.result.structuredContent.id as string;
}

describe("notes as resources", () => {
  it("lists the note:// template", async () => {
    const body = await rpc("resources/templates/list");
    const templates = body.result.resourceTemplates as { uriTemplate: string }[];
    expect(templates.map((t) => t.uriTemplate)).toContain("note://{id}");
  });

  it("lists each note as a resource and reads its text", async () => {
    const id = await createNote("Lahore Traders: reorder");

    const listed = await rpc("resources/list");
    const resources = listed.result.resources as { uri: string; name: string; mimeType: string }[];
    const entry = resources.find((r) => r.uri === `note://${id}`);
    expect(entry).toMatchObject({ name: "Lahore Traders: reorder", mimeType: "text/markdown" });

    const read = await rpc("resources/read", { uri: `note://${id}` });
    const contents = read.result.contents as { uri: string; text: string }[];
    expect(contents[0]!.uri).toBe(`note://${id}`);
    expect(contents[0]!.text).toContain("# Lahore Traders: reorder");
    expect(contents[0]!.text).toContain("Body of Lahore Traders: reorder");
  });

  it("returns a resource-not-found error for a missing or made-up note", async () => {
    for (const uri of [`note://${crypto.randomUUID()}`, "note://not-a-uuid"]) {
      const read = await rpc("resources/read", { uri });
      expect(read.error).toBeDefined();
      expect(read.error!.message).toContain("list_notes");
    }
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const body = await rpc("prompts/list");
    const prompt = (body.result.prompts as { name: string; arguments?: { name: string; required?: boolean }[] }[]).find(
      (p) => p.name === "summarize_notes",
    );
    expect(prompt).toBeDefined();
    const tag = prompt!.arguments!.find((a) => a.name === "tag");
    expect(tag?.required).toBeFalsy();
  });

  it("builds messages that point the model at the tools", async () => {
    const all = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    const allText = all.result.messages[0].content.text as string;
    expect(allText).toContain("all my notes");
    expect(allText).toContain("list_notes");

    // Typed by a person: extra spaces and capitals are fine.
    const calls = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: " Call " } });
    expect(calls.result.messages[0].content.text).toContain('category "call"');
  });

  it("rejects an unknown tag", async () => {
    const bad = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "urgent" } });
    expect(bad.error).toBeDefined();
  });
});
