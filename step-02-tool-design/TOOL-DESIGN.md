# Bad tool vs good tool: `add` vs `create_note`

`src/bad-tool.ts` holds a deliberately bad version of `create_note`. It is never registered or deployed. The good version is in `src/server.ts`.

| | Bad: `add` | Good: `create_note` |
| --- | --- | --- |
| Name | `add`: add what? A user saying "add Ali to my contacts" or "add 5 and 7" matches it too | `create_note`: says the action and the thing, in the user's words |
| Description | None. The model sees only a name and one field | Says what it does, when to use it ("note down, remember or log something about a customer"), gives an example and says it returns the new ID |
| Input schema | `{ data: string }`: any length, even empty, no structure | `title` 1–100 characters, `body` 1–2,000, `category` limited to `call`, `meeting`, `follow_up`, `general`, each with `.describe()` |
| Output | `"ok"`: no ID, so the model can't read or delete the note later | Text summary plus `structuredContent` (the whole note, with its ID), checked by an `outputSchema` |
| Annotations | None, so hosts must assume it may delete or overwrite data | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false` |
| Errors | Throws `"bad input"`: an opaque failure the model can't fix | Schema errors name the field and the rule; storage errors say to retry |
| Storage | Only the text, with no title or category, so `list_notes` can't show it | Full note as JSON plus metadata for a one-call `list_notes` |

## Why the good version gets called correctly more often

1. **The model chooses only from names and descriptions.** It never reads the code. `add` with no description gives it nothing to match against, so it either skips the tool or calls it for the wrong job.
2. **Names are search keys.** Clients such as claude.ai load tools on demand by searching for the user's words. "note", "log" and "customer" find `create_note`; nothing finds `add` reliably.
3. **Tight schemas stop bad calls early.** With limits and an enum, a wrong call fails at once with a message saying which field to fix, and the model retries correctly. With `{ data: string }`, anything goes through and bad data is saved.
4. **Useful results make the next call possible.** Returning the ID lets the model go on to `get_note` or `delete_note`. `"ok"` is a dead end.
5. **Annotations let the host be safe without being annoying.** Hosts can skip prompts for read-only tools and ask before destructive ones. With none, every call looks risky.
