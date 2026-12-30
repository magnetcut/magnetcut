// The desktop app: the editor (apps/web, exported as static files) in a window.

// No console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod activity;
mod agent;
mod bookmarks;
mod diagnostics;
mod dialog;
mod dropped;
mod export;
mod flag_file;
mod graphics;
mod json_file;
mod media;
mod menu;
mod notice;
mod opened;
#[cfg(debug_assertions)]
mod probe;
mod project_file;
mod render;
mod speech;
#[cfg(target_os = "linux")]
mod webkit;

use serde::Serialize;
use tauri::webview::{PageLoadEvent, PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};

/// The editor's window (tauri.conf.json's label).
const MAIN_WINDOW: &str = "main";

/// The commands the editor calls, and any more given.
macro_rules! commands {
    ($($more:path),*) => {
        tauri::generate_handler![
            app_info,
            diagnostics::crash_reporting_status,
            diagnostics::set_crash_reporting,
            graphics::gpu_acceleration_status,
            graphics::set_gpu_acceleration,
            media::pick_media_files,
            media::dropped_media_files,
            media::media_file_info,
            media::read_media_file,
            media::forget_media_files,
            media::reveal_media_file,
            opened::take_opened_files,
            notice::show_notice,
            export::pick_export_file,
            export::open_export_file,
            export::write_export_file,
            export::close_export_file,
            export::reveal_export_file,
            export::pick_folder,
            export::open_folder_file,
            export::adopt_saved_file,
            export::recordings_folder,
            export::proxies_folder,
            render::native_export_capabilities,
            render::native_export_probe,
            render::native_export_start,
            render::native_export_texture,
            render::native_export_frame,
            render::native_export_audio,
            render::native_export_state,
            render::native_export_alive,
            render::native_export_finish,
            render::native_export_cancel,
            render::native_export_priority,
            render::commit_export_file,
            agent::agent_settings,
            agent::agent_set_enabled,
            agent::agent_add,
            agent::agent_revoke,
            agent::agent_clients,
            agent::agent_connect,
            agent::agent_disconnect,
            agent::agent_register_tools,
            agent::agent_reply,
            agent::agent_progress,
            agent::agent_open_media,
            agent::agent_export_to,
            agent::agent_read_project,
            agent::agent_write_project,
            agent::agent_add_folder,
            agent::agent_remove_folder,
            project_file::pick_project_file,
            project_file::save_project_file,
            speech::speech_keys,
            speech::set_speech_key,
            speech::speech_voices,
            speech::speech_models,
            speech::speech_quota,
            speech::speak,
            $($more),*
        ]
    };
}

/// Whether this run is the web view probe's (src/probe.rs): never a
/// release's.
fn probing() -> bool {
    #[cfg(debug_assertions)]
    return probe::probing();
    #[cfg(not(debug_assertions))]
    false
}

#[derive(Serialize)]
struct AppInfo {
    version: String,
    /// Whether this edition updates itself: not the App Store one.
    updates: bool,
    /// Whether the probe runs, which the editor's checks wait for.
    probing: bool,
}

/// What the About box and Settings show.
#[tauri::command]
fn app_info(app: tauri::AppHandle) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        updates: cfg!(feature = "updater"),
        probing: probing(),
    }
}

/// Whether `url` is the editor's own origin: the files built into the app
/// (`tauri://localhost`, or `http://tauri.localhost` on Windows), or the dev
/// server while it's the dev server's build.
fn is_app_origin(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" if url.host_str() == Some("tauri.localhost") => url.port().is_none(),
        _ => tauri::is_dev() && dev_url.is_some_and(|dev| dev.origin() == url.origin()),
    }
}

/// Whether the window may load `url`: only the app's own pages. A file or link
/// dropped where the editor doesn't take it would otherwise open in its place,
/// as in a browser.
fn is_own_page(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    matches!(url.scheme(), "about" | "blob" | "data") || is_app_origin(url, dev_url)
}

/// The editor's page is gone, reloading or with its window closed, and won't
/// finish what it was doing: the exports it was writing are deleted (the
/// files picked left as they were), and the agents' calls it had are ended.
/// Waits for the native exports to stop if `wait`, as when the app quits.
fn page_gone(app: &AppHandle, wait: bool) {
    if let Some(exports) = app.try_state::<export::Exports>() {
        exports.abandon();
    }
    if let Some(native) = app.try_state::<render::NativeExports>() {
        native.abandon(wait);
    }
    if let Some(agents) = app.try_state::<agent::Agents>() {
        agents.editor_gone();
    }
}

/// Brings the window forward, as another copy of the app started hands over
/// to this one; not if that one was to be hidden too.
fn come_forward(app: &AppHandle, args: &[String]) {
    if args.iter().any(|arg| arg == "--hidden") {
        return;
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn main() {
    let context = tauri::generate_context!();
    let graphics = graphics::Graphics::new(&context.config().identifier);
    // Before any thread starts (Sentry's, below): WebKit's web process
    // inherits the environment.
    graphics.apply_to_environment();
    let mut diagnostics = diagnostics::Diagnostics::new(&context.config().identifier);
    // Keep the guard alive through the event loop. Sentry's reporter re-execs
    // this binary and enters its server here, before CLI or window setup.
    let _sentry = diagnostics.init();
    // The command line's agent modes, `--mcp` and `call` (src/agent/cli.rs):
    // no window.
    let args: Vec<String> = std::env::args().collect();
    if let Some(code) = agent::cli::run(&args) {
        std::process::exit(code);
    }
    let probing = probing();
    let mut builder = tauri::Builder::default();
    // One copy of the app at a time, as two would share the editor's storage:
    // another started (by the command line's agent modes, or opened again)
    // hands over to this one and quits. First, before the other plugins. Not
    // for the dev server's build, which runs beside the app installed, nor for
    // the probe or the agent check.
    if !tauri::is_dev() && !probing && !agent::is_test() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            come_forward(app, &args);
            // Videos opened with it (src/opened.rs), off macOS.
            let paths = opened::paths_in_args(&args, std::path::Path::new(&cwd));
            app.state::<opened::OpenedFiles>().receive(app, paths);
        }));
    }
    // Links with target="_blank" open in the browser.
    // Videos it was started with (src/opened.rs), off macOS.
    let cwd = std::env::current_dir().unwrap_or_default();
    builder = builder
        .manage(diagnostics)
        .manage(graphics)
        .manage(opened::OpenedFiles::new(opened::paths_in_args(&args, &cwd)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("own-pages")
                .on_navigation(|webview, url| {
                    is_own_page(url, webview.config().build.dev_url.as_ref())
                })
                .build(),
        );
    #[cfg(feature = "updater")]
    {
        // The feed and the public key that every update must be signed with
        // are in tauri.conf.json (plugins.updater).
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(menu::build);
    }
    // The microphone, for recording a voice-over (docs/VOICEOVER.md), without
    // the web view asking as well: the system asks once, on macOS with the
    // reason in Info.plist. For the editor's own page only, not another the
    // window has been made to show. Never the camera.
    builder = builder.on_permission_request(|webview, kind| match kind {
        PermissionKind::Microphone => {
            let own = webview
                .url()
                .is_ok_and(|url| is_app_origin(&url, webview.config().build.dev_url.as_ref()));
            if own {
                PermissionResponse::Allow
            } else {
                PermissionResponse::Deny
            }
        }
        PermissionKind::Camera => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    });
    builder = builder.setup(move |app| {
        app.manage(media::MediaFiles::load(app.handle()));
        app.manage(export::Exports::default());
        app.manage(render::NativeExports::default());
        app.manage(agent::Agents::load(app.handle()));
        app.manage(speech::Speech::default());
        // For agents on their own: the app without its window.
        if std::env::args().any(|arg| arg == "--hidden")
            && let Some(window) = app.get_webview_window(MAIN_WINDOW)
        {
            window.hide()?;
        }
        // Before the first page loads: the window exists, and with_webview
        // runs at once on the main thread, which serves the page.
        #[cfg(target_os = "macos")]
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            window.with_webview(|webview| dropped::watch(webview.inner()))?;
        }
        #[cfg(target_os = "linux")]
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            let accelerated = app.state::<graphics::Graphics>().accelerated();
            window.with_webview(move |webview| {
                use webkit2gtk::WebViewExt;
                webview.inner().connect_web_process_terminated(|_, reason| {
                    diagnostics::web_process_terminated(reason);
                });
                let features = webkit::enable_needed(&webview.inner(), accelerated);
                if probing {
                    webkit::use_mock_capture_devices(&webview.inner());
                    let features = serde_json::to_string(&features).unwrap_or_default();
                    println!("MAGNETCUT_WEBKIT_FEATURES {features}");
                }
            })?;
        }
        Ok(())
    });
    builder = builder.on_menu_event(|app, event| {
        let id = event.id().as_ref();
        // Quit closes the window rather than ending the app, so the editor saves
        // first (its close handler); the app ends with its last window.
        if id == menu::QUIT {
            match app.get_webview_window(MAIN_WINDOW) {
                Some(window) => {
                    if let Err(error) = window.close() {
                        eprintln!("quit: {error}");
                        app.exit(0);
                    }
                }
                None => app.exit(0),
            }
            return;
        }
        if menu::is_forwarded(id)
            && let Err(error) = app.emit_to(MAIN_WINDOW, "menu", id)
        {
            eprintln!("menu: {error}");
        }
    });
    builder = builder.on_window_event(|window, event| {
        if matches!(event, WindowEvent::Destroyed) && window.label() == MAIN_WINDOW {
            page_gone(window.app_handle(), true);
        }
    });

    #[cfg(debug_assertions)]
    let probe_script = probing.then(probe::script);
    #[cfg(not(debug_assertions))]
    let probe_script: Option<String> = None;
    builder = builder.on_page_load(move |webview, payload| match payload.event() {
        // A page reloading leaves what the last one was doing.
        PageLoadEvent::Started if webview.label() == MAIN_WINDOW => {
            page_gone(webview.app_handle(), false);
        }
        PageLoadEvent::Finished => {
            if let Some(script) = &probe_script
                && let Err(error) = webview.eval(script)
            {
                eprintln!("probe: {error}");
            }
        }
        PageLoadEvent::Started => {}
    });
    #[cfg(debug_assertions)]
    {
        builder = if probing {
            builder.invoke_handler(commands![
                probe::probe_report,
                probe::probe_export_paths,
                probe::probe_grant,
                probe::probe_folder,
                probe::probe_fixtures
            ])
        } else {
            builder.invoke_handler(commands![])
        };
    }
    #[cfg(not(debug_assertions))]
    {
        builder = builder.invoke_handler(commands![]);
    }
    builder
        .build(context)
        .expect("error while running MagnetCut")
        .run(|app, event| match event {
            // Quitting: nothing left half written.
            RunEvent::Exit => page_gone(app, true),
            // Videos opened with it, on macOS (src/opened.rs): as it starts,
            // and while it's open.
            #[cfg(target_os = "macos")]
            RunEvent::Opened { urls } => {
                let paths = urls
                    .iter()
                    .filter_map(|url| url.to_file_path().ok())
                    .collect();
                app.state::<opened::OpenedFiles>().receive(app, paths);
                come_forward(app, &[]);
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> tauri::Url {
        text.parse().unwrap()
    }

    #[test]
    fn the_window_shows_only_the_apps_own_pages() {
        let dev = url("http://localhost:3000");
        for own in [
            "tauri://localhost/editor?id=1",
            "http://tauri.localhost/editor",
            "about:blank",
            "blob:tauri://localhost/1",
        ] {
            assert!(is_own_page(&url(own), Some(&dev)), "{own}");
        }
        for other in [
            "http://tauri.localhost:8080/",
            "https://example.com/",
            "file:///etc/passwd",
            "http://localhost:8080/",
        ] {
            assert!(!is_own_page(&url(other), Some(&dev)), "{other}");
        }
        // The dev server only in the dev server's build, as tests run.
        assert_eq!(
            is_own_page(&url("http://localhost:3000/editor"), Some(&dev)),
            tauri::is_dev()
        );
    }

    #[test]
    fn only_the_editors_own_origin_may_use_the_microphone() {
        assert!(is_app_origin(&url("tauri://localhost/editor"), None));
        assert!(is_app_origin(&url("http://tauri.localhost/editor"), None));
        for other in [
            "about:blank",
            "data:text/html,hi",
            "blob:tauri://localhost/1",
            "http://localhost:3000/",
        ] {
            assert!(!is_app_origin(&url(other), None), "{other}");
        }
    }
}
