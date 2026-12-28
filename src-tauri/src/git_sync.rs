use crate::error::{CommandError, ErrorKind};
use std::{
    path::Path,
    process::{Command, Output},
    sync::Mutex,
};

#[derive(Default)]
pub struct SyncLock(pub Mutex<()>);

fn refused(message: &str) -> CommandError {
    CommandError::new(ErrorKind::NotAllowed, message)
}

fn git(root: &Path, args: &[&str]) -> Result<Output, CommandError> {
    let mut cmd = Command::new("git");
    // Git for Windows expects a DOS/UNC path, not canonicalize's verbatim prefix.
    #[cfg(windows)]
    let git_path = {
        let path = root.to_string_lossy();
        if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{unc}")
        } else {
            path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
        }
    };
    #[cfg(not(windows))]
    let git_path = root;
    cmd.arg("-C")
        .arg(git_path)
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgSign=false",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "submodule.recurse=false",
            "-c",
            "http.followRedirects=false",
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.https.allow=always",
        ])
        .env("GIT_TERMINAL_PROMPT", "0");
    for name in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_NAMESPACE",
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_PARAMETERS",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    ] {
        cmd.env_remove(name);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW, credential manager may still show its own UI.
    }
    cmd.args(args)
        .output()
        .map_err(|_| refused("Gitを起動できません。Git for Windowsを確認してください。"))
}

fn check(root: &Path, args: &[&str], failure: &str) -> Result<Vec<u8>, CommandError> {
    let out = git(root, args)?;
    if !out.status.success() {
        return Err(refused(failure));
    }
    Ok(out.stdout)
}

fn text(root: &Path, args: &[&str], failure: &str) -> Result<String, CommandError> {
    let bytes = check(root, args, failure)?;
    Ok(String::from_utf8_lossy(&bytes)
        .trim_end_matches(['\r', '\n'])
        .to_owned())
}

fn github_url(url: &str) -> bool {
    let Some(path) = url.strip_prefix("https://github.com/") else {
        return false;
    };
    let parts: Vec<_> = path.split('/').collect();
    parts.len() == 2
        && parts.iter().all(|part| {
            !part.is_empty()
                && !matches!(*part, "." | "..")
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
        })
}

fn document_changes(status: &[u8]) -> bool {
    status
        .split(|byte| *byte == 0)
        .filter(|entry| !entry.is_empty())
        .all(|entry| {
            let Ok(line) = std::str::from_utf8(entry) else {
                return false;
            };
            let Some((kind, path)) = line.split_at_checked(3) else {
                return false;
            };
            if kind.contains('U')
                || matches!(kind, "AA " | "DD ")
                || path.split('/').any(|part| part.starts_with('.'))
            {
                return false;
            }
            Path::new(path)
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    matches!(
                        ext.to_ascii_lowercase().as_str(),
                        "md" | "mdx"
                            | "markdown"
                            | "mdown"
                            | "mkd"
                            | "png"
                            | "jpg"
                            | "jpeg"
                            | "gif"
                            | "webp"
                            | "bmp"
                            | "avif"
                    )
                })
        })
}

const STATUS: &[&str] = &[
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames",
];
const WORKTREE_ERROR: &str = "Gitの作業状態を確認できませんでした。";

pub fn sync(root: &Path, expected_remote: Option<&str>) -> Result<String, CommandError> {
    let top = text(
        root,
        &["rev-parse", "--show-toplevel"],
        "GitHubからクローンしたフォルダのルートを開いてください。",
    )?;
    if Path::new(&top).canonicalize().ok().as_deref() != Some(root) {
        return Err(refused("リポジトリのルートフォルダを開いてください。"));
    }
    let branch = text(root, &["symbolic-ref", "--short", "HEAD"], WORKTREE_ERROR)?;
    if branch.is_empty()
        || !branch
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-/_.".contains(&b))
        || branch.starts_with('-')
    {
        return Err(refused("現在のブランチ名はこの同期機能で使えません。"));
    }
    let upstream = text(
        root,
        &["rev-parse", "--abbrev-ref", "@{upstream}"],
        "現在のブランチに追跡先がありません。GitHubからクローンしたブランチを開いてください。",
    )?;
    if upstream != format!("origin/{branch}") {
        return Err(refused("originの同名ブランチだけ同期できます。"));
    }
    let fetch_url = text(
        root,
        &["remote", "get-url", "--all", "origin"],
        WORKTREE_ERROR,
    )?;
    let push_url = text(
        root,
        &["remote", "get-url", "--push", "--all", "origin"],
        WORKTREE_ERROR,
    )?;
    if fetch_url != push_url || !github_url(&fetch_url) {
        return Err(refused(
            "取得先と送信先が同一のGitHub HTTPSリポジトリだけ同期できます。",
        ));
    }
    let target = format!("{fetch_url}#{branch}");
    match expected_remote {
        None => return Ok(target),
        Some(expected) if expected != target => {
            return Err(refused(
                "同期先が変更されました。もう一度確認してください。",
            ))
        }
        _ => {}
    }
    for state in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "BISECT_START",
    ] {
        let path = text(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", state],
            WORKTREE_ERROR,
        )?;
        if Path::new(&path).exists() {
            return Err(refused("進行中のGit操作を完了してから同期してください。"));
        }
    }
    let before = check(root, STATUS, WORKTREE_ERROR)?;
    if !document_changes(&before) {
        return Err(refused(
            "Markdown・画像以外の変更、または競合があります。Gitで確認してください。",
        ));
    }
    let reference = format!("refs/heads/{branch}");
    check(root, &["fetch", "--no-tags", "--no-recurse-submodules", "origin", &reference], "GitHubから取得できませんでした。接続とGit Credential Managerのログインを確認してください。")?;
    let distance = text(
        root,
        &["rev-list", "--left-right", "--count", "HEAD...FETCH_HEAD"],
        WORKTREE_ERROR,
    )?;
    let (ahead, behind) = distance
        .split_once('\t')
        .ok_or_else(|| refused(WORKTREE_ERROR))?;
    let after = check(root, STATUS, WORKTREE_ERROR)?;
    if before != after {
        return Err(refused(
            "同期中にファイルの状態が変わりました。確認してからやり直してください。",
        ));
    }
    if behind != "0" {
        if ahead != "0" || !after.is_empty() {
            return Err(refused("PCとGitHubの両方に変更があります。上書きせず停止しました。Gitで差分を確認してください。"));
        }
        check(
            root,
            &[
                "merge",
                "--ff-only",
                "--no-autostash",
                "--no-overwrite-ignore",
                "FETCH_HEAD",
            ],
            "受信を適用できませんでした。ローカルの状態を確認してください。",
        )?;
        return Ok("GitHubから変更を取り込みました。".into());
    }
    if !after.is_empty() {
        // Stage just the observed paths, keeping later unrelated files out of this commit.
        let paths: Vec<_> = after
            .split(|b| *b == 0)
            .filter(|entry| !entry.is_empty())
            .map(|line| std::str::from_utf8(&line[3..]).unwrap())
            .collect();
        for chunk in paths.chunks(32) {
            let mut args = vec!["--literal-pathspecs", "add", "-A", "--"];
            args.extend_from_slice(chunk);
            check(
                root,
                &args,
                "コミットの準備に失敗しました。Gitで作業状態を確認してください。",
            )?;
        }
        let staged = check(
            root,
            &["diff", "--cached", "--name-only", "-z", "--no-renames"],
            WORKTREE_ERROR,
        )?;
        if !staged
            .split(|b| *b == 0)
            .filter(|p| !p.is_empty())
            .all(|p| paths.iter().any(|name| name.as_bytes() == p))
        {
            return Err(refused(
                "別の変更がステージされたため停止しました。Gitで確認してください。",
            ));
        }
        if !staged.is_empty() {
            check(
                root,
                &["commit", "-m", "Sync documents from myDocuments"],
                "コミットできませんでした。Gitのユーザー名・メールと作業状態を確認してください。",
            )?;
        }
    }
    if ahead != "0" || !after.is_empty() {
        let refspec = format!("HEAD:{reference}");
        check(root, &["push", "--no-follow-tags", "--recurse-submodules=no", "origin", &refspec], "送信できませんでした。ローカルのコミットは残っています。接続・権限・GitHub側の更新を確認してください。")?;
        Ok("保存済みの変更をGitHubへ送りました。".into())
    } else {
        Ok("すでに同期されています。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn git_can_open_a_canonical_windows_or_unix_path() {
        let path = std::env::temp_dir().join(format!("mydocuments-git-{}", std::process::id()));
        std::fs::create_dir(&path).unwrap();
        let root = path.canonicalize().unwrap();
        let initialized = git(&root, &["init", "-q"]).unwrap();
        assert!(initialized.status.success());
        let inside = text(
            &root,
            &["rev-parse", "--is-inside-work-tree"],
            WORKTREE_ERROR,
        );
        std::fs::remove_dir_all(path).unwrap();
        assert_eq!(inside.unwrap(), "true");
    }

    #[test]
    fn accepts_only_plain_github_https_urls_and_document_paths() {
        assert!(github_url("https://github.com/tanabe1478/private-docs.git"));
        for bad in [
            "https://x@github.com/a/b",
            "https://github.com/a/b?x",
            "ext::run",
            "https://github.com/a/b\nhttps://github.com/c/d",
        ] {
            assert!(!github_url(bad));
        }
        assert!(document_changes(
            b" M chapter1.md\0?? images/a.png\0 D chapter2.md\0"
        ));
        assert!(!document_changes(b"?? .env.md\0"));
        assert!(!document_changes(b"?? tools/run.js\0"));
        assert!(!document_changes(b"UU file.md\0"));
    }
}
