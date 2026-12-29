# Changelog

All notable changes to MarkDoc are documented here. Releases use the `vMAJOR.MINOR.PATCH` Git tag format. GitHub Release pages are the canonical place to download desktop installers.

## [2.1.0] - 2026-12-29

### Added

- Standalone stdio MCP server (`mcp-server/server.py`) exposing notes, folders, search, targeted edits (`replace_in_note`, `append_to_note`), DOCX export, reference style listing, and `server_status` diagnostics over the existing REST API.
- Loopback-only, tokenless MCP authentication (`X-MarkDoc-MCP-User`) guarded by client IP, `Host`, and `Origin` checks, controlled by a new `mcp_enabled` setting (enabled by default) in both the Python and Rust backends.
- Bundled agent skills (`markdoc-notes` and `markdoc-export`) served via `GET /api/skills` and `GET /api/skills/{id}`, with Download everywhere and one-click Install for Claude, OpenCode, and Codex in the desktop app.
- An **Agent access (MCP)** section in Settings with the enable/disable toggle, `MARKDOC_API_URL` and `MARKDOC_USER_ID` readout, copyable Claude Code / OpenCode / Codex snippets, and skill Download/Install controls.
- Capture-phase handling for `Ctrl+F`, `Ctrl+H`, `Ctrl+G`, `F3`, and `Ctrl+J`, plus WebView2 `SetAreBrowserAcceleratorKeysEnabled(false)` on Windows so only MarkDoc's custom Find & Replace dialog opens and `Ctrl+J` is disabled.

### Improved

- Folders now sort recursively by the most recent note activity (`last_opened_at` / `updated_at`), so opening a note promotes its folder and ancestor folders to the top.
- The status dot beside **Markdown** now acts as a saved-state indicator (green when saved, red when unsaved or saving/errored).
- Quick reference style rows in Settings now keep the rank badge and reorder buttons neatly aligned on the right edge.
- Export dependency setup now runs all four installers (Pandoc, MiKTeX, Graphviz, Mermaid) independently with retries, dynamic MiKTeX SHA-256 lookup, fast downloads (`$ProgressPreference = 'SilentlyContinue'`), reusable system browser detection, app-local `node.exe` on `PATH` during npm install, explicit `puppeteer@^25.0.0`, `chrome-headless-shell.exe` discovery, and fallback to `%APPDATA%\com.markdoc.desktop\tools` when the install directory is not writable.

### Fixed

- Fixed `.docx` appearing above the **Document Name** label instead of inline with the filename input.
- Removed the duplicate **Outline** button from the editor toolbar, keeping a single **Outline** button in the preview toolbar.
- Replaced the inline note `•••` menu with a viewport-clamped portal popover matching the folder menu, fixing clipping and horizontal scrollbar overflow in the sidebar.
- Fixed the WiX MSI/NSIS trailing-backslash quote-escaping bug (`-InstallRoot "[INSTALLDIR]."`) that caused `install-dependencies.ps1` to fail silently before writing a log on clean machines.

### Release assets

- `MarkDoc_2.1.0_x64-setup.exe` — NSIS installer.
- `MarkDoc_2.1.0_x64_en-US.msi` — Windows Installer package.

## [2.0.0] - 2026-12-09

### Added

- A redesigned workspace with a notes and folders sidebar, document outline navigation, bookmarks, and editor line numbers.
- Markdown editing shortcuts and expanded editing controls, including find and replace, autosave, and configurable document naming.
- Image insertion from the clipboard or by dropping PNG, JPEG, and WebP files into the editor.
- Custom Word template management: install, rename, delete, and add DOCX reference templates to quick styles.
- Opening `.md` and `.markdown` files from the app or Windows file associations.
- A settings panel for editor, workspace, theme, and export preferences.

### Improved

- Notes and drafts are easier to organize and resume, with folders, starred notes, and clearer save and close behavior.
- Desktop image drops and file opening use native Windows/Tauri events for more reliable handling.

### Fixed

- Dark theme selection now persists across desktop app restarts. Tauri stores the theme in its stable application data directory, since the app's loopback server uses a different port on each launch.
- Confirmed app exits are handled by the native Tauri process.
- Note dragging uses pointer tracking for reliable moves into folders and General in the Tauri WebView.
- Theme preference storage errors in browser mode no longer prevent the editor from loading.

### Release assets

- `MarkDoc_2.0.0_x64-setup.exe` — NSIS installer.
- `MarkDoc_2.0.0_x64_en-US.msi` — Windows Installer package.

## [1.0.9] - 2026-11-02

### Fixed

- Fenced code blocks are restored before diagram rendering and Markdown parsing, preserving syntax highlighting and Graphviz, Mermaid, and TikZ previews.
- MSI dependency setup no longer aborts installation when dependency bootstrap fails; details remain available in `install-dependencies.log`.

### Release assets

- `MarkDoc_1.0.9_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.9_x64_en-US.msi` — Windows Installer package.

[1.0.9]: https://github.com/Prathat2006/MarkDoc/releases/tag/v1.0.9

## [1.0.8] - 2026-11-02

### Fixed

- Math preview output is preserved through Markdown parsing, so vertical bars in equations cannot break the equation or following text.

### Release assets

- `MarkDoc_1.0.8_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.8_x64_en-US.msi` — Windows Installer package.

[1.0.8]: https://github.com/Prathat2006/MarkDoc/releases/tag/v1.0.8

## [1.0.7] - 2026-11-01

### Fixed

- MSI dependency setup now uses the actual install directory as its working directory instead of creating an invalid `SystemFolder` directory under the drive root.
- MSI dependency setup runs as the installing user so downloads use that user's network access.

### Release assets

- `MarkDoc_1.0.7_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.7_x64_en-US.msi` — Windows Installer package.

[1.0.7]: https://github.com/Prathat2006/MarkDoc/releases/tag/v1.0.7
## [1.0.6] - 2026-11-01

### Fixed

- Desktop export resolves app-local tools beside the executable as well as in the Tauri resource directory.
- Export process-start errors include the working directory to make path failures diagnosable.

### Release assets

- `MarkDoc_1.0.6_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.6_x64_en-US.msi` — Windows Installer package.

[1.0.6]: https://github.com/Prathat2006/MarkDoc/releases/tag/v1.0.6
## [1.0.5] - 2026-10-31

### Fixed

- Mermaid setup installs a complete integrity-verified npm package instead of using the incomplete npm tree in the Node.js ZIP.

### Release assets

- `MarkDoc_1.0.5_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.5_x64_en-US.msi` — Windows Installer package.

[1.0.5]: https://github.com/Prathat2006/MarkDoc/releases/tag/v1.0.5
## [1.0.4] - 2026-10-31

### Fixed

- Node.js setup recognizes the current `win-x64-zip` release asset and safely captures its version output.

### Release assets

- `MarkDoc_1.0.4_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.4_x64_en-US.msi` — Windows Installer package.

[1.0.4]: https://github.com/Prathat2006/MarkDoc/releases/tag/v1.0.4
## [1.0.3] - 2026-10-31

### Fixed

- Graphviz setup verifies the SHA-256 sent with the downloaded ZIP instead of relying on a stale checksum sidecar.

### Release assets

- `MarkDoc_1.0.3_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.3_x64_en-US.msi` — Windows Installer package.

[1.0.3]: https://github.com/Prathat2006/MarkDoc/releases/tag/v1.0.3
## [1.0.2] - 2026-10-31

### Fixed

- Graphviz installation reads the official SHA-256 from the response header and supports checksum text in the response body.

### Release assets

- `MarkDoc_1.0.2_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.2_x64_en-US.msi` — Windows Installer package.

[1.0.2]: https://github.com/Prathat2006/MarkDoc/releases/tag/v1.0.2
## [1.0.1] - 2026-10-31

### Fixed

- MiKTeX setup verifies the official archive SHA-256 because its setup utility is unsigned.
- The MSI now fails when dependency setup fails.

### Release assets

- `MarkDoc_1.0.1_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.1_x64_en-US.msi` — Windows Installer package.

[1.0.1]: https://github.com/Prathat2006/mdtodocx/releases/tag/v1.0.1
## [1.0.0] - 2026-10-31

### Added

- Windows desktop application with NSIS (`.exe`) and WiX (`.msi`) installers.
- App-local setup for export dependencies, with reuse of system-installed tools and an installation log for troubleshooting.
- Local account, notes, equation studio, Markdown editor, live preview, and DOCX export in the desktop app.
- TikZ, Mermaid, and Graphviz diagram rendering in preview and exported documents.

### Fixed

- Graphviz DOCX export now uses the default `dot` layout engine, matching the node and edge arrangement in the browser SVG preview. The DOCX remains a 300-DPI PNG, so it can look less crisp than vector SVG when zoomed.
- TikZ fences, including empty fences, no longer consume the rest of the Markdown preview.
- Desktop export opens the native Save As dialog and writes the generated file to the selected location.
- Desktop startup and export subprocesses run without opening terminal windows.
- Equation Studio closed state persists in browser local storage.

### Release assets

- `MarkDoc_1.0.0_x64-setup.exe` — NSIS installer.
- `MarkDoc_1.0.0_x64_en-US.msi` — Windows Installer package.

[1.0.0]: https://github.com/Prathat2006/mdtodocx/releases/tag/v1.0.0
