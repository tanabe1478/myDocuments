import { invoke } from '@tauri-apps/api/core';
import type { DocumentBridge } from './DocumentBridge';

/**
 * 画面（WKWebView）から本体（Rust）への受け渡しの遅れの計測（ADR-008 の Q1）。隔離の検証用のビルド（VITE_ISOLATION_PROBE=1 と、
 * Cargo の feature isolation-probe）の、環境変数 MDE_PROBE_HANDOFF=1 の起動だけで動く。本番の dist には入らない
 * （呼び出しは __ISOLATION_PROBE__ の中にあり、定数 false で取り除かれる）。
 *
 * 本体は、この検証用のビルドでは音を出さない出力（何もしない出力。10 ms ごとに混ぜ器を回して捨てる）を使う。ここでは、
 * 本物のネイティブの音のコマンド（typing_sound_load、typing_sound_key）を、本物の窓から呼ぶ。
 *   - spaced: 35 ms おきに 1 回ずつ、頼んでから返事が来るまでの往復を、1 回ごとに測る（キーを打つ間隔に近い）。
 *   - burst: 返事を待って、すぐに次を頼む。300 回の合計から平均を出す（performance.now の粗さに左右されない）。
 * 結果は isolation_probe_report（report.jsonl）へ 1 行で書く。本体が受け取るまでの時間と、混ぜ始めるまでの時間は、本体が handoff.jsonl に書く。
 */

const WARMUP = 30;
const SPACED = 200;
const BURST = 300;
const SPACING_MS = 35;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 0.25 秒の、打鍵のような短い立ち上がりを持つ WAV（16 ビット、モノラル、44.1 kHz）。 */
function syntheticWav(): ArrayBuffer {
  const rate = 44_100;
  const frames = Math.round(rate * 0.25);
  const buffer = new ArrayBuffer(44 + frames * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + frames * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i++) view.setInt16(44 + i * 2, Math.round(12000 * Math.exp(-i / 2000) * Math.sin(i * 0.3)), true);
  return buffer;
}

function stats(values: number[]): { n: number; min: number; median: number; p95: number; max: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0;
  return { n: sorted.length, min: sorted[0] ?? 0, median: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] ?? 0 };
}

export async function runHandoffProbe(bridge: DocumentBridge): Promise<void> {
  const report = (value: object) => invoke('isolation_probe_report', { line: JSON.stringify(value) });
  const config = await invoke<{ handoff?: boolean }>('isolation_probe_config');
  if (!config.handoff) return;
  const native = bridge.nativeSound;
  if (!native) {
    await report({ type: 'handoff-error', error: 'no native sound on the bridge' });
    return;
  }
  try {
    const wav = syntheticWav();
    await native.load('keyboard', [wav, wav, wav]);
    const rounds: Array<{ name: string; spaced: ReturnType<typeof stats>; burstAverageMs: number; burstCount: number; errors: number }> = [];
    // 起動の直後は、同じ窓で動く隔離の検証（別の試験）が重なることがあるので、時間をおいて 2 回測る。
    for (const [name, wait] of [['early', 4000], ['late', 8000]] as const) {
      await sleep(wait);
      let errors = 0;
      const request = (n: number) => native.play({ kind: n % 7 === 0 ? 'enter' : 'key', volume: 'medium', set: 'keyboard', sentAt: performance.timeOrigin + performance.now() });
      for (let i = 0; i < WARMUP; i++) {
        await request(i).catch(() => errors++);
        await sleep(SPACING_MS);
      }
      const spaced: number[] = [];
      for (let i = 0; i < SPACED; i++) {
        const start = performance.now();
        await request(i).catch(() => errors++);
        spaced.push(performance.now() - start);
        await sleep(SPACING_MS);
      }
      const start = performance.now();
      for (let i = 0; i < BURST; i++) await request(i).catch(() => errors++);
      rounds.push({ name, spaced: stats(spaced), burstAverageMs: (performance.now() - start) / BURST, burstCount: BURST, errors });
    }
    await native.release();
    await report({ type: 'handoff-done', rounds, userAgent: navigator.userAgent });
  } catch (error) {
    await report({ type: 'handoff-error', error: error instanceof Error ? error.name : typeof error });
  }
}
