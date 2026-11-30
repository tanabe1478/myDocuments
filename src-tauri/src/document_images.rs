use crate::{
    error::{CommandError, ErrorKind},
    folders::OpenFolders,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU32, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};

const MAX_PREVIEW: u64 = 12 * 1024 * 1024;

fn error(kind: ErrorKind, message: &str) -> CommandError {
    CommandError::new(kind, message)
}

fn mime(path: &Path) -> Option<&'static str> {
    Some(
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "bmp" => "image/bmp",
            "avif" => "image/avif",
            _ => return None,
        },
    )
}

pub fn preview(path: &Path, folders: &OpenFolders) -> Result<String, CommandError> {
    if !path.is_absolute() || mime(path).is_none() {
        return Err(error(
            ErrorKind::InvalidInput,
            "expected an absolute image path",
        ));
    }
    let canonical = fs::canonicalize(path)?;
    if !folders.allows(&canonical) || !canonical.is_file() {
        return Err(error(
            ErrorKind::NotAllowed,
            "the image is outside an opened folder",
        ));
    }
    let kind = mime(&canonical)
        .ok_or_else(|| error(ErrorKind::InvalidInput, "unsupported image format"))?;
    let mut bytes = Vec::new();
    fs::File::open(canonical)?
        .take(MAX_PREVIEW + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PREVIEW {
        return Err(error(
            ErrorKind::InvalidInput,
            "image is too large to preview",
        ));
    }
    Ok(format!("data:{kind};base64,{}", STANDARD.encode(bytes)))
}

type Drop = (u32, Instant, Vec<PathBuf>);
#[derive(Default)]
pub struct ImageDrops {
    id: AtomicU32,
    pending: Mutex<Option<Drop>>,
}
impl ImageDrops {
    pub fn remember(&self, paths: &[PathBuf]) -> u32 {
        let id = self.id.fetch_add(1, Ordering::Relaxed);
        *self.pending.lock().unwrap() = Some((id, Instant::now(), paths.to_vec()));
        id
    }

    pub fn take(&self, id: u32) -> Result<Vec<PathBuf>, CommandError> {
        let mut pending = self.pending.lock().unwrap();
        if pending.as_ref().is_some_and(|(expected, at, _)| {
            *expected == id && at.elapsed() < Duration::from_secs(10)
        }) {
            return Ok(pending.take().unwrap().2);
        }
        Err(error(ErrorKind::NotAllowed, "no matching native file drop"))
    }
}

#[derive(Serialize)]
pub struct MoveImages {
    pub moved: usize,
    pub failed: usize,
}

pub fn move_images(
    paths: Vec<PathBuf>,
    destination: &Path,
    folders: &OpenFolders,
) -> Result<MoveImages, CommandError> {
    if !destination.is_absolute() {
        return Err(error(
            ErrorKind::InvalidInput,
            "expected an absolute folder path",
        ));
    }
    let dest = fs::canonicalize(destination)?;
    if !dest.is_dir() || !folders.allows(&dest) {
        return Err(error(
            ErrorKind::NotAllowed,
            "destination is not in an opened folder",
        ));
    }
    let mut result = MoveImages {
        moved: 0,
        failed: 0,
    };
    for path in paths {
        if move_image(&path, &dest).is_ok() {
            result.moved += 1;
        } else {
            result.failed += 1;
        }
    }
    Ok(result)
}

fn move_image(source: &Path, dest: &Path) -> io::Result<()> {
    if !source.is_absolute()
        || mime(source).is_none()
        || !fs::symlink_metadata(source)?.file_type().is_file()
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "not a supported regular image file",
        ));
    }
    let source = fs::canonicalize(source)?;
    let target = dest.join(source.file_name().ok_or(io::ErrorKind::InvalidInput)?);
    if source == target {
        return Ok(());
    }
    let mut input = fs::File::open(&source)?;
    // create_new never overwrites an existing file, including on case-insensitive filesystems.
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)?;
    let copied = io::copy(&mut input, &mut output).and_then(|_| output.sync_all());
    drop(output);
    drop(input);
    if let Err(err) = copied {
        let _ = fs::remove_file(&target);
        return Err(err);
    }
    // If removing the source fails, keep the complete destination copy and report a failure.
    fs::remove_file(source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn native_drop_is_single_use_and_moves_only_supported_nonconflicting_images() {
        let base = std::env::temp_dir().join(format!(
            "mydocuments-image-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let dest = base.join("workspace");
        fs::create_dir_all(&dest).unwrap();
        fs::write(base.join("photo.png"), b"image").unwrap();
        fs::write(base.join("same.png"), b"source").unwrap();
        fs::write(dest.join("same.png"), b"destination").unwrap();
        fs::write(base.join("note.md"), b"not image").unwrap();
        let folders = OpenFolders::default();
        folders.register(dest.canonicalize().unwrap());
        let drops = ImageDrops::default();
        let id = drops.remember(&[
            base.join("photo.png"),
            base.join("same.png"),
            base.join("note.md"),
        ]);
        assert!(drops.take(id + 1).is_err());
        let paths = drops.take(id).unwrap();
        assert!(drops.take(id).is_err());
        assert!(move_images(paths.clone(), &base, &folders).is_err());
        let result = move_images(paths, &dest, &folders).unwrap();
        assert_eq!((result.moved, result.failed), (1, 2));
        assert!(!base.join("photo.png").exists());
        assert_eq!(fs::read(dest.join("same.png")).unwrap(), b"destination");
        assert!(base.join("same.png").exists() && base.join("note.md").exists());
        assert!(preview(&base.join("same.png"), &folders).is_err());
        assert_eq!(
            preview(&dest.join("photo.png"), &folders).unwrap(),
            "data:image/png;base64,aW1hZ2U="
        );
        fs::remove_dir_all(base).unwrap();
    }
}
