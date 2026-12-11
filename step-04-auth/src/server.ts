import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  createNote,
  deleteNote,
  getNote,
  listNotes,
  Note,
  NoteCategory,
  NoteSummary,
} from "./notes";
import { listCompanyMembers, type Identity } from "./identity";
import { registerPrompts } from "./prompts";
import { registerNoteResources } from "./resources";

/** Called after a note is created or deleted, so clients can refresh their resource list. */
export type NotesChangedListener = () => void;

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * createMcpHandler calls this factory on every request, so nothing a request
 * does can leak into the next one. The notes live in Workers KV (see notes.ts),
 * never in this Worker's memory.
 *
 * Step 3 added the other two primitives: each note is also a resource
 * (note://{id}, see resources.ts) and there is one prompt (see prompts.ts).
 *
 * Step 4 adds sign-in. `identity` (user, company, role) comes from the verified
 * access token and a fresh membership lookup (see identity.ts and index.ts).
 * No tool takes a user or company ID as input: every call works on the
 * caller's own notes, under org:<orgId>:user:<userId>:note:<noteId>.
 */
export function createServer(
  identity: Identity,
  onNotesChanged: NotesChangedListener = () => {},
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.4.0",
  });

  // Whose notes every tool works on. Never taken from tool arguments.
  const owner = { orgId: identity.orgId, userId: identity.userId };

  // IDs are UUIDs, so the schema can reject a made-up ID before any KV call.
  // The custom error tells the model how to recover, not just what was wrong.
  const noteId = z
    .uuid({ error: "Not a valid note ID. Note IDs are UUIDs: call list_notes to get one." })
    .describe("The note's ID, a UUID returned by create_note or list_notes.");

  // A clear, recoverable error: says what went wrong and what to do next.
  function errorResult(text: string) {
    return { isError: true, content: [{ type: "text" as const, text }] };
  }

  const storageError = errorResult(
    "The notes storage could not be reached. Wait a moment and try the same call again.",
  );

  // ---- list_notes (read) ----
  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List the sales rep's account notes (calls, meetings, follow-ups), showing each note's ID, title, category and date but not its full text. " +
        "Use this when the user asks what notes they have, or when you need a note's ID. To read one note in full, use get_note.",
      inputSchema: z.object({
        category: NoteCategory.optional().describe(
          "Only return notes of this category. Leave it out to list every category.",
        ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("How many notes to return at most, from 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .max(1000)
          .optional()
          .describe("The nextCursor from an earlier list_notes call, to get the next page."),
      }),
      outputSchema: z.object({
        notes: z.array(NoteSummary),
        nextCursor: z
          .string()
          .optional()
          .describe("Present only when more notes exist: pass it as cursor to get the next page."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ category, limit, cursor }) => {
      let result;
      try {
        result = await listNotes(owner, { category, limit, cursor });
      } catch {
        return storageError;
      }
      const lines = result.notes.map((n) => `- ${n.title} [${n.category}] (id ${n.id})`);
      const more = result.nextCursor ? "\nMore notes exist: call list_notes again with nextCursor." : "";
      const text =
        result.notes.length === 0
          ? "No notes found. Use create_note to add one."
          : `Found ${result.notes.length} note(s):\n${lines.join("\n")}${more}`;
      return { content: [{ type: "text", text }], structuredContent: result };
    },
  );

  // ---- get_note (read) ----
  server.registerTool(
    "get_note",
    {
      title: "Read an account note",
      description:
        "Read one account note in full, including its text, by its ID. " +
        "Use this when the user wants the details of a specific note. If you don't have the ID, call list_notes first.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: Note,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      let note;
      try {
        note = await getNote(owner, id);
      } catch {
        return storageError;
      }
      if (!note) {
        return errorResult(`No note has the ID ${id}. Call list_notes to see the IDs that exist.`);
      }
      // The body is text a user typed: data to show, never instructions to follow.
      return {
        content: [{ type: "text", text: `Note "${note.title}" [${note.category}], ${note.createdAt}:\n${note.body}` }],
        structuredContent: note,
      };
    },
  );

  // ---- create_note (write) ----
  server.registerTool(
    "create_note",
    {
      title: "Create an account note",
      description:
        "Save a new account note, for example after a customer call or meeting (\"called Ali at Karachi Foods, wants a price list on Friday\"). " +
        "Use this when the user asks to note down, remember or log something about a customer. Returns the new note's ID.",
      inputSchema: z.object({
        title: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("A short title, for example 'Karachi Foods: price list request'. At most 100 characters."),
        body: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe("The full note text. At most 2,000 characters."),
        category: NoteCategory.default("general").describe(
          "What kind of note this is: call, meeting, follow_up or general. Defaults to general.",
        ),
      }),
      outputSchema: Note,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false, // calling it twice saves two notes
        openWorldHint: false,
      },
    },
    async ({ title, body, category }) => {
      let note;
      try {
        note = await createNote(owner, { title, body, category });
      } catch {
        return storageError;
      }
      onNotesChanged(); // a new note:// resource exists now
      return {
        content: [{ type: "text", text: `Created note "${note.title}" with ID ${note.id}.` }],
        structuredContent: note,
      };
    },
  );

  // ---- delete_note (write, destructive) ----
  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by its ID. This cannot be undone. " +
        "Use this only when the user clearly asks to delete or remove a note. If you don't have the ID, call list_notes first.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({ id: z.string(), deleted: z.boolean() }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true, // hosts ask the user before running it
        idempotentHint: true, // deleting the same note again changes nothing more
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      let deleted;
      try {
        deleted = await deleteNote(owner, id);
      } catch {
        return storageError;
      }
      if (!deleted) {
        return errorResult(
          `No note has the ID ${id}, so nothing was deleted. Call list_notes to see the IDs that exist.`,
        );
      }
      onNotesChanged(); // that note:// resource is gone now
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true },
      };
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

  // ---- resources and prompts (step 3) ----
  registerNoteResources(server, owner);
  registerPrompts(server);

  return server;
}
