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
    pub files: Vec<String>,
}

#[derive(Default, serde::Deserialize)]
pub struct ImageDestination {
    subfolder: Option<String>,
    stem: Option<String>,
    numbering: Option<Numbering>,
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Numbering {
    Dash,
    Dash2,
}

fn next_dash_sequence(dir: &Path, stem: &str) -> io::Result<u32> {
    // Count across supported image extensions; do not fill gaps left by deleted figures.
    let prefix = format!("{stem}-").to_lowercase();
    let mut max = 0u32;
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if mime(&path).is_none() {
            continue;
        }
        if let Some(number) = path.file_stem().and_then(|s| s.to_str()).and_then(|s| {
            s.to_lowercase()
                .strip_prefix(&prefix)
                .and_then(|suffix| suffix.parse::<u32>().ok())
        }) {
            max = max.max(number);
        }
    }
    Ok(max.saturating_add(1))
}

fn prepare_destination(
    destination: &Path,
    folders: &OpenFolders,
    options: &ImageDestination,
) -> Result<(PathBuf, PathBuf, u32), CommandError> {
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
    for name in [&options.subfolder, &options.stem].into_iter().flatten() {
        crate::entries::validate_name(name)?;
        if name.len() > 192 {
            return Err(error(ErrorKind::InvalidInput, "image name is too long"));
        }
    }
    let mut display_destination = destination.to_path_buf();
    let dest = if let Some(subfolder) = &options.subfolder {
        let target = dest.join(subfolder);
        match fs::create_dir(&target) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(err.into()),
        }
        let canonical = fs::canonicalize(&target)?;
        if !fs::symlink_metadata(&target)?.file_type().is_dir()
            || canonical.parent() != Some(dest.as_path())
        {
            return Err(error(
                ErrorKind::NotAllowed,
                "image subfolder must be a direct, real child directory",
            ));
        }
        display_destination.push(subfolder);
        canonical
    } else {
        dest
    };
    let sequence = match (options.numbering, options.stem.as_deref()) {
        (Some(Numbering::Dash | Numbering::Dash2), Some(stem)) => next_dash_sequence(&dest, stem)?,
        _ => 1,
    };
    Ok((dest, display_destination, sequence))
}

pub fn save_png(
    encoded: &str,
    destination: &Path,
    folders: &OpenFolders,
    mut options: ImageDestination,
) -> Result<MoveImages, CommandError> {
    let invalid = || error(ErrorKind::InvalidInput, "invalid or oversized PNG");
    if encoded.len() > (MAX_PREVIEW as usize / 3) * 4 {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || !bytes.ends_with(b"\0\0\0\0IEND\xaeB`\x82")
    {
        return Err(invalid());
    }
    options.stem.get_or_insert_with(|| "screenshot".into());
    let (dest, display, mut sequence) = prepare_destination(destination, folders, &options)?;
    let name = write_image(
        bytes.as_slice(),
        Path::new("screenshot.png"),
        &dest,
        options.stem.as_deref(),
        options.numbering,
        &mut sequence,
    )?;
    Ok(MoveImages {
        moved: 1,
        failed: 0,
        files: vec![display.join(name).to_string_lossy().into_owned()],
    })
}

pub fn move_images(
    paths: Vec<PathBuf>,
    destination: &Path,
    folders: &OpenFolders,
    options: ImageDestination,
) -> Result<MoveImages, CommandError> {
    if !paths.iter().any(|path| {
        path.is_absolute()
            && mime(path).is_some()
            && fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file())
    }) {
        return Ok(MoveImages {
            moved: 0,
            failed: paths.len(),
            files: Vec::new(),
        });
    }
    let (dest, display_destination, mut sequence) =
        prepare_destination(destination, folders, &options)?;
    let mut result = MoveImages {
        moved: 0,
        failed: 0,
        files: Vec::new(),
    };
    for path in paths {
        match move_image(
            &path,
            &dest,
            options.stem.as_deref(),
            options.numbering,
            &mut sequence,
        ) {
            Ok(name) => {
                result.moved += 1;
                result.files.push(
                    display_destination
                        .join(name)
                        .to_string_lossy()
                        .into_owned(),
                );
            }
            Err(_) => result.failed += 1,
        }
    }
    Ok(result)
}

fn move_image(
    source: &Path,
    dest: &Path,
    stem: Option<&str>,
    numbering: Option<Numbering>,
    sequence: &mut u32,
) -> io::Result<std::ffi::OsString> {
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
    let name = write_image(
        fs::File::open(&source)?,
        &source,
        dest,
        stem,
        numbering,
        sequence,
    )?;
    if source != dest.join(&name) {
        // Keep the complete destination copy if removing the original fails.
        fs::remove_file(source)?;
    }
    Ok(name)
}

fn write_image(
    mut input: impl Read,
    source: &Path,
    dest: &Path,
    stem: Option<&str>,
    numbering: Option<Numbering>,
    sequence: &mut u32,
) -> io::Result<std::ffi::OsString> {
    let original = source.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    let (name, target, mut output) = loop {
        let name = if let Some(stem) = stem {
            if *sequence > 10_000 {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            let extension = source
                .extension()
                .and_then(|e| e.to_str())
                .ok_or(io::ErrorKind::InvalidInput)?;
            let name = match numbering {
                Some(Numbering::Dash) => format!("{stem}-{}.{extension}", *sequence),
                Some(Numbering::Dash2) => format!("{stem}-{:02}.{extension}", *sequence),
                None => format!("{stem}_{:03}.{extension}", *sequence),
            };
            *sequence += 1;
            std::ffi::OsString::from(name)
        } else {
            original.to_owned()
        };
        let target = dest.join(&name);
        if source == target {
            return Ok(name);
        }
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(output) => break (name, target, output),
            Err(err)
                if stem.is_some()
                    && (err.kind() == io::ErrorKind::AlreadyExists
                        || fs::symlink_metadata(&target).is_ok()) =>
            {
                continue
            }
            Err(err) => return Err(err),
        }
    };
    let copied = io::copy(&mut input, &mut output).and_then(|_| output.sync_all());
    drop(output);
    drop(input);
    if let Err(err) = copied {
        let _ = fs::remove_file(&target);
        return Err(err);
    }
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn pasted_png_shares_drop_numbering_and_folder_checks() {
        let dir = std::env::temp_dir().join(format!(
            "paste-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let sub = dir.join("pictures");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("note-04.jpg"), b"existing").unwrap();
        let folders = OpenFolders::default();
        let options = || ImageDestination {
            subfolder: Some("pictures".into()),
            stem: Some("note".into()),
            numbering: Some(Numbering::Dash2),
        };
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
        assert!(save_png(png, &dir, &folders, options()).is_err());
        folders.register(dir.canonicalize().unwrap());
        assert!(save_png("YmFk", &dir, &folders, options()).is_err());
        for name in ["note-05.png", "note-06.png"] {
            let result = save_png(png, &dir, &folders, options()).unwrap();
            assert_eq!(result.files, vec![sub.join(name).to_string_lossy()]);
            assert_eq!(
                fs::read(sub.join(name)).unwrap(),
                STANDARD.decode(png).unwrap()
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }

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
        assert!(move_images(paths.clone(), &base, &folders, ImageDestination::default()).is_err());
        let result = move_images(paths, &dest, &folders, ImageDestination::default()).unwrap();
        assert_eq!((result.moved, result.failed), (1, 2));
        assert!(!base.join("photo.png").exists());
        assert_eq!(fs::read(dest.join("same.png")).unwrap(), b"destination");
        assert!(base.join("same.png").exists() && base.join("note.md").exists());
        assert!(preview(&base.join("same.png"), &folders).is_err());
        assert_eq!(
            preview(&dest.join("photo.png"), &folders).unwrap(),
            "data:image/png;base64,aW1hZ2U="
        );
        let sub = dest.join("images");
        fs::create_dir(&sub).unwrap();
        fs::write(sub.join("note_001.png"), b"existing").unwrap();
        let second = base.join("second.png");
        fs::write(&second, b"second").unwrap();
        assert!(move_images(
            vec![second.clone()],
            &dest,
            &folders,
            ImageDestination {
                subfolder: Some("../outside".into()),
                stem: Some("note".into()),
                numbering: None,
            }
        )
        .is_err());
        assert!(second.exists());
        let result = move_images(
            vec![second.clone()],
            &dest,
            &folders,
            ImageDestination {
                subfolder: Some("images".into()),
                stem: Some("note".into()),
                numbering: None,
            },
        )
        .unwrap();
        assert_eq!(
            result.files,
            vec![sub.join("note_002.png").to_string_lossy().into_owned()]
        );
        assert_eq!(fs::read(sub.join("note_001.png")).unwrap(), b"existing");
        assert_eq!(fs::read(sub.join("note_002.png")).unwrap(), b"second");
        assert!(!second.exists());
        fs::write(sub.join("diagram2-5.png"), b"old").unwrap();
        fs::write(&second, b"new").unwrap();
        let third = base.join("third.jpg");
        fs::write(&third, b"next").unwrap();
        let numbered = move_images(
            vec![second, third],
            &sub,
            &folders,
            ImageDestination {
                subfolder: None,
                stem: Some("diagram2".into()),
                numbering: Some(Numbering::Dash),
            },
        )
        .unwrap();
        assert_eq!((numbered.moved, numbered.failed), (2, 0));
        assert_eq!(fs::read(sub.join("diagram2-5.png")).unwrap(), b"old");
        assert_eq!(fs::read(sub.join("diagram2-6.png")).unwrap(), b"new");
        assert_eq!(fs::read(sub.join("diagram2-7.jpg")).unwrap(), b"next");
        let png = base.join("first.png");
        let jpg = base.join("next.jpg");
        fs::write(&png, b"first").unwrap();
        fs::write(&jpg, b"next").unwrap();
        let options = || ImageDestination {
            subfolder: None,
            stem: Some("調査メモ".into()),
            numbering: Some(Numbering::Dash2),
        };
        assert_eq!(
            move_images(vec![png], &sub, &folders, options())
                .unwrap()
                .files,
            vec![sub.join("調査メモ-01.png").to_string_lossy().into_owned()]
        );
        assert_eq!(
            move_images(vec![jpg], &sub, &folders, options())
                .unwrap()
                .files,
            vec![sub.join("調査メモ-02.jpg").to_string_lossy().into_owned()]
        );
        fs::remove_dir_all(base).unwrap();
    }
}
