from __future__ import annotations

import base64
import binascii
import re
import hashlib
import hmac
import io
import ipaddress
import json
import os
import secrets
import sqlite3
import shutil
import subprocess
import tempfile
import time
import uuid
import zipfile
import xml.etree.ElementTree as ET
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

import pypandoc
from fastapi import Cookie, Depends, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask


BASE_DIR = Path(__file__).resolve().parent
UPLOAD_FOLDER = BASE_DIR / ".tmp" / "uploads"
OUTPUT_FOLDER = BASE_DIR / ".tmp" / "outputs"
REFERENCE_DOC = BASE_DIR / "reference.docx"
REFERENCE_FOLDER = BASE_DIR / "references"
CUSTOM_REFERENCE_FOLDER = BASE_DIR / ".markdoc-data" / "custom-reference-styles"
SKILLS_FOLDER = BASE_DIR / "skills"
FRONTEND_DIST = BASE_DIR / "frontend" / "dist"

BUNDLED_SKILLS = (
    {
        "id": "markdoc-notes",
        "name": "MarkDoc Notes",
        "description": "Search before creating, organize folders, edit safely with replace_in_note, and confirm before deleting.",
        "filename": "SKILL.md",
    },
    {
        "id": "markdoc-export",
        "name": "MarkDoc Export",
        "description": "Select reference styles, follow MarkDoc Markdown rules (fenced code, TikZ, HTML tables), and export DOCX cleanly.",
        "filename": "SKILL.md",
    },
)
BUNDLED_SKILL_MAP = {skill["id"]: skill for skill in BUNDLED_SKILLS}
MCP_USER_HEADER = "X-MarkDoc-MCP-User"

UPLOAD_FOLDER.mkdir(parents=True, exist_ok=True)
OUTPUT_FOLDER.mkdir(parents=True, exist_ok=True)
DATABASE_PATH = BASE_DIR / ".tmp" / "markdown.db"
SESSION_COOKIE = "mdtodocx_session"
SESSION_TTL = 60 * 60 * 24 * 14
SESSION_MAX_TTL = 60 * 60 * 24 * 90
COOKIE_SECURE = os.getenv("MDTODOCX_COOKIE_SECURE", "0") == "1"
REFERENCE_FOLDER.mkdir(parents=True, exist_ok=True)
app = FastAPI(title="Markdown to DOCX", version="2.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if request.url.scheme == "https":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response

# Markdown reader extensions used for the NON-table chunks of the document
# (raw HTML tables are handled separately -- see convert_md_file).
MARKDOWN_READER_FORMAT = (
    "markdown+pipe_tables+grid_tables+multiline_tables"
    "+tex_math_dollars+tex_math_single_backslash+strikeout"
)

TABLE_BLOCK_RE = re.compile(r"<table\b[\s\S]*?</table>", re.IGNORECASE)


class ExportRequest(BaseModel):
    markdown: str = Field(..., min_length=1, max_length=2_000_000)
    filename: str = Field(default="document.md", max_length=100)
    reference: str = Field(default="Default", max_length=120)
    note_id: int | None = None
    draft_id: str | None = Field(default=None, max_length=80)


class NoteRequest(BaseModel):
    title: str = Field(default="Untitled note", max_length=120)
    markdown: str = Field(default="", max_length=2_000_000)
    draft_id: str | None = Field(default=None, max_length=80)


class ImageAssetRequest(BaseModel):
    data: str = Field(..., max_length=11_200_000)
    mime_type: str = Field(..., max_length=40)
    filename: str | None = Field(default=None, max_length=255)
    note_id: int | None = None
    draft_id: str | None = Field(default=None, max_length=80)


class FolderRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    parent_id: int | None = None


class StarRequest(BaseModel):
    starred: bool


class FolderAssignment(BaseModel):
    folder_id: int | None = None


class SettingsRequest(BaseModel):
    settings: dict


class CustomReferenceStyleUpload(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    filename: str = Field(..., max_length=255)
    data: str = Field(..., min_length=1, max_length=28_000_000)


class CustomReferenceStyleRename(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)


class LoginCredentials(BaseModel):
    email: str = Field(..., min_length=5, max_length=320)
    password: str = Field(..., min_length=8, max_length=200)


class RegisterCredentials(BaseModel):
    email: str = Field(..., min_length=5, max_length=320)
    password: str = Field(..., min_length=8, max_length=200)


class TikzPreviewRequest(BaseModel):
    source: str = Field(..., min_length=1, max_length=20_000)


class EmailLookup(BaseModel):
    email: str = Field(..., min_length=5, max_length=320)


class UserAction(BaseModel):
    blocked: bool


@contextmanager
def get_db():
    connection = sqlite3.connect(DATABASE_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def init_db() -> None:
    with get_db() as connection:
        connection.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL COLLATE NOCASE UNIQUE,
                email TEXT COLLATE NOCASE UNIQUE,
                password_hash TEXT NOT NULL,
                is_admin INTEGER NOT NULL DEFAULT 0,
                is_blocked INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS sessions (
                id_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                markdown TEXT NOT NULL DEFAULT '',
                local_draft_id TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
        """)
        columns = {row[1] for row in connection.execute("PRAGMA table_info(notes)")}
        if "user_id" not in columns:
            connection.execute("ALTER TABLE notes ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE")
        if "starred" not in columns:
            connection.execute("ALTER TABLE notes ADD COLUMN starred INTEGER NOT NULL DEFAULT 0")
        if "folder_id" not in columns:
            connection.execute("ALTER TABLE notes ADD COLUMN folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL")
        if "last_opened_at" not in columns:
            connection.execute("ALTER TABLE notes ADD COLUMN last_opened_at TEXT")
        if "local_draft_id" not in columns:
            connection.execute("ALTER TABLE notes ADD COLUMN local_draft_id TEXT")
        connection.execute("""CREATE TABLE IF NOT EXISTS folders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            parent_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )""")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_notes_user_folder ON notes(user_id, folder_id)")
        connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_user_draft ON notes(user_id, local_draft_id) WHERE local_draft_id IS NOT NULL")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_folders_user_parent ON folders(user_id, parent_id)")
        connection.execute("""CREATE TABLE IF NOT EXISTS note_assets (
            id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            note_id INTEGER REFERENCES notes(id) ON DELETE CASCADE,
            draft_id TEXT,
            mime_type TEXT NOT NULL,
            byte_size INTEGER NOT NULL,
            original_filename TEXT,
            data BLOB NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CHECK ((note_id IS NOT NULL AND draft_id IS NULL) OR (note_id IS NULL AND draft_id IS NOT NULL))
        )""")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_note_assets_user_note ON note_assets(user_id, note_id)")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_note_assets_user_draft ON note_assets(user_id, draft_id)")
        connection.execute("DELETE FROM note_assets WHERE note_id IS NULL AND created_at < datetime('now', '-7 days')")
        connection.execute("""CREATE TABLE IF NOT EXISTS custom_reference_styles (
            style_id TEXT NOT NULL,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL COLLATE NOCASE,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, style_id),
            UNIQUE (user_id, name)
        )""")
        connection.execute("""CREATE TABLE IF NOT EXISTS user_preferences (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            settings_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )""")
        session_columns = {row[1] for row in connection.execute("PRAGMA table_info(sessions)")}
        if "absolute_expires_at" not in session_columns:
            connection.execute("ALTER TABLE sessions ADD COLUMN absolute_expires_at INTEGER")
            connection.execute("UPDATE sessions SET absolute_expires_at = created_at + ? WHERE absolute_expires_at IS NULL", (SESSION_MAX_TTL,))
        user_columns = {row[1] for row in connection.execute("PRAGMA table_info(users)")}
        if "email" not in user_columns:
            connection.execute("ALTER TABLE users ADD COLUMN email TEXT COLLATE NOCASE")
            connection.execute("UPDATE users SET email = username WHERE email IS NULL")
        connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)")


init_db()


def _password_hash(password: str, salt: bytes | None = None) -> str:
    salt = salt or os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 310_000)
    return f"pbkdf2_sha256$310000${salt.hex()}${digest.hex()}"


def _password_matches(password: str, encoded: str) -> bool:
    try:
        algorithm, rounds, salt, expected = encoded.split("$", 3)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(rounds)).hex()
        return algorithm == "pbkdf2_sha256" and hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def _normalize_email(email: str) -> str:
    value = email.strip().lower()
    if not re.match(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$", value):
        raise HTTPException(status_code=400, detail="Enter a valid email address")
    return value


def _session_hash(session_id: str) -> str:
    return hashlib.sha256(session_id.encode()).hexdigest()


def _create_session(response: Response, user_id: int) -> None:
    session_id = secrets.token_urlsafe(32)
    now = int(time.time())
    with get_db() as connection:
        connection.execute("INSERT INTO sessions (id_hash, user_id, created_at, expires_at, absolute_expires_at) VALUES (?, ?, ?, ?, ?)", (_session_hash(session_id), user_id, now, now + SESSION_TTL, now + SESSION_MAX_TTL))
    response.set_cookie(SESSION_COOKIE, session_id, max_age=SESSION_TTL, httponly=True, secure=COOKIE_SECURE, samesite="lax", path="/")


def _is_loopback_ip(host: str | None) -> bool:
    if not host:
        return False
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _is_loopback_host_header(host_header: str | None) -> bool:
    if not host_header:
        return False
    try:
        hostname = urlsplit(f"http://{host_header}").hostname
    except ValueError:
        return False
    return hostname in ("127.0.0.1", "::1", "localhost")


def _is_loopback_origin_header(origin_header: str | None) -> bool:
    if not origin_header:
        return True
    try:
        hostname = urlsplit(origin_header).hostname
    except ValueError:
        return False
    return hostname in ("127.0.0.1", "::1", "localhost")


def _user_mcp_enabled(connection: sqlite3.Connection, user_id: int) -> bool:
    row = connection.execute(
        "SELECT settings_json FROM user_preferences WHERE user_id = ?", (user_id,)
    ).fetchone()
    if not row:
        return True
    try:
        stored = json.loads(row["settings_json"])
    except (TypeError, json.JSONDecodeError):
        return True
    if not isinstance(stored, dict):
        return True
    value = stored.get("mcp_enabled", DEFAULT_USER_SETTINGS["mcp_enabled"])
    return value if isinstance(value, bool) else DEFAULT_USER_SETTINGS["mcp_enabled"]


def current_user(
    request: Request,
    response: Response,
    session_cookie: str | None = Cookie(default=None, alias=SESSION_COOKIE),
):
    if session_cookie:
        with get_db() as connection:
            now = int(time.time())
            row = connection.execute("""
                SELECT u.*, s.absolute_expires_at FROM sessions s JOIN users u ON u.id = s.user_id
                WHERE s.id_hash = ? AND s.expires_at > ? AND s.absolute_expires_at > ?
            """, (_session_hash(session_cookie), now, now)).fetchone()
        if not row or row["is_blocked"]:
            raise HTTPException(status_code=401, detail="Session is invalid or the account is blocked")
        expires_at = min(now + SESSION_TTL, row["absolute_expires_at"])
        with get_db() as connection:
            connection.execute("UPDATE sessions SET expires_at = ? WHERE id_hash = ?", (expires_at, _session_hash(session_cookie)))
        response.set_cookie(SESSION_COOKIE, session_cookie, max_age=max(0, expires_at - now), httponly=True, secure=COOKIE_SECURE, samesite="lax", path="/")
        return row

    mcp_user_header = request.headers.get(MCP_USER_HEADER)
    if mcp_user_header is not None:
        client_host = request.client.host if request.client else None
        if (
            not _is_loopback_ip(client_host)
            or not _is_loopback_host_header(request.headers.get("host"))
            or not _is_loopback_origin_header(request.headers.get("origin"))
        ):
            raise HTTPException(
                status_code=403,
                detail="Tokenless MCP access is only allowed from loopback clients.",
            )
        raw_user_id = mcp_user_header.strip()
        if not raw_user_id.isdigit() or int(raw_user_id) <= 0:
            raise HTTPException(status_code=401, detail="Invalid X-MarkDoc-MCP-User header")
        user_id = int(raw_user_id)
        with get_db() as connection:
            row = connection.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            if not row or row["is_blocked"]:
                raise HTTPException(status_code=401, detail="MCP user not found or account is blocked")
            if not _user_mcp_enabled(connection, user_id):
                raise HTTPException(status_code=403, detail="MCP access is disabled in Settings")
        return row

    raise HTTPException(status_code=401, detail="Please log in")


def admin_user(user=Depends(current_user)):
    if not user["is_admin"]:
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


def preprocess_markdown(markdown: str) -> str:
    """
    Preprocess markdown before Pandoc conversion.

    - Normalizes line endings.
    - Tidies whitespace inside raw HTML <table> blocks (does not alter content).
    - Neutralizes indented code blocks (4+ spaces or a leading tab), which ambush
      nested lists; real code must use fenced ``` blocks. Leading whitespace becomes
      non-breaking spaces so the visual indentation survives into the DOCX
      (same transform as the browser preview uses).
    """

    markdown = markdown.replace("\r\n", "\n").replace("\r", "\n")

    markdown = _neutralize_indented_code(markdown)

    def clean_table(match: re.Match) -> str:
        table = match.group(0)
        lines = [line.rstrip() for line in table.splitlines()]
        return "\n".join(lines)

    markdown = TABLE_BLOCK_RE.sub(clean_table, markdown)

    return markdown


# \usepackage-style list markers and blockquotes keep their leading indentation
# (nested lists rely on it); raw HTML lines are left verbatim for the table splice.
INDENTED_LIST_PREFIX_RE = re.compile(r"^(?:[-+*]\s|\d+[.)]\s|>\s?)")


def _neutralize_indented_code(markdown: str) -> str:
    """Rewrite 4+ space indented lines from plain indented code into plain text."""
    raw_blocks: list[str] = []

    def protect(match: re.Match) -> str:
        raw_blocks.append(match.group(0))
        return f"\x00RAW{len(raw_blocks) - 1}\x00"

    protected = re.sub(r"```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)", protect, markdown)
    protected = TABLE_BLOCK_RE.sub(protect, protected)

    lines = protected.split("\n")
    for i, line in enumerate(lines):
        run = re.match(r"^[\t ]+", line)
        if not run:
            continue
        rest = line[run.end():]
        if not rest or INDENTED_LIST_PREFIX_RE.match(rest) or rest.startswith("<"):
            continue
        # tab stops of 4: a tab advances to the next multiple of 4 columns
        columns = 0
        for character in run.group(0):
            columns += 4 - columns % 4 if character == "\t" else 1
        if columns < 4:
            continue
        lines[i] = "\N{NO-BREAK SPACE}" * columns + rest
    protected = "\n".join(lines)

    return re.sub(r"\x00RAW(\d+)\x00", lambda match: raw_blocks[int(match.group(1))], protected)


def markdown_chunk_to_html(chunk: str) -> str:
    """Render a non-table markdown chunk to an HTML fragment via Pandoc."""
    if not chunk.strip():
        return ""
    return pypandoc.convert_text(
        chunk,
        "html",
        format=MARKDOWN_READER_FORMAT,
        extra_args=["--mathml", "--wrap=none"],
    )


def markdown_to_html_document(markdown: str) -> str:
    """
    Convert a Markdown document to a single HTML document, preserving raw
    <table> blocks verbatim so Pandoc's HTML reader (not its Markdown
    reader) parses them into real table structures later on.

    Pandoc's Markdown reader treats embedded raw <table>...</table> blocks
    as opaque raw-HTML nodes -- fine for HTML/PDF output, but the DOCX
    writer can only emit real Word tables (w:tbl) from tables it parsed
    into its own Table AST node. Pandoc's HTML reader *does* parse raw
    HTML tables correctly. So: split the doc on table blocks, render the
    surrounding Markdown to HTML normally, splice the raw table HTML back
    in untouched, and convert the whole assembled HTML document to DOCX
    in one pass with `-f html`.
    """
    parts: list[str] = []
    last = 0
    for match in TABLE_BLOCK_RE.finditer(markdown):
        before = markdown[last:match.start()]
        parts.append(markdown_chunk_to_html(before))
        parts.append(match.group(0))
        last = match.end()
    parts.append(markdown_chunk_to_html(markdown[last:]))

    return "\n".join(p for p in parts if p)


def available_reference_styles(user_id: int | None = None) -> list[str]:
    """
    Reference style ids come directly from the file names of *.docx files in
    the references folder (e.g. Default, round, Quad). Adding files later -- or
    extensions like 1.docx / 2.docx -- needs no code change.
    """
    ids = sorted({path.stem for path in REFERENCE_FOLDER.glob("*.docx")})
    if not ids and REFERENCE_DOC.exists():
        ids = ["Default"]
    if user_id is not None:
        with get_db() as connection:
            ids.extend(row[0] for row in connection.execute(
                "SELECT style_id FROM custom_reference_styles WHERE user_id = ? ORDER BY name COLLATE NOCASE",
                (user_id,),
            ))
    return ids


DEFAULT_USER_SETTINGS = {
    "quick_reference_styles": ["Default", "Quad", "round"],
    "equation_studio_enabled": True,
    "line_numbers_enabled": False,
    "new_note_base": "Notes",
    "new_note_numbering": True,
    "new_note_joiner": "-",
    "autosave_enabled": False,
    "autosave_interval_seconds": 10,
    "layout_mode": "auto",
    "mcp_enabled": True,
}


def normalize_user_settings(value: dict, user_id: int | None = None) -> dict:
    settings = {**DEFAULT_USER_SETTINGS, **value}
    installed = available_reference_styles(user_id)
    requested_styles = settings.get("quick_reference_styles")
    if not isinstance(requested_styles, list):
        requested_styles = DEFAULT_USER_SETTINGS["quick_reference_styles"]
    settings["quick_reference_styles"] = list(dict.fromkeys(
        style for style in requested_styles if isinstance(style, str) and style in installed
    ))[:6]
    if not settings["quick_reference_styles"]:
        settings["quick_reference_styles"] = [style for style in ("Default", "Quad", "round") if style in installed][:6]
    for key in ("equation_studio_enabled", "line_numbers_enabled", "new_note_numbering", "autosave_enabled", "mcp_enabled"):
        if not isinstance(settings.get(key), bool):
            settings[key] = DEFAULT_USER_SETTINGS[key]
    base = settings.get("new_note_base")
    clean_base = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "", base).strip()[:60] if isinstance(base, str) else ""
    settings["new_note_base"] = clean_base or "Notes"
    joiner = settings.get("new_note_joiner")
    settings["new_note_joiner"] = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "", joiner)[:4] if isinstance(joiner, str) else "-"
    try:
        interval = int(settings.get("autosave_interval_seconds", 10))
    except (TypeError, ValueError):
        interval = 10
    settings["autosave_interval_seconds"] = max(5, min(interval, 3600))
    if settings.get("layout_mode") not in ("auto", "one", "two"):
        settings["layout_mode"] = "auto"
    return settings


def resolve_reference_doc(style: str, user_id: int | None = None) -> Path | None:
    """Map a style id to its .docx file, falling back to the legacy reference.docx."""
    custom_match = re.fullmatch(r"custom-([a-f0-9]{32})", style)
    if custom_match and user_id is not None:
        with get_db() as connection:
            row = connection.execute(
                "SELECT 1 FROM custom_reference_styles WHERE user_id = ? AND style_id = ?",
                (user_id, style),
            ).fetchone()
        if row:
            candidate = CUSTOM_REFERENCE_FOLDER / str(user_id) / f"{custom_match.group(1)}.docx"
            if candidate.is_file():
                return candidate
        return None
    name = Path(style.strip()).name
    if not name.lower().endswith(".docx"):
        name += ".docx"
    candidate = REFERENCE_FOLDER / name
    if candidate.is_file():
        return candidate
    return REFERENCE_DOC if REFERENCE_DOC.exists() else None


def _validate_docx_template(data: bytes) -> None:
    if not data or len(data) > 20 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="DOCX templates must be 20 MB or smaller")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as package:
            entries = package.infolist()
            names = {entry.filename for entry in entries}
            if len(entries) > 4096 or sum(entry.file_size for entry in entries) > 100 * 1024 * 1024:
                raise HTTPException(status_code=413, detail="This DOCX template expands beyond the allowed size")
            required = {"[Content_Types].xml", "word/document.xml", "word/styles.xml"}
            if not required.issubset(names) or package.testzip() is not None:
                raise HTTPException(status_code=415, detail="Choose a valid Word DOCX template")
            content_types = package.read("[Content_Types].xml")
            document = package.read("word/document.xml")
            styles = package.read("word/styles.xml")
            content_root = ET.fromstring(content_types)
            document_root = ET.fromstring(document)
            styles_root = ET.fromstring(styles)
            has_main_document = any(
                node.attrib.get("PartName") == "/word/document.xml"
                and node.attrib.get("ContentType") == "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
                for node in content_root
            )
            if not has_main_document or not document_root.tag.endswith("document") or not styles_root.tag.endswith("styles"):
                raise HTTPException(status_code=415, detail="This file is not a valid Word document template")
    except (zipfile.BadZipFile, OSError, EOFError, RuntimeError, ET.ParseError) as exc:
        raise HTTPException(status_code=415, detail="Choose a valid Word DOCX template") from exc


def convert_md_file(
    file_bytes: bytes,
    filename: str,
    reference_doc: Path | None = None,
    assets: dict[str, tuple[str, bytes]] | None = None,
) -> str:
    """
    Save Markdown to a temporary file and convert it to DOCX with Pandoc.

    Supports:
    - Markdown
    - HTML tables (converted to real Word tables, incl. rowspan/colspan)
    - Mermaid diagrams
    - Graphviz diagrams (dot/graphviz fenced blocks)
    - TikZ/LaTeX diagrams (tikz fenced blocks, or full LaTeX sources)
    - Images
    - Math
    """

    if not filename.lower().endswith(".md"):
        raise ValueError("Only Markdown (.md) files are supported.")

    file_id = str(uuid.uuid4())

    job_dir = UPLOAD_FOLDER / file_id
    job_dir.mkdir(parents=True, exist_ok=True)

    html_path = job_dir / f"{file_id}.html"
    output_path = OUTPUT_FOLDER / f"{file_id}.docx"

    markdown = file_bytes.decode("utf-8")
    if assets:
        markdown = _rewrite_export_asset_references(markdown, assets, job_dir)

    # Tidy HTML tables (whitespace only)
    markdown = preprocess_markdown(markdown)

    # Mermaid -> PNG, replaced with standard Markdown image refs
    markdown = render_mermaid_blocks(markdown, job_dir)

    # Graphviz -> PNG, replaced with standard Markdown image refs
    markdown = render_graphviz_blocks(markdown, job_dir)

    # TikZ/LaTeX diagrams -> PNG, replaced with standard Markdown image refs
    markdown = render_tikz_blocks(markdown, job_dir)

    # Build one HTML document: Markdown chunks rendered to HTML,
    # raw <table> blocks preserved verbatim for the HTML reader to parse.
    try:
        html_document = markdown_to_html_document(markdown)
    except Exception:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise

    html_path.write_text(html_document, encoding="utf-8")

    extra_args = [
        "--standalone",
        "--mathml",
        "--wrap=none",
        f"--resource-path={job_dir}",
        "--highlight-style=tango",
    ]

    selected_reference = reference_doc if reference_doc and reference_doc.is_file() else (REFERENCE_DOC if REFERENCE_DOC.exists() else None)

    if selected_reference:
        extra_args.extend(["--reference-doc", str(selected_reference)])

    try:
        pypandoc.convert_file(
            str(html_path),
            "docx",
            format="html",
            outputfile=str(output_path),
            extra_args=extra_args,
        )
    except Exception:
        shutil.rmtree(job_dir, ignore_errors=True)
        output_path.unlink(missing_ok=True)
        raise

    shutil.rmtree(job_dir, ignore_errors=True)

    return str(output_path)


def render_mermaid_blocks(markdown: str, job_dir: Path) -> str:
    """Render Mermaid fenced blocks to PNG files and replace them with images."""
    pattern = r"```mermaid\s*\n([\s\S]*?)\n```"
    matches = list(re.finditer(pattern, markdown, flags=re.IGNORECASE))
    if not matches:
        return markdown

    mermaid_cli = shutil.which("mmdc") or shutil.which("mmdc.cmd")
    if not mermaid_cli:
        raise RuntimeError(
            "Mermaid diagrams require Mermaid CLI. Install it with: "
            "npm install --global @mermaid-js/mermaid-cli"
        )

    rendered = markdown
    # Puppeteer config (e.g. --no-sandbox for root users in Docker) shipped next to main.py.
    puppeteer_config = Path(__file__).resolve().parent / "puppeteer-config.json"
    cli_flags = []
    if puppeteer_config.exists():
        cli_flags += ["-p", str(puppeteer_config)]
    for index, match in reversed(list(enumerate(matches, start=1))):
        source_path = job_dir / f"diagram-{index}.mmd"
        image_path = job_dir / f"diagram-{index}.png"
        source_path.write_text(match.group(1).strip() + "\n", encoding="utf-8")
        try:
            subprocess.run(
                [mermaid_cli, *cli_flags, "-i", str(source_path), "-o", str(image_path), "--backgroundColor", "transparent"],
                check=True,
                capture_output=True,
                text=True,
            )
        except subprocess.CalledProcessError as exc:
            renderer_error = (exc.stderr or exc.stdout or "Mermaid CLI returned an unknown error.").strip()
            raise RuntimeError(f"Mermaid diagram {index} could not be rendered: {renderer_error}") from exc
        if not image_path.exists() or image_path.stat().st_size == 0:
            raise RuntimeError(f"Mermaid diagram {index} did not produce a PNG file.")
        image_reference = f"![Mermaid diagram](diagram-{index}.png)"
        rendered = rendered[: match.start()] + image_reference + rendered[match.end() :]
    return rendered


def render_graphviz_blocks(markdown: str, job_dir: Path) -> str:
    """Render Graphviz DOT fenced blocks to PNG files and replace them with images."""
    pattern = r"```(?:dot|graphviz)\s*\n([\s\S]*?)\n```"
    matches = list(re.finditer(pattern, markdown, flags=re.IGNORECASE))
    if not matches:
        return markdown

    graphviz_cli = shutil.which("dot") or shutil.which("dot.exe")
    if not graphviz_cli:
        raise RuntimeError(
            "Graphviz diagrams require the Graphviz 'dot' command. "
            "Install Graphviz and make sure dot is available on PATH."
        )

    rendered = markdown
    for index, match in reversed(list(enumerate(matches, start=1))):
        source_path = job_dir / f"graphviz-{index}.dot"
        image_path = job_dir / f"graphviz-{index}.png" 
        source_path.write_text(match.group(1).strip() + "\n", encoding="utf-8")
        
        try:
            subprocess.run(
                # Keep Graphviz's default `dot` engine to match the live SVG preview.
                [graphviz_cli, "-Tpng", "-Gdpi=300", str(source_path), "-o", str(image_path)],
                check=True,
                capture_output=True,
                text=True,
            )
        except subprocess.CalledProcessError as exc:
            renderer_error = (exc.stderr or exc.stdout or "Graphviz returned an unknown error.").strip()
            raise RuntimeError(f"Graphviz diagram {index} could not be rendered: {renderer_error}") from exc
        
        if not image_path.exists() or image_path.stat().st_size == 0:
            raise RuntimeError(f"Graphviz diagram {index} did not produce a PNG file.")

        image_reference = f"![Graphviz diagram](graphviz-{index}.png)"
        rendered = rendered[: match.start()] + image_reference + rendered[match.end() :]
        
    return rendered


# Preamble for TikZ fences that do not ship a complete LaTeX document.
# The standalone class crops the PDF to the picture's real bounding box, so
# no manual whitespace trimming is needed. Kept deliberately simple: str
# concatenation instead of .format(), because LaTeX braces fight % formatting.
TIKZ_PREAMBLE = (
    "\\documentclass[tikz,border=8pt]{standalone}\n"
    "\\usepackage{pgfplots,pgfplotstable}\n"
    "\\pgfplotsset{compat=newest}\n"
    "\\usetikzlibrary{arrows.meta,calc,chains,decorations.pathmorphing,"
    "decorations.pathreplacing,fit,matrix,positioning,patterns,quotes,angles,"
    "backgrounds,shapes.geometric,shapes.misc}\n"
)

TIKZ_PATTERN = r"```(?:tikz|latex-diagram|pgfplots)\s*\n([\s\S]*?)\n```"

# \usepackage[options]{pkg} / \usetikzlibrary{libs}, including multi-line braces.
TIKZ_DIRECTIVE_RE = re.compile(
    r"\\(?:usepackage(?:\[[^\]]*\])?|usetikzlibrary|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]|\{[^{}]*\})*\}",
    re.DOTALL,
)


def _latex_log_error(log_path: Path) -> str:
    """Extract the first fatal LaTeX error lines from a .log file, for error messages."""
    try:
        text = log_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    # -file-line-error produces "file.tex:12: Error text", classic mode "! ...",
    # and continuation lines are indented below them.
    fatal: list[str] = []
    for line in text.splitlines():
        if line.startswith("!") or re.match(r"^[^! \t\n][^\n]*?:\d+: ", line):
            fatal.append(line.strip())
        elif fatal and line.startswith(("  ", "\t")):
            if line.strip() and len(fatal) < 10:
                fatal.append(line.strip())
        elif fatal:
            break
    if not fatal:
        return ""
    return "\n".join(fatal[:10])


def _compile_tikz_png(source: str, output_image: Path, index: int) -> None:
    """
    Compile one TikZ diagram source to a PNG file.

    Accepts either a bare ``tikzpicture``/LaTeX snippet (wrapped automatically
    in a standalone document) or a complete document with its own
    ``\\documentclass``. Compiles with xelatex into an isolated working directory
    and rasterizes the cropped PDF with pdftoppm.
    """
    latex_engine = shutil.which("xelatex") or shutil.which("pdflatex")
    if not latex_engine:
        raise RuntimeError(
            "TikZ diagrams require a LaTeX engine with TeX Live TikZ support. "
            "Install TeX Live and make sure xelatex is available on PATH "
            "(apt install texlive-latex-extra texlive-pictures texlive-xetex)."
        )
    raster_cli = shutil.which("pdftoppm") or shutil.which("pdftoppm.exe")
    if not raster_cli:
        raise RuntimeError(
            "TikZ diagrams require the 'pdftoppm' command (poppler-utils) to "
            "convert the compiled PDF into an image."
        )

    work_dir = output_image.parent / f"tikz-work-{output_image.stem}"
    work_dir.mkdir(parents=True, exist_ok=True)
    if re.search(r"\\(?:input|include)\b", source):
        raise RuntimeError(
            "TikZ diagrams must be self-contained: \\input/\\include of external "
            ".tex files is not supported. Paste the complete tikzpicture code "
            "directly into the fence instead."
        )
    tex_path = work_dir / "diagram.tex"
    if "\\documentclass" in source:
        tex_source = source
    else:
        # Snippets may carry their own \usepackage/\usetikzlibrary lines; those
        # are only valid in the LaTeX preamble, so hoist them out of the body.
        preamble_additions = "".join(match.group(0) + "\n" for match in TIKZ_DIRECTIVE_RE.finditer(source))
        body = TIKZ_DIRECTIVE_RE.sub("", source).strip()
        tex_source = (
            TIKZ_PREAMBLE
            + preamble_additions
            + "\n\\begin{document}\n"
            + body
            + "\n\\end{document}\n"
        )
    tex_path.write_text(tex_source, encoding="utf-8")

    latex_args = [
        "-interaction=nonstopmode",
        "-halt-on-error",
        "-file-line-error",
        "diagram.tex",
    ]
    try:
        subprocess.run(
            [latex_engine, *latex_args],
            cwd=work_dir,
            check=True,
            capture_output=True,
            text=True,
            timeout=120,
        )
        subprocess.run(
            [raster_cli, "-png", "-r", "300", "-singlefile", str(work_dir / "diagram.pdf"), str(output_image.with_suffix(""))],
            check=True,
            capture_output=True,
            text=True,
            timeout=120,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"TikZ diagram {index} took too long to compile (over 2 minutes).") from exc
    except subprocess.CalledProcessError as exc:
        renderer_error = _latex_log_error(tex_path.with_suffix(".log")) or (
            exc.stderr or exc.stdout or "LaTeX returned an unknown error."
        ).strip()
        raise RuntimeError(f"TikZ diagram {index} could not be compiled: {renderer_error}") from exc
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)

    if not output_image.exists() or output_image.stat().st_size == 0:
        raise RuntimeError(f"TikZ diagram {index} did not produce a PNG file.")


def render_tikz_blocks(markdown: str, job_dir: Path) -> str:
    """Render TikZ/LaTeX fenced blocks to PNG files and replace them with images."""
    matches = list(re.finditer(TIKZ_PATTERN, markdown, flags=re.IGNORECASE))
    if not matches:
        return markdown

    rendered = markdown
    for index, match in reversed(list(enumerate(matches, start=1))):
        source = match.group(1).strip()
        _compile_tikz_png(source, job_dir / f"tikz-{index}.png", index)
        image_reference = f"![TikZ diagram](tikz-{index}.png)"
        rendered = rendered[: match.start()] + image_reference + rendered[match.end() :]

    return rendered


@app.post("/api/render-tikz")
def render_tikz_preview(payload: TikzPreviewRequest, _user=Depends(current_user)):
    """Render one TikZ/LaTeX diagram source to a data-URL PNG for the live preview."""
    with tempfile.TemporaryDirectory(prefix="mdtodocx-tikz-") as temp_dir:
        output_image = Path(temp_dir) / "tikz.png"
        try:
            _compile_tikz_png(payload.source, output_image, 1)
        except RuntimeError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        encoded = base64.b64encode(output_image.read_bytes()).decode("ascii")
    return {"image": f"data:image/png;base64,{encoded}"}


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/auth/me")
def auth_me(user=Depends(current_user)):
    email = user["email"] or user["username"]
    return {"id": user["id"], "email": email, "username": email, "is_admin": bool(user["is_admin"])}


@app.post("/api/auth/check-email")
def check_email(payload: EmailLookup):
    email = _normalize_email(payload.email)
    with get_db() as connection:
        exists = connection.execute("SELECT 1 FROM users WHERE email = ? OR username = ?", (email, email)).fetchone() is not None
    return {"email": email, "exists": exists}


@app.post("/api/auth/register")
def register(payload: RegisterCredentials, response: Response):
    email = _normalize_email(payload.email)
    with get_db() as connection:
        existing = connection.execute("SELECT * FROM users WHERE email = ? OR username = ?", (email, email)).fetchone()
        if existing:
            if existing["is_blocked"]:
                raise HTTPException(status_code=403, detail="This account has been blocked")
            if not _password_matches(payload.password, existing["password_hash"]):
                raise HTTPException(status_code=401, detail="This email is already registered. Enter its password to log in.")
            _create_session(response, existing["id"])
            return {"id": existing["id"], "email": email, "username": email, "is_admin": bool(existing["is_admin"])}
        is_first = connection.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
        try:
            cursor = connection.execute(
                "INSERT INTO users (username, email, password_hash, is_admin) VALUES (?, ?, ?, ?)",
                (email, email, _password_hash(payload.password), int(is_first)),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail="This email is already registered") from exc
        user_id = cursor.lastrowid
    _create_session(response, user_id)
    return {"id": user_id, "email": email, "username": email, "is_admin": is_first}


@app.post("/api/auth/login")
def login(payload: LoginCredentials, response: Response):
    email = _normalize_email(payload.email)
    with get_db() as connection:
        user = connection.execute("SELECT * FROM users WHERE email = ? OR username = ?", (email, email)).fetchone()
    if not user or not _password_matches(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    if user["is_blocked"]:
        raise HTTPException(status_code=403, detail="This account has been blocked")
    _create_session(response, user["id"])
    account_email = user["email"] or user["username"]
    return {"id": user["id"], "email": account_email, "username": account_email, "is_admin": bool(user["is_admin"])}


@app.post("/api/auth/logout")
def logout(response: Response, session_cookie: str | None = Cookie(default=None, alias=SESSION_COOKIE)):
    if session_cookie:
        with get_db() as connection:
            connection.execute("DELETE FROM sessions WHERE id_hash = ?", (_session_hash(session_cookie),))
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"status": "logged_out"}


@app.get("/api/admin/users")
def admin_users(_admin=Depends(admin_user)):
    with get_db() as connection:
        return [dict(row) for row in connection.execute("SELECT id, username, email, is_admin, is_blocked, created_at FROM users ORDER BY id").fetchall()]


@app.patch("/api/admin/users/{user_id}")
def set_user_blocked(user_id: int, payload: UserAction, admin=Depends(admin_user)):
    if user_id == admin["id"]:
        raise HTTPException(status_code=400, detail="You cannot block your own account")
    with get_db() as connection:
        result = connection.execute("UPDATE users SET is_blocked = ? WHERE id = ?", (int(payload.blocked), user_id))
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="User not found")
        if payload.blocked:
            connection.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    return {"status": "updated"}


@app.delete("/api/admin/users/{user_id}")
def delete_user(user_id: int, admin=Depends(admin_user)):
    if user_id == admin["id"]:
        raise HTTPException(status_code=400, detail="You cannot delete your own account")
    with get_db() as connection:
        result = connection.execute("DELETE FROM users WHERE id = ?", (user_id,))
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="User not found")
    shutil.rmtree(CUSTOM_REFERENCE_FOLDER / str(user_id), ignore_errors=True)
    return {"status": "deleted"}


@app.get("/api/notes")
def list_notes(user=Depends(current_user)):
    with get_db() as connection:
        return [dict(row) for row in connection.execute(
            "SELECT * FROM notes WHERE user_id = ? ORDER BY updated_at DESC, id DESC", (user["id"],)
        ).fetchall()]


ASSET_REFERENCE_RE = re.compile(r"markdoc-asset://([A-Za-z0-9_-]{16,80})")
ASSET_DRAFT_ID_RE = re.compile(r"^[A-Za-z0-9-]{16,80}$")
ASSET_CODE_RE = re.compile(r"```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`+[^`\n]*?`+")
MAX_PASTED_IMAGE_BYTES = 8 * 1024 * 1024
MAX_EXPORT_IMAGE_BYTES = 64 * 1024 * 1024
ASSET_MIME_EXTENSIONS = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}


def _rewrite_export_asset_references(markdown: str, assets: dict[str, tuple[str, bytes]], job_dir: Path) -> str:
    # Keep code examples untouched while rewriting both Markdown and HTML image references.
    block_tokens = []

    def protect_code(match: re.Match[str]) -> str:
        block_tokens.append(match.group(0))
        return f"\x00EXPORTCODE{len(block_tokens) - 1}\x00"

    source = ASSET_CODE_RE.sub(protect_code, markdown)
    filenames: dict[str, str] = {}
    for asset_id, (mime_type, data) in assets.items():
        extension = ASSET_MIME_EXTENSIONS.get(mime_type)
        if not extension:
            raise RuntimeError("An image in this document has an unsupported type.")
        filename = f"markdoc-image-{asset_id}.{extension}"
        (job_dir / filename).write_bytes(data)
        filenames[asset_id] = filename
    for asset_id, filename in filenames.items():
        source = source.replace(f"markdoc-asset://{asset_id}", filename)
    return re.sub(r"\x00EXPORTCODE(\d+)\x00", lambda match: block_tokens[int(match.group(1))], source)


def _asset_references(markdown: str) -> list[str]:
    source = ASSET_CODE_RE.sub("", markdown or "")
    return list(dict.fromkeys(ASSET_REFERENCE_RE.findall(source)))


def _validate_asset_references(connection, references: list[str], user_id: int, *, note_id: int | None = None, draft_id: str | None = None) -> None:
    if not references:
        return
    if (note_id is None) == (draft_id is None):
        raise HTTPException(status_code=400, detail="Image references need a valid note or draft")
    if draft_id is not None and not ASSET_DRAFT_ID_RE.fullmatch(draft_id):
        raise HTTPException(status_code=400, detail="Invalid local draft id")
    placeholders = ",".join("?" for _ in references)
    rows = connection.execute(
        f"SELECT id, note_id, draft_id FROM note_assets WHERE user_id = ? AND id IN ({placeholders})",
        (user_id, *references),
    ).fetchall()
    owned = {row["id"]: row for row in rows}
    for asset_id in references:
        row = owned.get(asset_id)
        matches_scope = row and (row["note_id"] == note_id if note_id is not None else row["note_id"] is None and row["draft_id"] == draft_id)
        if not matches_scope:
            raise HTTPException(status_code=400, detail="An image in this note is missing or no longer belongs to it. Paste the image again.")


def _validate_draft_save_references(connection, references: list[str], user_id: int, draft_id: str, note_id: int) -> None:
    if not ASSET_DRAFT_ID_RE.fullmatch(draft_id):
        raise HTTPException(status_code=400, detail="Invalid local draft id")
    for asset_id in references:
        row = connection.execute(
            "SELECT note_id, draft_id FROM note_assets WHERE id = ? AND user_id = ?", (asset_id, user_id)
        ).fetchone()
        matches_scope = row and (row["note_id"] == note_id or row["note_id"] is None and row["draft_id"] == draft_id)
        if not matches_scope:
            raise HTTPException(status_code=400, detail="An image in this note is missing or no longer belongs to it. Paste the image again.")


def _image_signature_matches(mime_type: str, data: bytes) -> bool:
    if mime_type == "image/png":
        return data.startswith(b"\x89PNG\r\n\x1a\n")
    if mime_type == "image/jpeg":
        return data.startswith(b"\xff\xd8\xff")
    if mime_type == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    return False


@app.post("/api/assets")
def create_note_asset(payload: ImageAssetRequest, user=Depends(current_user)):
    if (payload.note_id is None) == (payload.draft_id is None):
        raise HTTPException(status_code=400, detail="Choose the note or local draft that owns this image")
    if payload.draft_id is not None and not ASSET_DRAFT_ID_RE.fullmatch(payload.draft_id):
        raise HTTPException(status_code=400, detail="Invalid local draft id")
    try:
        image_data = base64.b64decode(payload.data, validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(status_code=400, detail="The clipboard image data is invalid") from None
    if not image_data or len(image_data) > MAX_PASTED_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Each pasted image must be 8 MB or smaller")
    if not _image_signature_matches(payload.mime_type, image_data):
        raise HTTPException(status_code=415, detail="Only valid PNG, JPEG, and WebP images can be pasted")

    asset_id = secrets.token_hex(24)
    with get_db() as connection:
        if payload.note_id is not None and not connection.execute(
            "SELECT 1 FROM notes WHERE id = ? AND user_id = ?", (payload.note_id, user["id"])
        ).fetchone():
            raise HTTPException(status_code=404, detail="Note not found")
        asset_note_id = payload.note_id
        asset_draft_id = payload.draft_id
        if asset_note_id is None:
            saved_draft = connection.execute(
                "SELECT id FROM notes WHERE user_id = ? AND local_draft_id = ?", (user["id"], payload.draft_id)
            ).fetchone()
            if saved_draft:
                asset_note_id = saved_draft["id"]
                asset_draft_id = None
        count_query = "SELECT COUNT(*) FROM note_assets WHERE user_id = ? AND note_id = ?" if asset_note_id is not None else "SELECT COUNT(*) FROM note_assets WHERE user_id = ? AND note_id IS NULL AND draft_id = ?"
        scope_id = asset_note_id if asset_note_id is not None else asset_draft_id
        asset_count = connection.execute(count_query, (user["id"], scope_id)).fetchone()[0]
        if asset_count >= 100:
            raise HTTPException(status_code=413, detail="This note has reached the 100-image limit")
        connection.execute("DELETE FROM note_assets WHERE note_id IS NULL AND created_at < datetime('now', '-7 days')")
        connection.execute(
            "INSERT INTO note_assets (id, user_id, note_id, draft_id, mime_type, byte_size, original_filename, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (asset_id, user["id"], asset_note_id, asset_draft_id, payload.mime_type, len(image_data), payload.filename, image_data),
        )
    return {"id": asset_id, "mime_type": payload.mime_type, "byte_size": len(image_data)}


@app.get("/api/assets/{asset_id}")
def read_note_asset(asset_id: str, note_id: int | None = None, draft_id: str | None = None, user=Depends(current_user)):
    if (note_id is None) == (draft_id is None):
        raise HTTPException(status_code=400, detail="An image must be requested in its note or draft context")
    if not re.fullmatch(r"[a-f0-9]{48}", asset_id):
        raise HTTPException(status_code=404, detail="Image not found")
    if draft_id is not None and not ASSET_DRAFT_ID_RE.fullmatch(draft_id):
        raise HTTPException(status_code=404, detail="Image not found")
    with get_db() as connection:
        if note_id is not None:
            row = connection.execute(
                "SELECT mime_type, data FROM note_assets WHERE id = ? AND user_id = ? AND note_id = ?",
                (asset_id, user["id"], note_id),
            ).fetchone()
        else:
            row = connection.execute(
                "SELECT mime_type, data FROM note_assets WHERE id = ? AND user_id = ? AND note_id IS NULL AND draft_id = ?",
                (asset_id, user["id"], draft_id),
            ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Image not found in this note")
    return Response(content=row["data"], media_type=row["mime_type"], headers={"Cache-Control": "private, max-age=3600"})


@app.post("/api/notes")
def create_note(payload: NoteRequest, user=Depends(current_user)):
    with get_db() as connection:
        references = _asset_references(payload.markdown)
        note_id = None
        if payload.draft_id:
            existing = connection.execute(
                "SELECT id FROM notes WHERE user_id = ? AND local_draft_id = ?", (user["id"], payload.draft_id)
            ).fetchone()
            note_id = existing["id"] if existing else None
        if note_id is not None:
            _validate_draft_save_references(connection, references, user["id"], payload.draft_id, note_id)
            connection.execute(
                "UPDATE notes SET title = ?, markdown = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?",
                (payload.title.strip() or "Untitled note", payload.markdown, note_id, user["id"]),
            )
        else:
            _validate_asset_references(connection, references, user["id"], draft_id=payload.draft_id)
            cursor = connection.execute(
                "INSERT INTO notes (user_id, title, markdown, local_draft_id) VALUES (?, ?, ?, ?)",
                (user["id"], payload.title.strip() or "Untitled note", payload.markdown, payload.draft_id),
            )
            note_id = cursor.lastrowid
        if payload.draft_id:
            connection.execute(
                "UPDATE note_assets SET note_id = ?, draft_id = NULL WHERE user_id = ? AND note_id IS NULL AND draft_id = ?",
                (note_id, user["id"], payload.draft_id),
            )
        if references:
            placeholders = ",".join("?" for _ in references)
            connection.execute(
                f"DELETE FROM note_assets WHERE user_id = ? AND note_id = ? AND id NOT IN ({placeholders})",
                (user["id"], note_id, *references),
            )
        else:
            connection.execute("DELETE FROM note_assets WHERE user_id = ? AND note_id = ?", (user["id"], note_id))
        row = connection.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
    return dict(row)


@app.put("/api/notes/{note_id}")
def update_note(note_id: int, payload: NoteRequest, user=Depends(current_user)):
    title = payload.title.strip() or "Untitled note"
    with get_db() as connection:
        if not connection.execute("SELECT 1 FROM notes WHERE id = ? AND user_id = ?", (note_id, user["id"])).fetchone():
            raise HTTPException(status_code=404, detail="Note not found")
        references = _asset_references(payload.markdown)
        _validate_asset_references(connection, references, user["id"], note_id=note_id)
        connection.execute(
            "UPDATE notes SET title = ?, markdown = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?",
            (title, payload.markdown, note_id, user["id"]),
        )
        if references:
            placeholders = ",".join("?" for _ in references)
            connection.execute(f"DELETE FROM note_assets WHERE user_id = ? AND note_id = ? AND id NOT IN ({placeholders})", (user["id"], note_id, *references))
        else:
            connection.execute("DELETE FROM note_assets WHERE user_id = ? AND note_id = ?", (user["id"], note_id))
        row = connection.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
    return dict(row)


@app.delete("/api/notes/{note_id}")
def delete_note(note_id: int, user=Depends(current_user)):
    with get_db() as connection:
        result = connection.execute("DELETE FROM notes WHERE id = ? AND user_id = ?", (note_id, user["id"]))
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="Note not found")
    return {"status": "deleted"}


def _owned_folder(connection, folder_id: int, user_id: int):
    row = connection.execute("SELECT * FROM folders WHERE id = ? AND user_id = ?", (folder_id, user_id)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Folder not found")
    return row


def _validate_folder_parent(connection, parent_id: int | None, user_id: int, folder_id: int | None = None):
    if parent_id is None:
        return
    _owned_folder(connection, parent_id, user_id)
    if folder_id is not None:
        descendants = connection.execute("""WITH RECURSIVE tree(id) AS (
            SELECT id FROM folders WHERE id = ? AND user_id = ?
            UNION ALL SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id WHERE f.user_id = ?
        ) SELECT id FROM tree""", (folder_id, user_id, user_id)).fetchall()
        if parent_id == folder_id or parent_id in {row[0] for row in descendants}:
            raise HTTPException(status_code=400, detail="A folder cannot be moved inside itself")


@app.get("/api/folders")
def list_folders(user=Depends(current_user)):
    with get_db() as connection:
        return [dict(row) for row in connection.execute(
            "SELECT * FROM folders WHERE user_id = ? ORDER BY name COLLATE NOCASE, id", (user["id"],)
        ).fetchall()]


@app.post("/api/folders")
def create_folder(payload: FolderRequest, user=Depends(current_user)):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Folder name is required")
    with get_db() as connection:
        _validate_folder_parent(connection, payload.parent_id, user["id"])
        if connection.execute("SELECT 1 FROM folders WHERE user_id = ? AND parent_id IS ? AND name = ? COLLATE NOCASE", (user["id"], payload.parent_id, name)).fetchone():
            raise HTTPException(status_code=409, detail="A folder with that name already exists here")
        cursor = connection.execute("INSERT INTO folders (user_id, name, parent_id) VALUES (?, ?, ?)", (user["id"], name, payload.parent_id))
        return dict(connection.execute("SELECT * FROM folders WHERE id = ?", (cursor.lastrowid,)).fetchone())


@app.put("/api/folders/{folder_id}")
def update_folder(folder_id: int, payload: FolderRequest, user=Depends(current_user)):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Folder name is required")
    with get_db() as connection:
        _owned_folder(connection, folder_id, user["id"])
        _validate_folder_parent(connection, payload.parent_id, user["id"], folder_id)
        if connection.execute("SELECT 1 FROM folders WHERE user_id = ? AND id <> ? AND parent_id IS ? AND name = ? COLLATE NOCASE", (user["id"], folder_id, payload.parent_id, name)).fetchone():
            raise HTTPException(status_code=409, detail="A folder with that name already exists here")
        connection.execute("UPDATE folders SET name = ?, parent_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (name, payload.parent_id, folder_id))
        return dict(connection.execute("SELECT * FROM folders WHERE id = ?", (folder_id,)).fetchone())


@app.delete("/api/folders/{folder_id}")
def delete_folder(folder_id: int, user=Depends(current_user)):
    with get_db() as connection:
        _owned_folder(connection, folder_id, user["id"])
        connection.execute("""WITH RECURSIVE folder_tree(id) AS (
            SELECT id FROM folders WHERE id = ? AND user_id = ?
            UNION ALL
            SELECT child.id FROM folders child JOIN folder_tree parent ON child.parent_id = parent.id
            WHERE child.user_id = ?
        ) DELETE FROM notes WHERE user_id = ? AND folder_id IN (SELECT id FROM folder_tree)""",
            (folder_id, user["id"], user["id"], user["id"]))
        connection.execute("""WITH RECURSIVE folder_tree(id) AS (
            SELECT id FROM folders WHERE id = ? AND user_id = ?
            UNION ALL
            SELECT child.id FROM folders child JOIN folder_tree parent ON child.parent_id = parent.id
            WHERE child.user_id = ?
        ) DELETE FROM folders WHERE user_id = ? AND id IN (SELECT id FROM folder_tree)""",
            (folder_id, user["id"], user["id"], user["id"]))
    return {"status": "deleted"}


@app.patch("/api/notes/{note_id}/star")
def set_note_star(note_id: int, payload: StarRequest, user=Depends(current_user)):
    with get_db() as connection:
        result = connection.execute("UPDATE notes SET starred = ? WHERE id = ? AND user_id = ?", (int(payload.starred), note_id, user["id"]))
        if not result.rowcount:
            raise HTTPException(status_code=404, detail="Note not found")
        return dict(connection.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone())


@app.patch("/api/notes/{note_id}/folder")
def set_note_folder(note_id: int, payload: FolderAssignment, user=Depends(current_user)):
    with get_db() as connection:
        if payload.folder_id is not None:
            _owned_folder(connection, payload.folder_id, user["id"])
        result = connection.execute("UPDATE notes SET folder_id = ? WHERE id = ? AND user_id = ?", (payload.folder_id, note_id, user["id"]))
        if not result.rowcount:
            raise HTTPException(status_code=404, detail="Note not found")
        return dict(connection.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone())


@app.post("/api/notes/{note_id}/open")
def mark_note_open(note_id: int, user=Depends(current_user)):
    with get_db() as connection:
        result = connection.execute("UPDATE notes SET last_opened_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?", (note_id, user["id"]))
        if not result.rowcount:
            raise HTTPException(status_code=404, detail="Note not found")
    return {"status": "opened"}


@app.get("/api/reference-styles")
def list_reference_styles(user=Depends(current_user)):
    """Available reference templates (docx file names in the references folder)."""
    styles = [{"id": style_id, "name": style_id, "custom": False} for style_id in available_reference_styles()]
    with get_db() as connection:
        styles.extend(dict(row) | {"custom": True} for row in connection.execute(
            "SELECT style_id AS id, name FROM custom_reference_styles WHERE user_id = ? ORDER BY name COLLATE NOCASE",
            (user["id"],),
        ))
    return {"styles": styles}


def _clean_reference_name(value: str) -> str:
    name = re.sub(r"[\x00-\x1f\x7f]", "", value).strip()
    if not name:
        raise HTTPException(status_code=422, detail="A template name is required")
    return name[:60]


@app.post("/api/reference-styles")
def upload_reference_style(payload: CustomReferenceStyleUpload, user=Depends(current_user)):
    if Path(payload.filename).suffix.lower() != ".docx":
        raise HTTPException(status_code=415, detail="Upload a .docx reference template")
    try:
        data = base64.b64decode(payload.data, validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(status_code=400, detail="The template upload is invalid") from None
    _validate_docx_template(data)
    name = _clean_reference_name(payload.name)
    if name.casefold() in {style.casefold() for style in available_reference_styles()}:
        raise HTTPException(status_code=409, detail="A bundled template already uses that name")
    style_token = secrets.token_hex(16)
    style_id = f"custom-{style_token}"
    user_folder = CUSTOM_REFERENCE_FOLDER / str(user["id"])
    user_folder.mkdir(parents=True, exist_ok=True)
    destination = user_folder / f"{style_token}.docx"
    temporary = user_folder / f".{style_token}.upload"
    try:
        with get_db() as connection:
            if connection.execute(
                "SELECT 1 FROM custom_reference_styles WHERE user_id = ? AND name = ? COLLATE NOCASE",
                (user["id"], name),
            ).fetchone():
                raise HTTPException(status_code=409, detail="A template with that name already exists")
            temporary.write_bytes(data)
            temporary.replace(destination)
            connection.execute(
                "INSERT INTO custom_reference_styles (style_id, user_id, name) VALUES (?, ?, ?)",
                (style_id, user["id"], name),
            )
    except Exception:
        temporary.unlink(missing_ok=True)
        destination.unlink(missing_ok=True)
        raise
    return {"id": style_id, "name": name, "custom": True}


@app.put("/api/reference-styles/{style_id}")
def rename_reference_style(style_id: str, payload: CustomReferenceStyleRename, user=Depends(current_user)):
    if not re.fullmatch(r"custom-[a-f0-9]{32}", style_id):
        raise HTTPException(status_code=404, detail="Custom template not found")
    name = _clean_reference_name(payload.name)
    if name.casefold() in {style.casefold() for style in available_reference_styles()}:
        raise HTTPException(status_code=409, detail="A bundled template already uses that name")
    with get_db() as connection:
        if connection.execute(
            "SELECT 1 FROM custom_reference_styles WHERE user_id = ? AND name = ? COLLATE NOCASE AND style_id <> ?",
            (user["id"], name, style_id),
        ).fetchone():
            raise HTTPException(status_code=409, detail="A template with that name already exists")
        result = connection.execute(
            "UPDATE custom_reference_styles SET name = ? WHERE user_id = ? AND style_id = ?",
            (name, user["id"], style_id),
        )
        if not result.rowcount:
            raise HTTPException(status_code=404, detail="Custom template not found")
    return {"id": style_id, "name": name, "custom": True}


@app.delete("/api/reference-styles/{style_id}")
def delete_reference_style(style_id: str, user=Depends(current_user)):
    match = re.fullmatch(r"custom-([a-f0-9]{32})", style_id)
    if not match:
        raise HTTPException(status_code=404, detail="Custom template not found")
    with get_db() as connection:
        result = connection.execute(
            "DELETE FROM custom_reference_styles WHERE user_id = ? AND style_id = ?",
            (user["id"], style_id),
        )
        if not result.rowcount:
            raise HTTPException(status_code=404, detail="Custom template not found")
    (CUSTOM_REFERENCE_FOLDER / str(user["id"]) / f"{match.group(1)}.docx").unlink(missing_ok=True)
    return {"status": "deleted"}


@app.get("/api/settings")
def get_user_settings(user=Depends(current_user)):
    with get_db() as connection:
        row = connection.execute("SELECT settings_json FROM user_preferences WHERE user_id = ?", (user["id"],)).fetchone()
    try:
        stored = json.loads(row["settings_json"]) if row else {}
    except (TypeError, json.JSONDecodeError):
        stored = {}
    if not isinstance(stored, dict):
        stored = {}
    return {"settings": normalize_user_settings(stored, user["id"])}


@app.put("/api/settings")
def update_user_settings(payload: SettingsRequest, user=Depends(current_user)):
    settings = normalize_user_settings(payload.settings, user["id"])
    with get_db() as connection:
        connection.execute("""INSERT INTO user_preferences (user_id, settings_json, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = CURRENT_TIMESTAMP""",
            (user["id"], json.dumps(settings, separators=(",", ":"))))
    return {"settings": settings}


@app.get("/api/skills")
def list_skills(_user=Depends(current_user)):
    skills = []
    for meta in BUNDLED_SKILLS:
        skill_path = SKILLS_FOLDER / meta["id"] / "SKILL.md"
        if skill_path.is_file():
            skills.append(dict(meta))
    return {"skills": skills}


@app.get("/api/skills/{skill_id}")
def download_skill(skill_id: str, _user=Depends(current_user)):
    if skill_id not in BUNDLED_SKILL_MAP:
        raise HTTPException(status_code=404, detail="Skill not found")
    skill_path = SKILLS_FOLDER / skill_id / "SKILL.md"
    if not skill_path.is_file():
        raise HTTPException(status_code=404, detail="Skill file is missing")
    return Response(
        content=skill_path.read_text(encoding="utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{skill_id}-SKILL.md"'},
    )


@app.post("/api/export")
def export_document(payload: ExportRequest, user=Depends(current_user)):
    filename = Path(payload.filename).name
    if not filename.lower().endswith(".md"):
        filename += ".md"
    style_ids = available_reference_styles(user["id"])
    if payload.reference not in style_ids:
        raise HTTPException(
            status_code=400,
            detail="Unknown reference style. Available: " + ", ".join(style_ids),
        )
    reference_doc = resolve_reference_doc(payload.reference, user["id"])
    if payload.reference.startswith("custom-") and reference_doc is None:
        raise HTTPException(status_code=404, detail="Custom reference template file is missing")
    references = _asset_references(payload.markdown)
    assets: dict[str, tuple[str, bytes]] = {}
    if references:
        with get_db() as connection:
            _validate_asset_references(
                connection,
                references,
                user["id"],
                note_id=payload.note_id,
                draft_id=payload.draft_id,
            )
            placeholders = ",".join("?" for _ in references)
            total_bytes = connection.execute(
                f"SELECT COALESCE(SUM(byte_size), 0) FROM note_assets WHERE user_id = ? AND id IN ({placeholders})",
                (user["id"], *references),
            ).fetchone()[0]
            if total_bytes > MAX_EXPORT_IMAGE_BYTES:
                raise HTTPException(status_code=413, detail="Images in this export exceed the 64 MB limit")
            rows = connection.execute(
                f"SELECT id, mime_type, data FROM note_assets WHERE user_id = ? AND id IN ({placeholders})",
                (user["id"], *references),
            ).fetchall()
            assets = {row["id"]: (row["mime_type"], row["data"]) for row in rows}
    try:
        output_path = convert_md_file(
            payload.markdown.encode("utf-8"),
            filename,
            reference_doc,
            assets,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail="Could not write the temporary document.") from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        detail = "Pandoc could not convert this Markdown. Make sure Pandoc is installed and available on PATH."
        raise HTTPException(status_code=500, detail=detail) from exc

    download_name = Path(filename).stem or "document"
    return FileResponse(
        output_path,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename=f"{download_name}.docx",
        background=BackgroundTask(_cleanup_files, output_path),
    )


def _cleanup_files(output_path: str) -> None:
    Path(output_path).unlink(missing_ok=True)


if FRONTEND_DIST.exists():
    from fastapi.staticfiles import StaticFiles

    app.mount("/", StaticFiles(directory=FRONTEND_DIST, html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
