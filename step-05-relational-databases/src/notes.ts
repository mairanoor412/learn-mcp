import { env } from "cloudflare:workers";
import { z } from "zod";

/**
 * Notes storage in Workers KV.
 *
 * Why KV and not a variable in memory: Cloudflare runs many copies of this
 * Worker in many places, and may stop a copy at any time. A note kept in one
 * copy's memory is invisible to the next request (which may hit another copy)
 * and is lost when that copy stops. KV is shared by every copy.
 *
 * `env` is imported from cloudflare:workers, so it is read at request time
 * and nothing is stored at module level.
 */

// One schema per shape. Each gives the TypeScript type, the runtime check
// and the JSON Schema the model sees.
export const NoteCategory = z.enum(["call", "meeting", "follow_up", "general"]);

export const NoteSummary = z.object({
  id: z.string(),
  title: z.string(),
  category: NoteCategory,
  createdAt: z.string(),
});

export const Note = NoteSummary.extend({
  body: z.string(),
});

export type NoteSummary = z.infer<typeof NoteSummary>;
export type Note = z.infer<typeof Note>;

/** Whose notes: the company and user from the verified token (see identity.ts). */
export type NoteOwner = { orgId: string; userId: string };

/**
 * Every note lives under its owner's prefix:
 *   org:<orgId>:user:<userId>:note:<noteId>
 * Listing only that prefix is what keeps one user's notes away from everyone
 * else, including other users in the same company.
 */
function ownerPrefix(owner: NoteOwner): string {
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}

// Small fields kept as KV metadata, so list_notes needs one KV call, not one per note.
type NoteMetadata = Omit<NoteSummary, "id">;

export async function createNote(owner: NoteOwner, input: {
  title: string;
  body: string;
  category: z.infer<typeof NoteCategory>;
}): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    title: input.title,
    body: input.body,
    category: input.category,
    createdAt: new Date().toISOString(),
  };
  const metadata: NoteMetadata = {
    title: note.title,
    category: note.category,
    createdAt: note.createdAt,
  };
  await env.NOTES.put(ownerPrefix(owner) + note.id, JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(owner: NoteOwner, id: string): Promise<Note | null> {
  const raw = await env.NOTES.get(ownerPrefix(owner) + id);
  return raw === null ? null : Note.parse(JSON.parse(raw));
}

export async function listNotes(owner: NoteOwner, options: {
  limit: number;
  cursor?: string;
  category?: z.infer<typeof NoteCategory>;
}): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const prefix = ownerPrefix(owner);
  const page = await env.NOTES.list<NoteMetadata>({
    prefix,
    limit: options.limit,
    cursor: options.cursor,
  });
  const notes = page.keys
    .filter((key) => key.metadata !== undefined)
    .map((key) => ({ id: key.name.slice(prefix.length), ...key.metadata! }))
    .filter((note) => options.category === undefined || note.category === options.category);
  return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}

/** Returns false when there was no such note. */
export async function deleteNote(owner: NoteOwner, id: string): Promise<boolean> {
  const key = ownerPrefix(owner) + id;
  if ((await env.NOTES.get(key)) === null) return false;
  await env.NOTES.delete(key);
  return true;
}
