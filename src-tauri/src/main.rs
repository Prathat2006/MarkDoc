#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod export;

use axum::{
    body::Body,
    extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post, put},
    Json, Router,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use pbkdf2::pbkdf2_hmac;
use rand::{rngs::OsRng, RngCore};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    net::SocketAddr,
    path::{Path as FsPath, PathBuf},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::net::TcpListener;
use tower_http::services::{ServeDir, ServeFile};

const SESSION_COOKIE: &str = "mdtodocx_session";
const SESSION_TTL_SECONDS: i64 = 60 * 60 * 24 * 14;
const SESSION_MAX_TTL_SECONDS: i64 = 60 * 60 * 24 * 90;
const PBKDF2_ROUNDS: u32 = 310_000;
const MCP_USER_HEADER: &str = "x-markdoc-mcp-user";

const BUNDLED_SKILLS: &[(&str, &str, &str)] = &[
    (
        "markdoc-notes",
        "MarkDoc Notes",
        "Search before creating, organize folders, edit safely with replace_in_note, and confirm before deleting.",
    ),
    (
        "markdoc-export",
        "MarkDoc Export",
        "Select reference styles, follow MarkDoc Markdown rules (fenced code, TikZ, HTML tables), and export DOCX cleanly.",
    ),
];

fn skills_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("skills"))
    } else {
        Ok(app
            .path()
            .resource_dir()
            .map_err(|error| error.to_string())?
            .join("skills"))
    }
}

fn user_home_directory() -> Result<PathBuf, String> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| "Could not determine the user home directory.".into())
}

#[tauri::command]
fn install_skill(app: tauri::AppHandle, skill_id: String, agent: String) -> Result<String, String> {
    if !BUNDLED_SKILLS.iter().any(|(id, _, _)| *id == skill_id) {
        return Err(format!("Unknown skill: {skill_id}"));
    }
    let home = user_home_directory()?;
    let target_root = match agent.as_str() {
        "claude" => home.join(".claude").join("skills"),
        "opencode" => home.join(".config").join("opencode").join("skills"),
        "codex" => home.join(".agents").join("skills"),
        _ => return Err(format!("Unsupported agent target: {agent}")),
    };
    let source_path = skills_directory(&app)?.join(&skill_id).join("SKILL.md");
    if !source_path.is_file() {
        return Err(format!(
            "Bundled skill file is missing: {}",
            source_path.display()
        ));
    }
    let contents = fs::read_to_string(&source_path)
        .map_err(|error| format!("Could not read skill file: {error}"))?;
    let destination_dir = target_root.join(&skill_id);
    fs::create_dir_all(&destination_dir)
        .map_err(|error| format!("Could not create {}: {error}", destination_dir.display()))?;
    let destination = destination_dir.join("SKILL.md");
    fs::write(&destination, contents).map_err(|error| {
        format!(
            "Could not install skill to {}: {error}",
            destination.display()
        )
    })?;
    Ok(destination.to_string_lossy().into_owned())
}

#[tauri::command]
fn save_export_file(path: String, contents: Vec<u8>) -> Result<serde_json::Value, String> {
    if contents.is_empty() {
        return Err("The exported document is empty.".into());
    }
    let mut output_path = PathBuf::from(path);
    if output_path.extension().is_none() {
        output_path.set_extension("docx");
    }
    fs::write(&output_path, &contents).map_err(|error| {
        format!(
            "Could not save document to {}: {error}",
            output_path.display()
        )
    })?;
    let metadata = fs::metadata(&output_path)
        .map_err(|error| format!("Could not verify saved document: {error}"))?;
    if metadata.len() != contents.len() as u64 {
        return Err(format!(
            "Saved document size mismatch at {}: expected {} bytes, found {} bytes.",
            output_path.display(),
            contents.len(),
            metadata.len()
        ));
    }
    Ok(serde_json::json!({
        "path": output_path.to_string_lossy(),
        "bytesWritten": metadata.len()
    }))
}

#[tauri::command]
fn exit_application(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn get_theme_preference(app: tauri::AppHandle) -> Result<String, String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("theme-preference.txt");
    match fs::read_to_string(path) {
        Ok(theme) if theme.trim() == "dark" => Ok("dark".into()),
        Ok(_) => Ok("light".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok("light".into()),
        Err(error) => Err(format!("Could not read theme preference: {error}")),
    }
}

#[tauri::command]
fn set_theme_preference(app: tauri::AppHandle, theme: String) -> Result<(), String> {
    if theme != "dark" && theme != "light" {
        return Err("Theme must be either dark or light.".into());
    }
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    fs::write(directory.join("theme-preference.txt"), theme)
        .map_err(|error| format!("Could not save theme preference: {error}"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DroppedImage {
    file_name: String,
    mime_type: String,
    base64: String,
}

#[tauri::command]
fn read_dropped_image(path: String) -> Result<DroppedImage, String> {
    let path = PathBuf::from(path);
    let mime_type = match path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => return Err("Drop a PNG, JPEG, or WebP image into the editor.".into()),
    };
    let metadata =
        fs::metadata(&path).map_err(|error| format!("Could not inspect dropped image: {error}"))?;
    if !metadata.is_file() || metadata.len() > 8 * 1024 * 1024 {
        return Err("Each dropped image must be 8 MB or smaller.".into());
    }
    let contents =
        fs::read(&path).map_err(|error| format!("Could not read dropped image: {error}"))?;
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "image".into());
    Ok(DroppedImage {
        file_name,
        mime_type: mime_type.into(),
        base64: STANDARD.encode(contents),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StartupMarkdownFile {
    file_name: String,
    contents: String,
}

#[tauri::command]
fn get_startup_markdown_file() -> Result<Option<StartupMarkdownFile>, String> {
    let Some(path) = std::env::args_os().skip(1).map(PathBuf::from).find(|path| {
        path.extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                extension.eq_ignore_ascii_case("md") || extension.eq_ignore_ascii_case("markdown")
            })
            && path.is_file()
    }) else {
        return Ok(None);
    };

    let metadata = fs::metadata(&path)
        .map_err(|error| format!("Could not inspect {}: {error}", path.display()))?;
    if metadata.len() > 32 * 1024 * 1024 {
        return Err("Markdown files larger than 32 MB cannot be opened.".into());
    }
    let contents = fs::read_to_string(&path).map_err(|error| {
        format!(
            "Could not read {} as UTF-8 Markdown: {error}",
            path.display()
        )
    })?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("document.md")
        .to_string();
    Ok(Some(StartupMarkdownFile {
        file_name,
        contents,
    }))
}

#[derive(Clone)]
struct AppState {
    database: Arc<PathBuf>,
    references: Arc<PathBuf>,
    skills: Arc<PathBuf>,
    frontend: Arc<PathBuf>,
    tools: Arc<export::ToolPaths>,
    puppeteer_config: Arc<PathBuf>,
    origin: Arc<String>,
}

#[derive(Deserialize)]
struct EmailLookup {
    email: String,
}

#[derive(Deserialize)]
struct Credentials {
    email: String,
    password: String,
}

#[derive(Deserialize)]
struct NoteRequest {
    title: Option<String>,
    markdown: Option<String>,
    #[serde(default)]
    draft_id: Option<String>,
}

#[derive(Deserialize)]
struct ImageAssetRequest {
    data: String,
    mime_type: String,
    filename: Option<String>,
    note_id: Option<i64>,
    draft_id: Option<String>,
}

#[derive(Deserialize)]
struct AssetScopeQuery {
    note_id: Option<i64>,
    draft_id: Option<String>,
}

#[derive(Deserialize)]
struct UserAction {
    blocked: bool,
}

#[derive(Deserialize)]
struct ExportRequest {
    markdown: String,
    #[serde(default = "default_filename")]
    filename: String,
    #[serde(default = "default_reference")]
    reference: String,
    note_id: Option<i64>,
    draft_id: Option<String>,
}

#[derive(Deserialize)]
struct CustomReferenceStyleUpload {
    name: String,
    filename: String,
    data: String,
}

#[derive(Deserialize)]
struct CustomReferenceStyleRename {
    name: String,
}

#[derive(Deserialize)]
struct TikzPreviewRequest {
    source: String,
}

fn default_filename() -> String {
    "document.md".to_owned()
}

fn default_reference() -> String {
    "Default".to_owned()
}

#[derive(Serialize)]
struct ApiError {
    detail: String,
}

#[derive(Serialize)]
struct User {
    id: i64,
    email: String,
    username: String,
    is_admin: bool,
}

#[derive(Serialize)]
struct Note {
    id: i64,
    user_id: i64,
    title: String,
    markdown: String,
    created_at: String,
    updated_at: String,
    starred: bool,
    folder_id: Option<i64>,
    last_opened_at: Option<String>,
}

#[derive(Serialize)]
struct Folder {
    id: i64,
    user_id: i64,
    name: String,
    parent_id: Option<i64>,
    created_at: String,
    updated_at: String,
}

#[derive(Deserialize)]
struct FolderRequest {
    name: String,
    parent_id: Option<i64>,
}

#[derive(Deserialize)]
struct StarRequest {
    starred: bool,
}

#[derive(Deserialize)]
struct FolderAssignment {
    folder_id: Option<i64>,
}

#[derive(Deserialize)]
struct SettingsRequest {
    settings: serde_json::Value,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn database(path: &FsPath) -> rusqlite::Result<Connection> {
    let connection = Connection::open(path)?;
    connection.busy_timeout(std::time::Duration::from_secs(5))?;
    connection.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA journal_mode = WAL;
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
             expires_at INTEGER NOT NULL,
             absolute_expires_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS user_preferences (
             user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
             settings_json TEXT NOT NULL DEFAULT '{}',
             updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
         );
         CREATE TABLE IF NOT EXISTS custom_reference_styles (
             style_id TEXT NOT NULL,
             user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
             name TEXT NOT NULL COLLATE NOCASE,
             created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
             PRIMARY KEY (user_id, style_id),
             UNIQUE (user_id, name)
         );
         CREATE TABLE IF NOT EXISTS notes (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
             title TEXT NOT NULL,
             markdown TEXT NOT NULL DEFAULT '',
             local_draft_id TEXT,
             created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
             updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
             starred INTEGER NOT NULL DEFAULT 0,
             folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
             last_opened_at TEXT
         );
         CREATE TABLE IF NOT EXISTS folders (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
             name TEXT NOT NULL,
             parent_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
             created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
             updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
         );
         CREATE TABLE IF NOT EXISTS note_assets (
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
         );
         ",
    )?;
    let mut session_columns = connection.prepare("PRAGMA table_info(sessions)")?;
    let session_column_names = session_columns
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(session_columns);
    if !session_column_names
        .iter()
        .any(|column| column == "absolute_expires_at")
    {
        connection.execute(
            "ALTER TABLE sessions ADD COLUMN absolute_expires_at INTEGER",
            [],
        )?;
        connection.execute(
            "UPDATE sessions SET absolute_expires_at = created_at + ?1 WHERE absolute_expires_at IS NULL",
            [SESSION_MAX_TTL_SECONDS],
        )?;
    }
    let mut columns = connection.prepare("PRAGMA table_info(notes)")?;
    let existing = columns
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(columns);
    if !existing.iter().any(|column| column == "starred") {
        connection.execute(
            "ALTER TABLE notes ADD COLUMN starred INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !existing.iter().any(|column| column == "folder_id") {
        connection.execute("ALTER TABLE notes ADD COLUMN folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL", [])?;
    }
    if !existing.iter().any(|column| column == "last_opened_at") {
        connection.execute("ALTER TABLE notes ADD COLUMN last_opened_at TEXT", [])?;
    }
    if !existing.iter().any(|column| column == "local_draft_id") {
        connection.execute("ALTER TABLE notes ADD COLUMN local_draft_id TEXT", [])?;
    }
    connection.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_notes_user_folder ON notes(user_id, folder_id);
         CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_user_draft ON notes(user_id, local_draft_id) WHERE local_draft_id IS NOT NULL;
         CREATE INDEX IF NOT EXISTS idx_folders_user_parent ON folders(user_id, parent_id);
         CREATE INDEX IF NOT EXISTS idx_note_assets_user_note ON note_assets(user_id, note_id);
         CREATE INDEX IF NOT EXISTS idx_note_assets_user_draft ON note_assets(user_id, draft_id);",
    )?;
    Ok(connection)
}

fn open_connection(path: &FsPath) -> rusqlite::Result<Connection> {
    let connection = Connection::open(path)?;
    connection.busy_timeout(std::time::Duration::from_secs(5))?;
    connection.execute_batch("PRAGMA foreign_keys = ON;")?;
    Ok(connection)
}

fn json_error(status: StatusCode, detail: impl Into<String>) -> Response {
    (
        status,
        Json(ApiError {
            detail: detail.into(),
        }),
    )
        .into_response()
}

fn normalize_email(email: &str) -> Result<String, Response> {
    let email = email.trim().to_lowercase();
    let mut parts = email.split('@');
    let local = parts.next().unwrap_or_default();
    let domain = parts.next().unwrap_or_default();
    let valid_local = !local.is_empty()
        && local.chars().all(|character| {
            character.is_ascii_alphanumeric() || ".!#$%&'*+/=?^_`{|}~-".contains(character)
        });
    let labels = domain.split('.').collect::<Vec<_>>();
    let valid_domain = labels.len() >= 2
        && labels.iter().all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_alphanumeric())
                && label
                    .chars()
                    .last()
                    .is_some_and(|c| c.is_ascii_alphanumeric())
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        });
    if local.is_empty()
        || domain.is_empty()
        || parts.next().is_some()
        || !valid_local
        || !valid_domain
        || email.len() > 320
    {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "Enter a valid email address",
        ));
    }
    Ok(email)
}

fn password_hash(password: &str) -> String {
    let mut salt = [0_u8; 16];
    OsRng.fill_bytes(&mut salt);
    let mut digest = [0_u8; 32];
    pbkdf2_hmac::<Sha256>(password.as_bytes(), &salt, PBKDF2_ROUNDS, &mut digest);
    format!(
        "pbkdf2_sha256${}${}${}",
        PBKDF2_ROUNDS,
        hex::encode(salt),
        hex::encode(digest)
    )
}

fn password_matches(password: &str, encoded: &str) -> bool {
    let mut fields = encoded.split('$');
    let (Some("pbkdf2_sha256"), Some(rounds), Some(salt), Some(expected), None) = (
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
    ) else {
        return false;
    };
    let (Ok(rounds), Ok(salt), Ok(expected)) = (
        rounds.parse::<u32>(),
        hex::decode(salt),
        hex::decode(expected),
    ) else {
        return false;
    };
    let mut actual = vec![0_u8; expected.len()];
    pbkdf2_hmac::<Sha256>(password.as_bytes(), &salt, rounds, &mut actual);
    actual.len() == expected.len()
        && actual
            .iter()
            .zip(expected.iter())
            .fold(0_u8, |diff, (a, b)| diff | (a ^ b))
            == 0
}

fn session_hash(session: &str) -> String {
    hex::encode(Sha256::digest(session.as_bytes()))
}

fn session_cookie(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find_map(|(name, value)| (name == SESSION_COOKIE).then(|| value.to_owned()))
}

fn create_session(connection: &Connection, user_id: i64) -> rusqlite::Result<String> {
    let mut bytes = [0_u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let token = URL_SAFE_NO_PAD.encode(bytes);
    connection.execute(
        "INSERT INTO sessions (id_hash, user_id, created_at, expires_at, absolute_expires_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            session_hash(&token),
            user_id,
            now(),
            now() + SESSION_TTL_SECONDS,
            now() + SESSION_MAX_TTL_SECONDS
        ],
    )?;
    Ok(token)
}

fn set_session_cookie(response: &mut Response, token: &str) {
    let value = format!(
        "{SESSION_COOKIE}={token}; Max-Age={SESSION_TTL_SECONDS}; Path=/; HttpOnly; SameSite=Lax"
    );
    if let Ok(value) = HeaderValue::from_str(&value) {
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
}

fn user_mcp_enabled(connection: &Connection, user_id: i64) -> bool {
    let stored = connection
        .query_row(
            "SELECT settings_json FROM user_preferences WHERE user_id=?1",
            [user_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten();
    stored
        .and_then(|value| serde_json::from_str::<serde_json::Value>(&value).ok())
        .and_then(|value| {
            value
                .get("mcp_enabled")
                .and_then(serde_json::Value::as_bool)
        })
        .unwrap_or(true)
}

fn current_user(connection: &Connection, headers: &HeaderMap) -> Result<User, Response> {
    if let Some(token) = session_cookie(headers) {
        let current_time = now();
        let user = connection
            .query_row(
                "SELECT u.id, COALESCE(u.email, u.username), u.is_admin, u.is_blocked, s.absolute_expires_at
                 FROM sessions s JOIN users u ON u.id = s.user_id
                 WHERE s.id_hash = ?1 AND s.expires_at > ?2 AND s.absolute_expires_at > ?2",
                params![session_hash(&token), current_time],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, bool>(2)?,
                        row.get::<_, bool>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                },
            )
            .optional()
            .map_err(|error| json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
        return match user {
            Some((_, _, _, true, _)) | None => Err(json_error(
                StatusCode::UNAUTHORIZED,
                "Session is invalid or the account is blocked",
            )),
            Some((id, email, is_admin, false, absolute_expires_at)) => {
                let expires_at = (current_time + SESSION_TTL_SECONDS).min(absolute_expires_at);
                connection
                    .execute(
                        "UPDATE sessions SET expires_at = ?1 WHERE id_hash = ?2",
                        params![expires_at, session_hash(&token)],
                    )
                    .map_err(|error| {
                        json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
                    })?;
                Ok(User {
                    id,
                    username: email.clone(),
                    email,
                    is_admin,
                })
            }
        };
    }

    if let Some(raw_user_id) = headers.get(MCP_USER_HEADER) {
        let user_id = raw_user_id
            .to_str()
            .ok()
            .map(str::trim)
            .filter(|value| !value.is_empty() && value.chars().all(|c| c.is_ascii_digit()))
            .and_then(|value| value.parse::<i64>().ok())
            .filter(|id| *id > 0)
            .ok_or_else(|| {
                json_error(
                    StatusCode::UNAUTHORIZED,
                    "Invalid X-MarkDoc-MCP-User header",
                )
            })?;
        let row = connection
            .query_row(
                "SELECT id, COALESCE(email, username), is_admin, is_blocked FROM users WHERE id = ?1",
                [user_id],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, bool>(2)?,
                        row.get::<_, bool>(3)?,
                    ))
                },
            )
            .optional()
            .map_err(|error| json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
        return match row {
            Some((_, _, _, true)) | None => Err(json_error(
                StatusCode::UNAUTHORIZED,
                "MCP user not found or account is blocked",
            )),
            Some((id, email, is_admin, false)) => {
                if !user_mcp_enabled(connection, id) {
                    return Err(json_error(
                        StatusCode::FORBIDDEN,
                        "MCP access is disabled in Settings",
                    ));
                }
                Ok(User {
                    id,
                    username: email.clone(),
                    email,
                    is_admin,
                })
            }
        };
    }

    Err(json_error(StatusCode::UNAUTHORIZED, "Please log in"))
}

fn open_database(state: &AppState) -> Result<Connection, Response> {
    open_connection(&state.database)
        .map_err(|error| json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))
}

fn set_cookie_on_json(value: impl Serialize, token: &str) -> Response {
    let mut response = Json(value).into_response();
    set_session_cookie(&mut response, token);
    response
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "status": "ok" }))
}

async fn auth_me(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    match current_user(&connection, &headers) {
        Ok(user) => {
            let mut response = Json(user).into_response();
            if let Some(token) = session_cookie(&headers) {
                set_session_cookie(&mut response, &token);
            }
            response
        }
        Err(response) => response,
    }
}

async fn check_email(State(state): State<AppState>, Json(payload): Json<EmailLookup>) -> Response {
    let email = match normalize_email(&payload.email) {
        Ok(email) => email,
        Err(response) => return response,
    };
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let exists = match connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM users WHERE email = ?1 OR username = ?1)",
        [&email],
        |row| row.get::<_, bool>(0),
    ) {
        Ok(exists) => exists,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    Json(serde_json::json!({ "email": email, "exists": exists })).into_response()
}

async fn register(State(state): State<AppState>, Json(payload): Json<Credentials>) -> Response {
    if payload.password.len() < 8 || payload.password.len() > 200 {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Password must be between 8 and 200 characters",
        );
    }
    let email = match normalize_email(&payload.email) {
        Ok(email) => email,
        Err(response) => return response,
    };
    let mut connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let transaction = match connection.transaction() {
        Ok(transaction) => transaction,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let existing = transaction
        .query_row(
            "SELECT id, password_hash, is_admin, is_blocked FROM users WHERE email = ?1 OR username = ?1",
            [&email],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, bool>(2)?,
                    row.get::<_, bool>(3)?,
                ))
            },
        )
        .optional();
    let (id, is_admin) = match existing {
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        Ok(Some((_, _, _, true))) => {
            return json_error(StatusCode::FORBIDDEN, "This account has been blocked")
        }
        Ok(Some((_, hash, _, false))) if !password_matches(&payload.password, &hash) => {
            return json_error(
                StatusCode::UNAUTHORIZED,
                "This email is already registered. Enter its password to log in.",
            )
        }
        Ok(Some((id, _, is_admin, false))) => (id, is_admin),
        Ok(None) => {
            let count = match transaction
                .query_row("SELECT COUNT(*) FROM users", [], |row| row.get::<_, i64>(0))
            {
                Ok(count) => count,
                Err(error) => {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
                }
            };
            if count > 0 {
                return json_error(
                    StatusCode::CONFLICT,
                    "This desktop app supports one local account",
                );
            }
            let is_admin = count == 0;
            if let Err(error) = transaction.execute(
                "INSERT INTO users (username, email, password_hash, is_admin) VALUES (?1, ?1, ?2, ?3)",
                params![email, password_hash(&payload.password), is_admin],
            ) {
                return json_error(StatusCode::CONFLICT, error.to_string());
            }
            (transaction.last_insert_rowid(), is_admin)
        }
    };
    let token = match create_session(&transaction, id) {
        Ok(token) => token,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    if let Err(error) = transaction.commit() {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    set_cookie_on_json(
        User {
            id,
            email: email.clone(),
            username: email,
            is_admin,
        },
        &token,
    )
}

async fn login(State(state): State<AppState>, Json(payload): Json<Credentials>) -> Response {
    let email = match normalize_email(&payload.email) {
        Ok(email) => email,
        Err(response) => return response,
    };
    let mut connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = connection
        .query_row(
            "SELECT id, COALESCE(email, username), password_hash, is_admin, is_blocked
             FROM users WHERE email = ?1 OR username = ?1",
            [&email],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, bool>(3)?,
                    row.get::<_, bool>(4)?,
                ))
            },
        )
        .optional();
    let (id, account_email, hash, is_admin, is_blocked) = match user {
        Ok(Some(user)) => user,
        Ok(None) => return json_error(StatusCode::UNAUTHORIZED, "Invalid email or password"),
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    if !password_matches(&payload.password, &hash) {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid email or password");
    }
    if is_blocked {
        return json_error(StatusCode::FORBIDDEN, "This account has been blocked");
    }
    let transaction = match connection.transaction() {
        Ok(transaction) => transaction,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let token = match create_session(&transaction, id) {
        Ok(token) => token,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    if let Err(error) = transaction.commit() {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    set_cookie_on_json(
        User {
            id,
            email: account_email.clone(),
            username: account_email,
            is_admin,
        },
        &token,
    )
}

async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    if let Some(token) = session_cookie(&headers) {
        if let Err(error) = connection.execute(
            "DELETE FROM sessions WHERE id_hash = ?1",
            [session_hash(&token)],
        ) {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
        }
    }
    let mut response = Json(serde_json::json!({ "status": "logged_out" })).into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_static("mdtodocx_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax"),
    );
    response
}

async fn list_notes(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    let mut statement = match connection.prepare(
        "SELECT id, user_id, title, markdown, created_at, updated_at, starred, folder_id, last_opened_at
         FROM notes WHERE user_id = ?1 ORDER BY updated_at DESC, id DESC",
    ) {
        Ok(statement) => statement,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let notes = match statement.query_map([user.id], |row| {
        Ok(Note {
            id: row.get(0)?,
            user_id: row.get(1)?,
            title: row.get(2)?,
            markdown: row.get(3)?,
            created_at: row.get(4)?,
            updated_at: row.get(5)?,
            starred: row.get::<_, i64>(6)? != 0,
            folder_id: row.get(7)?,
            last_opened_at: row.get(8)?,
        })
    }) {
        Ok(rows) => rows,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let mut result = Vec::new();
    for note in notes {
        match note {
            Ok(note) => result.push(note),
            Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    }
    Json(result).into_response()
}

const MAX_PASTED_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_EXPORT_IMAGE_BYTES: i64 = 64 * 1024 * 1024;
const MAX_CUSTOM_TEMPLATE_BYTES: usize = 20 * 1024 * 1024;
const MAX_CUSTOM_TEMPLATE_BODY_BYTES: usize = 30 * 1024 * 1024;

fn asset_references(markdown: &str) -> Vec<String> {
    let pattern =
        Regex::new(r"markdoc-asset://([A-Za-z0-9_-]{16,80})").expect("asset reference regex");
    let code_pattern = Regex::new(r"```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`+[^`\n]*?`+")
        .expect("asset code regex");
    let source = code_pattern.replace_all(markdown, "");
    let mut references = Vec::new();
    for captures in pattern.captures_iter(&source) {
        if let Some(asset_id) = captures.get(1).map(|value| value.as_str()) {
            if !references.iter().any(|existing| existing == asset_id) {
                references.push(asset_id.to_owned());
            }
        }
    }
    references
}

fn valid_draft_id(draft_id: &str) -> bool {
    (16..=80).contains(&draft_id.len())
        && draft_id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-')
}

fn validate_asset_references(
    connection: &Connection,
    references: &[String],
    user_id: i64,
    note_id: Option<i64>,
    draft_id: Option<&str>,
) -> Result<(), String> {
    if references.is_empty() {
        return Ok(());
    }
    if note_id.is_some() == draft_id.is_some() {
        return Err("Image references need a valid note or draft".into());
    }
    if draft_id.is_some_and(|value| !valid_draft_id(value)) {
        return Err("Invalid local draft id".into());
    }
    for asset_id in references {
        let scope = connection
            .query_row(
                "SELECT note_id, draft_id FROM note_assets WHERE id=?1 AND user_id=?2",
                params![asset_id, user_id],
                |row| {
                    Ok((
                        row.get::<_, Option<i64>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                    ))
                },
            )
            .optional()
            .map_err(|error| error.to_string())?;
        let belongs = scope.is_some_and(|(asset_note_id, asset_draft_id)| {
            if let Some(expected_note_id) = note_id {
                asset_note_id == Some(expected_note_id)
            } else {
                asset_note_id.is_none() && asset_draft_id.as_deref() == draft_id
            }
        });
        if !belongs {
            return Err("An image in this note is missing or no longer belongs to it. Paste the image again.".into());
        }
    }
    Ok(())
}

fn validate_draft_save_references(
    connection: &Connection,
    references: &[String],
    user_id: i64,
    draft_id: &str,
    note_id: i64,
) -> Result<(), String> {
    if !valid_draft_id(draft_id) {
        return Err("Invalid local draft id".into());
    }
    for asset_id in references {
        let scope = connection
            .query_row(
                "SELECT note_id,draft_id FROM note_assets WHERE id=?1 AND user_id=?2",
                params![asset_id, user_id],
                |row| {
                    Ok((
                        row.get::<_, Option<i64>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                    ))
                },
            )
            .optional()
            .map_err(|error| error.to_string())?;
        let belongs = scope.is_some_and(|(asset_note_id, asset_draft_id)| {
            asset_note_id == Some(note_id)
                || asset_note_id.is_none() && asset_draft_id.as_deref() == Some(draft_id)
        });
        if !belongs {
            return Err("An image in this note is missing or no longer belongs to it. Paste the image again.".into());
        }
    }
    Ok(())
}

fn image_signature_matches(mime_type: &str, data: &[u8]) -> bool {
    match mime_type {
        "image/png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => data.starts_with(b"\xff\xd8\xff"),
        "image/webp" => data.len() >= 12 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP",
        _ => false,
    }
}

async fn create_note_asset(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<ImageAssetRequest>,
) -> Response {
    if payload.note_id.is_some() == payload.draft_id.is_some() {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Choose the note or local draft that owns this image",
        );
    }
    if payload
        .draft_id
        .as_deref()
        .is_some_and(|draft_id| !valid_draft_id(draft_id))
    {
        return json_error(StatusCode::BAD_REQUEST, "Invalid local draft id");
    }
    let data = match STANDARD.decode(&payload.data) {
        Ok(data) => data,
        Err(_) => {
            return json_error(
                StatusCode::BAD_REQUEST,
                "The clipboard image data is invalid",
            )
        }
    };
    if data.is_empty() || data.len() > MAX_PASTED_IMAGE_BYTES {
        return json_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Each pasted image must be 8 MB or smaller",
        );
    }
    if !image_signature_matches(&payload.mime_type, &data) {
        return json_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Only valid PNG, JPEG, and WebP images can be pasted",
        );
    }
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    if let Some(note_id) = payload.note_id {
        let exists = connection
            .query_row(
                "SELECT 1 FROM notes WHERE id=?1 AND user_id=?2",
                params![note_id, user.id],
                |_| Ok(()),
            )
            .optional();
        match exists {
            Ok(Some(())) => {}
            Ok(None) => return json_error(StatusCode::NOT_FOUND, "Note not found"),
            Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    }
    let mut asset_note_id = payload.note_id;
    let mut asset_draft_id = payload.draft_id.clone();
    if asset_note_id.is_none() {
        let saved_draft = connection
            .query_row(
                "SELECT id FROM notes WHERE user_id=?1 AND local_draft_id=?2",
                params![user.id, payload.draft_id],
                |row| row.get::<_, i64>(0),
            )
            .optional();
        match saved_draft {
            Ok(Some(note_id)) => {
                asset_note_id = Some(note_id);
                asset_draft_id = None;
            }
            Ok(None) => {}
            Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    }
    if let Err(error) = connection.execute(
        "DELETE FROM note_assets WHERE note_id IS NULL AND created_at < datetime('now', '-7 days')",
        [],
    ) {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    let asset_count = if let Some(note_id) = asset_note_id {
        connection.query_row(
            "SELECT COUNT(*) FROM note_assets WHERE user_id=?1 AND note_id=?2",
            params![user.id, note_id],
            |row| row.get::<_, i64>(0),
        )
    } else {
        connection.query_row(
            "SELECT COUNT(*) FROM note_assets WHERE user_id=?1 AND note_id IS NULL AND draft_id=?2",
            params![user.id, asset_draft_id],
            |row| row.get::<_, i64>(0),
        )
    };
    let asset_count = match asset_count {
        Ok(count) => count,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    if asset_count >= 100 {
        return json_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "This note has reached the 100-image limit",
        );
    }
    let mut random_id = [0u8; 24];
    OsRng.fill_bytes(&mut random_id);
    let asset_id = hex::encode(random_id);
    match connection.execute(
        "INSERT INTO note_assets (id,user_id,note_id,draft_id,mime_type,byte_size,original_filename,data) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        params![asset_id, user.id, asset_note_id, asset_draft_id, payload.mime_type, data.len() as i64, payload.filename, data],
    ) {
        Ok(_) => Json(serde_json::json!({"id": asset_id, "mime_type": payload.mime_type, "byte_size": data.len()})).into_response(),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn read_note_asset(
    State(state): State<AppState>,
    Path(asset_id): Path<String>,
    Query(scope): Query<AssetScopeQuery>,
    headers: HeaderMap,
) -> Response {
    if scope.note_id.is_some() == scope.draft_id.is_some() {
        return json_error(
            StatusCode::BAD_REQUEST,
            "An image must be requested in its note or draft context",
        );
    }
    if asset_id.len() != 48
        || !asset_id
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return json_error(StatusCode::NOT_FOUND, "Image not found");
    }
    if scope
        .draft_id
        .as_deref()
        .is_some_and(|draft_id| !valid_draft_id(draft_id))
    {
        return json_error(StatusCode::NOT_FOUND, "Image not found");
    }
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    let result = if let Some(note_id) = scope.note_id {
        connection
            .query_row(
                "SELECT mime_type,data FROM note_assets WHERE id=?1 AND user_id=?2 AND note_id=?3",
                params![asset_id, user.id, note_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
    } else {
        connection.query_row(
            "SELECT mime_type,data FROM note_assets WHERE id=?1 AND user_id=?2 AND note_id IS NULL AND draft_id=?3",
            params![asset_id, user.id, scope.draft_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
        ).optional()
    };
    match result {
        Ok(Some((mime_type, data))) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime_type)
            .header(header::CACHE_CONTROL, "private, max-age=3600")
            .body(Body::from(data))
            .unwrap_or_else(|error| {
                json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
            }),
        Ok(None) => json_error(StatusCode::NOT_FOUND, "Image not found in this note"),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn create_note(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<NoteRequest>,
) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    let title = payload.title.unwrap_or_default();
    let title = if title.trim().is_empty() {
        "Untitled note".to_owned()
    } else {
        title.trim().to_owned()
    };
    if title.chars().count() > 120
        || payload
            .markdown
            .as_ref()
            .is_some_and(|text| text.len() > 2_000_000)
    {
        return json_error(StatusCode::UNPROCESSABLE_ENTITY, "Note is too large");
    }
    let markdown = payload.markdown.unwrap_or_default();
    let references = asset_references(&markdown);
    let transaction = match connection.unchecked_transaction() {
        Ok(transaction) => transaction,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    if payload
        .draft_id
        .as_deref()
        .is_some_and(|draft_id| !valid_draft_id(draft_id))
    {
        return json_error(StatusCode::BAD_REQUEST, "Invalid local draft id");
    }
    let existing_note_id = if let Some(draft_id) = payload.draft_id.as_deref() {
        match transaction
            .query_row(
                "SELECT id FROM notes WHERE user_id=?1 AND local_draft_id=?2",
                params![user.id, draft_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()
        {
            Ok(value) => value,
            Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    } else {
        None
    };
    let note_id = if let Some(note_id) = existing_note_id {
        if let Some(draft_id) = payload.draft_id.as_deref() {
            if let Err(error) = validate_draft_save_references(
                &transaction,
                &references,
                user.id,
                draft_id,
                note_id,
            ) {
                return json_error(StatusCode::BAD_REQUEST, error);
            }
        }
        if let Err(error) = transaction.execute(
            "UPDATE notes SET title=?1,markdown=?2,updated_at=CURRENT_TIMESTAMP WHERE id=?3 AND user_id=?4",
            params![title, markdown, note_id, user.id],
        ) { return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()); }
        note_id
    } else {
        if let Err(error) = validate_asset_references(
            &transaction,
            &references,
            user.id,
            None,
            payload.draft_id.as_deref(),
        ) {
            return json_error(StatusCode::BAD_REQUEST, error);
        }
        if let Err(error) = transaction.execute(
            "INSERT INTO notes (user_id,title,markdown,local_draft_id) VALUES (?1,?2,?3,?4)",
            params![user.id, title, markdown, payload.draft_id],
        ) {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
        }
        transaction.last_insert_rowid()
    };
    if let Some(draft_id) = payload.draft_id.as_deref() {
        if let Err(error) = transaction.execute(
            "UPDATE note_assets SET note_id=?1,draft_id=NULL WHERE user_id=?2 AND note_id IS NULL AND draft_id=?3",
            params![note_id, user.id, draft_id],
        ) { return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()); }
    }
    let existing_assets =
        match transaction.prepare("SELECT id FROM note_assets WHERE user_id=?1 AND note_id=?2") {
            Ok(mut statement) => match statement
                .query_map(params![user.id, note_id], |row| row.get::<_, String>(0))
            {
                Ok(rows) => rows.collect::<rusqlite::Result<Vec<_>>>(),
                Err(error) => Err(error),
            },
            Err(error) => Err(error),
        };
    let existing_assets = match existing_assets {
        Ok(assets) => assets,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    for asset_id in existing_assets {
        if !references.contains(&asset_id) {
            if let Err(error) = transaction.execute(
                "DELETE FROM note_assets WHERE id=?1 AND user_id=?2",
                params![asset_id, user.id],
            ) {
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
            }
        }
    }
    if let Err(error) = transaction.commit() {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    note_by_id(&connection, note_id, user.id)
}

async fn update_note(
    State(state): State<AppState>,
    Path(note_id): Path<i64>,
    headers: HeaderMap,
    Json(payload): Json<NoteRequest>,
) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    let title = payload.title.unwrap_or_default();
    let title = if title.trim().is_empty() {
        "Untitled note".to_owned()
    } else {
        title.trim().to_owned()
    };
    let markdown = payload.markdown.unwrap_or_default();
    if title.chars().count() > 120 || markdown.len() > 2_000_000 {
        return json_error(StatusCode::UNPROCESSABLE_ENTITY, "Note is too large");
    }
    let references = asset_references(&markdown);
    let transaction = match connection.unchecked_transaction() {
        Ok(transaction) => transaction,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    if let Err(error) =
        validate_asset_references(&transaction, &references, user.id, Some(note_id), None)
    {
        return json_error(StatusCode::BAD_REQUEST, error);
    }
    let updated = match transaction.execute(
        "UPDATE notes SET title = ?1, markdown = ?2, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?3 AND user_id = ?4",
        params![title, markdown, note_id, user.id],
    ) {
        Ok(rows) => rows,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    if updated == 0 {
        return json_error(StatusCode::NOT_FOUND, "Note not found");
    }
    let existing_assets =
        match transaction.prepare("SELECT id FROM note_assets WHERE user_id=?1 AND note_id=?2") {
            Ok(mut statement) => match statement
                .query_map(params![user.id, note_id], |row| row.get::<_, String>(0))
            {
                Ok(rows) => rows.collect::<rusqlite::Result<Vec<_>>>(),
                Err(error) => Err(error),
            },
            Err(error) => Err(error),
        };
    let existing_assets = match existing_assets {
        Ok(assets) => assets,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    for asset_id in existing_assets {
        if !references.contains(&asset_id) {
            if let Err(error) = transaction.execute(
                "DELETE FROM note_assets WHERE id=?1 AND user_id=?2",
                params![asset_id, user.id],
            ) {
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
            }
        }
    }
    if let Err(error) = transaction.commit() {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    note_by_id(&connection, note_id, user.id)
}

fn note_by_id(connection: &Connection, note_id: i64, user_id: i64) -> Response {
    match connection.query_row(
        "SELECT id, user_id, title, markdown, created_at, updated_at, starred, folder_id, last_opened_at FROM notes WHERE id = ?1 AND user_id = ?2",
        params![note_id, user_id],
        |row| {
            Ok(Note {
                id: row.get(0)?,
                user_id: row.get(1)?,
                title: row.get(2)?,
                markdown: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
                starred: row.get::<_, i64>(6)? != 0,
                folder_id: row.get(7)?,
                last_opened_at: row.get(8)?,
            })
        },
    ) {
        Ok(note) => Json(note).into_response(),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn delete_note(
    State(state): State<AppState>,
    Path(note_id): Path<i64>,
    headers: HeaderMap,
) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    match connection.execute(
        "DELETE FROM notes WHERE id = ?1 AND user_id = ?2",
        params![note_id, user.id],
    ) {
        Ok(0) => json_error(StatusCode::NOT_FOUND, "Note not found"),
        Ok(_) => Json(serde_json::json!({ "status": "deleted" })).into_response(),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn list_folders(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let mut statement = match connection.prepare("SELECT id,user_id,name,parent_id,created_at,updated_at FROM folders WHERE user_id=?1 ORDER BY name COLLATE NOCASE,id") {
        Ok(value) => value, Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let rows = match statement.query_map([user.id], |row| {
        Ok(Folder {
            id: row.get(0)?,
            user_id: row.get(1)?,
            name: row.get(2)?,
            parent_id: row.get(3)?,
            created_at: row.get(4)?,
            updated_at: row.get(5)?,
        })
    }) {
        Ok(value) => value,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let mut folders = Vec::new();
    for row in rows {
        match row {
            Ok(folder) => folders.push(folder),
            Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    }
    Json(folders).into_response()
}

fn valid_folder_parent(
    connection: &Connection,
    user_id: i64,
    folder_id: Option<i64>,
    parent_id: Option<i64>,
) -> Result<(), Response> {
    let Some(parent) = parent_id else {
        return Ok(());
    };
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id=?1 AND user_id=?2)",
            params![parent, user_id],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if !exists {
        return Err(json_error(StatusCode::NOT_FOUND, "Parent folder not found"));
    }
    if let Some(folder) = folder_id {
        let cycle: bool = connection.query_row(
            "WITH RECURSIVE tree(id) AS (SELECT id FROM folders WHERE id=?1 AND user_id=?2 UNION ALL SELECT f.id FROM folders f JOIN tree t ON f.parent_id=t.id WHERE f.user_id=?2) SELECT EXISTS(SELECT 1 FROM tree WHERE id=?3)",
            params![folder,user_id,parent], |row| row.get(0),
        ).unwrap_or(false);
        if cycle {
            return Err(json_error(
                StatusCode::BAD_REQUEST,
                "A folder cannot be moved inside itself",
            ));
        }
    }
    Ok(())
}

async fn create_folder(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<FolderRequest>,
) -> Response {
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let name = payload.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Folder name must be 1 to 80 characters",
        );
    }
    if let Err(response) = valid_folder_parent(&connection, user.id, None, payload.parent_id) {
        return response;
    }
    let duplicate: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM folders WHERE user_id=?1 AND parent_id IS ?2 AND name=?3 COLLATE NOCASE)", params![user.id,payload.parent_id,name], |row| row.get(0)).unwrap_or(false);
    if duplicate {
        return json_error(
            StatusCode::CONFLICT,
            "A folder with that name already exists here",
        );
    }
    if let Err(error) = connection.execute(
        "INSERT INTO folders(user_id,name,parent_id) VALUES(?1,?2,?3)",
        params![user.id, name, payload.parent_id],
    ) {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    folder_by_id(&connection, connection.last_insert_rowid(), user.id)
}

fn folder_by_id(connection: &Connection, id: i64, user_id: i64) -> Response {
    match connection.query_row("SELECT id,user_id,name,parent_id,created_at,updated_at FROM folders WHERE id=?1 AND user_id=?2",params![id,user_id],|row| Ok(Folder { id:row.get(0)?,user_id:row.get(1)?,name:row.get(2)?,parent_id:row.get(3)?,created_at:row.get(4)?,updated_at:row.get(5)? })) {
        Ok(folder) => Json(folder).into_response(), Err(error) => json_error(StatusCode::NOT_FOUND,error.to_string()),
    }
}

async fn update_folder(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(payload): Json<FolderRequest>,
) -> Response {
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let name = payload.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Folder name must be 1 to 80 characters",
        );
    }
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id=?1 AND user_id=?2)",
            params![id, user.id],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if !exists {
        return json_error(StatusCode::NOT_FOUND, "Folder not found");
    }
    if let Err(response) = valid_folder_parent(&connection, user.id, Some(id), payload.parent_id) {
        return response;
    }
    let duplicate: bool=connection.query_row("SELECT EXISTS(SELECT 1 FROM folders WHERE user_id=?1 AND id<>?2 AND parent_id IS ?3 AND name=?4 COLLATE NOCASE)",params![user.id,id,payload.parent_id,name],|row|row.get(0)).unwrap_or(false);
    if duplicate {
        return json_error(
            StatusCode::CONFLICT,
            "A folder with that name already exists here",
        );
    }
    match connection.execute("UPDATE folders SET name=?1,parent_id=?2,updated_at=CURRENT_TIMESTAMP WHERE id=?3 AND user_id=?4",params![name,payload.parent_id,id,user.id]) { Ok(_) => folder_by_id(&connection,id,user.id), Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR,error.to_string()) }
}

async fn delete_folder(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Response {
    let mut connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id=?1 AND user_id=?2)",
            params![id, user.id],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if !exists {
        return json_error(StatusCode::NOT_FOUND, "Folder not found");
    }
    let transaction = match connection.transaction() {
        Ok(value) => value,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let delete_notes=transaction.execute(
        "WITH RECURSIVE folder_tree(id) AS (SELECT id FROM folders WHERE id=?1 AND user_id=?2 UNION ALL SELECT child.id FROM folders child JOIN folder_tree parent ON child.parent_id=parent.id WHERE child.user_id=?2) DELETE FROM notes WHERE user_id=?2 AND folder_id IN (SELECT id FROM folder_tree)",
        params![id,user.id],
    );
    if let Err(error) = delete_notes {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    let delete_folders=transaction.execute(
        "WITH RECURSIVE folder_tree(id) AS (SELECT id FROM folders WHERE id=?1 AND user_id=?2 UNION ALL SELECT child.id FROM folders child JOIN folder_tree parent ON child.parent_id=parent.id WHERE child.user_id=?2) DELETE FROM folders WHERE user_id=?2 AND id IN (SELECT id FROM folder_tree)",
        params![id,user.id],
    );
    if let Err(error) = delete_folders {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    match transaction.commit() {
        Ok(()) => Json(serde_json::json!({"status":"deleted"})).into_response(),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn set_note_star(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(payload): Json<StarRequest>,
) -> Response {
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(value) => value,
        Err(response) => return response,
    };
    match connection.execute(
        "UPDATE notes SET starred=?1 WHERE id=?2 AND user_id=?3",
        params![payload.starred as i64, id, user.id],
    ) {
        Ok(0) => json_error(StatusCode::NOT_FOUND, "Note not found"),
        Ok(_) => note_by_id(&connection, id, user.id),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn set_note_folder(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(payload): Json<FolderAssignment>,
) -> Response {
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(value) => value,
        Err(response) => return response,
    };
    if let Some(folder) = payload.folder_id {
        let exists: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE id=?1 AND user_id=?2)",
                params![folder, user.id],
                |row| row.get(0),
            )
            .unwrap_or(false);
        if !exists {
            return json_error(StatusCode::NOT_FOUND, "Folder not found");
        }
    }
    match connection.execute(
        "UPDATE notes SET folder_id=?1 WHERE id=?2 AND user_id=?3",
        params![payload.folder_id, id, user.id],
    ) {
        Ok(0) => json_error(StatusCode::NOT_FOUND, "Note not found"),
        Ok(_) => note_by_id(&connection, id, user.id),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn mark_note_open(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Response {
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(value) => value,
        Err(response) => return response,
    };
    match connection.execute(
        "UPDATE notes SET last_opened_at=CURRENT_TIMESTAMP WHERE id=?1 AND user_id=?2",
        params![id, user.id],
    ) {
        Ok(0) => json_error(StatusCode::NOT_FOUND, "Note not found"),
        Ok(_) => Json(serde_json::json!({"status":"opened"})).into_response(),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn reference_styles(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    let bundled = match fs::read_dir(state.references.as_ref()) {
        Ok(entries) => entries
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let path = entry.path();
                (path.is_file()
                    && path.extension().is_some_and(|extension| {
                        extension.to_string_lossy().eq_ignore_ascii_case("docx")
                    }))
                .then(|| path.file_stem()?.to_str().map(str::to_owned))
                .flatten()
            })
            .collect::<Vec<_>>(),
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let mut styles = bundled
        .into_iter()
        .map(|id| serde_json::json!({ "id": id, "name": id, "custom": false }))
        .collect::<Vec<_>>();
    let custom = match connection.prepare("SELECT style_id,name FROM custom_reference_styles WHERE user_id=?1 ORDER BY name COLLATE NOCASE") {
        Ok(mut statement) => match statement.query_map([user.id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))) {
            Ok(rows) => rows.collect::<rusqlite::Result<Vec<_>>>(),
            Err(error) => Err(error),
        },
        Err(error) => Err(error),
    };
    match custom {
        Ok(rows) => styles.extend(
            rows.into_iter()
                .map(|(id, name)| serde_json::json!({ "id": id, "name": name, "custom": true })),
        ),
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
    Json(serde_json::json!({
        "styles": styles
    }))
    .into_response()
}

fn clean_reference_style_name(value: &str) -> Result<String, Response> {
    let name = value
        .chars()
        .filter(|character| !character.is_control())
        .collect::<String>()
        .trim()
        .to_owned();
    if name.is_empty() {
        return Err(json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "A template name is required",
        ));
    }
    Ok(name.chars().take(60).collect())
}

fn custom_reference_directory(database: &FsPath, user_id: i64) -> PathBuf {
    database
        .parent()
        .unwrap_or_else(|| FsPath::new("."))
        .join("custom-reference-styles")
        .join(user_id.to_string())
}

fn installed_reference_style_ids(
    connection: &Connection,
    references: &FsPath,
    user_id: i64,
) -> Result<Vec<String>, String> {
    let mut styles = fs::read_dir(references)
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            (path.is_file()
                && path.extension().is_some_and(|extension| {
                    extension.to_string_lossy().eq_ignore_ascii_case("docx")
                }))
            .then(|| path.file_stem()?.to_str().map(str::to_owned))
            .flatten()
        })
        .collect::<Vec<_>>();
    let mut statement = connection.prepare("SELECT style_id FROM custom_reference_styles WHERE user_id=?1 ORDER BY name COLLATE NOCASE")
        .map_err(|error| error.to_string())?;
    let custom = statement
        .query_map([user_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    styles.extend(
        custom
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?,
    );
    Ok(styles)
}

fn bundled_reference_name_exists(references: &FsPath, name: &str) -> bool {
    fs::read_dir(references)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .any(|entry| {
            let path = entry.path();
            path.is_file()
                && path.extension().is_some_and(|extension| {
                    extension.to_string_lossy().eq_ignore_ascii_case("docx")
                })
                && path
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .is_some_and(|stem| stem.eq_ignore_ascii_case(name))
        })
}

fn custom_style_token(style_id: &str) -> Option<&str> {
    let token = style_id.strip_prefix("custom-")?;
    (token.len() == 32
        && token
            .chars()
            .all(|character| character.is_ascii_hexdigit() && !character.is_ascii_uppercase()))
    .then_some(token)
}

fn read_zip_u16(data: &[u8], offset: usize) -> Option<usize> {
    Some(u16::from_le_bytes(data.get(offset..offset + 2)?.try_into().ok()?) as usize)
}

fn read_zip_u32(data: &[u8], offset: usize) -> Option<usize> {
    Some(u32::from_le_bytes(data.get(offset..offset + 4)?.try_into().ok()?) as usize)
}

fn validate_docx_package(data: &[u8]) -> Result<(), String> {
    if data.is_empty() || data.len() > MAX_CUSTOM_TEMPLATE_BYTES {
        return Err("DOCX templates must be 20 MB or smaller".into());
    }
    let tail_start = data.len().saturating_sub(22 + 65_535);
    let eocd = data[tail_start..]
        .windows(4)
        .rposition(|window| window == b"PK\x05\x06")
        .map(|offset| tail_start + offset)
        .ok_or("Choose a valid Word DOCX template")?;
    if eocd + 22 > data.len() {
        return Err("Choose a valid Word DOCX template".into());
    }
    let disk = read_zip_u16(data, eocd + 4).ok_or("Invalid DOCX package")?;
    let directory_disk = read_zip_u16(data, eocd + 6).ok_or("Invalid DOCX package")?;
    let disk_entries = read_zip_u16(data, eocd + 8).ok_or("Invalid DOCX package")?;
    let entries = read_zip_u16(data, eocd + 10).ok_or("Invalid DOCX package")?;
    let directory_size = read_zip_u32(data, eocd + 12).ok_or("Invalid DOCX package")?;
    let directory_offset = read_zip_u32(data, eocd + 16).ok_or("Invalid DOCX package")?;
    let directory_overflows = directory_offset
        .checked_add(directory_size)
        .map_or(true, |end| end > eocd);
    if disk != 0
        || directory_disk != 0
        || disk_entries != entries
        || entries > 4096
        || entries == u16::MAX as usize
        || directory_size == u32::MAX as usize
        || directory_offset == u32::MAX as usize
        || directory_overflows
    {
        return Err("This DOCX package uses an unsupported or invalid ZIP layout".into());
    }
    let mut names = std::collections::HashSet::new();
    let mut offset = directory_offset;
    let directory_end = directory_offset + directory_size;
    let mut total_uncompressed = 0usize;
    for _ in 0..entries {
        if offset + 46 > directory_end || data.get(offset..offset + 4) != Some(&b"PK\x01\x02"[..]) {
            return Err("This DOCX package has an invalid directory".into());
        }
        let flags = read_zip_u16(data, offset + 8).ok_or("Invalid DOCX package")?;
        let compressed_size = read_zip_u32(data, offset + 20).ok_or("Invalid DOCX package")?;
        let uncompressed_size = read_zip_u32(data, offset + 24).ok_or("Invalid DOCX package")?;
        let name_len = read_zip_u16(data, offset + 28).ok_or("Invalid DOCX package")?;
        let extra_len = read_zip_u16(data, offset + 30).ok_or("Invalid DOCX package")?;
        let comment_len = read_zip_u16(data, offset + 32).ok_or("Invalid DOCX package")?;
        let local_offset = read_zip_u32(data, offset + 42).ok_or("Invalid DOCX package")?;
        let name_start = offset + 46;
        let entry_end = name_start + name_len + extra_len + comment_len;
        let local_name_len = read_zip_u16(data, local_offset + 26).ok_or("Invalid DOCX package")?;
        let local_extra_len =
            read_zip_u16(data, local_offset + 28).ok_or("Invalid DOCX package")?;
        let file_data_start = local_offset
            .checked_add(30 + local_name_len + local_extra_len)
            .ok_or("Invalid DOCX package")?;
        let file_data_end = file_data_start
            .checked_add(compressed_size)
            .ok_or("Invalid DOCX package")?;
        if entry_end > directory_end
            || flags & 1 != 0
            || compressed_size == u32::MAX as usize
            || uncompressed_size == u32::MAX as usize
            || local_offset + 30 > directory_offset
            || data.get(local_offset..local_offset + 4) != Some(&b"PK\x03\x04"[..])
            || file_data_end > directory_offset
        {
            return Err("This DOCX package contains an invalid or encrypted entry".into());
        }
        let name = String::from_utf8_lossy(
            data.get(name_start..name_start + name_len)
                .ok_or("Invalid DOCX package")?,
        )
        .into_owned();
        total_uncompressed = total_uncompressed
            .checked_add(uncompressed_size)
            .ok_or("Invalid DOCX package size")?;
        if total_uncompressed > 100 * 1024 * 1024 {
            return Err("This DOCX template expands beyond the allowed size".into());
        }
        names.insert(name);
        offset = entry_end;
    }
    if !names.contains("[Content_Types].xml")
        || !names.contains("word/document.xml")
        || !names.contains("word/styles.xml")
    {
        return Err("This file is not a valid Word DOCX template".into());
    }
    Ok(())
}

async fn upload_reference_style(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<CustomReferenceStyleUpload>,
) -> Response {
    if !payload.filename.to_ascii_lowercase().ends_with(".docx") {
        return json_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Upload a .docx reference template",
        );
    }
    let name = match clean_reference_style_name(&payload.name) {
        Ok(name) => name,
        Err(response) => return response,
    };
    let data = match STANDARD.decode(&payload.data) {
        Ok(data) => data,
        Err(_) => return json_error(StatusCode::BAD_REQUEST, "The template upload is invalid"),
    };
    if let Err(error) = validate_docx_package(&data) {
        return json_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, error);
    }
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    if bundled_reference_name_exists(state.references.as_ref(), &name) {
        return json_error(
            StatusCode::CONFLICT,
            "A bundled template already uses that name",
        );
    }
    let mut token_bytes = [0_u8; 16];
    OsRng.fill_bytes(&mut token_bytes);
    let token = hex::encode(token_bytes);
    let style_id = format!("custom-{token}");
    let directory = custom_reference_directory(state.database.as_ref(), user.id);
    if let Err(error) = fs::create_dir_all(&directory) {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    let destination = directory.join(format!("{token}.docx"));
    let temporary = directory.join(format!(".{token}.upload"));
    if let Err(error) = fs::write(&temporary, data) {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    if let Err(error) = fs::rename(&temporary, &destination) {
        let _ = fs::remove_file(&temporary);
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    match connection.execute(
        "INSERT INTO custom_reference_styles (style_id,user_id,name) VALUES (?1,?2,?3)",
        params![style_id, user.id, name],
    ) {
        Ok(_) => {
            Json(serde_json::json!({"id": style_id, "name": name, "custom": true})).into_response()
        }
        Err(error) => {
            let _ = fs::remove_file(destination);
            json_error(StatusCode::CONFLICT, error.to_string())
        }
    }
}

async fn rename_reference_style(
    State(state): State<AppState>,
    Path(style_id): Path<String>,
    headers: HeaderMap,
    Json(payload): Json<CustomReferenceStyleRename>,
) -> Response {
    if custom_style_token(&style_id).is_none() {
        return json_error(StatusCode::NOT_FOUND, "Custom template not found");
    }
    let name = match clean_reference_style_name(&payload.name) {
        Ok(name) => name,
        Err(response) => return response,
    };
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    if bundled_reference_name_exists(state.references.as_ref(), &name) {
        return json_error(
            StatusCode::CONFLICT,
            "A bundled template already uses that name",
        );
    }
    match connection.execute(
        "UPDATE custom_reference_styles SET name=?1 WHERE user_id=?2 AND style_id=?3",
        params![name, user.id, style_id],
    ) {
        Ok(0) => json_error(StatusCode::NOT_FOUND, "Custom template not found"),
        Ok(_) => {
            Json(serde_json::json!({"id": style_id, "name": name, "custom": true})).into_response()
        }
        Err(error) => json_error(StatusCode::CONFLICT, error.to_string()),
    }
}

async fn delete_reference_style(
    State(state): State<AppState>,
    Path(style_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(token) = custom_style_token(&style_id) else {
        return json_error(StatusCode::NOT_FOUND, "Custom template not found");
    };
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    match connection.execute(
        "DELETE FROM custom_reference_styles WHERE user_id=?1 AND style_id=?2",
        params![user.id, style_id],
    ) {
        Ok(0) => return json_error(StatusCode::NOT_FOUND, "Custom template not found"),
        Ok(_) => {}
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
    let _ = fs::remove_file(
        custom_reference_directory(state.database.as_ref(), user.id).join(format!("{token}.docx")),
    );
    Json(serde_json::json!({"status":"deleted"})).into_response()
}

fn default_user_settings() -> serde_json::Value {
    serde_json::json!({
        "quick_reference_styles": ["Default", "Quad", "round"],
        "equation_studio_enabled": true,
        "line_numbers_enabled": false,
        "new_note_base": "Notes",
        "new_note_numbering": true,
        "new_note_joiner": "-",
        "autosave_enabled": false,
        "autosave_interval_seconds": 10,
        "layout_mode": "auto",
        "mcp_enabled": true
    })
}

fn normalize_user_settings(
    value: serde_json::Value,
    available_styles: &[String],
) -> serde_json::Value {
    let mut settings = default_user_settings();
    if let (Some(target), Some(source)) = (settings.as_object_mut(), value.as_object()) {
        for key in [
            "quick_reference_styles",
            "equation_studio_enabled",
            "line_numbers_enabled",
            "new_note_base",
            "new_note_numbering",
            "new_note_joiner",
            "autosave_enabled",
            "autosave_interval_seconds",
            "layout_mode",
            "mcp_enabled",
        ] {
            if let Some(value) = source.get(key) {
                target.insert(key.to_owned(), value.clone());
            }
        }
    }
    let requested = settings
        .get("quick_reference_styles")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut styles = Vec::new();
    for style in requested.iter().filter_map(serde_json::Value::as_str) {
        if available_styles.iter().any(|available| available == style)
            && !styles.iter().any(|existing: &String| existing == style)
            && styles.len() < 6
        {
            styles.push(style.to_owned());
        }
    }
    if styles.is_empty() {
        styles = ["Default", "Quad", "round"]
            .into_iter()
            .filter(|style| available_styles.iter().any(|available| available == style))
            .map(str::to_owned)
            .take(6)
            .collect();
    }
    settings["quick_reference_styles"] = serde_json::json!(styles);
    for key in [
        "equation_studio_enabled",
        "line_numbers_enabled",
        "new_note_numbering",
        "autosave_enabled",
        "mcp_enabled",
    ] {
        if !settings.get(key).is_some_and(serde_json::Value::is_boolean) {
            settings[key] = default_user_settings()[key].clone();
        }
    }
    for (key, fallback, limit) in [("new_note_base", "Notes", 60), ("new_note_joiner", "-", 4)] {
        let value = settings
            .get(key)
            .and_then(serde_json::Value::as_str)
            .unwrap_or(fallback);
        let clean = value
            .chars()
            .filter(|character| {
                !character.is_control()
                    && !matches!(
                        *character,
                        '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                    )
            })
            .take(limit)
            .collect::<String>();
        settings[key] =
            serde_json::Value::String(if key == "new_note_base" && clean.trim().is_empty() {
                fallback.to_owned()
            } else {
                clean
            });
    }
    let interval = settings
        .get("autosave_interval_seconds")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(10)
        .clamp(5, 3600);
    settings["autosave_interval_seconds"] = serde_json::json!(interval);
    if !matches!(
        settings
            .get("layout_mode")
            .and_then(serde_json::Value::as_str),
        Some("auto" | "one" | "two")
    ) {
        settings["layout_mode"] = serde_json::json!("auto");
    }
    settings
}

async fn get_user_settings(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let stored = match connection
        .query_row(
            "SELECT settings_json FROM user_preferences WHERE user_id=?1",
            [user.id],
            |row| row.get::<_, String>(0),
        )
        .optional()
    {
        Ok(value) => value,
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let available =
        match installed_reference_style_ids(&connection, state.references.as_ref(), user.id) {
            Ok(styles) => styles,
            Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error),
        };
    let settings = normalize_user_settings(
        stored
            .and_then(|value| serde_json::from_str::<serde_json::Value>(&value).ok())
            .filter(serde_json::Value::is_object)
            .unwrap_or_else(default_user_settings),
        &available,
    );
    Json(serde_json::json!({"settings": settings})).into_response()
}

async fn update_user_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<SettingsRequest>,
) -> Response {
    if !payload.settings.is_object() {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Settings must be an object",
        );
    }
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let available =
        match installed_reference_style_ids(&connection, state.references.as_ref(), user.id) {
            Ok(styles) => styles,
            Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error),
        };
    let settings = normalize_user_settings(payload.settings, &available);
    let serialized = match serde_json::to_string(&settings) {
        Ok(value) => value,
        Err(error) => return json_error(StatusCode::UNPROCESSABLE_ENTITY, error.to_string()),
    };
    match connection.execute(
        "INSERT INTO user_preferences (user_id, settings_json, updated_at) VALUES (?1, ?2, CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET settings_json=excluded.settings_json, updated_at=CURRENT_TIMESTAMP",
        params![user.id, serialized],
    ) {
        Ok(_) => Json(serde_json::json!({"settings": settings})).into_response(),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn list_skills(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    if let Err(response) = current_user(&connection, &headers) {
        return response;
    }
    let skills = BUNDLED_SKILLS
        .iter()
        .filter(|(id, _, _)| state.skills.join(id).join("SKILL.md").is_file())
        .map(|(id, name, description)| {
            serde_json::json!({
                "id": id,
                "name": name,
                "description": description,
                "filename": "SKILL.md"
            })
        })
        .collect::<Vec<_>>();
    Json(serde_json::json!({ "skills": skills })).into_response()
}

async fn download_skill(
    State(state): State<AppState>,
    Path(skill_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let connection = match open_database(&state) {
        Ok(value) => value,
        Err(response) => return response,
    };
    if let Err(response) = current_user(&connection, &headers) {
        return response;
    }
    if !BUNDLED_SKILLS.iter().any(|(id, _, _)| *id == skill_id) {
        return json_error(StatusCode::NOT_FOUND, "Skill not found");
    }
    let skill_path = state.skills.join(&skill_id).join("SKILL.md");
    let contents = match fs::read_to_string(&skill_path) {
        Ok(value) => value,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Skill file is missing"),
    };
    let mut response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/markdown; charset=utf-8")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{skill_id}-SKILL.md\""),
        )
        .body(Body::from(contents))
        .unwrap_or_else(|_| json_error(StatusCode::INTERNAL_SERVER_ERROR, "Response error"));
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}

async fn admin_users(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    if !user.is_admin {
        return json_error(StatusCode::FORBIDDEN, "Admin access required");
    }
    match connection.query_row(
        "SELECT id, username, email, is_admin, is_blocked, created_at FROM users WHERE id = ?1",
        [user.id],
        |row| {
            Ok(serde_json::json!({
                "id": row.get::<_, i64>(0)?,
                "username": row.get::<_, String>(1)?,
                "email": row.get::<_, Option<String>>(2)?,
                "is_admin": row.get::<_, bool>(3)?,
                "is_blocked": row.get::<_, bool>(4)?,
                "created_at": row.get::<_, String>(5)?
            }))
        },
    ) {
        Ok(user) => Json(vec![user]).into_response(),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

async fn set_user_blocked(
    State(state): State<AppState>,
    Path(user_id): Path<i64>,
    headers: HeaderMap,
    Json(payload): Json<UserAction>,
) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let admin = match current_user(&connection, &headers) {
        Ok(user) if user.is_admin => user,
        Ok(_) => return json_error(StatusCode::FORBIDDEN, "Admin access required"),
        Err(response) => return response,
    };
    if user_id == admin.id {
        return json_error(StatusCode::BAD_REQUEST, "You cannot block your own account");
    }
    let _ = payload.blocked;
    json_error(StatusCode::NOT_FOUND, "User not found")
}

async fn delete_user(
    State(state): State<AppState>,
    Path(user_id): Path<i64>,
    headers: HeaderMap,
) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let admin = match current_user(&connection, &headers) {
        Ok(user) if user.is_admin => user,
        Ok(_) => return json_error(StatusCode::FORBIDDEN, "Admin access required"),
        Err(response) => return response,
    };
    if user_id == admin.id {
        return json_error(
            StatusCode::BAD_REQUEST,
            "You cannot delete your own account",
        );
    }
    json_error(StatusCode::NOT_FOUND, "User not found")
}

async fn export_document(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<ExportRequest>,
) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    let user = match current_user(&connection, &headers) {
        Ok(user) => user,
        Err(response) => return response,
    };
    if payload.markdown.is_empty() || payload.markdown.len() > 2_000_000 {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Markdown must contain between 1 and 2000000 bytes",
        );
    }
    let style_ids =
        match installed_reference_style_ids(&connection, state.references.as_ref(), user.id) {
            Ok(styles) => styles,
            Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error),
        };
    if !style_ids.iter().any(|style| style == &payload.reference) {
        return json_error(
            StatusCode::BAD_REQUEST,
            format!(
                "Unknown reference style. Available: {}",
                style_ids.join(", ")
            ),
        );
    }
    let custom_reference_doc = if let Some(token) = custom_style_token(&payload.reference) {
        let path = custom_reference_directory(state.database.as_ref(), user.id)
            .join(format!("{token}.docx"));
        if !path.is_file() {
            return json_error(
                StatusCode::NOT_FOUND,
                "Custom reference template file is missing",
            );
        }
        Some(path)
    } else {
        None
    };
    let asset_ids = asset_references(&payload.markdown);
    let mut assets = std::collections::HashMap::new();
    if !asset_ids.is_empty() {
        if let Err(error) = validate_asset_references(
            &connection,
            &asset_ids,
            user.id,
            payload.note_id,
            payload.draft_id.as_deref(),
        ) {
            return json_error(StatusCode::BAD_REQUEST, error);
        }
        let total_bytes = match asset_ids.iter().try_fold(0i64, |total, asset_id| {
            connection
                .query_row(
                    "SELECT byte_size FROM note_assets WHERE id=?1 AND user_id=?2",
                    params![asset_id, user.id],
                    |row| row.get::<_, i64>(0),
                )
                .map(|size| total + size)
        }) {
            Ok(total) => total,
            Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        };
        if total_bytes > MAX_EXPORT_IMAGE_BYTES {
            return json_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Images in this export exceed the 64 MB limit",
            );
        }
        for asset_id in asset_ids {
            match connection.query_row(
                "SELECT mime_type,data FROM note_assets WHERE id=?1 AND user_id=?2",
                params![asset_id, user.id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
            ) {
                Ok(asset) => {
                    assets.insert(asset_id, asset);
                }
                Err(error) => {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
                }
            }
        }
    }
    let references = state.references.clone();
    let tools = state.tools.clone();
    let puppeteer_config = state.puppeteer_config.clone();
    let result = tokio::task::spawn_blocking(move || {
        export::convert(export::ExportOptions {
            markdown: &payload.markdown,
            filename: &payload.filename,
            reference: &payload.reference,
            custom_reference_doc: custom_reference_doc.as_deref(),
            assets: &assets,
            references: &references,
            tools: &tools,
            puppeteer_config: &puppeteer_config,
        })
    })
    .await;
    match result {
        Ok(Ok((bytes, filename))) => {
            let mut response = Response::new(axum::body::Body::from(bytes));
            *response.status_mut() = StatusCode::OK;
            response.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static(
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                ),
            );
            let safe_name = filename
                .chars()
                .map(|character| {
                    if character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | ' ') {
                        character
                    } else {
                        '_'
                    }
                })
                .collect::<String>();
            if let Ok(value) =
                HeaderValue::from_str(&format!("attachment; filename=\"{safe_name}.docx\""))
            {
                response
                    .headers_mut()
                    .insert(header::CONTENT_DISPOSITION, value);
            }
            response
        }
        Ok(Err(error)) => json_error(StatusCode::BAD_REQUEST, error),
        Err(error) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Document export failed: {error}"),
        ),
    }
}

async fn render_tikz_preview(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<TikzPreviewRequest>,
) -> Response {
    let connection = match open_database(&state) {
        Ok(connection) => connection,
        Err(response) => return response,
    };
    if let Err(response) = current_user(&connection, &headers) {
        return response;
    }
    if payload.source.is_empty() || payload.source.len() > 20_000 {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "TikZ source must contain between 1 and 20000 bytes",
        );
    }
    let tools = state.tools.clone();
    let result = tokio::task::spawn_blocking(move || {
        let job = tempfile::Builder::new()
            .prefix("mdtodocx-tikz-")
            .tempdir()
            .map_err(|error| error.to_string())?;
        export::render_tikz_preview(&payload.source, &tools, job.path())
    })
    .await;
    match result {
        Ok(Ok(image)) => Json(serde_json::json!({
            "image": format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(image))
        }))
        .into_response(),
        Ok(Err(error)) => json_error(StatusCode::BAD_REQUEST, error),
        Err(error) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("TikZ rendering failed: {error}"),
        ),
    }
}

async fn guard_local_origin(
    State(state): State<AppState>,
    request: axum::extract::Request,
    next: Next,
) -> Response {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    let origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    let expected_host = state.origin.trim_start_matches("http://");
    if host != Some(expected_host) || origin.is_some_and(|value| value != state.origin.as_str()) {
        return json_error(StatusCode::FORBIDDEN, "Invalid desktop app origin");
    }
    if request.headers().contains_key(MCP_USER_HEADER) {
        let peer_is_loopback = request
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .is_some_and(|info| info.0.ip().is_loopback());
        if !peer_is_loopback {
            return json_error(
                StatusCode::FORBIDDEN,
                "Tokenless MCP access is only allowed from loopback clients.",
            );
        }
    }
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
        .headers_mut()
        .insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("same-origin"),
    );
    response
}

fn api_router(state: AppState) -> Router {
    let api = Router::new()
        .route("/api/health", get(health))
        .route("/api/auth/me", get(auth_me))
        .route("/api/auth/check-email", post(check_email))
        .route("/api/auth/register", post(register))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/admin/users", get(admin_users))
        .route(
            "/api/admin/users/{user_id}",
            patch(set_user_blocked).delete(delete_user),
        )
        .route("/api/notes", get(list_notes).post(create_note))
        .route("/api/notes/{note_id}", put(update_note).delete(delete_note))
        .route("/api/notes/{note_id}/star", patch(set_note_star))
        .route("/api/notes/{note_id}/folder", patch(set_note_folder))
        .route("/api/notes/{note_id}/open", post(mark_note_open))
        .route("/api/assets", post(create_note_asset))
        .route("/api/assets/{asset_id}", get(read_note_asset))
        .route("/api/folders", get(list_folders).post(create_folder))
        .route(
            "/api/folders/{folder_id}",
            put(update_folder).delete(delete_folder),
        )
        .route(
            "/api/reference-styles",
            get(reference_styles).post(upload_reference_style),
        )
        .route(
            "/api/reference-styles/{style_id}",
            put(rename_reference_style).delete(delete_reference_style),
        )
        .route(
            "/api/settings",
            get(get_user_settings).put(update_user_settings),
        )
        .route("/api/skills", get(list_skills))
        .route("/api/skills/{skill_id}", get(download_skill))
        .route("/api/render-tikz", post(render_tikz_preview))
        .route("/api/export", post(export_document))
        .layer(DefaultBodyLimit::max(MAX_CUSTOM_TEMPLATE_BODY_BYTES))
        .with_state(state.clone());
    let static_files = ServeDir::new(state.frontend.as_ref())
        .not_found_service(ServeFile::new(state.frontend.join("index.html")));
    Router::new()
        .merge(api)
        .fallback_service(static_files)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            guard_local_origin,
        ))
        .with_state(state)
}

fn app_paths(
    app: &tauri::AppHandle,
) -> Result<(PathBuf, PathBuf, PathBuf, PathBuf), Box<dyn std::error::Error>> {
    // Release installs keep all data in the installation directory so the app is
    // portable: installing to `D:\Markdoc` means the database, export scratch and
    // MiKTeX user config all live under `D:\Markdoc`. If the install directory is
    // not writable (e.g. Program Files), fall back to per-user app data. In dev
    // builds the executable lives under `target/debug`, so keep the per-user dir.
    #[cfg(debug_assertions)]
    let data_dir = app.path().app_data_dir()?;
    #[cfg(not(debug_assertions))]
    let data_dir = {
        let install_dir = std::env::current_exe()
            .ok()
            .and_then(|path| path.parent().map(|parent| parent.to_path_buf()));
        let writable = install_dir.as_ref().filter(|dir| {
            let probe = dir.join(".mdtodocx-write-probe");
            fs::write(&probe, b"ok").is_ok_and(|()| fs::remove_file(&probe).is_ok())
        });
        match writable {
            Some(dir) => {
                // One-time migration: preserve notes created while this (or an
                // earlier) build still stored the database under app data.
                let legacy = app
                    .path()
                    .app_data_dir()
                    .ok()
                    .map(|dir| dir.join("markdown.db"));
                let target = dir.join("markdown.db");
                if let Some(legacy) = legacy {
                    if legacy.is_file() && !target.exists() {
                        let _ = fs::copy(&legacy, &target);
                    }
                }
                dir.clone()
            }
            None => app.path().app_data_dir()?,
        }
    };
    fs::create_dir_all(&data_dir)?;

    #[cfg(debug_assertions)]
    let (frontend, references) = {
        let project_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        (
            project_root.join("frontend").join("dist"),
            project_root.join("references"),
        )
    };

    #[cfg(not(debug_assertions))]
    let (frontend, references) = {
        let resource_dir = app.path().resource_dir()?;
        (
            resource_dir.join("frontend-dist"),
            resource_dir.join("references"),
        )
    };

    if !frontend.join("index.html").is_file() {
        return Err(format!("Frontend build is missing: {}", frontend.display()).into());
    }
    if !references.is_dir() {
        return Err(format!("Reference templates are missing: {}", references.display()).into());
    }
    let puppeteer_config = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("puppeteer-config.json")
    } else {
        app.path().resource_dir()?.join("puppeteer-config.json")
    };
    Ok((
        data_dir.join("markdown.db"),
        references,
        frontend,
        puppeteer_config,
    ))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            save_export_file,
            get_startup_markdown_file,
            exit_application,
            read_dropped_image,
            get_theme_preference,
            set_theme_preference,
            install_skill
        ])
        .setup(|app| {
            let (database_path, references, frontend, puppeteer_config) = app_paths(app.handle())?;
            let skills = skills_directory(app.handle())?;
            if let Some(parent) = database_path.parent() {
                fs::create_dir_all(parent)?;
            }
            database(&database_path)?;

            let listener = tauri::async_runtime::block_on(async {
                TcpListener::bind(("127.0.0.1", 0)).await
            })?;
            let address = listener.local_addr()?;
            let origin = format!("http://{address}");
            let data_dir = database_path
                .parent()
                .expect("database path has an app data parent")
                .to_path_buf();
            let state = AppState {
                database: Arc::new(database_path),
                references: Arc::new(references),
                skills: Arc::new(skills),
                frontend: Arc::new(frontend),
                tools: Arc::new(export::ToolPaths {
                    resource_dir: app.path().resource_dir()?,
                    data_dir,
                    development: cfg!(debug_assertions),
                }),
                puppeteer_config: Arc::new(puppeteer_config),
                origin: Arc::new(origin.clone()),
            };
            let router = api_router(state);
            println!("MarkDoc API listening on {origin}");
            tauri::async_runtime::spawn(async move {
                if let Err(error) = axum::serve(
                    listener,
                    router.into_make_service_with_connect_info::<SocketAddr>(),
                )
                .await
                {
                    eprintln!("Desktop API server failed: {error}");
                }
            });

            let main_window =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::External(origin.parse()?))
                    .title("MarkDoc — Markdown to Word")
                    .inner_size(1440.0, 960.0)
                    .min_inner_size(800.0, 600.0)
                    .build()?;
            #[cfg(windows)]
            {
                use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
                use windows_core::Interface;
                let _ = main_window.with_webview(|webview| unsafe {
                    if let Ok(core) = webview.controller().CoreWebView2() {
                        if let Ok(settings) = core.Settings() {
                            if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
                                let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
                            }
                        }
                    }
                });
            }
            let _ = main_window;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running MarkDoc");
}

#[cfg(test)]
mod tests {
    use super::{api_router, database, password_hash, password_matches, AppState};
    use crate::export;
    use axum::{
        body::Body,
        http::{header, Method, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use std::{fs, path::PathBuf, sync::Arc};
    use tempfile::tempdir;
    use tower::ServiceExt;

    fn request(method: Method, uri: &str, body: &str, cookie: Option<&str>) -> Request<Body> {
        let mut builder = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, "127.0.0.1:8123")
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(cookie) = cookie {
            builder = builder.header(header::COOKIE, cookie);
        }
        builder.body(Body::from(body.to_owned())).unwrap()
    }

    async fn json(response: axum::response::Response) -> serde_json::Value {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[test]
    fn password_hash_round_trips() {
        let hash = password_hash("correct horse battery staple");
        assert!(password_matches("correct horse battery staple", &hash));
        assert!(!password_matches("wrong password", &hash));
    }

    #[tokio::test]
    async fn local_api_preserves_auth_and_notes_contract_for_one_user() {
        let temp = tempdir().unwrap();
        let database_path = temp.path().join("markdown.db");
        database(&database_path).unwrap();
        let references = temp.path().join("references");
        fs::create_dir_all(&references).unwrap();
        fs::write(references.join("Default.docx"), b"template").unwrap();
        let skills = temp.path().join("skills");
        fs::create_dir_all(skills.join("markdoc-notes")).unwrap();
        fs::write(skills.join("markdoc-notes").join("SKILL.md"), "# Notes").unwrap();
        let frontend = temp.path().join("frontend");
        fs::create_dir_all(&frontend).unwrap();
        fs::write(frontend.join("index.html"), "<h1>MarkDoc</h1>").unwrap();
        let origin = "http://127.0.0.1:8123".to_owned();
        let app = api_router(AppState {
            database: Arc::new(database_path),
            references: Arc::new(references),
            skills: Arc::new(skills),
            frontend: Arc::new(frontend),
            tools: Arc::new(export::ToolPaths {
                resource_dir: PathBuf::from(""),
                data_dir: temp.path().to_path_buf(),
                development: false,
            }),
            puppeteer_config: Arc::new(PathBuf::from("puppeteer-config.json")),
            origin: Arc::new(origin),
        });

        let check = app
            .clone()
            .oneshot(request(
                Method::POST,
                "/api/auth/check-email",
                r#"{"email":"writer@example.com"}"#,
                None,
            ))
            .await
            .unwrap();
        assert_eq!(check.status(), StatusCode::OK);
        assert_eq!(json(check).await["exists"], false);

        let register = app
            .clone()
            .oneshot(request(
                Method::POST,
                "/api/auth/register",
                r#"{"email":"writer@example.com","password":"long password"}"#,
                None,
            ))
            .await
            .unwrap();
        assert_eq!(register.status(), StatusCode::OK);
        let cookie = register
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        let user = json(register).await;
        assert_eq!(user["email"], "writer@example.com");
        assert_eq!(user["is_admin"], true);

        let me = app
            .clone()
            .oneshot(request(Method::GET, "/api/auth/me", "", Some(&cookie)))
            .await
            .unwrap();
        assert_eq!(me.status(), StatusCode::OK);

        let note = app
            .clone()
            .oneshot(request(
                Method::POST,
                "/api/notes",
                r#"{"title":"Draft","markdown":"Hello"}"#,
                Some(&cookie),
            ))
            .await
            .unwrap();
        assert_eq!(note.status(), StatusCode::OK);
        let note = json(note).await;
        assert_eq!(note["title"], "Draft");
        assert_eq!(note["markdown"], "Hello");

        let notes = app
            .clone()
            .oneshot(request(Method::GET, "/api/notes", "", Some(&cookie)))
            .await
            .unwrap();
        assert_eq!(json(notes).await.as_array().unwrap().len(), 1);

        let second_user = app
            .clone()
            .oneshot(request(
                Method::POST,
                "/api/auth/register",
                r#"{"email":"another@example.com","password":"long password"}"#,
                None,
            ))
            .await
            .unwrap();
        assert_eq!(second_user.status(), StatusCode::CONFLICT);

        let references = app
            .clone()
            .oneshot(request(
                Method::GET,
                "/api/reference-styles",
                "",
                Some(&cookie),
            ))
            .await
            .unwrap();
        assert_eq!(json(references).await["styles"][0]["id"], "Default");

        let hostile_origin = Request::builder()
            .method(Method::GET)
            .uri("/api/health")
            .header(header::HOST, "127.0.0.1:8123")
            .header(header::ORIGIN, "https://example.com")
            .body(Body::empty())
            .unwrap();
        let blocked = app.clone().oneshot(hostile_origin).await.unwrap();
        assert_eq!(blocked.status(), StatusCode::FORBIDDEN);

        // MCP loopback auth: fails closed without loopback ConnectInfo.
        let no_peer = Request::builder()
            .method(Method::GET)
            .uri("/api/notes")
            .header(header::HOST, "127.0.0.1:8123")
            .header("x-markdoc-mcp-user", "1")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(no_peer).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );

        // MCP loopback auth: works with loopback ConnectInfo when mcp_enabled is true (default).
        let mut mcp_notes = Request::builder()
            .method(Method::GET)
            .uri("/api/notes")
            .header(header::HOST, "127.0.0.1:8123")
            .header("x-markdoc-mcp-user", "1")
            .body(Body::empty())
            .unwrap();
        mcp_notes
            .extensions_mut()
            .insert(axum::extract::ConnectInfo(std::net::SocketAddr::from((
                [127, 0, 0, 1],
                54321,
            ))));
        assert_eq!(
            app.clone().oneshot(mcp_notes).await.unwrap().status(),
            StatusCode::OK
        );

        // Skills API allowlist + traversal check.
        let skills = app
            .clone()
            .oneshot(request(Method::GET, "/api/skills", "", Some(&cookie)))
            .await
            .unwrap();
        assert_eq!(skills.status(), StatusCode::OK);
        assert_eq!(json(skills).await["skills"][0]["id"], "markdoc-notes");
        let bad_skill = app
            .clone()
            .oneshot(request(
                Method::GET,
                "/api/skills/..%2F..%2Fmain.py",
                "",
                Some(&cookie),
            ))
            .await
            .unwrap();
        assert_eq!(bad_skill.status(), StatusCode::NOT_FOUND);

        // Disabling mcp_enabled rejects MCP immediately while cookie auth continues working.
        let disable_mcp = app
            .clone()
            .oneshot(request(
                Method::PUT,
                "/api/settings",
                r#"{"settings":{"mcp_enabled":false}}"#,
                Some(&cookie),
            ))
            .await
            .unwrap();
        assert_eq!(disable_mcp.status(), StatusCode::OK);
        assert_eq!(json(disable_mcp).await["settings"]["mcp_enabled"], false);

        let mut mcp_blocked = Request::builder()
            .method(Method::GET)
            .uri("/api/notes")
            .header(header::HOST, "127.0.0.1:8123")
            .header("x-markdoc-mcp-user", "1")
            .body(Body::empty())
            .unwrap();
        mcp_blocked
            .extensions_mut()
            .insert(axum::extract::ConnectInfo(std::net::SocketAddr::from((
                [127, 0, 0, 1],
                54321,
            ))));
        assert_eq!(
            app.clone().oneshot(mcp_blocked).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );

        let cookie_still_ok = app
            .oneshot(request(Method::GET, "/api/notes", "", Some(&cookie)))
            .await
            .unwrap();
        assert_eq!(cookie_still_ok.status(), StatusCode::OK);
    }
}
