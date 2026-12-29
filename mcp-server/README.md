# MarkDoc MCP Server

Standalone stdio MCP server that connects Claude Code, OpenCode, and Codex to a running local MarkDoc instance (web backend or Windows desktop app) without duplicating any export or storage logic.

## Requirements

- MarkDoc running locally (web server at `http://127.0.0.1:8000` or the desktop app using its loopback URL shown in **Settings → Agent access (MCP)**).
- **Enable MCP access** turned on in MarkDoc Settings (enabled by default).
- [uv](https://docs.astral.sh/uv/) (recommended) with Python 3.12+.

## Environment variables

| Variable | Description |
| --- | --- |
| `MARKDOC_API_URL` | Base URL of your running MarkDoc instance (shown in Settings; defaults to `http://127.0.0.1:8000`). |
| `MARKDOC_USER_ID` | Numeric ID of the MarkDoc account to access (shown in Settings). |

## Security model

The server sends `X-MarkDoc-MCP-User: <MARKDOC_USER_ID>` without an API token. MarkDoc only accepts that header when:

1. **Enable MCP access** is turned on in that user's settings.
2. The request comes from loopback (`127.0.0.1` or `::1`).
3. The HTTP `Host` header is loopback (anti-DNS-rebinding guard), and `Origin` is absent or loopback.

Browser session cookies always take precedence. Published Docker ports arrive from the container gateway IP rather than loopback, so tokenless MCP fails closed in Docker by default.

## Agent configuration

Replace `<PATH_TO_MCP_SERVER>`, `<MARKDOC_API_URL>`, and `<MARKDOC_USER_ID>` with the values shown in MarkDoc Settings.

### Claude Code (`.mcp.json`)

```json
{
  "mcpServers": {
    "markdoc": {
      "command": "uv",
      "args": ["--directory", "<PATH_TO_MCP_SERVER>", "run", "server.py"],
      "env": {
        "MARKDOC_API_URL": "<MARKDOC_API_URL>",
        "MARKDOC_USER_ID": "<MARKDOC_USER_ID>"
      }
    }
  }
}
```

### OpenCode (`opencode.json`)

```json
{
  "mcp": {
    "markdoc": {
      "type": "local",
      "command": ["uv", "--directory", "<PATH_TO_MCP_SERVER>", "run", "server.py"],
      "enabled": true,
      "environment": {
        "MARKDOC_API_URL": "<MARKDOC_API_URL>",
        "MARKDOC_USER_ID": "<MARKDOC_USER_ID>"
      }
    }
  }
}
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.markdoc]
command = "uv"
args = ["--directory", "<PATH_TO_MCP_SERVER>", "run", "server.py"]

[mcp_servers.markdoc.env]
MARKDOC_API_URL = "<MARKDOC_API_URL>"
MARKDOC_USER_ID = "<MARKDOC_USER_ID>"
```

## Tools

- **Notes:** `list_notes`, `search_notes`, `get_note`, `create_note`, `update_note`, `append_to_note`, `replace_in_note`, `move_note`, `set_note_starred`, `delete_note`
- **Folders:** `list_folders`, `create_folder`, `rename_or_move_folder`, `delete_folder`
- **Export & status:** `convert_markdown_to_docx`, `export_note_to_docx`, `list_reference_styles`, `server_status`

## Optional skills

Install the bundled `markdoc-notes` and `markdoc-export` skills directly from **Settings → Agent access (MCP)** (Download everywhere; one-click Install for Claude, OpenCode, and Codex in the desktop app).
