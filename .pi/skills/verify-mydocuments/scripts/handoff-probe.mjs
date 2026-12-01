#!/usr/bin/env node
// 画面（WKWebView）から本体（Rust）への、タイピング音のコマンドの受け渡しの遅れを、実際の Tauri の窓で測る（ADR-008 の Q1）。macOS 専用。
// OS へのキー入力・マウス操作は送らない。音は出さない（検証用のビルドは、音を出さない出力に差し替わる）。
// 使い方:
//   node .pi/skills/verify-mydocuments/scripts/tauri.mjs build --probe        先に、検証用のビルド（feature isolation-probe）を作る
//   node .pi/skills/verify-mydocuments/scripts/handoff-probe.mjs [--run-id <id>] [--timeout-sec 120]
// 1 つのフォアグラウンドのコマンドの中で、検証用の Tauri を run 専用の HOME で、環境変数 MDE_PROBE_HANDOFF=1 つきで起動し、
// 窓の中の計測（src/platform/handoffProbe.ts）が終わるのを待ち、Tauri を止めて、結果をまとめる。
// 結果: <run-dir>/evidence/handoff-probe/{handoff.json, report.jsonl, handoff.jsonl, tauri.log}。
//   - roundtrip: 窓から本体へ頼んで、返事が来るまでの往復（spaced は 35 ms おきの 1 回ごと、burst は続けて 300 回の平均）。
//   - rust.handoff: 窓が頼んでから本体が受け取るまで（一方向。窓と本体は同じマシンの壁の時計）。
//   - rust.mixStart: 本体が受け取ってから、出力が混ぜ始めるまで（検証用のビルドの出力は、10 ms ごとに混ぜ器を回す偽物なので、この値は参考）。
// 判定: 往復の spaced の中央値か p95 が 5 ms を超えたら OVER_THRESHOLD（exit 2。実装に進まない基準）。
// exit code: 0 = 5 ms 以下 / 2 = 5 ms を超えた / 3 = 測れなかった（窓が起動しない、記録が出ない、など）。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARTIFACTS, PROBE_BIN, ROOT, fail, newRunId, parseArgs, rel, sleep, writeState } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TAURI = path.join(here, 'tauri.mjs');
const THRESHOLD_MS = 5;

const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
  const round = (x) => Math.round(x * 1000) / 1000;
  return { n: sorted.length, median: round(at(0.5)), p95: round(at(0.95)), max: round(sorted[sorted.length - 1]) };
}

function runTauri(sub, extra, env = {}) {
  return spawnSync('node', [TAURI, sub, ...extra], { cwd: ROOT, encoding: 'utf8', timeout: 180_000, env: { ...process.env, ...env } });
}

const args = parseArgs(process.argv.slice(2));
if (process.platform !== 'darwin') fail('handoff-probe.mjs は macOS 専用です。');
if (!fs.existsSync(PROBE_BIN)) fail(`検証用の実行ファイルがありません: ${rel(PROBE_BIN)}。先に tauri.mjs build --probe を実行してください。`);

const runId = typeof args['run-id'] === 'string' ? args['run-id'] : `handoff-${newRunId()}`;
const runDir = path.join(ARTIFACTS, runId);
const outDir = path.join(runDir, 'evidence', 'handoff-probe');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
writeState(path.join(runDir, 'state.json'), { runId, kind: 'handoff-probe' });
const timeoutSec = Number(args['timeout-sec'] ?? 120);

let finished = false;
try {
  const start = runTauri('start', ['--run-id', runId, '--probe', '--probe-out', outDir, '--probe-net', ''], { MDE_PROBE_HANDOFF: '1' });
  process.stdout.write(start.stdout ?? '');
  if (start.status !== 0) throw new Error(`tauri start に失敗しました: ${start.stderr}`);
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    if (readLines(path.join(outDir, 'report.jsonl')).some((l) => l.includes('"type":"handoff-done"') || l.includes('"type":"handoff-error"'))) {
      finished = true;
      break;
    }
    await sleep(1000);
  }
  console.log(`計測の完了: ${finished}（${timeoutSec} 秒まで待つ）`);
} catch (e) {
  console.error(String(e));
} finally {
  const stop = runTauri('stop', ['--run-id', runId]);
  process.stdout.write(stop.stdout ?? '');
  process.stderr.write(stop.stderr ?? '');
}

const tauriLog = path.join(runDir, 'tauri.log');
if (fs.existsSync(tauriLog)) fs.copyFileSync(tauriLog, path.join(outDir, 'tauri.log'));
const reports = readLines(path.join(outDir, 'report.jsonl')).flatMap((l) => {
  try {
    return [JSON.parse(l)];
  } catch {
    return [];
  }
});
const done = reports.find((r) => r.type === 'handoff-done');
const error = reports.find((r) => r.type === 'handoff-error');
const samples = readLines(path.join(outDir, 'handoff.jsonl')).flatMap((l) => {
  try {
    return [JSON.parse(l)];
  } catch {
    return [];
  }
});
const result = {
  verdict: 'INCOMPLETE',
  thresholdMs: THRESHOLD_MS,
  error: error?.error ?? null,
  userAgent: done?.userAgent ?? null,
  roundtrip: done?.rounds ?? null,
  rust: { handoff: stats(samples.filter((s) => s.kind === 'handoff').map((s) => s.ms)), mixStart: stats(samples.filter((s) => s.kind === 'mix-start').map((s) => s.ms)) },
};
if (done) {
  const worst = done.rounds.reduce((acc, r) => ({ median: Math.max(acc.median, r.spaced.median), p95: Math.max(acc.p95, r.spaced.p95), max: Math.max(acc.max, r.spaced.max) }), { median: 0, p95: 0, max: 0 });
  result.worstSpaced = worst;
  result.verdict = worst.median > THRESHOLD_MS || worst.p95 > THRESHOLD_MS ? 'OVER_THRESHOLD' : 'PASS';
}
fs.writeFileSync(path.join(outDir, 'handoff.json'), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
console.log(`VERDICT=${result.verdict}`);
console.log(`EVIDENCE=${rel(outDir)}`);
if (process.env.YORISHIRO_EVIDENCE_DIR) {
  const dest = path.join(process.env.YORISHIRO_EVIDENCE_DIR, 'attempt-1', 'handoff-probe');
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(outDir)) fs.copyFileSync(path.join(outDir, f), path.join(dest, f));
}
process.exit(result.verdict === 'PASS' ? 0 : result.verdict === 'OVER_THRESHOLD' ? 2 : 3);
