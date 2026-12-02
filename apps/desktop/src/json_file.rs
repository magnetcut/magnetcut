// The app's own JSON files (the media it was given, agents' tokens): written
// whole and moved into place, so a crash never leaves half a file; and one
// that can't be read is set aside, not written over, so what it held can
// still be recovered.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde::de::DeserializeOwned;

/// What `path` holds; the default where there's nothing yet. A file there
/// that can't be read as one is moved to `<name>.unreadable` first.
pub fn load<T: DeserializeOwned + Default>(path: &Path) -> T {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return T::default(),
        Err(error) => {
            set_aside(path, &error.to_string());
            return T::default();
        }
    };
    serde_json::from_slice(&bytes).unwrap_or_else(|error| {
        set_aside(path, &error.to_string());
        T::default()
    })
}

fn set_aside(path: &Path, why: &str) {
    let aside = unreadable_path(path);
    match fs::rename(path, &aside) {
        Ok(()) => eprintln!(
            "{} can't be read ({why}): it's kept as {}",
            path.display(),
            aside.display()
        ),
        Err(error) => eprintln!(
            "{} can't be read ({why}), nor set aside: {error}",
            path.display()
        ),
    }
}

fn unreadable_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(".unreadable");
    path.with_file_name(name)
}

/// Writes `value` to `path`: whole, then moved into place. `private`: for
/// this user's eyes only (on Unix; elsewhere their folder is theirs).
pub fn save<T: Serialize>(path: &Path, value: &T, private: bool) -> Result<(), String> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(".partial");
    let partial = path.with_file_name(name);
    fs::write(&partial, bytes).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    if private {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&partial, fs::Permissions::from_mode(0o600))
            .map_err(|error| error.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = private;
    fs::rename(&partial, path).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default, Serialize, serde::Deserialize, PartialEq, Debug)]
    struct Kept {
        names: Vec<String>,
    }

    fn folder(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("magnetcut-json-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        folder
    }

    #[test]
    fn what_is_saved_is_loaded_and_nothing_is_left_beside_it() {
        let folder = folder("round-trip");
        let path = folder.join("kept.json");
        assert_eq!(load::<Kept>(&path), Kept::default());
        let kept = Kept {
            names: vec!["a".into()],
        };
        save(&path, &kept, true).unwrap();
        assert_eq!(load::<Kept>(&path), kept);
        let names: Vec<_> = fs::read_dir(&folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["kept.json"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_file_that_cannot_be_read_is_set_aside_not_written_over() {
        let folder = folder("unreadable");
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("kept.json");
        fs::write(&path, b"{\"names\": [\"a\"").unwrap();
        assert_eq!(load::<Kept>(&path), Kept::default());
        assert!(!path.exists());
        assert_eq!(
            fs::read(folder.join("kept.json.unreadable")).unwrap(),
            b"{\"names\": [\"a\""
        );
        fs::remove_dir_all(&folder).unwrap();
    }
}
