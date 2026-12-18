import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource, isRedirect } from "../src/cimd-fetch";
import { addMember, callTool, claimsOf, connect, mcpRequest, rpc } from "./helpers";

describe("protecting /mcp", () => {
  it("answers 401 with discovery info when there is no token", async () => {
    const response = await exports.default.fetch(mcpRequest(undefined, "tools/list"));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("answers 401 for a made-up token", async () => {
    const response = await exports.default.fetch(mcpRequest("not-a-real-token", "tools/list"));
    expect(response.status).toBe(401);
  });

  it("publishes the metadata clients read after a 401", async () => {
    const resource = await (await exports.default.fetch("http://localhost/.well-known/oauth-protected-resource/mcp")).json<any>();
    expect(resource.resource).toBe("http://localhost/mcp");
    expect(resource.authorization_servers).toEqual(["http://localhost/api/auth"]);

    const server = await (await exports.default.fetch("http://localhost/.well-known/oauth-authorization-server/api/auth")).json<any>();
    expect(server.client_id_metadata_document_supported).toBe(true); // CIMD, preferred
    expect(server.registration_endpoint).toBe("http://localhost/api/auth/oauth2/register"); // DCR fallback
    expect(server.code_challenge_methods_supported).toEqual(["S256"]); // PKCE
  });
});

describe("identity in tools", () => {
  let alice: string;
  let bob: string;

  beforeAll(async () => {
    alice = (await connect("alice@example.com", { name: "Alice" })).token;
    bob = (await connect("bob@example.com", { name: "Bob" })).token;
  });

  it("gives every new user a personal company, and puts it in the token", async () => {
    const claims = claimsOf(alice);
    expect(typeof claims.org_id).toBe("string");
    expect(claims.org_id).not.toBe(claimsOf(bob).org_id);
    expect(claims.aud).toContain("http://localhost/mcp"); // bound to this server
  });

  it("does not let one user read, list or delete another user's note", async () => {
    const created = await callTool(alice, "create_note", { title: "Alice's secret", body: "Only Alice sees this." });
    const id = created.structuredContent!.id as string;

    const read = await callTool(bob, "get_note", { id });
    expect(read.isError).toBe(true);

    const listed = await callTool(bob, "list_notes", {});
    expect((listed.structuredContent!.notes as { id: string }[]).map((n) => n.id)).not.toContain(id);

    const resource = await rpc(bob, "resources/read", { uri: `note://${id}` });
    expect(resource.error).toBeDefined();

    const deleted = await callTool(bob, "delete_note", { id });
    expect(deleted.isError).toBe(true);

    // Still there for Alice.
    const mine = await callTool(alice, "get_note", { id });
    expect(mine.structuredContent!.body).toBe("Only Alice sees this.");
  });

  it("keeps notes under org:<orgId>:user:<userId>:note:<noteId> in KV", async () => {
    const created = await callTool(alice, "create_note", { title: "Key check", body: "x" });
    const { org_id, sub } = claimsOf(alice);
    const raw = await env.NOTES.get(`org:${org_id}:user:${sub}:note:${created.structuredContent!.id}`);
    expect(raw).not.toBeNull();
  });

  it("lets an admin list company members", async () => {
    const result = await callTool(alice, "list_company_members", {});
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent!.members).toEqual([{ name: "Alice", email: "alice@example.com", role: "admin" }]);
  });
});

describe("roles and companies", () => {
  let carolInDan: string;

  beforeAll(async () => {
    // Dan owns a company; Carol signs up, is added to Dan's company as a member,
    // then connects again and picks Dan's company on the company page.
    await connect("dan@example.com", { name: "Dan" });
    await connect("carol@example.com", { name: "Carol" });
    await addMember("carol@example.com", "dan@example.com", "member");
    carolInDan = (await connect("carol@example.com", { signUp: false, company: "Dan's company" })).token;
  });

  it("puts the company picked at connect time in the token", async () => {
    const result = await callTool(carolInDan, "list_notes", {});
    expect(result.isError).toBeFalsy();
    const danOrg = await env.DB.prepare(`SELECT id FROM organization WHERE name = ?`).bind("Dan's company").first<{ id: string }>();
    expect(claimsOf(carolInDan).org_id).toBe(danOrg!.id);
  });

  it("refuses the admin-only tool to a member with a 403-style error", async () => {
    const result = await callTool(carolInDan, "list_company_members", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("403 Forbidden");
  });

  it("checks the role on every request, so a promotion counts at once", async () => {
    await env.DB.prepare(
      `UPDATE member SET role = 'admin' WHERE userId = (SELECT id FROM "user" WHERE email = 'carol@example.com')
         AND organizationId = (SELECT id FROM organization WHERE name = "Dan's company")`,
    ).run();
    const result = await callTool(carolInDan, "list_company_members", {});
    expect(result.isError).toBeFalsy();
  });

  it("refuses a removed member on their very next call, even with a valid token", async () => {
    await env.DB.prepare(
      `DELETE FROM member WHERE userId = (SELECT id FROM "user" WHERE email = 'carol@example.com')
         AND organizationId = (SELECT id FROM organization WHERE name = "Dan's company")`,
    ).run();
    const response = await exports.default.fetch(mcpRequest(carolInDan, "tools/list"));
    expect(response.status).toBe(403);
  });
});

describe("Client ID Metadata Document fetcher", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("treats 301, 302, 303, 307 and 308 as redirects, but not 304", () => {
    for (const status of [301, 302, 303, 307, 308]) expect(isRedirect(status)).toBe(true);
    expect(isRedirect(304)).toBe(false);
    expect(isRedirect(200)).toBe(false);
  });

  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} redirect`, async () => {
      const fetchSpy = vi.fn(async () => new Response(null, { status, headers: { location: "https://evil.example/x" } }));
      vi.stubGlobal("fetch", fetchSpy);
      await expect(fetchClientMetadataResource("https://client.example/client.json")).rejects.toThrow("Refused");
      // And it asked fetch() not to follow redirects itself.
      expect((fetchSpy.mock.calls[0] as unknown[])[1]).toMatchObject({ redirect: "manual" });
    });
  }

  it("lets 304 Not Modified through, for cache revalidation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 304 })));
    const response = await fetchClientMetadataResource("https://client.example/client.json", {
      headers: { "if-none-match": '"abc"' },
    });
    expect(response.status).toBe(304);
  });

  it("refuses plain HTTP", async () => {
    await expect(fetchClientMetadataResource("http://client.example/client.json")).rejects.toThrow("HTTPS");
  });
});
