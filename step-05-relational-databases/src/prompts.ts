import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * One PROMPT: sales_summary.
 *
 * A prompt is chosen by the USER, usually from a slash or "+" menu. It only
 * builds messages; it reads nothing and changes nothing. The messages tell the
 * model which tool calls to make, so the prompt stays small and the figures
 * always come fresh from the database.
 *
 * Prompts are rarely used today: reusable procedures are now shipped as skills
 * over MCP (step 10). So this step keeps to one small prompt.
 */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "sales_summary",
    {
      title: "Summarize my sales",
      description:
        "A short sales summary for the company: revenue by month, top customers and products, and anything worth acting on. Optionally for one month.",
      argsSchema: z.object({
        // Prompt arguments arrive as text a person typed, so trim it and treat
        // an empty box as "the whole period".
        month: z
          .preprocess(
            (v) => (typeof v === "string" ? v.trim() || undefined : v),
            z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM, for example 2026-11.").optional(),
          )
          .describe("Only summarize this month, as YYYY-MM (for example 2026-11). Leave empty for all sales."),
      }),
    },
    ({ month }) => {
      const scope = month ? `${month}` : "all of the company's sales";
      const period = month ? ` Pass from "${month}-01" and to "${lastDayOf(month)}" on every call.` : "";
      return {
        description: `Summarize ${scope}`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                `Please write a short sales summary of ${scope} from the Stockroom sales server.${period}\n\n` +
                "1. Call answer_business_question with monthly_revenue, then top_customers and top_products (limit 5).\n" +
                "2. Call it with lapsed_customers (limit 5) to find customers who stopped ordering.\n" +
                "3. Write: total revenue and the trend, the top 3 customers and products, and one or two things to act on.\n\n" +
                "Amounts are in Pakistani rupees (PKR). Use only figures the tools return; if there is no data, say so.",
            },
          },
        ],
      };
    },
  );
}

/** The last day of a YYYY-MM month, as YYYY-MM-DD. */
function lastDayOf(month: string): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
}
