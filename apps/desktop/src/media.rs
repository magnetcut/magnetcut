// Media files read where they are, instead of copied into the web view's
// storage (docs/NATIVE.md, phase 1). The editor reads a file by its path, and
// only a file the user gave it: picked in the open dialog or dropped on the
// window. Those are kept between launches; on macOS with a bookmark, which the
// App Store sandbox needs to open a file again, and which follows a file that
// has been moved or renamed.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::UNIX_EPOCH;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::{Deserialize, Serialize};
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, State};

use crate::bookmarks;
use crate::dialog::{self, AnyCaseFilter};
use crate::json_file;

/// The most one read returns: the editor reads in pieces.
const MAX_READ: u64 = 64 << 20;

/// What the editor imports, by extension, and the type it tells each by: what
/// the open dialog offers, and what the editor is told a file is.
const MEDIA_TYPES: &[(&str, &str)] = &[
    ("mp4", "video/mp4"),
    ("m4v", "video/mp4"),
    ("mov", "video/quicktime"),
    ("mkv", "video/x-matroska"),
    ("webm", "video/webm"),
    ("avi", "video/x-msvideo"),
    ("mts", "video/mp2t"),
    ("m2ts", "video/mp2t"),
    ("ts", "video/mp2t"),
    ("3gp", "video/3gpp"),
    ("mp3", "audio/mpeg"),
    ("m4a", "audio/mp4"),
    ("aac", "audio/aac"),
    ("wav", "audio/wav"),
    ("flac", "audio/flac"),
    ("ogg", "audio/ogg"),
    ("oga", "audio/ogg"),
    ("opus", "audio/opus"),
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("avif", "image/avif"),
    ("bmp", "image/bmp"),
    ("svg", "image/svg+xml"),
];

/// A file as the editor sees it, as a `File` would describe it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskFileInfo {
    /// The path the editor knows it by, which stays the same if it moves.
    path: String,
    name: String,
    size: u64,
    /// Milliseconds since 1970, as `File.lastModified`.
    last_modified: f64,
    /// Its MIME type, as `File.type`, by its extension.
    r#type: &'static str,
}

#[derive(Serialize, Deserialize)]
struct SavedFile {
    path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bookmark: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    files: Vec<SavedFile>,
}

struct Entry {
    /// Its bookmark (macOS), renewed when it has gone stale.
    bookmark: Mutex<Option<String>>,
    /// The path it was given by: where it is when it has no bookmark, or one
    /// that can't be resolved.
    path: PathBuf,
    /// Where it is now, found the first time the editor reads it.
    found: OnceLock<Found>,
}

struct Found {
    location: PathBuf,
    /// Open for the sandbox until the file is forgotten or the app quits.
    _access: Option<bookmarks::Access>,
}

/// The files the user has given the editor, by the path it knows them by.
pub struct MediaFiles {
    saved: PathBuf,
    entries: Mutex<HashMap<String, Arc<Entry>>>,
    /// Counts the changes, so that a save of an older list never lands after
    /// a newer one's.
    changes: AtomicU64,
    /// The change last written.
    written: Mutex<u64>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl MediaFiles {
    pub fn load(app: &AppHandle) -> Self {
        let saved = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir())
            .join("media-files.json");
        Self::at(saved)
    }

    /// The files kept at `saved`. Their bookmarks are resolved only when the
    /// editor reads them, not all at each launch.
    fn at(saved: PathBuf) -> Self {
        let entries = json_file::load::<Saved>(&saved)
            .files
            .into_iter()
            .map(|file| {
                let entry = Entry {
                    bookmark: Mutex::new(file.bookmark),
                    path: PathBuf::from(&file.path),
                    found: OnceLock::new(),
                };
                (file.path, Arc::new(entry))
            })
            .collect();
        Self {
            saved,
            entries: Mutex::new(entries),
            changes: AtomicU64::new(0),
            written: Mutex::new(0),
        }
    }

    /// Lets the editor read these files from now on: media files only.
    pub fn grant(&self, paths: Vec<PathBuf>) -> Vec<DiskFileInfo> {
        let mut granted = Vec::new();
        let mut infos = Vec::new();
        for location in paths.into_iter().filter(|path| is_media(path)) {
            let Some(path) = location.to_str().map(str::to_owned) else {
                continue;
            };
            let Some(info) = describe(&path, &location) else {
                continue;
            };
            let bookmark =
                bookmarks::create(&location, true).map(|bookmark| BASE64.encode(bookmark));
            // Given now, so open now: the sandbox lets the app read what
            // the user picked or dropped until it quits.
            let found = OnceLock::new();
            let _ = found.set(Found {
                location: location.clone(),
                _access: None,
            });
            let entry = Entry {
                bookmark: Mutex::new(bookmark),
                path: location,
                found,
            };
            granted.push((path, Arc::new(entry)));
            infos.push(info);
        }
        if !granted.is_empty() {
            lock(&self.entries).extend(granted);
            self.save();
        }
        infos
    }

    /// Lets these files go: the editor no longer has any use for them.
    pub fn forget(&self, paths: &[String]) {
        let forgotten: Vec<Arc<Entry>> = {
            let mut entries = lock(&self.entries);
            paths
                .iter()
                .filter_map(|path| entries.remove(path))
                .collect()
        };
        if !forgotten.is_empty() {
            self.save();
        }
    }

    /// Writes the list down: whole, and outside the lock the editor's reads
    /// take.
    fn save(&self) {
        let (change, saved) = {
            let entries = lock(&self.entries);
            let change = self.changes.fetch_add(1, Ordering::Relaxed) + 1;
            let files = entries
                .iter()
                .map(|(path, entry)| SavedFile {
                    path: path.clone(),
                    bookmark: lock(&entry.bookmark).clone(),
                })
                .collect();
            (change, Saved { files })
        };
        let mut written = lock(&self.written);
        if *written > change {
            return;
        }
        match json_file::save(&self.saved, &saved, false) {
            Ok(()) => *written = change,
            Err(error) => eprintln!("media files: can't save {}: {error}", self.saved.display()),
        }
    }

    /// Where a file the editor was given is now; none for one it wasn't.
    pub fn location(&self, path: &str) -> Option<PathBuf> {
        let entry = lock(&self.entries).get(path).cloned()?;
        let found = entry.found.get_or_init(|| self.find(&entry));
        Some(found.location.clone())
    }

    /// Where a file kept from before is: where its bookmark leads, opened, or
    /// the path it was given by.
    fn find(&self, entry: &Entry) -> Found {
        let bookmark = lock(&entry.bookmark)
            .as_deref()
            .and_then(|bookmark| BASE64.decode(bookmark).ok());
        let Some(resolved) = bookmark.and_then(|bookmark| bookmarks::resolve(&bookmark, true))
        else {
            return Found {
                location: entry.path.clone(),
                _access: None,
            };
        };
        if let Some(renewed) = resolved.renewed {
            *lock(&entry.bookmark) = Some(BASE64.encode(renewed));
            self.save();
        }
        Found {
            location: resolved.path,
            _access: Some(resolved.access),
        }
    }
}

/// The extensions the editor imports, for the open dialog.
fn extensions() -> Vec<&'static str> {
    MEDIA_TYPES
        .iter()
        .map(|(extension, _)| *extension)
        .collect()
}

/// A medium's MIME type, by its extension in any case; none for a file the
/// editor doesn't import.
fn media_type(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    MEDIA_TYPES
        .iter()
        .find(|(known, _)| *known == extension)
        .map(|(_, media_type)| *media_type)
}

pub fn is_media(path: &Path) -> bool {
    media_type(path).is_some()
}

/// Whether a path is a whole one on this computer's own disks: on Windows a
/// drive's (`C:\…`), not a server's (`\\server\share\…`) or a device's.
pub fn is_local(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        matches!(
            path.components().next(),
            Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        ) && path.is_absolute()
    }
    #[cfg(not(windows))]
    path.is_absolute()
}

fn describe(path: &str, location: &Path) -> Option<DiskFileInfo> {
    let metadata = fs::metadata(location)
        .ok()
        .filter(|metadata| metadata.is_file())?;
    let last_modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0.0, |since| since.as_millis() as f64);
    Some(DiskFileInfo {
        path: path.to_owned(),
        name: location.file_name()?.to_string_lossy().into_owned(),
        size: metadata.len(),
        last_modified,
        r#type: media_type(location).unwrap_or_default(),
    })
}

/// The open dialog, for media to import.
#[tauri::command]
pub async fn pick_media_files(
    app: AppHandle,
    media: State<'_, MediaFiles>,
) -> Result<Vec<DiskFileInfo>, String> {
    let dialog = dialog::file_dialog(&app, None).add_any_case_filter("Media", &extensions());
    Ok(media.grant(dialog::pick_files(dialog).await?))
}

// The commands below read the disk, so they run off the main thread (the
// `async` attribute), which a slow disk would otherwise stall, and the whole
// window with it.

/// The files of the drop the page has just received, which it only sees as
/// `File`s (dropped.rs notes them as the drop arrives): each drop's, once.
/// None off macOS.
#[tauri::command(async)]
pub fn dropped_media_files(media: State<'_, MediaFiles>) -> Vec<DiskFileInfo> {
    media.grant(crate::dropped::take())
}

/// A file the editor was given before, as it is now; none if it's gone.
#[tauri::command(async)]
pub fn media_file_info(media: State<'_, MediaFiles>, path: String) -> Option<DiskFileInfo> {
    describe(&path, &media.location(&path)?)
}

/// Bytes `start..end` of a file the editor was given: fewer at its end, or
/// past the most one read returns, as a `read` gives.
#[tauri::command(async)]
pub fn read_media_file(
    media: State<'_, MediaFiles>,
    path: String,
    start: u64,
    end: u64,
) -> Result<Response, String> {
    let location = media
        .location(&path)
        .ok_or("not a file MagnetCut was given")?;
    if end < start {
        return Err(format!("can't read {start}..{end}"));
    }
    let length = (end - start).min(MAX_READ);
    let mut file = File::open(&location).map_err(|error| error.to_string())?;
    file.seek(SeekFrom::Start(start))
        .map_err(|error| error.to_string())?;
    let mut bytes = Vec::with_capacity(length as usize);
    file.take(length)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    Ok(Response::new(bytes))
}

/// Files the editor has no more use for: no project it keeps names them.
#[tauri::command(async)]
pub fn forget_media_files(media: State<'_, MediaFiles>, paths: Vec<String>) {
    media.forget(&paths);
}

/// Shows a file the editor was given where it is, in Finder or Explorer.
#[tauri::command]
pub fn reveal_media_file(media: State<'_, MediaFiles>, path: String) -> Result<(), String> {
    let location = media
        .location(&path)
        .ok_or("not a file MagnetCut was given")?;
    tauri_plugin_opener::reveal_item_in_dir(&location).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("magnetcut-media-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn media_are_told_by_their_extension_in_any_case() {
        assert_eq!(media_type(Path::new("/a/Trip.MP4")), Some("video/mp4"));
        assert_eq!(media_type(Path::new("/a/take.wav")), Some("audio/wav"));
        assert_eq!(media_type(Path::new("/a/notes.txt")), None);
        assert_eq!(media_type(Path::new("/a/mp4")), None);
        assert!(extensions().contains(&"m2ts"));
    }

    #[test]
    fn files_granted_are_kept_and_files_forgotten_go() {
        let folder = folder("kept");
        let saved = folder.join("media-files.json");
        let clip = folder.join("clip.mov");
        let take = folder.join("take.wav");
        fs::write(&clip, b"a clip").unwrap();
        fs::write(&take, b"a take").unwrap();
        let media = MediaFiles::at(saved.clone());
        let infos = media.grant(vec![clip.clone(), take.clone(), folder.join("notes.txt")]);
        assert_eq!(infos.len(), 2);
        assert_eq!(infos[0].r#type, "video/quicktime");

        // Where a bookmark leads is the same file, perhaps by another path
        // (/private/var for /var on a Mac).
        let same = |found: Option<PathBuf>, file: &Path| {
            found.map(|found| fs::canonicalize(found).unwrap())
                == Some(fs::canonicalize(file).unwrap())
        };
        let again = MediaFiles::at(saved.clone());
        let clip_path = clip.to_str().unwrap().to_owned();
        assert!(same(again.location(&clip_path), &clip));
        again.forget(std::slice::from_ref(&clip_path));
        assert_eq!(again.location(&clip_path), None);
        let after = MediaFiles::at(saved);
        assert_eq!(after.location(&clip_path), None);
        assert!(same(after.location(take.to_str().unwrap()), &take));
        fs::remove_dir_all(&folder).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_server_path_is_not_local() {
        assert!(is_local(Path::new(r"C:\Users\a\clip.mov")));
        assert!(is_local(Path::new(r"\\?\C:\Users\a\clip.mov")));
        assert!(!is_local(Path::new(r"\\server\share\clip.mov")));
        assert!(!is_local(Path::new(r"\\?\UNC\server\share\clip.mov")));
        assert!(!is_local(Path::new(r"\\.\pipe\clip.mov")));
        assert!(!is_local(Path::new(r"clip.mov")));
    }
}
