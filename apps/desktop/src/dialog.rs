// The app's open, save and folder dialogs: over the editor's window, and
// answered off the async runtime's threads, which their blocking calls would
// hold. And its question about an export whose window has stopped answering.
//
// The first show the files their filter's extensions name. macOS and Windows match
// those whatever their case; GTK, on Linux and the BSDs, matches its patterns
// ("*.mp4") exactly, and so hid "CLIP.MP4". There, each letter is given as
// both ("[mM][pP]4"), a pattern GTK reads as a glob.

use std::path::PathBuf;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::{
    DialogExt, FileDialogBuilder, FilePath, MessageDialogButtons, MessageDialogKind,
};

/// A file dialog over the editor's window (a sheet on macOS), opening in
/// `folder` if that's one.
pub fn file_dialog<R: Runtime>(app: &AppHandle<R>, folder: Option<String>) -> FileDialogBuilder<R> {
    let mut dialog = app.dialog().file();
    if let Some(folder) = folder.map(PathBuf::from).filter(|path| path.is_dir()) {
        dialog = dialog.set_directory(folder);
    }
    match app.get_webview_window(crate::MAIN_WINDOW) {
        Some(window) => dialog.set_parent(&window),
        None => dialog,
    }
}

/// The file picked, or none if cancelled.
pub async fn pick_file<R: Runtime>(
    dialog: FileDialogBuilder<R>,
) -> Result<Option<PathBuf>, String> {
    Ok(answer(move || dialog.blocking_pick_file())
        .await?
        .and_then(into_path))
}

/// The files picked: none if cancelled.
pub async fn pick_files<R: Runtime>(dialog: FileDialogBuilder<R>) -> Result<Vec<PathBuf>, String> {
    let picked = answer(move || dialog.blocking_pick_files()).await?;
    Ok(picked.into_iter().flatten().filter_map(into_path).collect())
}

/// Where to save, or none if cancelled.
pub async fn save_file<R: Runtime>(
    dialog: FileDialogBuilder<R>,
) -> Result<Option<PathBuf>, String> {
    Ok(answer(move || dialog.blocking_save_file())
        .await?
        .and_then(into_path))
}

/// The folder picked, or none if cancelled.
pub async fn pick_folder<R: Runtime>(
    dialog: FileDialogBuilder<R>,
) -> Result<Option<PathBuf>, String> {
    Ok(answer(move || dialog.blocking_pick_folder())
        .await?
        .and_then(into_path))
}

/// Asks whether to quit, as the editor's page has stopped while exporting the
/// film `name`: waits for the answer, on a thread of the caller's own. Over
/// the window if it's shown.
pub fn asks_to_quit<R: Runtime>(app: &AppHandle<R>, name: &str) -> bool {
    let mut dialog = app
        .dialog()
        .message(format!(
            "MagnetCut's window stopped answering while it exported \u{201c}{name}\u{201d}, so the \
             export can't go on. Quit MagnetCut, open it again, and export once more: your project \
             is saved as you edit it."
        ))
        .title("The export is stuck")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Quit MagnetCut".into(),
            "Keep waiting".into(),
        ));
    if let Some(window) = app
        .get_webview_window(crate::MAIN_WINDOW)
        .filter(|window| window.is_visible().unwrap_or(false))
    {
        dialog = dialog.parent(&window);
    }
    dialog.blocking_show()
}

async fn answer<T: Send + 'static>(ask: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(ask)
        .await
        .map_err(|error| error.to_string())
}

/// A path on this computer: not a URL, as on mobile.
fn into_path(file: FilePath) -> Option<PathBuf> {
    file.into_path().ok()
}

pub trait AnyCaseFilter {
    /// `add_filter`, for files with these extensions in any case.
    fn add_any_case_filter(self, name: &str, extensions: &[&str]) -> Self;
}

impl<R: Runtime> AnyCaseFilter for FileDialogBuilder<R> {
    fn add_any_case_filter(self, name: &str, extensions: &[&str]) -> Self {
        let patterns = filter_extensions(extensions);
        let patterns: Vec<&str> = patterns.iter().map(String::as_str).collect();
        self.add_filter(name, &patterns)
    }
}

/// The extensions as this system's dialogs are to match them.
fn filter_extensions(extensions: &[&str]) -> Vec<String> {
    let exact = cfg!(any(target_os = "macos", windows));
    extensions
        .iter()
        .map(|extension| {
            if exact {
                (*extension).to_owned()
            } else {
                either_case(extension)
            }
        })
        .collect()
}

/// "mp4" as "[mM][pP]4".
fn either_case(extension: &str) -> String {
    extension
        .chars()
        .map(|c| match (c.to_ascii_lowercase(), c.to_ascii_uppercase()) {
            (lower, upper) if lower != upper => format!("[{lower}{upper}]"),
            _ => c.to_string(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_match_either_case() {
        assert_eq!(either_case("mp4"), "[mM][pP]4");
        assert_eq!(either_case("3gp"), "3[gG][pP]");
        assert_eq!(either_case("M2TS"), "[mM]2[tT][sS]");
    }

    #[test]
    fn as_the_system_matches() {
        let extensions = filter_extensions(&["mp4", "jpeg"]);
        if cfg!(any(target_os = "macos", windows)) {
            assert_eq!(extensions, ["mp4", "jpeg"]);
        } else {
            assert_eq!(extensions, ["[mM][pP]4", "[jJ][pP][eE][gG]"]);
        }
    }
}
