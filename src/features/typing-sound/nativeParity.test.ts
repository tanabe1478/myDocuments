import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ONSET_LEAD_SECONDS, ONSET_THRESHOLD_RATIO, onsetOffsetSeconds } from './onset';
import { ENTER_RATE, GAIN_JITTER, MAX_VOICES, MIN_INTERVAL_MS, PITCH_JITTER, TIMBRES, TIMBRE_GAIN, VOLUME_GAIN, VOLUME_LEVELS } from './player';

/*
 * ネイティブ（Rust。src-tauri/src/typing_sound.rs）と Web Audio の控え（player.ts、onset.ts）は、鳴らし方の数値を二重に持つ。
 * 食い違わないことを、Rust のソースの定数と、実物の素材の鳴り始めの位置で見る（Rust の側は、同じ表を cargo test で見る）。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const rust = readFileSync(path.join(ROOT, 'src-tauri/src/typing_sound.rs'), 'utf8');

function rustConst(name: string): number {
  const m = new RegExp(`pub const ${name}: \\w+ = ([0-9._]+);`).exec(rust);
  if (!m) throw new Error(`no const ${name} in typing_sound.rs`);
  return Number(m[1]!.replace(/_/g, ''));
}

describe('the numbers of the native side are the numbers of the Web Audio player', () => {
  it('thinning, the voice limit, the pitch of Enter and the jitter', () => {
    expect(rustConst('MIN_INTERVAL_MS')).toBe(MIN_INTERVAL_MS);
    expect(rustConst('MAX_VOICES')).toBe(MAX_VOICES);
    expect(rustConst('ENTER_RATE')).toBe(ENTER_RATE);
    expect(rustConst('PITCH_JITTER')).toBe(PITCH_JITTER);
    expect(rustConst('GAIN_JITTER')).toBe(GAIN_JITTER);
  });

  it('the volume steps and the timbre gains', () => {
    expect(rustConst('VOLUME_GAIN_LOW')).toBe(VOLUME_GAIN.low);
    expect(rustConst('VOLUME_GAIN_MEDIUM')).toBe(VOLUME_GAIN.medium);
    expect(rustConst('VOLUME_GAIN_HIGH')).toBe(VOLUME_GAIN.high);
    expect(rustConst('TIMBRE_GAIN_KEYBOARD')).toBe(TIMBRE_GAIN.keyboard);
    expect(rustConst('TIMBRE_GAIN_TYPEWRITER')).toBe(TIMBRE_GAIN.typewriter);
  });

  it('the onset rule', () => {
    expect(rustConst('ONSET_THRESHOLD_RATIO')).toBe(ONSET_THRESHOLD_RATIO);
    expect(rustConst('ONSET_LEAD_SECONDS')).toBe(ONSET_LEAD_SECONDS);
  });

  it('the names the screen sends (timbre, volume, kind) are the ones Rust parses, and the set of names is the same', () => {
    for (const timbre of TIMBRES) expect(rust).toContain(`"${timbre}" => Some(Timbre::`);
    for (const volume of VOLUME_LEVELS) expect(rust).toContain(`"${volume}" => Some(Volume::`);
    for (const kind of ['key', 'enter']) expect(rust).toContain(`"${kind}" => Some(Kind::`);
    expect([...rust.matchAll(/"(\w+)" => Some\(Timbre::/g)].map((m) => m[1])).toEqual([...TIMBRES]);
    expect([...rust.matchAll(/"(\w+)" => Some\(Volume::/g)].map((m) => m[1])).toEqual([...VOLUME_LEVELS]);
  });

  it('the Rust commands the Tauri bridge calls exist and are granted to the window', () => {
    const lib = readFileSync(path.join(ROOT, 'src-tauri/src/lib.rs'), 'utf8');
    const caps = readFileSync(path.join(ROOT, 'src-tauri/capabilities/default.json'), 'utf8');
    for (const command of ['typing_sound_load', 'typing_sound_key', 'typing_sound_release']) {
      expect(lib).toContain(`async fn ${command}(`);
      expect(lib).toMatch(new RegExp(`\\b${command},`));
      expect(caps).toContain(`"allow-${command.replace(/_/g, '-')}"`);
    }
  });
});

/** 16 ビットの PCM、モノラルの WAV を、-1 から 1 の標本にする（Web Audio の decodeAudioData が返す値と同じ: 整数 / 32768）。 */
function readWav(bytes: Buffer): { samples: Float32Array; sampleRate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sampleRate = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      expect(view.getUint16(offset + 8, true), 'PCM').toBe(1);
      expect(view.getUint16(offset + 10, true), 'mono').toBe(1);
      expect(view.getUint16(offset + 22, true), '16 bit').toBe(16);
      sampleRate = view.getUint32(offset + 12, true);
    } else if (id === 'data') {
      const samples = new Float32Array(size / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(offset + 8 + i * 2, true) / 32768;
      return { samples, sampleRate };
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}

describe('the onset of the real sounds: the table Rust checks with cargo test is what the Web Audio side computes', () => {
  const table = readFileSync(path.join(ROOT, 'src-tauri/src/typing_sound/asset_onsets.in'), 'utf8');
  const rows = [...table.matchAll(/\("(keyboard|typewriter)", "([\w.-]+)", ([0-9.]+)\)/g)].map((m) => ({ timbre: m[1]!, file: m[2]!, expected: Number(m[3]) }));

  it('has the 10 keyboard and 8 typewriter sounds', () => {
    expect(rows.filter((r) => r.timbre === 'keyboard')).toHaveLength(10);
    expect(rows.filter((r) => r.timbre === 'typewriter')).toHaveLength(8);
  });

  it.each(rows)('$file', ({ timbre, file, expected }) => {
    const dir = path.join(ROOT, 'src/features/typing-sound/sounds', timbre === 'typewriter' ? 'typewriter' : '');
    const { samples, sampleRate } = readWav(readFileSync(path.join(dir, file)));
    const offset = Math.min(onsetOffsetSeconds([samples], sampleRate), samples.length / sampleRate);
    expect(Math.round(offset * 1e6) / 1e6).toBeCloseTo(expected, 6);
  });
});
