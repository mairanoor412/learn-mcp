import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, connect } from "./helpers";

// The step 2 and 3 notes tests, now run as a signed-in user.
let token: string;
const call = (name: string, args: Record<string, unknown>) => callTool(token, name, args);

beforeAll(async () => {
  token = (await connect("notes-user@example.com")).token;
});

describe("notes tools", () => {
  it("creates, lists, reads and deletes a note through KV", async () => {
    const created = await call("create_note", {
      title: "Karachi Foods: price list",
      body: "Called Ali, wants a price list on Friday.",
      category: "call",
    });
    expect(created.isError).toBeFalsy();
    const id = created.structuredContent!.id as string;

    // A separate request (a fresh server) still sees the note: it lives in KV.
    const listed = await call("list_notes", {});
    const notes = listed.structuredContent!.notes as { id: string }[];
    expect(notes.map((n) => n.id)).toContain(id);

    const read = await call("get_note", { id });
    expect(read.structuredContent!.body).toBe("Called Ali, wants a price list on Friday.");

    const deleted = await call("delete_note", { id });
    expect(deleted.structuredContent).toEqual({ id, deleted: true });

    const gone = await call("get_note", { id });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]!.text).toContain("list_notes");
  });

  it("filters list_notes by category", async () => {
    await call("create_note", { title: "Meet", body: "Demo meeting", category: "meeting" });
    const listed = await call("list_notes", { category: "meeting" });
    const notes = listed.structuredContent!.notes as { category: string }[];
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((n) => n.category === "meeting")).toBe(true);
  });

  it("returns a recoverable error for a missing note", async () => {
    const result = await call("delete_note", { id: crypto.randomUUID() });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("nothing was deleted");
  });

  it("rejects bad input before touching KV", async () => {
    const badId = await call("get_note", { id: "abc" });
    expect(badId.isError).toBe(true);
    expect(badId.content[0]!.text).toContain("call list_notes");

    const badCategory = await call("create_note", { title: "x", body: "y", category: "urgent" });
    expect(badCategory.isError).toBe(true);

    const emptyTitle = await call("create_note", { title: "   ", body: "y" });
    expect(emptyTitle.isError).toBe(true);
  });

  it("returns 404 outside /mcp and the auth routes", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(404);
  });
});
