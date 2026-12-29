---
name: markdoc-notes
description: Search, read, organize, safely edit, and delete notes and folders in MarkDoc via the MarkDoc MCP server. Use whenever the user asks to find, create, update, append to, edit, move, star, or delete notes or folders in MarkDoc.
---

# MarkDoc Notes

Use the MarkDoc MCP tools (`list_notes`, `search_notes`, `get_note`, `create_note`, `update_note`, `append_to_note`, `replace_in_note`, `move_note`, `set_note_starred`, `delete_note`, `list_folders`, `create_folder`, `rename_or_move_folder`, `delete_folder`) to manage notes safely.

## Search before creating

1. Before calling `create_note`, run `search_notes` (and `list_folders` when filing into a folder) to check whether a note on the same topic already exists.
2. If a matching note exists, confirm with the user whether to update or append to it instead of creating a duplicate.

## Folder taxonomy and naming

- Inspect the existing hierarchy with `list_folders` first and reuse existing folders when they fit.
- Match the user's naming style (for example, course codes, semester folders like `SEM 5`, or topic folders).
- Keep folder names concise and descriptive; avoid characters that clash with paths (`/` or `\`) when naming a single folder.
- Only create new top-level or nested folders when no existing folder fits.

## Safe editing workflow

1. **Read first:** Call `get_note` to inspect the latest note content and title before changing anything.
2. **Prefer targeted edits:** Use `replace_in_note` for localized edits (it fails loudly if the target text is missing or matches more than once) and `append_to_note` for adding new sections at the end.
3. **Avoid blind overwrites:** Only use `update_note` when intentionally replacing the whole document or renaming the note.
4. **Verify after editing:** Call `get_note` again after making non-trivial edits to confirm the resulting Markdown looks right and nothing was lost.

## Confirm before deleting

- `delete_note` and `delete_folder` require `confirm: true`.
- **Never** pass `confirm: true` without explicit user confirmation in the current conversation.
- Before deleting a folder, warn the user that deleting a folder cascades and removes contained notes and subfolders.

## Troubleshooting

- If any call reports authentication or MCP access errors, run `server_status` to check reachability, configured `MARKDOC_API_URL`, `MARKDOC_USER_ID`, and whether **Enable MCP access** is turned on in MarkDoc Settings.
