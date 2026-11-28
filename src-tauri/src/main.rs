#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteMetadata {
    pub title: String,
    pub file_path: String,
    pub rel_path: String,
    pub folder: String,
    pub modified: u64,
    pub created: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultChangedPayload {
    pub kind: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitCommitInfo {
    pub hash: String,
    pub short_hash: String,
    pub date: String,
    pub message: String,
}

struct WatcherHandle {
    _watcher: RecommendedWatcher,
    stop_flag: Arc<AtomicBool>,
}

#[derive(Default)]
struct VaultWatcherState {
    active: Mutex<Option<WatcherHandle>>,
    recent_internal_writes: Arc<Mutex<HashMap<PathBuf, Instant>>>,
}

fn normalize_path(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn ensure_within_vault(vault_dir: &str, target_path: &str) -> Result<PathBuf, String> {
    let vault_root = fs::canonicalize(Path::new(vault_dir))
        .map_err(|e| format!("Invalid vault directory '{}': {}", vault_dir, e))?;
    let raw_target = Path::new(target_path);

    if raw_target
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Path traversal ('..') is not allowed outside the vault".to_string());
    }

    let candidate = if raw_target.is_absolute() {
        raw_target.to_path_buf()
    } else {
        vault_root.join(raw_target)
    };

    if candidate.exists() {
        let canon = fs::canonicalize(&candidate)
            .map_err(|e| format!("Failed to resolve path '{}': {}", target_path, e))?;
        if !canon.starts_with(&vault_root) {
            return Err("Access denied: path is outside the active vault".to_string());
        }
        return Ok(canon);
    }

    let mut suffix_parts: Vec<std::ffi::OsString> = Vec::new();
    let mut ancestor = candidate.as_path();
    while !ancestor.exists() {
        let name = ancestor
            .file_name()
            .ok_or_else(|| format!("Invalid target path '{}'", target_path))?;
        suffix_parts.push(name.to_os_string());
        ancestor = ancestor
            .parent()
            .ok_or_else(|| format!("Invalid target path '{}'", target_path))?;
    }

    let canon_ancestor = fs::canonicalize(ancestor)
        .map_err(|e| format!("Failed to resolve ancestor for '{}': {}", target_path, e))?;
    if !canon_ancestor.starts_with(&vault_root) {
        return Err("Access denied: path is outside the active vault".to_string());
    }

    let mut resolved = canon_ancestor;
    for part in suffix_parts.into_iter().rev() {
        resolved.push(part);
    }
    Ok(resolved)
}

fn mark_internal_write(writes: &Arc<Mutex<HashMap<PathBuf, Instant>>>, path: &Path) {
    let norm = normalize_path(path);
    if let Ok(mut map) = writes.lock() {
        let now = Instant::now();
        map.retain(|_, ts| now.duration_since(*ts) < Duration::from_secs(2));
        map.insert(norm, now);
    }
}

fn is_recent_internal_write(writes: &Arc<Mutex<HashMap<PathBuf, Instant>>>, path: &Path) -> bool {
    let norm = normalize_path(path);
    if let Ok(mut map) = writes.lock() {
        let now = Instant::now();
        map.retain(|_, ts| now.duration_since(*ts) < Duration::from_secs(2));
        if let Some(ts) = map.get(&norm) {
            return now.duration_since(*ts) < Duration::from_millis(600);
        }
    }
    false
}

fn is_hidden_or_temp(path: &Path, vault_root: &Path) -> bool {
    let rel = path.strip_prefix(vault_root).unwrap_or(path);
    for comp in rel.components() {
        if let Some(name) = comp.as_os_str().to_str() {
            if name.starts_with('.') || name.ends_with('~') || name.ends_with(".swp") {
                return true;
            }
        }
    }
    false
}

fn is_markdown_or_dir(path: &Path) -> bool {
    if path.is_dir() {
        return true;
    }
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("md"))
        .unwrap_or(false)
}

fn sanitize_filename(title: &str) -> String {
    let sanitized: String = title
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            _ => c,
        })
        .collect();
    let trimmed = sanitized.trim_matches('.').trim();
    if trimmed.is_empty() {
        "Untitled".to_string()
    } else {
        trimmed.to_string()
    }
}

fn sanitize_rel_folder_path(rel_path: &str) -> Result<PathBuf, String> {
    let mut clean = PathBuf::new();
    for seg in rel_path.split(['/', '\\']) {
        let trimmed = seg.trim();
        if trimmed.is_empty() || trimmed == "." {
            continue;
        }
        if trimmed == ".." {
            return Err("Invalid folder path: '..' is not allowed".to_string());
        }
        clean.push(sanitize_filename(trimmed));
    }
    Ok(clean)
}

fn sanitize_existing_rel_path(rel_path: &str) -> Result<PathBuf, String> {
    let mut clean = PathBuf::new();
    for seg in rel_path.split(['/', '\\']) {
        let trimmed = seg.trim();
        if trimmed.is_empty() || trimmed == "." {
            continue;
        }
        if trimmed == ".." {
            return Err("Invalid path: '..' is not allowed".to_string());
        }
        clean.push(trimmed);
    }
    if clean.as_os_str().is_empty() {
        return Err("Target path cannot be empty".to_string());
    }
    Ok(clean)
}

fn to_slash_rel_path(vault_root: &Path, full_path: &Path) -> String {
    let rel = full_path.strip_prefix(vault_root).unwrap_or(full_path);
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(s) => s.to_str().map(|v| v.to_string()),
            _ => None,
        })
        .collect::<Vec<String>>()
        .join("/")
}

fn format_utc_timestamp(secs: u64) -> String {
    let days = (secs / 86400) as i64;
    let rem = secs % 86400;
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;

    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        year, m, d, hour, minute, second
    )
}

fn run_git(dir: &Path, args: &[&str]) -> Result<std::process::Output, String> {
    Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .map_err(|e| format!("Failed to execute git: {}", e))
}

fn ensure_git_repo(vault_path: &Path) -> Result<bool, String> {
    if !vault_path.exists() {
        fs::create_dir_all(vault_path)
            .map_err(|e| format!("Failed to create vault directory: {}", e))?;
    }

    let git_dir = vault_path.join(".git");
    let newly_created = !git_dir.exists();

    if newly_created {
        let out = run_git(vault_path, &["init"])?;
        if !out.status.success() {
            return Err(format!(
                "git init failed: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
    }

    // Ensure local user.name and user.email exist so commits never fail
    let name_out = run_git(vault_path, &["config", "user.name"])?;
    if !name_out.status.success() || String::from_utf8_lossy(&name_out.stdout).trim().is_empty() {
        let _ = run_git(vault_path, &["config", "user.name", "Zen Notes"]);
    }
    let email_out = run_git(vault_path, &["config", "user.email"])?;
    if !email_out.status.success() || String::from_utf8_lossy(&email_out.stdout).trim().is_empty() {
        let _ = run_git(vault_path, &["config", "user.email", "zen-notes@local"]);
    }

    let gitignore_path = vault_path.join(".gitignore");
    if !gitignore_path.exists() {
        let _ = fs::write(&gitignore_path, ".DS_Store\nThumbs.db\n*.swp\n*~\n");
    }

    Ok(newly_created)
}

#[tauri::command]
fn init_git_repo(vault_dir: String) -> Result<bool, String> {
    let vault_path = Path::new(&vault_dir);
    ensure_git_repo(vault_path)
}

#[tauri::command]
fn git_snapshot(vault_dir: String, note_title: Option<String>) -> Result<String, String> {
    let vault_path = Path::new(&vault_dir);
    ensure_git_repo(vault_path)?;

    let add_out = run_git(vault_path, &["add", "-A"])?;
    if !add_out.status.success() {
        return Err(format!(
            "git add failed: {}",
            String::from_utf8_lossy(&add_out.stderr)
        ));
    }

    let status_out = run_git(vault_path, &["status", "--porcelain"])?;
    if String::from_utf8_lossy(&status_out.stdout).trim().is_empty() {
        return Ok("clean".to_string());
    }

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let ts = format_utc_timestamp(now_secs);
    let title = note_title
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("Vault");
    let msg = format!("snapshot: {} ({})", title, ts);

    let commit_out = run_git(vault_path, &["commit", "-m", &msg])?;
    if !commit_out.status.success() {
        return Err(format!(
            "git commit failed: {}",
            String::from_utf8_lossy(&commit_out.stderr)
        ));
    }

    Ok("committed".to_string())
}

#[tauri::command]
fn get_note_history(file_path: String) -> Vec<GitCommitInfo> {
    let path = Path::new(&file_path);
    let Some(parent) = path.parent() else {
        return Vec::new();
    };
    if !parent.exists() {
        return Vec::new();
    }

    let Ok(top_out) = run_git(parent, &["rev-parse", "--show-toplevel"]) else {
        return Vec::new();
    };
    if !top_out.status.success() {
        return Vec::new();
    }
    let repo_root_str = String::from_utf8_lossy(&top_out.stdout).trim().to_string();
    let repo_root = PathBuf::from(&repo_root_str);

    let norm_root = normalize_path(&repo_root);
    let norm_file = normalize_path(path);
    let rel_str = to_slash_rel_path(&norm_root, &norm_file);

    let Ok(log_out) = run_git(
        &repo_root,
        &[
            "log",
            "--follow",
            "-n",
            "30",
            "--pretty=format:%H\x1f%h\x1f%ai\x1f%s",
            "--",
            &rel_str,
        ],
    ) else {
        return Vec::new();
    };

    if !log_out.status.success() {
        return Vec::new();
    }

    let stdout = String::from_utf8_lossy(&log_out.stdout);
    stdout
        .lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\x1f').collect();
            if parts.len() >= 4 {
                Some(GitCommitInfo {
                    hash: parts[0].to_string(),
                    short_hash: parts[1].to_string(),
                    date: parts[2].to_string(),
                    message: parts[3..].join(" "),
                })
            } else {
                None
            }
        })
        .collect()
}

#[tauri::command]
fn restore_note_version(
    file_path: String,
    commit_hash: String,
    state: State<'_, VaultWatcherState>,
) -> Result<(), String> {
    let clean_hash = commit_hash.trim();
    if clean_hash.is_empty()
        || clean_hash.len() > 40
        || !clean_hash.chars().all(|c| c.is_ascii_hexdigit())
    {
        return Err("Invalid commit hash".to_string());
    }

    let path = Path::new(&file_path);
    let parent = path
        .parent()
        .ok_or_else(|| "Invalid file path".to_string())?;

    let top_out = run_git(parent, &["rev-parse", "--show-toplevel"])?;
    if !top_out.status.success() {
        return Err("Not a git repository".to_string());
    }
    let repo_root = PathBuf::from(String::from_utf8_lossy(&top_out.stdout).trim());
    let norm_root = normalize_path(&repo_root);
    let norm_file = normalize_path(path);
    let rel_str = to_slash_rel_path(&norm_root, &norm_file);

    let spec = format!("{}:{}", clean_hash, rel_str);
    let show_out = run_git(&repo_root, &["show", &spec])?;
    if !show_out.status.success() {
        return Err(format!(
            "Failed to read version {}: {}",
            clean_hash,
            String::from_utf8_lossy(&show_out.stderr)
        ));
    }

    mark_internal_write(&state.recent_internal_writes, path);
    fs::write(path, &show_out.stdout)
        .map_err(|e| format!("Failed to write restored file: {}", e))?;

    let title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Note");
    let short = &clean_hash[..clean_hash.len().min(7)];
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let ts = format_utc_timestamp(now_secs);
    let msg = format!("snapshot: Restore {} ({}) ({})", title, short, ts);
    let _ = run_git(&repo_root, &["add", "-A"]);
    let _ = run_git(&repo_root, &["commit", "-m", &msg]);

    Ok(())
}

#[tauri::command]
fn get_commit_diff(file_path: String, commit_hash: String) -> Result<String, String> {
    let clean_hash = commit_hash.trim();
    if clean_hash.is_empty()
        || clean_hash.len() > 40
        || !clean_hash.chars().all(|c| c.is_ascii_hexdigit())
    {
        return Err("Invalid commit hash".to_string());
    }

    let path = Path::new(&file_path);
    let parent = path
        .parent()
        .ok_or_else(|| "Invalid file path".to_string())?;
    if !parent.exists() {
        return Err("Parent directory does not exist".to_string());
    }

    let top_out = run_git(parent, &["rev-parse", "--show-toplevel"])?;
    if !top_out.status.success() {
        return Err("Not a git repository".to_string());
    }
    let repo_root = PathBuf::from(String::from_utf8_lossy(&top_out.stdout).trim());
    let norm_root = normalize_path(&repo_root);
    let norm_file = normalize_path(path);
    let rel_str = to_slash_rel_path(&norm_root, &norm_file);

    let show_out = run_git(
        &repo_root,
        &["show", "--format=", "--patch", clean_hash, "--", &rel_str],
    )?;
    if !show_out.status.success() {
        return Err(format!(
            "Failed to read commit diff {}: {}",
            clean_hash,
            String::from_utf8_lossy(&show_out.stderr)
        ));
    }

    Ok(String::from_utf8_lossy(&show_out.stdout).to_string())
}

#[tauri::command]
fn move_item(
    vault_dir: String,
    src_rel_path: String,
    dest_folder_rel_path: String,
    state: State<'_, VaultWatcherState>,
) -> Result<String, String> {
    let vault_root = Path::new(&vault_dir);
    let src_rel = sanitize_existing_rel_path(&src_rel_path)?;
    let src_path = vault_root.join(&src_rel);

    if !src_path.exists() {
        return Err(format!("Source item '{}' does not exist", src_rel_path));
    }

    let norm_root = normalize_path(vault_root);
    let norm_src = normalize_path(&src_path);
    if norm_src == norm_root || !norm_src.starts_with(&norm_root) {
        return Err("Refusing to move item outside vault root".to_string());
    }

    let trimmed_dest = dest_folder_rel_path.trim();
    let dest_dir = if trimmed_dest.is_empty() || trimmed_dest == "." || trimmed_dest == "/" {
        vault_root.to_path_buf()
    } else {
        let clean_dest_rel = sanitize_rel_folder_path(trimmed_dest)?;
        if src_path.is_dir() {
            let src_slash = to_slash_rel_path(vault_root, &src_path);
            let dest_slash = clean_dest_rel
                .components()
                .filter_map(|c| match c {
                    Component::Normal(s) => s.to_str().map(|v| v.to_string()),
                    _ => None,
                })
                .collect::<Vec<String>>()
                .join("/");
            if dest_slash == src_slash || dest_slash.starts_with(&format!("{}/", src_slash)) {
                return Err("Cannot move a folder into itself or one of its subfolders".to_string());
            }
        }
        vault_root.join(&clean_dest_rel)
    };

    if dest_dir.exists() {
        let norm_dest_dir = normalize_path(&dest_dir);
        if src_path.is_dir() && (norm_dest_dir == norm_src || norm_dest_dir.starts_with(&norm_src)) {
            return Err("Cannot move a folder into itself or one of its subfolders".to_string());
        }
        if !dest_dir.is_dir() {
            return Err("Destination is not a folder".to_string());
        }
    } else {
        fs::create_dir_all(&dest_dir)
            .map_err(|e| format!("Failed to create destination folder: {}", e))?;
    }

    let file_name = src_path
        .file_name()
        .ok_or_else(|| "Invalid source item name".to_string())?;
    let dest_path = dest_dir.join(file_name);

    if dest_path == src_path {
        return Ok(to_slash_rel_path(vault_root, &dest_path));
    }

    if dest_path.exists() {
        return Err(format!(
            "An item named '{}' already exists in destination",
            file_name.to_string_lossy()
        ));
    }

    mark_internal_write(&state.recent_internal_writes, &src_path);
    mark_internal_write(&state.recent_internal_writes, &dest_path);
    fs::rename(&src_path, &dest_path)
        .map_err(|e| format!("Failed to move item: {}", e))?;

    Ok(to_slash_rel_path(vault_root, &dest_path))
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let raw = input
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(input);
    let mut out = Vec::with_capacity(raw.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;

    for b in raw.bytes() {
        if b.is_ascii_whitespace() || b == b'=' {
            continue;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("Invalid base64 character in image data".to_string()),
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

#[tauri::command]
fn save_image_asset(
    vault_dir: String,
    filename: String,
    base64_data: String,
    state: State<'_, VaultWatcherState>,
) -> Result<String, String> {
    let vault_root = Path::new(&vault_dir);
    let assets_dir = vault_root.join("assets");
    fs::create_dir_all(&assets_dir)
        .map_err(|e| format!("Failed to create assets directory: {}", e))?;

    let raw_name = Path::new(filename.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("pasted-image.png");

    let (raw_stem, raw_ext) = match raw_name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() => (s, e),
        _ => (raw_name, "png"),
    };
    let safe_stem = sanitize_filename(raw_stem);
    let safe_ext: String = raw_ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let ext = if safe_ext.is_empty() { "png" } else { &safe_ext };

    let mut candidate = format!("{}.{}", safe_stem, ext);
    let mut dest_path = assets_dir.join(&candidate);
    let mut counter = 2;
    while dest_path.exists() {
        candidate = format!("{}-{}.{}", safe_stem, counter, ext);
        dest_path = assets_dir.join(&candidate);
        counter += 1;
    }

    let bytes = decode_base64(&base64_data)?;
    mark_internal_write(&state.recent_internal_writes, &dest_path);
    fs::write(&dest_path, &bytes)
        .map_err(|e| format!("Failed to save image asset: {}", e))?;

    Ok(format!("assets/{}", candidate))
}

#[tauri::command]
fn read_image_asset(vault_dir: String, rel_path: String) -> Result<String, String> {
    let vault_root = Path::new(&vault_dir);
    let clean_rel = sanitize_existing_rel_path(&rel_path)?;
    let target_path = vault_root.join(&clean_rel);
    if !target_path.exists() || !target_path.is_file() {
        return Err(format!("Asset '{}' not found", rel_path));
    }

    let norm_root = normalize_path(vault_root);
    let norm_target = normalize_path(&target_path);
    if !norm_target.starts_with(&norm_root) {
        return Err("Refusing to read asset outside vault root".to_string());
    }

    let bytes = fs::read(&target_path)
        .map_err(|e| format!("Failed to read asset '{}': {}", rel_path, e))?;
    let ext = target_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        _ => "image/png",
    };

    Ok(format!("data:{};base64,{}", mime, encode_base64(&bytes)))
}

#[tauri::command]
fn get_default_vault_dir() -> Result<String, String> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map_err(|e| format!("Could not determine home directory: {}", e))?;

    let docs = PathBuf::from(&home).join("Documents");
    let vault_path = if docs.exists() {
        docs.join("ZenVault")
    } else {
        PathBuf::from(&home).join("ZenVault")
    };

    fs::create_dir_all(&vault_path)
        .map_err(|e| format!("Failed to create default vault directory: {}", e))?;

    Ok(vault_path.to_string_lossy().to_string())
}

fn collect_markdown_files(vault_root: &Path, dir_path: &Path, notes: &mut Vec<NoteMetadata>) {
    let entries = match fs::read_dir(dir_path) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.starts_with('.') {
                continue;
            }
        }

        if path.is_dir() {
            collect_markdown_files(vault_root, &path, notes);
            continue;
        }

        if !path.is_file() {
            continue;
        }

        let is_md = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_md {
            continue;
        }

        let title = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled")
            .to_string();

        let meta_res = entry.metadata();
        let modified = meta_res
            .as_ref()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let created = meta_res
            .as_ref()
            .ok()
            .and_then(|m| m.created().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(modified);

        let rel_path = to_slash_rel_path(vault_root, &path);
        let folder = path
            .parent()
            .map(|p| to_slash_rel_path(vault_root, p))
            .unwrap_or_default();

        notes.push(NoteMetadata {
            title,
            file_path: path.to_string_lossy().to_string(),
            rel_path,
            folder,
            modified,
            created,
        });
    }
}

fn collect_folders(vault_root: &Path, dir_path: &Path, folders: &mut Vec<String>) {
    let entries = match fs::read_dir(dir_path) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.starts_with('.') {
                continue;
            }
        }
        let rel = to_slash_rel_path(vault_root, &path);
        if !rel.is_empty() {
            folders.push(rel);
        }
        collect_folders(vault_root, &path, folders);
    }
}

#[tauri::command]
fn list_vault_notes(vault_dir: String) -> Vec<NoteMetadata> {
    let dir_path = Path::new(&vault_dir);
    let mut notes = Vec::new();
    collect_markdown_files(dir_path, dir_path, &mut notes);
    notes.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
    notes
}

#[tauri::command]
fn list_vault_folders(vault_dir: String) -> Vec<String> {
    let dir_path = Path::new(&vault_dir);
    let mut folders = Vec::new();
    collect_folders(dir_path, dir_path, &mut folders);
    folders.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
    folders
}

#[tauri::command]
fn read_note(vault_dir: String, file_path: String) -> Result<String, String> {
    let safe_path = ensure_within_vault(&vault_dir, &file_path)?;
    fs::read_to_string(&safe_path)
        .map_err(|e| format!("Failed to read note '{}': {}", file_path, e))
}

#[tauri::command]
fn save_note(
    vault_dir: String,
    file_path: String,
    content: String,
    state: State<'_, VaultWatcherState>,
) -> Result<(), String> {
    let safe_path = ensure_within_vault(&vault_dir, &file_path)?;
    if let Some(parent) = safe_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directory: {}", e))?;
        }
    }
    mark_internal_write(&state.recent_internal_writes, &safe_path);
    fs::write(&safe_path, content)
        .map_err(|e| format!("Failed to save note '{}': {}", file_path, e))
}

#[tauri::command]
fn create_note(
    vault_dir: String,
    title: String,
    folder_rel_path: Option<String>,
    state: State<'_, VaultWatcherState>,
) -> Result<String, String> {
    let vault_root = Path::new(&vault_dir);
    let target_dir = match folder_rel_path {
        Some(ref rel) if !rel.trim().is_empty() => {
            let clean_rel = sanitize_rel_folder_path(rel)?;
            vault_root.join(clean_rel)
        }
        _ => vault_root.to_path_buf(),
    };

    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Failed to create directory '{}': {}", target_dir.display(), e))?;

    let safe_name = sanitize_filename(&title);
    let file_path = target_dir.join(format!("{}.md", safe_name));

    if !file_path.exists() {
        let initial_content = format!("# {}\n\n", title.trim());
        mark_internal_write(&state.recent_internal_writes, &file_path);
        fs::write(&file_path, initial_content)
            .map_err(|e| format!("Failed to create note '{}': {}", file_path.display(), e))?;
    }

    Ok(file_path.to_string_lossy().to_string())
}

#[tauri::command]
fn create_folder(
    vault_dir: String,
    rel_path: String,
    state: State<'_, VaultWatcherState>,
) -> Result<String, String> {
    let clean_rel = sanitize_rel_folder_path(&rel_path)?;
    if clean_rel.as_os_str().is_empty() {
        return Err("Folder name cannot be empty".to_string());
    }
    let vault_root = Path::new(&vault_dir);
    let full_path = vault_root.join(&clean_rel);
    mark_internal_write(&state.recent_internal_writes, &full_path);
    fs::create_dir_all(&full_path)
        .map_err(|e| format!("Failed to create folder '{}': {}", full_path.display(), e))?;
    Ok(to_slash_rel_path(vault_root, &full_path))
}

#[tauri::command]
fn rename_note(
    vault_dir: String,
    old_file_path: String,
    new_title: String,
    state: State<'_, VaultWatcherState>,
) -> Result<NoteMetadata, String> {
    let vault_root = fs::canonicalize(Path::new(&vault_dir))
        .map_err(|e| format!("Invalid vault directory '{}': {}", vault_dir, e))?;
    let old_path = ensure_within_vault(&vault_dir, &old_file_path)?;
    if !old_path.exists() {
        return Err(format!("Source note '{}' does not exist", old_file_path));
    }

    let safe_title = sanitize_filename(&new_title);
    let parent_dir = old_path.parent().unwrap_or(&vault_root);
    let new_path = ensure_within_vault(
        &vault_dir,
        &parent_dir.join(format!("{}.md", safe_title)).to_string_lossy(),
    )?;

    if new_path != old_path {
        if new_path.exists() {
            return Err(format!("A note named '{}' already exists in this folder", safe_title));
        }
        mark_internal_write(&state.recent_internal_writes, &old_path);
        mark_internal_write(&state.recent_internal_writes, &new_path);
        fs::rename(&old_path, &new_path)
            .map_err(|e| format!("Failed to rename note: {}", e))?;
    }

    let meta_res = fs::metadata(&new_path);
    let modified = meta_res
        .as_ref()
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let created = meta_res
        .as_ref()
        .ok()
        .and_then(|m| m.created().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(modified);

    let rel_path = to_slash_rel_path(&vault_root, &new_path);
    let folder = new_path
        .parent()
        .map(|p| to_slash_rel_path(&vault_root, p))
        .unwrap_or_default();

    Ok(NoteMetadata {
        title: safe_title,
        file_path: new_path.to_string_lossy().to_string(),
        rel_path,
        folder,
        modified,
        created,
    })
}

#[tauri::command]
fn rename_folder(
    vault_dir: String,
    old_rel_path: String,
    new_name: String,
    state: State<'_, VaultWatcherState>,
) -> Result<String, String> {
    let vault_root = Path::new(&vault_dir);
    let old_rel = sanitize_existing_rel_path(&old_rel_path)?;
    let old_path = vault_root.join(&old_rel);
    if !old_path.exists() || !old_path.is_dir() {
        return Err(format!("Folder '{}' does not exist", old_rel_path));
    }

    let safe_name = sanitize_filename(&new_name);
    let parent_dir = old_path.parent().unwrap_or(vault_root);
    let new_path = parent_dir.join(&safe_name);

    if new_path != old_path {
        if new_path.exists() {
            return Err(format!("A folder named '{}' already exists here", safe_name));
        }
        mark_internal_write(&state.recent_internal_writes, &old_path);
        mark_internal_write(&state.recent_internal_writes, &new_path);
        fs::rename(&old_path, &new_path)
            .map_err(|e| format!("Failed to rename folder: {}", e))?;
    }

    Ok(to_slash_rel_path(vault_root, &new_path))
}

#[tauri::command]
fn duplicate_note(
    vault_dir: String,
    file_path: String,
    state: State<'_, VaultWatcherState>,
) -> Result<NoteMetadata, String> {
    let vault_root = Path::new(&vault_dir);
    let src_path = PathBuf::from(&file_path);
    if !src_path.exists() || !src_path.is_file() {
        return Err(format!("Source note '{}' does not exist", file_path));
    }

    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled");
    let parent_dir = src_path.parent().unwrap_or(vault_root);

    let mut copy_title = format!("{} Copy", stem);
    let mut dest_path = parent_dir.join(format!("{}.md", copy_title));
    let mut counter = 2;
    while dest_path.exists() {
        copy_title = format!("{} Copy {}", stem, counter);
        dest_path = parent_dir.join(format!("{}.md", copy_title));
        counter += 1;
    }

    mark_internal_write(&state.recent_internal_writes, &dest_path);
    fs::copy(&src_path, &dest_path)
        .map_err(|e| format!("Failed to duplicate note: {}", e))?;

    let meta_res = fs::metadata(&dest_path);
    let modified = meta_res
        .as_ref()
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let created = meta_res
        .as_ref()
        .ok()
        .and_then(|m| m.created().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(modified);

    let rel_path = to_slash_rel_path(vault_root, &dest_path);
    let folder = dest_path
        .parent()
        .map(|p| to_slash_rel_path(vault_root, p))
        .unwrap_or_default();

    Ok(NoteMetadata {
        title: copy_title,
        file_path: dest_path.to_string_lossy().to_string(),
        rel_path,
        folder,
        modified,
        created,
    })
}

#[tauri::command]
fn delete_permanently(
    vault_dir: String,
    rel_path: String,
    state: State<'_, VaultWatcherState>,
) -> Result<(), String> {
    let vault_root = Path::new(&vault_dir);
    let clean_rel = sanitize_existing_rel_path(&rel_path)?;
    let target_path = vault_root.join(&clean_rel);

    if !target_path.exists() {
        return Err(format!("Item '{}' does not exist", rel_path));
    }

    let norm_root = normalize_path(vault_root);
    let norm_target = normalize_path(&target_path);
    if norm_target == norm_root || !norm_target.starts_with(&norm_root) {
        return Err("Refusing to delete outside vault root".to_string());
    }

    mark_internal_write(&state.recent_internal_writes, &target_path);
    if target_path.is_dir() {
        fs::remove_dir_all(&target_path)
            .map_err(|e| format!("Failed to delete folder: {}", e))?;
    } else {
        fs::remove_file(&target_path)
            .map_err(|e| format!("Failed to delete note: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
fn archive_item(
    vault_dir: String,
    rel_path: String,
    state: State<'_, VaultWatcherState>,
) -> Result<String, String> {
    let vault_root = Path::new(&vault_dir);
    let src_rel = sanitize_existing_rel_path(&rel_path)?;

    let src_path = vault_root.join(&src_rel);
    if !src_path.exists() {
        return Err(format!("Item '{}' does not exist", rel_path));
    }

    let first_comp = src_rel
        .components()
        .next()
        .and_then(|c| c.as_os_str().to_str())
        .unwrap_or("");
    if first_comp == "_archive" {
        return Err("Item is already in _archive".to_string());
    }

    let archive_root = vault_root.join("_archive");
    fs::create_dir_all(&archive_root)
        .map_err(|e| format!("Failed to create _archive folder: {}", e))?;

    let file_name = src_path
        .file_name()
        .ok_or_else(|| "Invalid item name".to_string())?;
    let mut dest_path = archive_root.join(file_name);

    if dest_path.exists() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if src_path.is_dir() {
            let name = file_name.to_string_lossy();
            dest_path = archive_root.join(format!("{}-{}", name, ts));
        } else {
            let stem = src_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("note");
            let ext = src_path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("md");
            dest_path = archive_root.join(format!("{}-{}.{}", stem, ts, ext));
        }
    }

    mark_internal_write(&state.recent_internal_writes, &src_path);
    mark_internal_write(&state.recent_internal_writes, &dest_path);
    fs::rename(&src_path, &dest_path)
        .map_err(|e| format!("Failed to move item to _archive: {}", e))?;

    Ok(to_slash_rel_path(vault_root, &dest_path))
}

#[tauri::command]
fn watch_vault(
    app: AppHandle,
    state: State<'_, VaultWatcherState>,
    vault_dir: String,
) -> Result<(), String> {
    let vault_path = PathBuf::from(&vault_dir);
    if !vault_path.exists() {
        fs::create_dir_all(&vault_path)
            .map_err(|e| format!("Failed to create vault directory '{}': {}", vault_dir, e))?;
    }

    // Automatically initialize Git repo in the vault if not already present
    let _ = ensure_git_repo(&vault_path);

    let mut active_guard = state
        .active
        .lock()
        .map_err(|e| format!("Failed to lock watcher state: {}", e))?;

    if let Some(prev) = active_guard.take() {
        prev.stop_flag.store(true, Ordering::SeqCst);
    }

    let stop_flag = Arc::new(AtomicBool::new(false));
    let thread_stop = Arc::clone(&stop_flag);
    let recent_writes = Arc::clone(&state.recent_internal_writes);
    let vault_root_for_cb = vault_path.clone();

    let (tx, rx) = mpsc::channel::<(String, Vec<PathBuf>)>();

    let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
        if let Ok(event) = res {
            let kind_label = match event.kind {
                EventKind::Create(_) => Some("created"),
                EventKind::Modify(ModifyKind::Metadata(_)) => None,
                EventKind::Modify(ModifyKind::Name(_)) => Some("renamed"),
                EventKind::Modify(_) => Some("modified"),
                EventKind::Remove(_) => Some("deleted"),
                _ => None,
            };

            let Some(kind) = kind_label else {
                return;
            };

            let relevant_paths: Vec<PathBuf> = event
                .paths
                .into_iter()
                .filter(|p| {
                    !is_hidden_or_temp(p, &vault_root_for_cb)
                        && (kind == "deleted" || kind == "renamed" || is_markdown_or_dir(p))
                        && !is_recent_internal_write(&recent_writes, p)
                })
                .collect();

            if !relevant_paths.is_empty() {
                let _ = tx.send((kind.to_string(), relevant_paths));
            }
        }
    })
    .map_err(|e| format!("Failed to initialize filesystem watcher: {}", e))?;

    watcher
        .watch(&vault_path, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed to watch vault '{}': {}", vault_dir, e))?;

    std::thread::spawn(move || {
        let debounce_window = Duration::from_millis(150);
        let mut pending_paths: HashSet<String> = HashSet::new();
        let mut pending_kind: Option<String> = None;

        while !thread_stop.load(Ordering::SeqCst) {
            let timeout = if pending_paths.is_empty() {
                Duration::from_millis(300)
            } else {
                debounce_window
            };

            match rx.recv_timeout(timeout) {
                Ok((kind, paths)) => {
                    pending_kind = Some(match pending_kind.take() {
                        Some(prev) if prev == kind => prev,
                        Some(_) => "changed".to_string(),
                        None => kind,
                    });
                    for p in paths {
                        pending_paths.insert(p.to_string_lossy().to_string());
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if !pending_paths.is_empty() && !thread_stop.load(Ordering::SeqCst) {
                        let payload = VaultChangedPayload {
                            kind: pending_kind.take().unwrap_or_else(|| "changed".to_string()),
                            paths: pending_paths.drain().collect(),
                        };
                        let _ = app.emit("vault-changed", payload);
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });

    *active_guard = Some(WatcherHandle {
        _watcher: watcher,
        stop_flag,
    });

    Ok(())
}

#[tauri::command]
fn check_git_available() -> bool {
    std::process::Command::new("git")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http:// and https:// URLs are allowed".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("Invalid control characters in URL".to_string());
    }

    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(trimmed)
        .spawn()
        .map_err(|e| format!("Failed to open URL: {}", e))?;

    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(trimmed)
        .spawn()
        .map_err(|e| format!("Failed to open URL: {}", e))?;

    #[cfg(target_os = "windows")]
    std::process::Command::new("cmd")
        .args(["/C", "start", "", trimmed])
        .spawn()
        .map_err(|e| format!("Failed to open URL: {}", e))?;

    Ok(())
}

#[tauri::command]
fn export_html_file(file_path: String, content: String) -> Result<(), String> {
    fs::write(&file_path, content)
        .map_err(|e| format!("Failed to export HTML '{}': {}", file_path, e))
}

fn main() {
    tauri::Builder::default()
        .manage(VaultWatcherState::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_default_vault_dir,
            list_vault_notes,
            list_vault_folders,
            read_note,
            save_note,
            create_note,
            create_folder,
            rename_note,
            rename_folder,
            duplicate_note,
            delete_permanently,
            archive_item,
            watch_vault,
            init_git_repo,
            git_snapshot,
            get_note_history,
            restore_note_version,
            get_commit_diff,
            move_item,
            save_image_asset,
            read_image_asset,
            export_html_file,
            open_external_url,
            check_git_available
        ])
        .run(tauri::generate_context!())
        .expect("error while running zen-notes");
}
