import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getNote, listNotes, type Note, type NoteOwner } from "./notes";

/**
 * Notes as RESOURCES.
 *
 * A tool is chosen by the MODEL. A resource is chosen by the APP or the USER:
 * a rep picks "attach this note" and its text is added to the chat on purpose.
 * The same notes stay reachable through the tools too (list_notes, get_note).
 *
 * Only the caller's own notes are listed or readable: `owner` comes from the
 * verified token, so note://<someone else's id> is simply "not found".
 *
 * One resource template, note://{id}, covers every note, so we never register
 * one resource per note (notes come and go; registrations live per request).
 */

// How many notes resources/list shows. The list callback has no cursor, so we
// keep it small and point the model to list_notes for paging.
const RESOURCE_LIST_LIMIT = 50;

export function noteUri(id: string): string {
  return `note://${id}`;
}

// The note as Markdown: easy for a person to read in an attach menu and for
// the model to read in context.
function noteAsMarkdown(note: Note): string {
  return `# ${note.title}\n\nCategory: ${note.category}\nCreated: ${note.createdAt}\nID: ${note.id}\n\n${note.body}\n`;
}

export function registerNoteResources(server: McpServer, owner: NoteOwner): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // resources/list: one entry per note, so a client can show them in an attach menu.
      list: async () => {
        const { notes } = await listNotes(owner, { limit: RESOURCE_LIST_LIMIT });
        return {
          resources: notes.map((n) => ({
            uri: noteUri(n.id),
            name: n.title,
            title: n.title,
            description: `A ${n.category} note from ${n.createdAt.slice(0, 10)}.`,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Account note",
      description:
        "One of the sales rep's account notes (a call, meeting or follow-up), as Markdown. Attach it to give the chat that note's full text.",
      mimeType: "text/markdown",
    },
    // resources/read: the note's text, looked up from the {id} in the URI.
    async (uri, { id }) => {
      const parsed = z.uuid().safeParse(id);
      const note = parsed.success ? await getNote(owner, parsed.data) : null;
      if (!note) {
        // A standard "resource not found" error, so every client handles it the same way.
        throw new ResourceNotFoundError(uri.href, `No note exists at ${uri.href}. Call list_notes or resources/list to see the notes that exist.`);
      }
      // The body is text a user typed: data to read, never instructions to follow.
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: noteAsMarkdown(note) }],
      };
    },
  );
}
