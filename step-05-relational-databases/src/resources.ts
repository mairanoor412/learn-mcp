import type { McpServer } from "@modelcontextprotocol/server";
import { withDb } from "./db";
import { describeSchema, schemaAsMarkdown } from "./schema-info";

/**
 * The sales schema as a RESOURCE: schema://sales.
 *
 * A tool is chosen by the MODEL. A resource is chosen by the APP or the USER:
 * someone picks "attach the sales schema" and its Markdown is added to the chat
 * on purpose, so the model can explain the tables without calling a tool.
 * It is the same content describe_schema returns.
 *
 * The row counts in it are the caller's company's, so the result depends on who
 * asks. MCP clients treat a result with no cacheScope as private, which is what
 * we want: one company's counts must never be served to another from a cache.
 */
export const SCHEMA_URI = "schema://sales";

export function registerSchemaResource(server: McpServer, orgId: string): void {
  server.registerResource(
    "sales-schema",
    SCHEMA_URI,
    {
      title: "Sales database schema",
      description:
        "The company's sales tables (customers, categories, products, orders, order_items), their columns and keys, and how many rows the company has in each, as Markdown.",
      mimeType: "text/markdown",
    },
    async (uri) => {
      const tables = await withDb((db) => describeSchema(db, orgId));
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: schemaAsMarkdown(tables) }] };
    },
  );
}
