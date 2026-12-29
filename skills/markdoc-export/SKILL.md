---
name: markdoc-export
description: Author MarkDoc-compatible Markdown and export notes or local Markdown files to DOCX using the MarkDoc MCP server. Use whenever exporting to Word (.docx), selecting reference styles, or authoring Markdown containing code blocks, tables, equations, Mermaid, Graphviz, or TikZ diagrams for MarkDoc.
---

# MarkDoc Export

Use `list_reference_styles`, `export_note_to_docx`, `convert_markdown_to_docx`, and `server_status` to convert Markdown into polished Word documents through MarkDoc's Pandoc pipeline.

## Style selection

1. Call `list_reference_styles` to inspect the installed DOCX templates (including any custom templates uploaded by the user).
2. Choose the template requested by the user; otherwise default to `Default` (or the first available style if `Default` is absent).

## MarkDoc Markdown invariants

Follow these rules whenever authoring or fixing Markdown for MarkDoc:

- **Fenced code blocks only:** Indented code blocks are disabled app-wide. Lines indented by 4+ spaces (or a tab) are converted to non-breaking spaces instead of code blocks, except list items and raw HTML. Always wrap code in triple-backtick fences (```` ```python ```` ... ```` ``` ````).
- **Self-contained TikZ:** For ```` ```tikz ````, ```` ```pgfplots ````, or ```` ```latex-diagram ```` fences, never use `\input` or `\include` (they are rejected). Place `\usepackage` / `\usetikzlibrary` lines directly in the fence; MarkDoc hoists them into the preamble automatically.
- **Diagrams:** Mermaid (```` ```mermaid ````) and Graphviz (```` ```dot ```` or ```` ```graphviz ````) fences are rendered to PNG and embedded automatically during DOCX export.
- **Complex tables:** For tables requiring `rowspan` or `colspan`, use raw HTML `<table>...</table>` blocks verbatim instead of Markdown pipe tables. Keep raw HTML table markup intact so Pandoc's HTML reader parses it directly.
- **Math:** Use standard LaTeX `$...$` and `$$...$$` math; Pandoc converts equations to native Word OMML via `--mathml`.

## Export workflow and output paths

- **Exporting an existing note:** Always prefer `export_note_to_docx` with `note_id` so pasted images (`markdoc-asset://...`) are resolved and embedded into the `.docx`.
- **Exporting inline Markdown or a local `.md` file:** Use `convert_markdown_to_docx` with either `markdown` or `markdown_path` (not both).
- **Output paths:** Pass an explicit `output_path` ending in `.docx` (absolute paths are preferred). Confirm with the user before overwriting an existing file they did not ask to replace.
- Keep `include_base64: false` unless the caller explicitly needs the raw DOCX bytes returned over MCP.
- After exporting, report the saved `.docx` path, reference style used, and file size.

## Troubleshooting

- Run `server_status` if export fails to connect or returns 401/403. Ensure MarkDoc is running and **Enable MCP access** is enabled in Settings.
- Export errors mentioning `pandoc`, `mmdc`, `dot`, `xelatex`, or `pdftoppm` indicate a missing runtime on the machine running MarkDoc.
