// A choice made in Settings that the app reads before anything else starts
// (Sentry, GTK and WebKit, GStreamer): a file of its own in the app's
// configuration folder, which says "enabled" or "disabled". Anything else, or
// no file, is neither, and so off.

use std::fs;
use std::path::{Path, PathBuf};

const ENABLED: &str = "enabled\n";
const DISABLED: &str = "disabled\n";

#[derive(Clone)]
pub struct FlagFile(Option<PathBuf>);

impl FlagFile {
    /// The choice `name`, in the app's own folder (`identifier`) in
    /// `config`: none where there's no configuration folder.
    pub fn at(config: Option<PathBuf>, identifier: &str, name: &str) -> Self {
        Self(config.map(|path| path.join(identifier).join(name)))
    }

    /// Whether it's switched on.
    pub fn enabled(&self) -> bool {
        self.read().is_some_and(|value| value == ENABLED)
    }

    /// Whether it was made, either way.
    pub fn decided(&self) -> bool {
        self.read()
            .is_some_and(|value| value == ENABLED || value == DISABLED)
    }

    pub fn set(&self, enabled: bool) -> Result<(), String> {
        let path = self.0.as_deref().ok_or("No configuration directory")?;
        let folder = path.parent().ok_or("No configuration directory")?;
        fs::create_dir_all(folder).map_err(|error| error.to_string())?;
        fs::write(path, if enabled { ENABLED } else { DISABLED }).map_err(|error| error.to_string())
    }

    /// The app's folder it's kept in.
    pub fn folder(&self) -> Option<&Path> {
        self.0.as_deref()?.parent()
    }

    fn read(&self) -> Option<String> {
        fs::read_to_string(self.0.as_deref()?).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fails_closed() {
        let config = std::env::temp_dir();
        let identifier = format!("magnetcut-flag-{}", std::process::id());
        let flag = FlagFile::at(Some(config.clone()), &identifier, "choice");
        assert!(!flag.enabled() && !flag.decided());
        flag.set(true).unwrap();
        assert!(flag.enabled() && flag.decided());
        flag.set(false).unwrap();
        assert!(!flag.enabled() && flag.decided());
        let path = config.join(&identifier).join("choice");
        for value in ["", "enabled", "invalid"] {
            fs::write(&path, value).unwrap();
            assert!(!flag.enabled() && !flag.decided(), "{value:?}");
        }
        assert_eq!(flag.folder(), Some(&*config.join(&identifier)));
        fs::remove_dir_all(config.join(&identifier)).unwrap();
    }

    #[test]
    fn has_no_place_without_a_configuration_folder() {
        let flag = FlagFile::at(None, "app", "choice");
        assert!(!flag.enabled() && !flag.decided());
        assert!(flag.set(true).is_err());
        assert_eq!(flag.folder(), None);
    }
}
