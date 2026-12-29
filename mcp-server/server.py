from __future__ import annotations

import base64
import os
import re
from pathlib import Path
from typing import Any

import httpx
from mcp.server.fastmcp import FastMCP

mcp = FastMCP("markdoc")


def _api_url() -> str:
    return os.getenv("MARKDOC_API_URL", "http://127.0.0.1:8000").rstrip("/")


def _user_id() -> str:
    return os.getenv("MARKDOC_USER_ID", "").strip()


def _headers() -> dict[str, str]:
    user_id = _user_id()
    if not user_id:
        raise ValueError(
            "MARKDOC_USER_ID is not set. Copy your user ID from MarkDoc Settings -> Agent access (MCP)."
        )
    return {"X-MarkDoc-MCP-User": user_id}


def _extract_error(response: httpx.Response) -> str:
    try:
        data = response.json()
        if isinstance(data, dict) and data.get("detail"):
            return str(data["detail"])
    except Exception:
        pass
    text = response.text.strip()
    return text or f"HTTP {response.status_code}"


def _request(
    method: str,
    path: str,
    *,
    json_body: dict[str, Any] | None = None,
    timeout: float = 30.0,
) -> httpx.Response:
    url = f"{_api_url()}{path}"
    with httpx.Client(timeout=timeout) as client:
        response = client.request(method, url, headers=_headers(), json=json_body)
    if response.status_code >= 400:
        raise RuntimeError(
            f"MarkDoc API {method} {path} failed ({response.status_code}): {_extract_error(response)}"
        )
    return response


def _find_note(note_id: int) -> dict[str, Any]:
    notes = _request("GET", "/api/notes").json()
    for note in notes:
        if int(note["id"]) == int(note_id):
            return note
    raise ValueError(f"Note {note_id} not found.")


def _note_summary(note: dict[str, Any]) -> dict[str, Any]:
    markdown = note.get("markdown") or ""
    return {
        "id": note["id"],
        "title": note["title"],
        "folder_id": note.get("folder_id"),
        "starred": bool(note.get("starred")),
        "created_at": note.get("created_at"),
        "updated_at": note.get("updated_at"),
        "last_opened_at": note.get("last_opened_at"),
        "length": len(markdown),
    }


def _excerpt(text: str, needle: str, radius: int = 80) -> str:
    lowered = text.casefold()
    idx = lowered.find(needle.casefold())
    if idx < 0:
        return text[: radius * 2].replace("\n", " ").strip()
    start = max(0, idx - radius)
    end = min(len(text), idx + len(needle) + radius)
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(text) else ""
    snippet = text[start:end].replace("\n", " ").strip()
    return f"{prefix}{snippet}{suffix}"


def _write_docx(output_path: str, content: bytes, include_base64: bool) -> dict[str, Any]:
    target = Path(output_path).expanduser()
    if target.suffix.lower() != ".docx":
        target = target.with_suffix(".docx")
    target = target.resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(content)
    result: dict[str, Any] = {
        "output_path": str(target),
        "bytes_written": len(content),
    }
    if include_base64:
        result["base64"] = base64.b64encode(content).decode("ascii")
    return result


@mcp.tool()
def server_status() -> dict[str, Any]:
    """Check whether the MarkDoc API is reachable and whether MCP access is enabled for the configured user."""
    api_url = _api_url()
    user_id = _user_id()
    status: dict[str, Any] = {
        "api_url": api_url,
        "configured_user_id": user_id or None,
        "reachable": False,
        "mcp_enabled": None,
        "user": None,
        "error": None,
    }
    try:
        with httpx.Client(timeout=10.0) as client:
            health = client.get(f"{api_url}/api/health")
            status["reachable"] = health.status_code == 200
            if not user_id:
                status["error"] = "MARKDOC_USER_ID is not set."
                return status
            me = client.get(f"{api_url}/api/auth/me", headers={"X-MarkDoc-MCP-User": user_id})
            if me.status_code >= 400:
                status["mcp_enabled"] = False if me.status_code == 403 else None
                status["error"] = _extract_error(me)
                return status
            status["user"] = me.json()
            settings_resp = client.get(
                f"{api_url}/api/settings", headers={"X-MarkDoc-MCP-User": user_id}
            )
            if settings_resp.status_code == 200:
                settings_data = settings_resp.json().get("settings") or {}
                status["mcp_enabled"] = bool(settings_data.get("mcp_enabled", True))
            else:
                status["mcp_enabled"] = True
    except Exception as exc:
        status["error"] = str(exc)
    return status


@mcp.tool()
def list_notes(folder_id: int | None = None, starred_only: bool = False) -> list[dict[str, Any]]:
    """List notes in MarkDoc (metadata only; use get_note to read full Markdown)."""
    notes = _request("GET", "/api/notes").json()
    filtered = []
    for note in notes:
        if folder_id is not None and note.get("folder_id") != folder_id:
            continue
        if starred_only and not note.get("starred"):
            continue
        filtered.append(_note_summary(note))
    return filtered


@mcp.tool()
def search_notes(query: str, limit: int = 20) -> list[dict[str, Any]]:
    """Search note titles and bodies case-insensitively and return matching excerpts."""
    needle = query.strip()
    if not needle:
        return []
    notes = _request("GET", "/api/notes").json()
    results: list[dict[str, Any]] = []
    pattern = needle.casefold()
    for note in notes:
        title = note.get("title") or ""
        markdown = note.get("markdown") or ""
        title_hit = pattern in title.casefold()
        body_hit = pattern in markdown.casefold()
        if not title_hit and not body_hit:
            continue
        item = _note_summary(note)
        item["matched_in"] = [
            name for name, matched in (("title", title_hit), ("body", body_hit)) if matched
        ]
        item["excerpt"] = _excerpt(markdown if body_hit else title, needle)
        results.append(item)
        if len(results) >= max(1, min(limit, 100)):
            break
    return results


@mcp.tool()
def get_note(note_id: int) -> dict[str, Any]:
    """Fetch a single note including its full Markdown content."""
    return _find_note(note_id)


@mcp.tool()
def create_note(title: str, markdown: str = "", folder_id: int | None = None) -> dict[str, Any]:
    """Create a new note in MarkDoc, optionally placing it into a folder."""
    created = _request(
        "POST",
        "/api/notes",
        json_body={"title": title.strip() or "Untitled note", "markdown": markdown},
    ).json()
    if folder_id is not None:
        created = _request(
            "PATCH",
            f"/api/notes/{created['id']}/folder",
            json_body={"folder_id": folder_id},
        ).json()
    return created


@mcp.tool()
def update_note(note_id: int, title: str | None = None, markdown: str | None = None) -> dict[str, Any]:
    """Replace a note's title and/or full Markdown content. Prefer replace_in_note or append_to_note for targeted edits."""
    existing = _find_note(note_id)
    next_title = (existing["title"] if title is None else title).strip() or "Untitled note"
    next_markdown = existing["markdown"] if markdown is None else markdown
    return _request(
        "PUT",
        f"/api/notes/{note_id}",
        json_body={"title": next_title, "markdown": next_markdown},
    ).json()


@mcp.tool()
def append_to_note(note_id: int, text: str, separator: str = "\n\n") -> dict[str, Any]:
    """Append Markdown text to the end of an existing note."""
    existing = _find_note(note_id)
    current = existing.get("markdown") or ""
    next_markdown = f"{current.rstrip()}{separator}{text}" if current.strip() else text
    return _request(
        "PUT",
        f"/api/notes/{note_id}",
        json_body={"title": existing["title"], "markdown": next_markdown},
    ).json()


@mcp.tool()
def replace_in_note(note_id: int, old_text: str, new_text: str) -> dict[str, Any]:
    """Replace an exact, unique text occurrence inside a note. Errors if there are 0 or multiple matches."""
    if not old_text:
        raise ValueError("old_text must not be empty.")
    existing = _find_note(note_id)
    current = existing.get("markdown") or ""
    count = current.count(old_text)
    if count == 0:
        raise ValueError(f"Text not found in note {note_id}. Re-read the note with get_note first.")
    if count > 1:
        raise ValueError(
            f"Ambiguous match: old_text appears {count} times in note {note_id}. Provide more surrounding context."
        )
    next_markdown = current.replace(old_text, new_text, 1)
    return _request(
        "PUT",
        f"/api/notes/{note_id}",
        json_body={"title": existing["title"], "markdown": next_markdown},
    ).json()


@mcp.tool()
def move_note(note_id: int, folder_id: int | None = None) -> dict[str, Any]:
    """Move a note to a folder (pass folder_id=None to move it back to General)."""
    return _request(
        "PATCH",
        f"/api/notes/{note_id}/folder",
        json_body={"folder_id": folder_id},
    ).json()


@mcp.tool()
def set_note_starred(note_id: int, starred: bool) -> dict[str, Any]:
    """Star or unstar a note."""
    return _request(
        "PATCH",
        f"/api/notes/{note_id}/star",
        json_body={"starred": bool(starred)},
    ).json()


@mcp.tool()
def delete_note(note_id: int, confirm: bool = False) -> dict[str, Any]:
    """Delete a note permanently. Requires confirm=True after explicit user confirmation."""
    if not confirm:
        raise ValueError("Refusing to delete note without confirm=True. Ask the user to confirm first.")
    return _request("DELETE", f"/api/notes/{note_id}").json()


@mcp.tool()
def list_folders() -> list[dict[str, Any]]:
    """List all folders in MarkDoc."""
    return _request("GET", "/api/folders").json()


@mcp.tool()
def create_folder(name: str, parent_id: int | None = None) -> dict[str, Any]:
    """Create a folder, optionally nested under parent_id."""
    return _request(
        "POST",
        "/api/folders",
        json_body={"name": name.strip(), "parent_id": parent_id},
    ).json()


@mcp.tool()
def rename_or_move_folder(
    folder_id: int,
    name: str | None = None,
    parent_id: int | None = None,
    keep_parent: bool = True,
) -> dict[str, Any]:
    """Rename a folder and/or move it under another folder (set keep_parent=False and parent_id=None for top level)."""
    folders = _request("GET", "/api/folders").json()
    existing = next((folder for folder in folders if int(folder["id"]) == int(folder_id)), None)
    if existing is None:
        raise ValueError(f"Folder {folder_id} not found.")
    next_name = (existing["name"] if name is None else name).strip()
    next_parent = existing.get("parent_id") if keep_parent and parent_id is None else parent_id
    return _request(
        "PUT",
        f"/api/folders/{folder_id}",
        json_body={"name": next_name, "parent_id": next_parent},
    ).json()


@mcp.tool()
def delete_folder(folder_id: int, confirm: bool = False) -> dict[str, Any]:
    """Delete a folder and cascade-delete all contained notes and subfolders. Requires confirm=True."""
    if not confirm:
        raise ValueError(
            "Warning: deleting a folder cascades and permanently deletes all notes and subfolders inside it. "
            "Ask the user to confirm first, then call delete_folder with confirm=True."
        )
    return _request("DELETE", f"/api/folders/{folder_id}").json()


@mcp.tool()
def list_reference_styles() -> dict[str, Any]:
    """List available DOCX reference templates (built-in and custom)."""
    return _request("GET", "/api/reference-styles").json()


@mcp.tool()
def convert_markdown_to_docx(
    output_path: str,
    markdown: str | None = None,
    markdown_path: str | None = None,
    reference: str = "Default",
    filename: str | None = None,
    include_base64: bool = False,
) -> dict[str, Any]:
    """Convert inline Markdown or a local .md file to DOCX via MarkDoc and save it to output_path."""
    if bool(markdown is not None) == bool(markdown_path is not None):
        raise ValueError("Provide exactly one of markdown or markdown_path.")
    if markdown_path is not None:
        source_path = Path(markdown_path).expanduser().resolve()
        if not source_path.is_file():
            raise ValueError(f"Markdown file not found: {source_path}")
        content = source_path.read_text(encoding="utf-8")
        doc_name = filename or source_path.stem
    else:
        content = markdown or ""
        doc_name = filename or Path(output_path).stem or "document"
    if not content.strip():
        raise ValueError("Markdown content must not be empty.")
    safe_name = re.sub(r"\.md$", "", doc_name, flags=re.IGNORECASE) + ".md"
    response = _request(
        "POST",
        "/api/export",
        json_body={
            "markdown": content,
            "filename": safe_name,
            "reference": reference,
        },
        timeout=180.0,
    )
    saved = _write_docx(output_path, response.content, include_base64)
    saved["reference"] = reference
    return saved


@mcp.tool()
def export_note_to_docx(
    note_id: int,
    output_path: str,
    reference: str = "Default",
    include_base64: bool = False,
) -> dict[str, Any]:
    """Export an existing MarkDoc note to DOCX (passes note_id so pasted images embed)."""
    note = _find_note(note_id)
    content = note.get("markdown") or ""
    if not content.strip():
        raise ValueError(f"Note {note_id} is empty and cannot be exported.")
    safe_name = re.sub(r"\.md$", "", note.get("title") or "document", flags=re.IGNORECASE) + ".md"
    response = _request(
        "POST",
        "/api/export",
        json_body={
            "markdown": content,
            "filename": safe_name,
            "reference": reference,
            "note_id": int(note_id),
        },
        timeout=180.0,
    )
    saved = _write_docx(output_path, response.content, include_base64)
    saved["note_id"] = int(note_id)
    saved["reference"] = reference
    return saved


if __name__ == "__main__":
    mcp.run(transport="stdio")
