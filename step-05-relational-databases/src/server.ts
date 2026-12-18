import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CompareQuestion, compareDesigns, DesignResult } from "./compare-designs";
import { withDb } from "./db";
import { listCompanyMembers, type Identity } from "./identity";
import { registerPrompts } from "./prompts";
import { registerSchemaResource } from "./resources";
import { answerQuestion, BusinessQuestion, markdownTable, QUESTIONS, ResultRow } from "./sales";
import { describeSchema, schemaAsMarkdown, TableInfo } from "./schema-info";

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * createMcpHandler calls this factory on every request, so nothing a request
 * does can leak into the next one. Business data lives in Neon Postgres (see
 * db.ts), sign-in data in D1, and nothing in this Worker's memory.
 *
 * Step 5 replaces step 4's KV notes with sales data: three READ-ONLY tools over
 * the normalized sales tables. The model chooses a question by name; it never
 * sends SQL, and no tool takes a company or user ID. Every query is filtered on
 * `identity.orgId`, the company from the verified access token (see identity.ts).
 */
export function createServer(identity: Identity): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.5.0",
  });

  // The caller's company. Never taken from tool arguments.
  const orgId = identity.orgId;

  // A clear, recoverable error: says what went wrong and what to do next.
  function errorResult(text: string) {
    return { isError: true, content: [{ type: "text" as const, text }] };
  }

  // Database trouble: log the message (never the connection string) and tell
  // the model it can retry, instead of throwing an opaque error.
  function databaseError(error: unknown) {
    console.error("Sales database error", { message: error instanceof Error ? error.message : String(error) });
    return errorResult("The sales database could not be reached or answer just now. Wait a moment and try the same call again.");
  }

  const readOnly = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  } as const;

  // ---- describe_schema (read) ----
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the company's sales database: each table (customers, categories, products, orders, order_items and the old flat spreadsheet), " +
        "what it holds, its columns, primary key, unique keys and foreign keys, and how many rows the user's company has in it. " +
        "Use this when the user asks how the data is organized, what a table or key is, or how the tables relate. " +
        "It returns structure only; to get figures, use answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: z.object({ tables: z.array(TableInfo) }),
      annotations: readOnly,
    },
    async () => {
      try {
        const tables = await withDb((db) => describeSchema(db, orgId));
        return { content: [{ type: "text", text: schemaAsMarkdown(tables) }], structuredContent: { tables } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  // ---- answer_business_question (read) ----
  const questionList = BusinessQuestion.options.map((q) => `${q} (${QUESTIONS[q].answers})`).join("; ");
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten fixed sales questions for the user's company, from its orders, customers and products. Amounts are in Pakistani rupees (PKR). " +
        `The questions: ${questionList}. ` +
        "Use this whenever the user asks about sales, revenue, customers, products, cities or prices. Pick the closest question; " +
        "for a period, pass from and/or to as dates. If no question fits, say what you can answer instead of guessing.",
      inputSchema: z.object({
        question: BusinessQuestion.describe("Which question to answer. One of the ten names listed in the tool description."),
        from: z.iso.date().optional().describe("First day to include, as YYYY-MM-DD. Leave it out to start from the first order."),
        to: z.iso.date().optional().describe("Last day to include, as YYYY-MM-DD. Leave it out to include up to the latest order."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .default(10)
          .describe("For the 'top' and list questions: how many rows to return, 1 to 20. Defaults to 10."),
      }),
      outputSchema: z.object({
        question: BusinessQuestion,
        title: z.string(),
        period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
        columns: z.array(z.string()),
        rows: z.array(ResultRow),
      }),
      annotations: readOnly,
    },
    async ({ question, from, to, limit }) => {
      if (from && to && from > to) {
        return errorResult(`The period is backwards: from (${from}) is after to (${to}). Swap them and try again.`);
      }
      let answer;
      try {
        answer = await withDb((db) => answerQuestion(db, orgId, question, { from, to }, limit));
      } catch (error) {
        return databaseError(error);
      }
      const period = from || to ? ` (${from ?? "start"} to ${to ?? "latest"})` : "";
      const empty = answer.rows.length === 0 ? "\nNo sales data matches. The company may have no orders in this period yet." : "";
      return {
        content: [{ type: "text", text: `${answer.title}${period}, amounts in PKR:\n\n${markdownTable(answer.columns, answer.rows)}${empty}` }],
        structuredContent: answer,
      };
    },
  );

  // ---- compare_designs (read) ----
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat and normalized designs",
      description:
        "Ask the same question of the old flat sales spreadsheet (staging.flat_sales) and of the normalized tables, and report the differences " +
        "and the anomalies that cause them (repeated customer details that disagree, several products typed into one cell). " +
        "Questions: customer_count, total_revenue, revenue_by_customer, revenue_by_product. " +
        "Use this when the user asks why the data was normalized, why the old spreadsheet gave different answers, " +
        "or why a customer had two cities or two emails. For ordinary sales figures, use answer_business_question.",
      inputSchema: z.object({
        question: CompareQuestion.describe("Which question to ask of both designs."),
      }),
      outputSchema: z.object({
        question: CompareQuestion,
        title: z.string(),
        flat: DesignResult,
        normalized: DesignResult,
        differences: z.array(z.string()),
        anomalies: z.array(z.string()),
      }),
      annotations: readOnly,
    },
    async ({ question }) => {
      let comparison;
      try {
        comparison = await withDb((db) => compareDesigns(db, orgId, question));
      } catch (error) {
        return databaseError(error);
      }
      const differences = comparison.differences.length
        ? comparison.differences.map((d) => `- ${d}`).join("\n")
        : "- None: both designs give the same answer for this question.";
      const text =
        `${comparison.title}: flat spreadsheet vs normalized tables.\n\nDifferences:\n${differences}\n\n` +
        `Why:\n${comparison.anomalies.map((a) => `- ${a}`).join("\n")}\n\n` +
        `Flat table:\n${markdownTable(comparison.flat.columns, comparison.flat.rows)}\n\n` +
        `Normalized tables:\n${markdownTable(comparison.normalized.columns, comparison.normalized.rows)}`;
      return { content: [{ type: "text", text }], structuredContent: comparison };
    },
  );

  // ---- list_company_members (read, admin only) ----
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company, with each person's name, email and role (admin or member). " +
        "Only company admins may use this. Use it when an admin asks who is in their team or company.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({ name: z.string(), email: z.string(), role: z.enum(["admin", "member"]) }),
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      // The role check runs on the server for every call. The role was looked up
      // in D1 for this request, so a demoted admin loses access at once.
      if (identity.role !== "admin") {
        return errorResult(
          "403 Forbidden: only company admins can list members. You are signed in as a member. Ask an admin of your company if you need this list.",
        );
      }
      let members;
      try {
        members = await listCompanyMembers(identity.orgId);
      } catch {
        return errorResult("The company directory could not be reached. Wait a moment and try again.");
      }
      const lines = members.map((m) => `- ${m.name} <${m.email}> (${m.role})`);
      return {
        content: [{ type: "text", text: `Your company has ${members.length} member(s):\n${lines.join("\n")}` }],
        structuredContent: { members },
      };
    },
  );

  // ---- resources and prompts (step 3, now about sales) ----
  registerSchemaResource(server, orgId);
  registerPrompts(server);

  return server;
}
