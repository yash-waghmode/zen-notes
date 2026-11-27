#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteMetadata {
    pub title: String,
    pub file_path: String,
    pub rel_path: String,
    pub folder: String,
    pub modified: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultChangedPayload {
    pub kind: String,
    pub paths: Vec<String>,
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

        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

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
fn read_note(file_path: String) -> Result<String, String> {
    fs::read_to_string(&file_path).map_err(|e| format!("Failed to read note '{}': {}", file_path, e))
}

#[tauri::command]
fn save_note(
    file_path: String,
    content: String,
    state: State<'_, VaultWatcherState>,
) -> Result<(), String> {
    let path = Path::new(&file_path);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directory: {}", e))?;
        }
    }
    mark_internal_write(&state.recent_internal_writes, path);
    fs::write(path, content).map_err(|e| format!("Failed to save note '{}': {}", file_path, e))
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
    let vault_root = Path::new(&vault_dir);
    let old_path = PathBuf::from(&old_file_path);
    if !old_path.exists() {
        return Err(format!("Source note '{}' does not exist", old_file_path));
    }

    let safe_title = sanitize_filename(&new_title);
    let parent_dir = old_path.parent().unwrap_or(vault_root);
    let new_path = parent_dir.join(format!("{}.md", safe_title));

    if new_path != old_path {
        if new_path.exists() {
            return Err(format!("A note named '{}' already exists in this folder", safe_title));
        }
        mark_internal_write(&state.recent_internal_writes, &old_path);
        mark_internal_write(&state.recent_internal_writes, &new_path);
        fs::rename(&old_path, &new_path)
            .map_err(|e| format!("Failed to rename note: {}", e))?;
    }

    let modified = fs::metadata(&new_path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let rel_path = to_slash_rel_path(vault_root, &new_path);
    let folder = new_path
        .parent()
        .map(|p| to_slash_rel_path(vault_root, p))
        .unwrap_or_default();

    Ok(NoteMetadata {
        title: safe_title,
        file_path: new_path.to_string_lossy().to_string(),
        rel_path,
        folder,
        modified,
    })
}

#[tauri::command]
fn archive_item(
    vault_dir: String,
    rel_path: String,
    state: State<'_, VaultWatcherState>,
) -> Result<String, String> {
    let vault_root = Path::new(&vault_dir);
    let mut src_rel = PathBuf::new();
    for seg in rel_path.split(['/', '\\']) {
        let trimmed = seg.trim();
        if trimmed.is_empty() || trimmed == "." {
            continue;
        }
        if trimmed == ".." {
            return Err("Invalid path".to_string());
        }
        src_rel.push(trimmed);
    }

    if src_rel.as_os_str().is_empty() {
        return Err("Target path cannot be empty".to_string());
    }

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
        let ts = std::time::SystemTime::now()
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
            archive_item,
            watch_vault
        ])
        .run(tauri::generate_context!())
        .expect("error while running zen-notes");
}
