// Projects as files (.magnetcut, docs/AUTOMATION.md), for the user: Open
// Project… and Save Project As…, through the system's dialogs, and a project
// file opened with MagnetCut (src/opened.rs). The editor gets the file picked
// or opened and the media in it opened for it, never a path of its own
// choosing (as src/media.rs).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::dialog::{self, AnyCaseFilter};
use crate::media::{self, MediaFiles};

const EXTENSION: &str = "magnetcut";

/// A project file picked or opened: where it is, and what's in it.
#[derive(Serialize)]
pub struct Picked {
    path: String,
    text: String,
}

/// Whether a file is a project file, by its extension in any case.
pub fn is_project_file(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case(EXTENSION))
}

/// What this side reads of a project file (project/file.ts writes it): the
/// media it names.
#[derive(Deserialize)]
struct ProjectMedia {
    #[serde(default)]
    media: Vec<Medium>,
}

#[derive(Deserialize)]
struct Medium {
    /// None for media kept in the editor's storage.
    path: Option<String>,
}

/// The files a project file names on this computer's own disks: what opening
/// it needs to read. Not a path to another computer (`\\server\share\…` on
/// Windows), which the system would connect to as the user, and send their
/// credentials, for a file someone else's project names.
pub fn media_paths(text: &str) -> Vec<PathBuf> {
    let Ok(project) = serde_json::from_str::<ProjectMedia>(text) else {
        return Vec::new();
    };
    project
        .media
        .into_iter()
        .filter_map(|medium| medium.path.map(PathBuf::from))
        .filter(|path| media::is_local(path))
        .collect()
}

/// A project file's text, its media opened for the editor.
pub fn read_project(path: &Path, media: &MediaFiles) -> Result<Picked, String> {
    let text =
        std::fs::read_to_string(path).map_err(|error| format!("Couldn't read it: {error}"))?;
    media.grant(media_paths(&text));
    let path = path.to_str().map(str::to_owned).ok_or("not a UTF-8 path")?;
    Ok(Picked { path, text })
}

/// The open dialog, for a project file: its text, its media opened for the
/// editor, as if picked too.
#[tauri::command]
pub async fn pick_project_file(
    app: AppHandle,
    media: State<'_, MediaFiles>,
) -> Result<Option<Picked>, String> {
    let dialog =
        dialog::file_dialog(&app, None).add_any_case_filter("MagnetCut project", &[EXTENSION]);
    let Some(path) = dialog::pick_file(dialog).await? else {
        return Ok(None);
    };
    read_project(&path, &media).map(Some)
}

/// The save dialog, for a project file, then the file written: where.
#[tauri::command]
pub async fn save_project_file(
    app: AppHandle,
    name: String,
    text: String,
) -> Result<Option<String>, String> {
    let dialog = dialog::file_dialog(&app, None)
        .set_file_name(format!("{name}.{EXTENSION}"))
        .add_any_case_filter("MagnetCut project", &[EXTENSION]);
    let Some(path) = dialog::save_file(dialog).await? else {
        return Ok(None);
    };
    std::fs::write(&path, text).map_err(|error| format!("Couldn't save it: {error}"))?;
    Ok(path.to_str().map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_only_media_on_this_computers_disks() {
        let clip = if cfg!(windows) {
            r"C:\films\clip.mov"
        } else {
            "/films/clip.mov"
        };
        let mut media = vec![
            serde_json::json!({ "id": "m1", "path": clip }),
            serde_json::json!({ "id": "m2" }),
            serde_json::json!({ "id": "m3", "path": "clip.mov" }),
        ];
        if cfg!(windows) {
            media.push(serde_json::json!({ "id": "m4", "path": r"\\server\share\clip.mov" }));
            media.push(serde_json::json!({ "id": "m5", "path": r"\\?\UNC\server\share\clip.mov" }));
        }
        let text = serde_json::json!({ "magnetcut": 1, "project": {}, "media": media }).to_string();
        assert_eq!(media_paths(&text), [PathBuf::from(clip)]);
        assert!(media_paths("not a project").is_empty());
        assert!(media_paths("{}").is_empty());
    }
}
