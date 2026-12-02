//! Native crash reporting. The preference is read before GTK/WebKit starts,
//! including in Sentry's reporter subprocess. No project or media is attached,
//! and the user's home folder is taken out of every path a report names.
//! Opting in later starts reporting at once, except native crash reports: their
//! reporter starts only at launch. None on Linux, where a minidump holds the
//! process's whole environment and command line.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::flag_file::FlagFile;

pub struct Diagnostics {
    preference: FlagFile,
    configured: bool,
    /// Started at launch, native crash reports included.
    native: bool,
    /// Started on opting in after launch: errors and panics only.
    late: OnceLock<sentry::ClientInitGuard>,
}

#[derive(Serialize)]
pub struct Status {
    enabled: bool,
    decided: bool,
    configured: bool,
    /// Errors are reported in this run.
    active: bool,
    /// Native crashes are too: only after a launch with reporting on.
    native: bool,
}

/// Explicit test mode allows a local collector with a debug build.
fn test_mode() -> bool {
    std::env::var("MAGNETCUT_SENTRY_TEST").as_deref() == Ok("1")
}

/// What both starts share.
fn options(preference: FlagFile) -> sentry::ClientOptions {
    sentry::ClientOptions::new()
        .dsn(option_env!("MAGNETCUT_SENTRY_DSN").unwrap_or_default())
        .release(
            option_env!("SENTRY_RELEASE")
                .unwrap_or(concat!("magnetcut@", env!("CARGO_PKG_VERSION"))),
        )
        .environment(if test_mode() { "test" } else { "production" })
        .send_default_pii(false)
        .traces_sample_rate(0.0)
        .max_breadcrumbs(30)
        .before_send(move |mut event| {
            // Also runs in the reporter: turning reporting off stops new
            // uploads immediately, without reinitializing signal handlers.
            if !preference.enabled() {
                return None;
            }
            event.server_name = None;
            event.user = None;
            Home::find().scrub(&mut event);
            Some(event)
        })
}

/// The user's home folder, as a report would name it, to be written `~`
/// instead: the paths of the app and its libraries (in the user's own folder
/// on Windows, where it's installed for them), and of a file a message
/// quotes, would otherwise name their account.
struct Home(Vec<String>);

impl Home {
    fn find() -> Self {
        Self::at(dirs::home_dir().as_deref())
    }

    fn at(home: Option<&Path>) -> Self {
        let Some(home) = home.and_then(Path::to_str) else {
            return Self(Vec::new());
        };
        let mut forms = vec![home.to_owned()];
        if cfg!(windows) {
            forms.push(home.replace('\\', "/"));
        }
        // Never the root alone, which every path starts with.
        forms.retain(|form| form.trim_end_matches(['/', '\\']).len() > 1);
        Self(forms)
    }

    fn text(&self, text: &mut String) {
        for form in &self.0 {
            if text.contains(form.as_str()) {
                *text = text.replace(form.as_str(), "~");
            }
        }
    }

    fn some(&self, text: &mut Option<String>) {
        if let Some(text) = text {
            self.text(text);
        }
    }

    fn stacktrace(&self, stacktrace: &mut Option<sentry::protocol::Stacktrace>) {
        for frame in stacktrace.iter_mut().flat_map(|trace| &mut trace.frames) {
            self.some(&mut frame.package);
            self.some(&mut frame.filename);
            self.some(&mut frame.abs_path);
            self.some(&mut frame.module);
        }
    }

    fn scrub(&self, event: &mut sentry::protocol::Event<'static>) {
        use sentry::protocol::DebugImage;
        if self.0.is_empty() {
            return;
        }
        self.some(&mut event.message);
        if let Some(entry) = &mut event.logentry {
            self.text(&mut entry.message);
        }
        for exception in &mut event.exception.values {
            self.some(&mut exception.value);
            self.stacktrace(&mut exception.stacktrace);
        }
        for thread in &mut event.threads.values {
            self.stacktrace(&mut thread.stacktrace);
        }
        self.stacktrace(&mut event.stacktrace);
        for breadcrumb in &mut event.breadcrumbs.values {
            self.some(&mut breadcrumb.message);
        }
        for image in &mut event.debug_meta.to_mut().images {
            match image {
                DebugImage::Apple(image) => self.text(&mut image.name),
                DebugImage::Symbolic(image) => {
                    self.text(&mut image.name);
                    self.some(&mut image.debug_file);
                }
                DebugImage::Wasm(image) => {
                    self.text(&mut image.code_file);
                    self.some(&mut image.debug_file);
                }
                _ => {}
            }
        }
    }
}

impl Diagnostics {
    pub fn new(identifier: &str) -> Self {
        let config = if cfg!(debug_assertions) && test_mode() {
            std::env::var_os("MAGNETCUT_SENTRY_TEST_CONFIG_DIR")
                .map(PathBuf::from)
                .or_else(dirs::config_dir)
        } else {
            dirs::config_dir()
        };
        let configured = config.is_some()
            && option_env!("MAGNETCUT_SENTRY_DSN").is_some_and(|dsn| !dsn.is_empty());
        let preference = FlagFile::at(config, identifier, "crash-reporting");
        Self {
            preference,
            configured,
            native: false,
            late: OnceLock::new(),
        }
    }

    /// Whether this run may report at all: never the probe, and a debug build
    /// only in the test mode.
    fn allowed(&self) -> bool {
        self.configured && (!cfg!(debug_assertions) || test_mode()) && !crate::probing()
    }

    pub fn init(&mut self) -> Option<sentry::ClientInitGuard> {
        let reporter =
            sentry::integrations::minidump::MinidumpIntegration::new().is_crash_reporter_process();
        if !self.allowed() || !self.preference.enabled() {
            // Consent may change between spawning and starting the reporter.
            // It must never fall through and open a second editor window.
            if reporter {
                std::process::exit(0);
            }
            return None;
        }
        let mut options = options(self.preference.clone());
        // No minidumps on Linux: there one holds the process's whole
        // environment (keys and tokens in it included) and its command line.
        if cfg!(not(target_os = "linux")) {
            let dumps = self.preference.folder()?.join("crashes");
            options = options.add_integration(
                sentry::integrations::minidump::MinidumpIntegration::new()
                    .crashes_dir(dumps)
                    .inherit_args(false),
            );
        }
        let guard = sentry::init(options);
        self.native = guard.is_enabled();
        Some(guard)
    }

    /// On opting in after launch: errors, panics and (on Linux) the web
    /// process's crashes are reported from now on. Native crash reports wait
    /// for the next launch, as their reporter must start before GTK/WebKit.
    fn start(&self) {
        if self.native || !self.allowed() {
            return;
        }
        self.late.get_or_init(|| {
            let guard = sentry::init(options(self.preference.clone()));
            // `init` binds this thread's hub, and threads start from the main one.
            sentry::Hub::main().bind_client(sentry::Hub::current().client());
            guard
        });
    }

    fn status(&self) -> Status {
        Status {
            enabled: self.preference.enabled(),
            decided: self.preference.decided(),
            configured: self.configured,
            active: self.native
                || self
                    .late
                    .get()
                    .is_some_and(sentry::ClientInitGuard::is_enabled),
            native: self.native,
        }
    }
}

#[tauri::command]
pub fn crash_reporting_status(state: tauri::State<'_, Diagnostics>) -> Status {
    state.status()
}

#[tauri::command]
pub fn set_crash_reporting(
    state: tauri::State<'_, Diagnostics>,
    enabled: bool,
) -> Result<Status, String> {
    state.preference.set(enabled)?;
    if enabled {
        state.start();
    }
    Ok(state.status())
}

#[cfg(target_os = "linux")]
pub fn web_process_terminated(reason: webkit2gtk::WebProcessTerminationReason) {
    use webkit2gtk::WebProcessTerminationReason;
    let kind = match reason {
        WebProcessTerminationReason::Crashed => "crashed",
        WebProcessTerminationReason::ExceededMemoryLimit => "memory-limit",
        _ => return,
    };
    eprintln!("WebKit web process terminated: {kind}");
    sentry::with_scope(
        |scope| {
            scope.set_tag("process", "webkit");
            scope.set_tag("termination_reason", kind);
        },
        || {
            sentry::capture_message("WebKit web process terminated", sentry::Level::Error);
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_name_no_home_folder() {
        use sentry::protocol::{
            DebugImage, DebugMeta, Event, Exception, Frame, Stacktrace, SymbolicDebugImage,
        };
        let home = if cfg!(windows) {
            Home::at(Some(Path::new(r"C:\Users\ada")))
        } else {
            Home::at(Some(Path::new("/home/ada")))
        };
        let (inside, said) = if cfg!(windows) {
            (
                r"C:\Users\ada\AppData\Local\MagnetCut\magnetcut.exe",
                r"~\AppData\Local\MagnetCut\magnetcut.exe",
            )
        } else {
            ("/home/ada/Apps/magnetcut", "~/Apps/magnetcut")
        };
        let image = SymbolicDebugImage {
            name: inside.into(),
            arch: None,
            image_addr: 0.into(),
            image_size: 0,
            image_vmaddr: 0.into(),
            id: Default::default(),
            code_id: None,
            debug_file: Some(inside.into()),
        };
        let mut event = Event {
            message: Some(format!("couldn't replace {inside}")),
            exception: vec![Exception {
                value: Some(format!("no {inside}")),
                stacktrace: Some(Stacktrace {
                    frames: vec![Frame {
                        package: Some(inside.into()),
                        ..Default::default()
                    }],
                    ..Default::default()
                }),
                ..Default::default()
            }]
            .into(),
            debug_meta: std::borrow::Cow::Owned(DebugMeta {
                images: vec![DebugImage::Symbolic(image)],
                ..Default::default()
            }),
            ..Default::default()
        };
        home.scrub(&mut event);
        assert_eq!(
            event.message.as_deref(),
            Some(&*format!("couldn't replace {said}"))
        );
        let exception = &event.exception.values[0];
        assert_eq!(exception.value.as_deref(), Some(&*format!("no {said}")));
        let frame = &exception.stacktrace.as_ref().unwrap().frames[0];
        assert_eq!(frame.package.as_deref(), Some(said));
        let DebugImage::Symbolic(image) = &event.debug_meta.images[0] else {
            unreachable!()
        };
        assert_eq!(
            (image.name.as_str(), image.debug_file.as_deref()),
            (said, Some(said))
        );
        // A home folder that's the root names nothing to take out.
        assert!(Home::at(Some(Path::new("/"))).0.is_empty());
    }
}
