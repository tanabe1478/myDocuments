//! 隔離の検証用（Cargo の feature `isolation-probe`。既定では無効）。ADR-005 の「R5 で確かめた隔離」。
//!
//! この feature を付けたビルドにだけ、隔離した文脈（Worker、仲介の iframe）が、ネイティブのコマンドに届いたかを記録する
//! コマンドが入る。届いたかの判定は、webview 側の自己申告ではなく、ここが書くファイル（起動の環境変数
//! `MDE_PROBE_OUT` のディレクトリの `canary.log`）の行で行う。feature なしのビルドには、この module もコマンドも、
//! 許可（capability）も含まれない（lib.rs の cfg、build.rs の cfg）。

use serde::Serialize;
use std::io::Write;
use std::path::PathBuf;
use tauri::{ipc::CapabilityBuilder, App, Manager};

/// 記録用のコマンドの名前（build.rs のコマンド一覧、許可、フロントエンドの試験が同じ名前を使う）。
pub const COMMANDS: [&str; 3] = [
    "isolation_probe_canary",
    "isolation_probe_config",
    "isolation_probe_report",
];

fn out_dir() -> Option<PathBuf> {
    std::env::var_os("MDE_PROBE_OUT")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
}

/// 1 行を、環境変数で指定したディレクトリの `name` に追記する。指定がなければ何もしない。
fn append(name: &str, line: &str) {
    let Some(dir) = out_dir() else { return };
    // 1 行 1 記録にする（改行は潰し、長さに上限（20000 文字））。
    let line: String = line
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(20000)
        .collect();
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(name))
    {
        let _ = writeln!(f, "{line}");
    }
}

/// 呼ばれたことを `canary.log` に 1 行書く。隔離した文脈から届いたかどうかの、判定の正本。
#[tauri::command]
pub fn isolation_probe_canary(who: String) -> String {
    append("canary.log", &who);
    "ok".into()
}

#[derive(Serialize)]
pub struct ProbeConfig {
    /// 127.0.0.1 の受け口の URL（例: http://127.0.0.1:PORT）。環境変数 `MDE_PROBE_NET`。
    net: String,
    /// 画面から本体への受け渡しの遅れを測る検証（ADR-008 の Q1）を行うか。環境変数 `MDE_PROBE_HANDOFF` が 1 のとき true。
    handoff: bool,
}

#[tauri::command]
pub fn isolation_probe_config() -> ProbeConfig {
    ProbeConfig {
        net: std::env::var("MDE_PROBE_NET").unwrap_or_default(),
        handoff: std::env::var("MDE_PROBE_HANDOFF").is_ok_and(|v| v == "1"),
    }
}

/// webview 側の自己申告（参考。届いたかの判定には使わない）を `report.jsonl` に書く。
#[tauri::command]
pub fn isolation_probe_report(line: String) {
    append("report.jsonl", &line);
}

/// タイピング音の受け渡しの計測（ADR-008 の Q1）。本体が受け取るまでと、混ぜ始めるまでの 1 件ごとの値（ミリ秒）を、
/// `handoff.jsonl` に 1 行ずつ書く。出力は音を出さない出力（typing_sound.rs の SilentBackend）。指定がなければ何もしない。
pub fn record_handoff_sample(kind: &str, ms: f64) {
    append("handoff.jsonl", &format!("{{\"kind\":\"{kind}\",\"ms\":{ms:.4}}}"));
}

/// クリップボードへの書き込みの記録（`clipboard.log`）。この検証用のビルドは、OS のクリップボードには書かず、ここに 1 行（文字数と先頭の 40 文字）を
/// 書くだけにする（利用者のクリップボードを上書きしない）。ADR-005 の R6。
pub fn record_clipboard(text: &str) {
    let head: String = text.chars().take(40).collect();
    append("clipboard.log", &format!("{}:{}", text.chars().count(), head));
}

/// 記録用のコマンドを main 窓に許可する。この許可は実行時に足す（feature のときだけ。`capabilities/` のファイルには書かない）。
pub fn grant(app: &App) -> tauri::Result<()> {
    let mut capability = CapabilityBuilder::new("isolation-probe").window("main");
    for name in COMMANDS {
        capability = capability.permission(format!("allow-{}", name.replace('_', "-")));
    }
    app.add_capability(capability)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_names_match_the_functions_and_permissions() {
        assert_eq!(
            COMMANDS,
            [
                "isolation_probe_canary",
                "isolation_probe_config",
                "isolation_probe_report"
            ]
        );
    }

    #[test]
    fn nothing_is_written_without_the_output_directory() {
        // 環境変数がなければ何もしない（テストの実行でファイルを作らない）。
        if std::env::var_os("MDE_PROBE_OUT").is_none() {
            assert_eq!(isolation_probe_canary("x".into()), "ok");
        }
    }
}
