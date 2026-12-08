# Frontend structure

- `main.jsx` — React entry point; imports global CSS and mounts `App`.
- `App.jsx` — top-level shell. Owns document/session state, wires hooks and components, and defines app-level actions.
- `components/` — presentational and feature UI, grouped by area:
  - `admin/` — user administration panel
  - `auth/` — sign-in/registration screen
  - `brand/` — logo and wordmark lockup
  - `dialogs/` — unsaved-change and close-confirmation dialogs
  - `editor/` — syntax-highlighted Markdown editor
  - `equation/` — Equation Studio floating panel
  - `find/` — find/replace popup
  - `layout/` — top bar, document header/intro, activity toast, footer
  - `notes/` — notes sidebar
  - `workspace/` — editor/preview panels and their split layout
- `hooks/` — reusable stateful behavior:
  - `usePreview`, `useDiagramPreviews`, `useMermaidPreview` — preview rendering pipeline
  - `useFindReplace` — find/replace state and editor selection
  - `useSaveExport` — save/export feedback and in-flight request handling
  - `useDraftPersistence` — local draft recovery
  - `useAuthSession`, `useNotes`, `useReferenceStyles` — backend state
  - `useTheme`, `useEquationStudio` — persisted UI preferences
  - `useUnsavedCloseGuard` — desktop/browser close warning
- `lib/` — pure helpers with no React state:
  - `markdown.js` — Markdown preview pipeline and code highlighting
  - `editorHighlight.js` — textarea syntax overlay
  - `latex.js` — hidden LaTeX cleanup
  - `find.js` — literal search
  - `draft.js`, `starter.js`, `html.js`, `math.js`
- `eqShortcuts.js` — equation shortcut DSL and cheatsheet data.

When adding the features in `plan.md`, prefer a new feature folder under `components/`, a focused hook under `hooks/`, and pure logic under `lib/`. Keep the preview/export invariants documented in `AGENTS.md` intact.
