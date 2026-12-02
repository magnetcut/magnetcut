// Security-scoped bookmarks (macOS): what lets the App Store edition open a
// file or a folder again after a relaunch, and which follow one that has been
// moved or renamed. Elsewhere there are none: the app reaches what the user
// can.

use std::path::{Path, PathBuf};

/// A bookmark resolved: where it leads now, open for the sandbox until
/// `access` is dropped.
pub struct Resolved {
    pub path: PathBuf,
    pub access: Access,
    /// A new bookmark, to keep in place of one gone stale.
    pub renewed: Option<Vec<u8>>,
}

#[cfg(target_os = "macos")]
mod mac {
    use std::path::{Path, PathBuf};

    use objc2::rc::Retained;
    use objc2::runtime::Bool;
    use objc2_foundation::{
        NSData, NSString, NSURL, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions,
    };

    use super::Resolved;

    /// A security-scoped resource opened, closed when dropped.
    pub struct Access(Retained<NSURL>);

    // SAFETY: an NSURL is immutable, and Foundation's immutable objects may be
    // used from any thread; this one is only ever asked to stop accessing.
    unsafe impl Send for Access {}
    // SAFETY: as above.
    unsafe impl Sync for Access {}

    impl Drop for Access {
        fn drop(&mut self) {
            // SAFETY: started when this was made, so balanced here.
            unsafe { self.0.stopAccessingSecurityScopedResource() };
        }
    }

    fn data(url: &NSURL, read_only: bool) -> Option<Vec<u8>> {
        let mut options = NSURLBookmarkCreationOptions::WithSecurityScope;
        if read_only {
            options |= NSURLBookmarkCreationOptions::SecurityScopeAllowOnlyReadAccess;
        }
        let data = url
            .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                options, None, None,
            )
            .ok()?;
        Some(data.to_vec())
    }

    pub fn create(path: &Path, read_only: bool) -> Option<Vec<u8>> {
        data(
            &NSURL::fileURLWithPath(&NSString::from_str(path.to_str()?)),
            read_only,
        )
    }

    pub fn resolve(bookmark: &[u8], read_only: bool) -> Option<Resolved> {
        let mut stale = Bool::NO;
        // Without asking the user anything or mounting a volume: a bookmark
        // to a disk that isn't there fails at once.
        let options = NSURLBookmarkResolutionOptions::WithSecurityScope
            | NSURLBookmarkResolutionOptions::WithoutUI
            | NSURLBookmarkResolutionOptions::WithoutMounting;
        // SAFETY: `stale` outlives the call.
        let url = unsafe {
            NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
                &NSData::with_bytes(bookmark),
                options,
                None,
                &mut stale,
            )
        }
        .ok()?;
        let path = PathBuf::from(url.path()?.to_string());
        // SAFETY: balanced by `Access`'s drop.
        unsafe { url.startAccessingSecurityScopedResource() };
        let renewed = if stale.as_bool() {
            data(&url, read_only)
        } else {
            None
        };
        Some(Resolved {
            path,
            access: Access(url),
            renewed,
        })
    }
}

#[cfg(target_os = "macos")]
pub use mac::Access;

/// Nothing to open off macOS.
#[cfg(not(target_os = "macos"))]
pub struct Access;

/// A bookmark for a file or a folder, `read_only` or for writing too.
pub fn create(path: &Path, read_only: bool) -> Option<Vec<u8>> {
    #[cfg(target_os = "macos")]
    return mac::create(path, read_only);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (path, read_only);
        None
    }
}

/// Where a bookmark leads now, opened; `read_only` as it was made, for the
/// bookmark that renews a stale one.
pub fn resolve(bookmark: &[u8], read_only: bool) -> Option<Resolved> {
    #[cfg(target_os = "macos")]
    return mac::resolve(bookmark, read_only);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (bookmark, read_only);
        None
    }
}
