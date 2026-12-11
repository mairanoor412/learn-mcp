import { beforeAll, describe, expect, it } from "vitest";
import { connect, rpc as rpcAs } from "./helpers";

// Every request now carries the access token of a signed-in user.
let token: string;
const rpc = (method: string, params: Record<string, unknown> = {}) => rpcAs(token, method, params);

beforeAll(async () => {
  token = (await connect("resources-user@example.com")).token;
});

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
