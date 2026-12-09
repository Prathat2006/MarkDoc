# MarkDoc Product Plan

This document is the phased plan for the next major MarkDoc improvements. The four levels are ordered by dependency and user value. Each level should be implemented and reviewed as a complete slice before starting the next; later items may be added without changing this order.

## Product direction

Grow MarkDoc from a focused Markdown-to-Word workspace into an organized writing app while preserving its fast editor, live preview, equation tools, and reliable DOCX export. The supplied screenshot is the visual reference for the future workspace: a compact, persistent notes rail on the left and a spacious document workspace on the right. The screenshot is illustrative; the existing MarkDoc palette, responsive behavior, and working editor/export flows remain the foundation.

### Visual direction from the reference

- Use a fixed-width, collapsible left notes sidebar with a clear divider from the document workspace. Include a notes count, prominent **New note** action, search field, All Notes, Recent, Starred, folders, and a scrollable note list. Put local save status and the collapse control at the bottom when space permits.
- Keep the editor workspace spacious. The document title and reference-style controls sit above the editor; Markdown and Preview remain side-by-side in a bordered, rounded panel with independent scrolling and existing maximize/live-preview behavior.
- Place sidebar controls where shown in the reference, but adapt the layout for narrower windows: the sidebar can collapse or become an overlay, and the editor panes can stack when side-by-side editing no longer fits.
- Reuse MarkDoc's current light/dark palette, typography, and orange export accent. Use the screenshot for layout and hierarchy rather than copying its branding or exact colors.
- Preserve accessibility: keyboard focus indicators, labeled icon-only buttons, readable contrast, and reduced-motion support.

## Level 1 — Editor speed and feedback ✅ Done

### 1.1 Save feedback and save reliability

- Provide one small, unobtrusive status toast near the top of the workspace for manual saves from **Save note** or `Ctrl+S` (`Cmd+S` on macOS). Reuse the supplied animated loader, restyled with current theme colors and scaled to fit the toast. Keep the toast surface crisp, with no decorative glow around its container.
- Show **Saving…** while the request is pending, then **Saved** on success. For a very quick save, keep the feedback visible for about one second so it is noticed; for a slower save, keep it visible until completion and then briefly show success. Show a useful failure state if the request fails.
- Coalesce repeated save requests while one is in flight. Do not start overlapping requests for repeated `Ctrl+S` presses; if content changes during a save, preserve the newer unsaved state and queue at most one follow-up save. Do not let a stale response mark newer edits as saved.
- When the user changes notes or starts a new note with unsaved edits, show a confirmation with **Save**, **Discard**, and **Cancel** actions. Save must complete before navigation; Discard abandons those edits; Cancel keeps the current note open. Do not show the prompt when there are no unsaved edits.
- When the user closes the app/window with unsaved edits, warn before closing so work is not lost. Use the native close confirmation supported by the desktop shell and the browser's standard before-unload prompt for web runs; custom in-page dialogs cannot reliably intercept a window that is already closing. A pending save does not count as complete until it succeeds.
- Give export its own state in the same toast system: **Preparing export…** while Pandoc/LaTeX work runs, then **Download ready** or an error. Keep the indicator for the full export duration; do not hide it after one second when export is still working. Prevent duplicate simultaneous exports and allow a later export after completion.
- Respect `prefers-reduced-motion`; status text must communicate state without relying on animation.

### 1.2 Editor and document shortcuts

Implement app-level shortcuts in one documented key handler and prevent browser defaults only when MarkDoc handles the event. Ignore editor-formatting shortcuts while focus is in unrelated form controls; preserve expected text-input behavior.

| Shortcut | Action |
| --- | --- |
| `Ctrl+B` / `Cmd+B` | Wrap selected editor text in Markdown bold (`**…**`). With no selection, insert paired markers and leave the caret between them. |
| `Ctrl+I` / `Cmd+I` | Wrap selected editor text in Markdown italic (`*…*`). With no selection, insert paired markers and leave the caret between them. |
| `Ctrl+S` / `Cmd+S` | Save the current note and show save feedback. |
| `Ctrl+N` / `Cmd+N` | Start a new note, first preserving or saving current edits according to the save state so unsaved work is not discarded. |
| `Ctrl+E` / `Cmd+E` | Export the current document to Word. |
| `Ctrl+F` / `Cmd+F` | Open/focus MarkDoc's editor find control. |
| `Ctrl+H` / `Cmd+H` | Open find-and-replace controls. |
| `Ctrl+/` / `Cmd+/` | Run the hidden LaTeX cleanup command described below. Do not mention this shortcut in visible UI, help, tooltips, or onboarding. |

Keep the existing `Cmd/Ctrl+Enter` export and `Esc` maximize behavior unless a conflict is discovered; document the final shortcut map in the visible editor help, excluding the hidden cleanup shortcut.

### 1.3 Formatting, find, and replace controls

- Keep **Bold** and **Italic** keyboard-only through `Ctrl/Cmd+B` and `Ctrl/Cmd+I`; do not add formatting or search icons to the editor header.
- `Ctrl/Cmd+F` opens a compact floating Find popup. `Ctrl/Cmd+H` opens the same popup in Find and Replace mode. Include match count, previous/next controls, close, and **Match case** / **Match whole word** options. Replace mode adds a replacement field and **Replace** / **All** actions.
- Find searches the Markdown source and highlights the active match without changing document text. Find-and-replace supports replacing the current match and all matches, and reports how many replacements were made.
- Preserve selection and caret position when opening/closing controls. Handle regex-like punctuation as literal text unless a future explicit regex mode is added. Empty search text must not replace content.
- Ensure find/replace works with large documents and does not break current Tab indentation or editor/preview synchronization.

### 1.4 Hidden LaTeX cleanup shortcut

- `Ctrl+/` scans the current Markdown document and changes only recognized inline/display LaTeX regions delimited by `\\(…\\)` and `\\[…\\]`. It must not touch `$$…$$`, `$…$`, fenced code, inline code, prose, or unmatched delimiters.
- Within those math regions, normalize doubled delimiter openers/closers (`\\\\[` / `\\\\]` to `\\[` / `\\]`, and `\\\\(` / `\\\\)` to `\\(` / `\\)`). Remove Markdown backslash escapes from literal math characters: drop a lone `\` before `_` or `*` (e.g. `x^\*` → `x^*`, `x\_i` → `x_i`), reduce doubled-or-longer runs before `_` or `*` to one slash, and turn a doubled slash before `|` into the single-slash LaTeX norm delimiter `\|`. Otherwise reduce runs of three or four slashes to two, and five or more to four. For example, four slashes before `|` become two; apply these rules only inside a recognized math span and match characters in place so escapes inside a token are handled the same as standalone ones.
- Treat escaped delimiters and backslash runs carefully: parse regions first, then transform their contents with explicit, tested rules. Avoid broad replacement that could corrupt valid LaTeX commands or row breaks. If no safe interpretation exists for a run, leave it unchanged.
- Preserve selection/caret as closely as possible, mark the note unsaved, and let normal preview/export processing consume the cleaned Markdown. This shortcut is intentionally undiscoverable in the product UI.

### Level 1 completion criteria

- Save feedback appears once under rapid repeated saves, reflects the latest saved content, and shows failures. Export feedback remains active for slow exports and allows no duplicate in-flight export.
- Formatting shortcuts correctly handle selected text, empty selections, Unicode, and cursor restoration. Find/replace popup controls work by keyboard and mouse.
- Switching notes and closing with unsaved edits always provide a clear save/discard/cancel path; completed saves do not trigger a stale warning.leaves dollars, code, prose, unmatched delimiters, and ambiguous escape runs untouched.
- Existing preview, equation studio, notes, and DOCX export behavior remains intact.

## Level 2 — Notes library and sidebar ✅ Complete

### 2.1 Sidebar and note navigation

- Reshape the current notes list into the screenshot-inspired sidebar: count, New note, search, All Notes, Recent, Starred, folders, note list, and a collapse/expand control. Keep note navigation fast and make the active note obvious.
- Search filters note titles (and optionally content if performance is acceptable) without changing the selected note. Recent is sorted by last update/open time; All Notes is sorted by last update.
- Star/unstar notes. Starred is a saved filter, not a duplicate note collection. Keep note counts and empty states accurate.
- Sidebar collapse state should persist locally. On small windows, stack the sidebar above the editor and keep the collapse/show control available from the top bar.

### 2.2 Folders

- Add user-created folders with create, rename, delete, and expand/collapse actions. Support nested folders and display them as an indented tree in the sidebar.
- Support moving/reparenting an existing note or folder, including moving items back to the root. Prevent a folder from being moved into itself or any of its descendants.
- Provide note folder assignment from both the sidebar and a note action/menu.
- Deleting a folder must use a confirmation dialog explaining that the folder, its nested folders, and all notes inside them will be permanently deleted.
- Decide and document whether each note belongs to one folder or can have multiple folder memberships. Prefer one folder per note for a simple first release.

### 2.3 Local data and persistence

- Add migrations for folder parentage, folder membership, and starred state to the local SQLite persistence implementations: Python (`main.py`) and Tauri (`src-tauri/src/main.rs`). Keep their API behavior aligned where both runtimes are used.
- Update list/create/update/delete operations and add recursive folder operations in both backends. Keep data scoped to the local account where accounts apply.
- Keep the existing browser draft as a local recovery aid, but make persisted note state authoritative. Clearly distinguish recovered draft content from a successfully saved note.
- Store notes, folders, settings, and uploaded templates locally. MarkDoc is offline-only: do not add cross-device syncing or other network-dependent collaboration features.

### Level 2 completion criteria

- Users can create, rename, nest, reparent, move notes by drag-and-drop or the note menu, star, search, and open notes and folders; sidebar collapse persists and layout remains usable at narrow widths.
- Existing notes survive schema migration. Confirmed folder deletion removes its nested folder tree and all contained notes in both local persistence implementations; folder moves prevent cycles.

## Level 3 — Preferences, naming, and session stability ✅ Complete

### 3.1 Settings and persisted preferences

Add a settings surface reachable from the main workspace. Persist user preferences in local app storage, with sensible defaults for existing users.

- **Quick reference styles:** show at most six style chips on the home page. Default selection includes Default and Quad plus up to four other available/user-added styles. Allow users to choose and order which styles appear; all installed styles remain selectable through a complete style picker during export.
- **Equation Studio:** allow users to disable it. When disabled, hide its header/floating controls and do not open it from shortcuts or stale UI state. Re-enabling restores access without changing document content.
- **Line numbers:** allow users to show/hide editor line numbers. Line numbers must stay aligned with wrapped and scrolled editor content and must not be included in copied or exported Markdown.
- **New-note naming:** configurable template with a base name (default `Notes`), numbering enabled/disabled, and a joiner (`-` by default; support `_` and other short literal joiners). With numbering enabled, generate the next available name (`Notes-1`, `Notes-2`); disabled uses the base name every time. Also allow a fixed untitled-style name. Prevent collisions by choosing the next available number when numbering is enabled.
- **Autosave:** provide an explicit enable/disable setting and a configurable interval (for example, every 10 seconds). Default to disabled. Autosave may begin for a note only after the user has manually saved that note at least once, giving it a persisted note identity. When enabled, save only if the note has changed since its last successful save; when disabled, perform no automatic saves. If a save is already running, coalesce interval ticks and preserve newer edits for one follow-up save. Show the same save status feedback as manual saving.
- **Workspace layout:** default to an automatic layout that uses one pane on smaller viewports and two panes on desktop. Let users explicitly choose one or two panes. In one-pane mode, switch the main area between editing and preview; cap its width at 8.27 inches. `Ctrl/Cmd+Q` opens the preview in a focused one-pane view from either layout.
- **Heading outline:** build a nested, bookmark-style outline from Markdown headings. Open it as a third workspace panel, and let each outline item navigate to its heading in the editor and preview.
- Store preferences in the app's local settings database for the current installation/account. Validate values and use migrations/defaults so older databases open safely.

### 3.2 Session/logout reliability

- Reproduce and diagnose the reported unexpected logout across both the FastAPI web app and Tauri local app. Inspect session expiry, cookie lifetime/scope, startup/database behavior, auth bootstrap failures, and frontend handling of temporary network errors.
- Use a rolling 14-day session lifetime with a documented 90-day maximum, consistently in web and desktop storage. Keep explicit **Log out** revocation immediate. Do not treat a transient `/api/auth/me` network failure as proof that the user chose to log out; preserve the cached UI, show recoverable connection state, and retry.
- Keep secure cookie settings for HTTPS deployments, HttpOnly/SameSite protections, session hashes at rest, and cleanup of expired sessions. Avoid silently extending sessions beyond the documented policy.
- Preserve Tauri's separate local database and single-account model; do not mix web/container account sessions with desktop storage.

### Level 3 completion criteria

- Preferences persist through reload/restart locally, default correctly for existing users, and are validated against available style files.
- With autosave disabled, no background save occurs. When enabled, an unsaved new note remains untouched until its first manual save; an established note with edits is saved at the selected interval, and repeated ticks never create overlapping writes or lose newer edits.
- Reference chips never exceed six; all styles remain reachable for export. Equation Studio and line-number options behave consistently.
- Automatic and explicit workspace layouts behave at desktop and narrow viewport sizes; the focused preview shortcut works from both layouts. The nested outline follows heading hierarchy and places the selected heading at the top of the editor.
- Session expiry and network interruption are distinguishable, explicit logout still works, and regression coverage exercises both web and Tauri session flows.

## Level 3.5 — Paste images into notes ✅ Implemented (3.5.1–3.5.3; 3.5.4 deferred)

Add direct clipboard-image pasting to the existing Markdown editor. Pasted pictures become durable assets owned by the current note and render in the preview and DOCX export. Image alignment and template integration are deferred to Level 4. Keep the editor as Markdown source; do not replace it with a rich-text editor.

### 3.5.1 Clipboard paste and HTML insertion

- Handle clipboard image items in the editor's paste event. Accept common raster formats supplied by the browser/OS clipboard (PNG, JPEG, and WebP). Preserve normal text paste, and do not intercept a paste that contains no supported image.
- When an image is pasted, capture the current selection/caret, store the image through the local asset API, then insert an HTML `<img>` reference at that exact position. Restore the caret after the inserted reference. If storage fails, show an actionable error and do not leave a broken image reference in the note.
- By default, direct paste inserts an HTML image with percentage sizing, for example `<img src="markdoc-asset://<asset-id>" alt="Pasted image" style="width: 100%; max-width: 100%; height: auto;">`. The width fits the preview content area and automatic height preserves the source aspect ratio. Users may edit the alt text or sizing. Avoid embedding base64 image data in Markdown; source stays small and an image is stored once even if referenced more than once.
- Support both Markdown image syntax and raw HTML `<img>` syntax when they refer to a MarkDoc asset. For example, `![Alt text](markdoc-asset://<asset-id>)` and `<img src="markdoc-asset://<asset-id>" alt="Alt text">` must resolve to the same stored image. Pasting uses HTML with percentage sizing as the normal form; existing Markdown and manually written HTML image references remain supported.
- Preserve all unrelated editor behavior: text paste, selection replacement, undo/redo as far as the browser textarea allows, autosave/manual save, find/replace, preview synchronization, and keyboard shortcuts.
- Support pasting more than one clipboard image when the clipboard exposes multiple image items; insert their references in clipboard order. Apply a documented image-size/count limit and report when a paste exceeds it.

### 3.5.2 Durable local asset storage

- Store original image bytes as SQLite BLOBs in a dedicated assets table in the same local database as notes. Include an opaque asset ID, owning user where applicable, note ID once attached, MIME type, byte size, optional original filename, and creation time. Keep the image bytes out of the Markdown text and out of `localStorage` drafts.
- For a newly created note that has not yet been saved, persist pasted images against a stable local draft ID. On first note save, atomically create/update the note, validate every referenced asset belongs to that user and draft/note, and attach those assets to the new note. For existing notes, validate asset ownership on every save. A failed save must not lose the image bytes or commit Markdown with missing assets.
- Make image metadata and bytes durable through application restart and upgrades. There is no separate database backup/restore workflow in the app today; any future backup/restore feature must include this table. Delete assets that are no longer referenced when a note is saved, and cascade-delete all of a note's assets when the note is deleted; clean abandoned draft assets using a bounded age-based cleanup.
- Apply upload limits and validate MIME type against file signatures rather than trusting clipboard names. Use opaque IDs rather than filesystem paths or user-controlled names. Keep every asset endpoint local and subject to the same note/user authorization as the note itself.
- Implement the same schema, migration, route behavior, and ownership checks in FastAPI (`main.py`) and Tauri (`src-tauri/src/main.rs`). Desktop assets stay in the Tauri database and are never shared with the Python/Docker database.

### 3.5.3 Preview and image resolution

- Add a local image-resolution route in both runtimes. The frontend rewrites/resolves `markdoc-asset://<asset-id>` to that route for preview, with the correct MIME type and authorization; it must never interpret the asset ID as an arbitrary local path.
- Resolve image references in both Markdown image nodes and raw HTML `<img src>` nodes. Preserve alt text and percentage width/height styling in preview. For DOCX export, copy authorized image bytes into the existing temporary export job directory and rewrite only the export copy of each asset URI to a safe local filename so Pandoc embeds the image. Missing or unauthorized assets show a clear broken-image/error state in preview and must fail export clearly rather than silently disappearing.
- Keep text Markdown and raw HTML image markup intact in the stored note. Resolution is a rendering/export step, not a destructive rewrite of the note source. Continue preserving raw HTML tables and all existing Markdown preprocessing invariants.

### 3.5.4 DOCX image alignment and template integration — Deferred to Level 4

- Support left, center, and right image paragraph alignment in the preview and DOCX. Keep ordinary pasted images left-aligned by default. Represent alignment in a Pandoc-compatible form and use stable app-owned paragraph style names (for example, `MarkDoc Image Center` and `MarkDoc Image Right`) so the resulting Word paragraph retains alignment.
- Include the required alignment styles in bundled reference DOCX files. When a user adds a custom DOCX template under Level 4, permanently add or correct the reserved app-owned alignment styles in that stored user template once during import/installation. Preserve unrelated styles and layout, make the update idempotent, and do not require users to edit the template themselves. This is a one-time DOCX package rewrite, not per-export work.
- After installation, the augmented user template itself is the persisted reference DOCX used for future exports. Pandoc receives this one file, containing the user's styles/layout and MarkDoc's image-alignment styles; do not generate or merge a temporary reference template for each export.

### Level 3.5 completion criteria

- Pasting supported clipboard images into a saved or unsaved note inserts HTML asset references at the selection, stores original image bytes durably in SQLite, renders them after reload, and includes them in DOCX exports. Ordinary text paste remains unchanged.
- Markdown image syntax and raw HTML `<img>` references to the same asset both render without duplicating stored bytes. Missing or unauthorized images show a clear preview error and fail export clearly. Export embeds images without adding alignment behavior; alignment remains deferred to Level 4.
- Assets cannot be fetched across users or notes without authorization; note deletion and abandoned-draft cleanup remove their unreferenced image data. Existing databases migrate safely in both runtimes.

### Level 4 carry-forward — Image alignment

Implement the deferred 3.5.4 work alongside custom reference-template support: support left/center/right image alignment and augment bundled and user templates with persistent MarkDoc alignment styles. Verify actual DOCX output and visual alignment in Python/web and Tauri separately.

## Level 4 — Custom reference templates 🚧 In progress

### 4.1 Upload and manage DOCX reference files

- Allow users to upload `.docx` templates, give each a display name, rename/remove them, and select them for export. Validate extension, file signature/ZIP structure, size limits, and safe names; reject path traversal and invalid/corrupt files with actionable errors.
- Store uploaded templates in the app's local data directory, outside the public static tree. Preserve them across app updates and keep them separate from bundled `references/` files.
- Add local template listing and management routes in the supported runtimes. Ensure the export resolver can choose either a bundled style or a locally uploaded style without accepting arbitrary filesystem paths.
- Show **Default**, **Quad**, and user-named templates in the home quick chips subject to the Level 3 six-chip preference. All installed templates remain available in settings/the full picker; removing a template falls back to a valid selection.
- Export through the existing Pandoc `--reference-doc` pipeline. The template controls Word styles/layout that Pandoc supports; uploading a DOCX is not a promise to reproduce every Word feature or arbitrary font installation on the receiving computer.

**Implementation status:** The first Level 4 slice adds local upload, DOCX package validation, per-user storage, rename/delete APIs, settings management, quick-style selection, and Pandoc selection for both FastAPI and Tauri. Image alignment and persistent alignment styles remain pending; runtime validation is also pending.

### Level 4 completion criteria

- Upload, rename, list, choose, export with, and delete a custom template in the local app workflow.
- Invalid files and unauthorized access fail safely. Deleting a selected template selects a valid fallback and does not affect exported documents already downloaded.
- Verify actual DOCX output from bundled and custom templates with representative headings, lists, tables, code, images/diagrams, and native math.

## Cross-level technical work and implementation order

1. **Baseline and interaction contract:** record current frontend/API behavior, confirm web and desktop route parity, identify current preview/editor DOM constraints, and finalize shortcut conflict/focus rules. Keep the current React frontend as the shared desktop UI.
2. **Level 1:** implement shared save/export feedback state, safe in-flight request handling, editor toolbar and find/replace, then the isolated LaTeX parser/normalizer.
3. **Level 2:** implement schema migrations and matching APIs before wiring the sidebar UI, then cover note/folder actions and responsive layout.
4. **Level 3:** introduce preference schema/APIs and defaults, wire settings and naming, then fix/verify session behavior in both runtimes.
5. **Level 4:** implement local template storage and validation, runtime parity, settings/quick style picker integration, and DOCX export verification.
6. **Release readiness:** update user-facing help and changelog when shipping, check migrations against existing databases, and build the frontend plus the relevant Python/Docker or Windows Tauri packages. Do not claim clean-machine installer behavior from a build alone.

## Shared quality gates

- Keep Python and Tauri behavior aligned for notes, preferences, nested folders, custom reference styles, and authentication where those features apply. Persist the desktop app's data locally in its own database, separate from Python/Docker data.
- Keep Pandoc conversion invariants in `AGENTS.md`: Markdown preprocessing order, raw HTML table preservation, fenced diagram rendering and resource paths, native math, and Graphviz layout parity. Do not change these as a side effect of UI work.
- Add focused automated coverage for shortcuts/transforms and database/API behavior. For visual work, verify light and dark themes, keyboard navigation, reduced motion, narrow widths, long note lists, empty/loading/error states, and the screenshot-inspired desktop layout.
- Verify data migrations against a copy of a pre-feature database and test both a new database and an upgraded database. Keep migrations safe to re-run where possible.
- Verify export with quick Markdown and slow LaTeX/TikZ cases so progress state covers the actual operation. Verify downloaded DOCX content and filename, not only a successful HTTP status.
- Treat web/Python and installed Windows/Tauri behavior as separate validation targets. A frontend build, Rust compile, or unit test alone does not prove end-to-end behavior.

## Scope boundary

- MarkDoc remains an offline, single-user writing app. Keep notes, folders, settings, and custom templates local to the installation; do not add network-dependent collaboration or multi-device features.
- Do not expose the hidden LaTeX cleanup shortcut in visible documentation or UI.
- Do not remove the existing Markdown preview/editor, equation, note, or export capabilities while introducing the redesigned sidebar.

