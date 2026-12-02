// The web view probe (.github/workflows/probe.yml): with MAGNETCUT_PROBE set,
// each page reports what the system's web view can do (src/probe.js), the
// report is printed as one JSON line, and the app quits. Debug builds only,
// which is what the probe runs: a release has neither the script nor these
// commands, which let a page grant itself files.

use std::path::{Path, PathBuf};

use crate::{export, media};

const ENV: &str = "MAGNETCUT_PROBE";
/// With this one set too, the probe records a second from the microphone: on
/// a computer of one's own, the system may ask first.
const MICROPHONE_ENV: &str = "MAGNETCUT_PROBE_MICROPHONE";
/// And with this one, a sentence spoken by ElevenLabs and OpenAI, with the
/// keys in this computer's keychain: never on CI, which has none.
const PROVIDERS_ENV: &str = "MAGNETCUT_PROBE_PROVIDERS";

/// Whether this run is the probe's.
pub fn probing() -> bool {
    std::env::var_os(ENV).is_some()
}

/// The script each page runs, once loaded.
pub fn script() -> String {
    let microphone = std::env::var_os(MICROPHONE_ENV).is_some();
    let providers = std::env::var_os(PROVIDERS_ENV).is_some();
    format!(
        "window.__magnetcutProbeMicrophone = {microphone};\nwindow.__magnetcutProbeProviders = {providers};\n{}",
        include_str!("probe.js")
    )
}

#[tauri::command]
pub fn probe_report(app: tauri::AppHandle, report: String) {
    println!("MAGNETCUT_PROBE {report}");
    app.exit(0);
}

/// For the probe, which exports through the app's own commands: two files in
/// a scratch folder to export to, as if picked in the save dialog.
#[tauri::command]
pub fn probe_export_paths(
    exports: tauri::State<'_, export::Exports>,
) -> Result<Vec<String>, String> {
    let directory = std::env::temp_dir().join("magnetcut-probe");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    ["first.mp4", "second.mp4"]
        .into_iter()
        .map(|name| {
            let path = directory.join(name);
            let shown = path.to_str().map(str::to_owned).ok_or("not a UTF-8 path")?;
            exports.add_pick(path);
            Ok(shown)
        })
        .collect()
}

/// For the probe: lets the editor read a film it exported, as if dropped.
#[tauri::command]
pub fn probe_grant(media: tauri::State<'_, media::MediaFiles>, path: String) -> Result<(), String> {
    match media.grant(vec![PathBuf::from(path)]).len() {
        1 => Ok(()),
        _ => Err("not a media file".into()),
    }
}

/// For the probe's checks of the editor's own code: an empty scratch folder
/// it may write its files into, as a folder picked for converted clips.
#[tauri::command]
pub fn probe_folder(exports: tauri::State<'_, export::Exports>) -> Result<String, String> {
    let folder = std::env::temp_dir().join("magnetcut-probe").join("files");
    if folder.exists() {
        std::fs::remove_dir_all(&folder).map_err(|error| error.to_string())?;
    }
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let shown = folder
        .to_str()
        .map(str::to_owned)
        .ok_or("not a UTF-8 path")?;
    exports.add_folder(folder);
    Ok(shown)
}

/// For the probe: the test films (apps/desktop/fixtures), given to the editor
/// as if dropped. A camera's sort of film (x264, High, B-frames), a tiny one
/// with B-frames, and one turned by its rotation.
#[tauri::command]
pub fn probe_fixtures(media: tauri::State<'_, media::MediaFiles>) -> Vec<media::DiskFileInfo> {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures");
    media.grant(vec![
        fixtures.join("x264-320x180.mp4"),
        fixtures.join("b-frames.mp4"),
        fixtures.join("turned.mp4"),
    ])
}
