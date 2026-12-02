//! GPU acceleration on Linux: hardware video decoding, and WebKit drawing 2D
//! canvases on the GPU. Both are off unless switched on in Settings: with
//! WebKitGTK 2.52 and Intel's driver, a hardware-decoded frame drawn on a
//! canvas crashed the web process (Mesa's glTexSubImage2D, from drawImage of a
//! VideoFrame). The preview's WebGL stays on the GPU either way. The choice is
//! read at launch, before WebKit and its GStreamer start, and applies from the
//! next one.

use serde::Serialize;

use crate::flag_file::FlagFile;

/// Where the setting exists.
const SUPPORTED: bool = cfg!(target_os = "linux");

/// GStreamer's VA-API video decoders (Intel, AMD): the va plugin's and the
/// older gstreamer-vaapi's. Ranked out, decodebin and WebKit pick software
/// decoders, in the web view and in the native export alike. The encoders
/// aren't listed: the native export names them itself.
const HARDWARE_DECODERS: &[&str] = &[
    "vah264dec",
    "vah265dec",
    "vavp8dec",
    "vavp9dec",
    "vaav1dec",
    "vampeg2dec",
    "vajpegdec",
    "vavp8alphadecodebin",
    "vavp9alphadecodebin",
    "vaapidecodebin",
    "vaapih264dec",
    "vaapih265dec",
    "vaapivp8dec",
    "vaapivp9dec",
    "vaapiav1dec",
    "vaapimpeg2dec",
    "vaapijpegdec",
];

pub struct Graphics {
    preference: FlagFile,
    /// This run's: what the preference said at launch.
    accelerated: bool,
}

#[derive(Serialize)]
pub struct Status {
    supported: bool,
    /// The choice saved, for the next launch.
    enabled: bool,
    /// This run's.
    active: bool,
}

/// GST_PLUGIN_FEATURE_RANK with the hardware decoders ranked out, after what
/// was there: GStreamer applies the list in order, so ours win.
fn ranked_out(existing: Option<&str>) -> String {
    existing
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .into_iter()
        .chain(HARDWARE_DECODERS.iter().map(|name| format!("{name}:NONE")))
        .collect::<Vec<_>>()
        .join(",")
}

impl Graphics {
    pub fn new(identifier: &str) -> Self {
        let preference = FlagFile::at(dirs::config_dir(), identifier, "gpu-acceleration");
        let accelerated = !SUPPORTED || preference.enabled();
        Self {
            preference,
            accelerated,
        }
    }

    /// Whether this run uses the GPU for decoding video and drawing canvases.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub fn accelerated(&self) -> bool {
        self.accelerated
    }

    /// Without GPU acceleration, ranks the hardware decoders out for this
    /// process and the web process WebKit starts later, which inherits its
    /// environment. First thing in main, before any thread starts. Nothing
    /// off Linux, where acceleration is always on.
    pub fn apply_to_environment(&self) {
        if self.accelerated {
            return;
        }
        let value = ranked_out(std::env::var("GST_PLUGIN_FEATURE_RANK").ok().as_deref());
        // SAFETY: no other thread exists yet to read the environment.
        unsafe { std::env::set_var("GST_PLUGIN_FEATURE_RANK", value) };
    }

    fn status(&self) -> Status {
        Status {
            supported: SUPPORTED,
            enabled: self.preference.enabled(),
            active: self.accelerated,
        }
    }
}

#[tauri::command]
pub fn gpu_acceleration_status(state: tauri::State<'_, Graphics>) -> Status {
    state.status()
}

#[tauri::command]
pub fn set_gpu_acceleration(
    state: tauri::State<'_, Graphics>,
    enabled: bool,
) -> Result<Status, String> {
    if !SUPPORTED {
        return Err("GPU acceleration is always on here".into());
    }
    state.preference.set(enabled)?;
    Ok(state.status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_the_decoders_out_after_what_was_there() {
        let alone = ranked_out(None);
        assert!(alone.starts_with("vah264dec:NONE,"));
        assert_eq!(alone.split(',').count(), HARDWARE_DECODERS.len());
        assert_eq!(ranked_out(Some("")), alone);
        assert_eq!(
            ranked_out(Some("avdec_h264:MAX")),
            format!("avdec_h264:MAX,{alone}")
        );
    }
}
