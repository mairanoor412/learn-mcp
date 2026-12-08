import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

/**
 * ⚠️ DELIBERATELY BAD: a badly designed version of create_note, for comparison
 * only (see TOOL-DESIGN.md). It is NOT registered in server.ts and is never
 * deployed. Every problem here is on purpose:
 *
 * - vague name "add": add what? It matches almost any request.
 * - no title, no description: the model must guess when to call it.
 * - loose schema: one free-text string, no limits, no category enum.
 * - no annotations: the host must assume the worst.
 * - returns a bare "ok" with no ID, so the model can't refer to the note later.
 * - throws on bad input, so the model gets an opaque error it can't act on.
 */
export function registerBadTool(server: McpServer): void {
  server.registerTool(
    "add",
    {
      inputSchema: z.object({ data: z.string() }),
    },
    async ({ data }) => {
      if (data.length === 0) throw new Error("bad input");
      await env.NOTES.put("note:" + crypto.randomUUID(), data);
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
