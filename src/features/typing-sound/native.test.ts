import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { NativeSound, NativeSoundRequest, PluginPerf } from '../../plugin-api';
import { cacheFetchBytes, createTypingSoundOutput, type TypingSoundEvent, type TypingSoundLog } from './native';
import { TIMBRES, VOLUME_LEVELS, type TypingSoundTimbre } from './settings';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const key = (k: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean }> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra });

const URLS = { keyboard: ['k1.wav', 'k2.wav', 'k3.wav'], typewriter: ['t1.wav', 't2.wav'] } as const;

function setup(options: { perfEnabled?: boolean } = {}) {
  const fetched: string[] = [];
  const fetchBytes = vi.fn(async (url: string) => {
    fetched.push(url);
    return new TextEncoder().encode(url).buffer as ArrayBuffer;
  });
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const playResults: Array<() => Promise<void>> = [];
  const native: NativeSound = {
    load: vi.fn(async (set: string, files: readonly ArrayBuffer[]) => {
      calls.push({ method: 'load', args: [set, files.map((f) => new TextDecoder().decode(f))] });
    }),
    play: vi.fn((request: NativeSoundRequest) => {
      calls.push({ method: 'play', args: [request] });
      const next = playResults.shift();
      return next ? next() : Promise.resolve();
    }),
    release: vi.fn(async () => {
      calls.push({ method: 'release', args: [] });
    }),
  };
  const logs: Array<[string, string, Record<string, unknown> | undefined]> = [];
  const log: TypingSoundLog = (level, event, data) => void logs.push([level, event, data]);
  const recorded: Array<[string, number]> = [];
  const perf: PluginPerf = {
    enabled: options.perfEnabled ?? false,
    span: () => () => {},
    measure: (_name, fn) => fn(),
    record: (name, ms) => void recorded.push([name, ms]),
  };
  let clock = 1000;
  const now = vi.fn(() => (clock += 2));
  const events: TypingSoundEvent[] = [];
  const output = createTypingSoundOutput({ urls: URLS, fetchBytes, log, perf, observe: (e) => void events.push(e), now, epochNow: () => 1_700_000_000_000 });
  return { output, native, calls, fetched, fetchBytes, logs, recorded, now, playResults, events };
}

describe('without the native sound (the Web build and e2e)', () => {
  it('does nothing even when the setting is on: no fetch, no sound, no other call', async () => {
    const t = setup();
    t.output.bindNative(undefined);
    t.output.prepare('keyboard');
    t.output.prepare('typewriter');
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    await flush();
    t.output.release('setting-off');
    t.output.dispose();
    expect(t.fetchBytes).not.toHaveBeenCalled();
    expect(t.events.filter((e) => e.type === 'fetch')).toEqual([]);
  });

  it('writes native.unavailable once, however many times the setting is turned on or the timbre is chosen', () => {
    const t = setup();
    t.output.bindNative(undefined);
    t.output.prepare('keyboard');
    t.output.prepare('typewriter');
    t.output.release('setting-off');
    t.output.prepare('keyboard');
    expect(t.logs).toEqual([['info', 'native.unavailable', undefined]]);
    expect(t.events).toEqual([{ type: 'unavailable' }]);
  });

  it('writes nothing while the setting is off (the output is only created and bound)', () => {
    const t = setup();
    t.output.bindNative(undefined);
    expect(t.logs).toEqual([]);
    expect(t.events).toEqual([]);
  });
});

describe('with the native sound', () => {
  it('does nothing while the setting is off: nothing is fetched or sent before prepare', () => {
    const t = setup();
    t.output.bindNative(t.native);
    expect(t.fetchBytes).not.toHaveBeenCalled();
    expect(t.native.load).not.toHaveBeenCalled();
    expect(t.native.play).not.toHaveBeenCalled();
    expect(t.logs).toEqual([]);
  });

  it('fetches the chosen timbre once and hands it over once (not the other timbre)', async () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    t.output.prepare('keyboard');
    await flush();
    t.output.prepare('keyboard');
    expect(t.fetched).toEqual(['k1.wav', 'k2.wav', 'k3.wav']);
    expect(t.native.load).toHaveBeenCalledTimes(1);
    expect(t.calls[0]).toEqual({ method: 'load', args: ['keyboard', ['k1.wav', 'k2.wav', 'k3.wav']] });
    // 音色を切り替えると、その音色だけを 1 度渡す。戻っても、渡し直さない。
    t.output.prepare('typewriter');
    await flush();
    t.output.prepare('keyboard');
    t.output.prepare('typewriter');
    await flush();
    expect(t.native.load).toHaveBeenCalledTimes(2);
    expect(t.calls[1]).toEqual({ method: 'load', args: ['typewriter', ['t1.wav', 't2.wav']] });
    expect(t.fetchBytes).toHaveBeenCalledTimes(5);
    expect(t.events).toEqual([
      { type: 'fetch', timbre: 'keyboard', urls: 3 },
      { type: 'fetch', timbre: 'typewriter', urls: 2 },
    ]);
    expect(t.logs).toEqual([]);
  });

  it('asks the native sound to play a sound key with the kind, the volume, the timbre and the send time', async () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.prepare('typewriter');
    await flush();
    t.output.handleKeyDown(key('a'), 'low', 'typewriter');
    t.output.handleKeyDown(key('Enter'), 'high', 'typewriter');
    const plays = t.calls.filter((c) => c.method === 'play').map((c) => c.args[0]);
    expect(plays).toEqual([
      { kind: 'key', volume: 'low', set: 'typewriter', sentAt: 1_700_000_000_000 },
      { kind: 'enter', volume: 'high', set: 'typewriter', sentAt: 1_700_000_000_000 },
    ]);
  });

  it('does not ask for keys that make no sound, nor before the sounds are handed over, nor for a timbre that was not handed over', async () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard'); // まだ渡し終えていない
    await flush();
    t.output.handleKeyDown(key('ArrowLeft'), 'medium', 'keyboard');
    t.output.handleKeyDown(key('Shift'), 'medium', 'keyboard');
    t.output.handleKeyDown(key('s', { metaKey: true }), 'medium', 'keyboard');
    t.output.handleKeyDown(key('a'), 'medium', 'typewriter'); // 別の音色は渡していない
    expect(t.native.play).not.toHaveBeenCalled();
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.native.play).toHaveBeenCalledTimes(1);
  });

  it('keeps asking the native sound when a play request fails: no switch, no close, one log line for the start of the failure and one for the return', async () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    await flush();
    t.playResults.push(
      () => Promise.reject(Object.assign(new Error('x'), { name: 'BridgeError', kind: 'io' })),
      () => Promise.reject(new Error('y')),
      () => Promise.reject(new Error('z')),
    );
    for (const k of ['a', 'b', 'c']) t.output.handleKeyDown(key(k), 'medium', 'keyboard');
    await flush();
    // 3 回続けて失敗しても、書くのは始まりの 1 行（理由の名前だけ）。
    expect(t.logs).toEqual([['warn', 'native.play-failed', { error: 'BridgeError', error_kind: 'io' }]]);
    expect(t.native.release).not.toHaveBeenCalled();
    // 次のキーも本体へ頼む（切り替えない）。成功したら、戻ったことと、何回目で戻ったかを 1 行書く。
    t.output.handleKeyDown(key('d'), 'medium', 'keyboard');
    await flush();
    t.output.handleKeyDown(key('e'), 'medium', 'keyboard');
    await flush();
    expect(t.native.play).toHaveBeenCalledTimes(5);
    expect(t.logs).toEqual([
      ['warn', 'native.play-failed', { error: 'BridgeError', error_kind: 'io' }],
      ['info', 'native.recovered', { what: 'play', attempts: 4 }],
    ]);
    // 素材は取り直さず、渡し直しもしない。
    expect(t.fetchBytes).toHaveBeenCalledTimes(3);
    expect(t.native.load).toHaveBeenCalledTimes(1);
  });

  it('also keeps going when a play call throws at once', async () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    await flush();
    (t.native.play as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
      throw new TypeError('boom');
    });
    expect(() => t.output.handleKeyDown(key('a'), 'medium', 'keyboard')).not.toThrow();
    t.output.handleKeyDown(key('b'), 'medium', 'keyboard');
    expect(t.native.play).toHaveBeenCalledTimes(2);
    expect(t.native.release).not.toHaveBeenCalled();
  });

  it('does not switch when the native sound cannot load the sounds: writes the start once and tries again at the next prepare', async () => {
    const t = setup();
    (t.native.load as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error('bad wav'), { name: 'BridgeError', kind: 'invalid-input' }));
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    await flush();
    expect(t.logs).toEqual([['warn', 'native.load-failed', { timbre: 'keyboard', error: 'BridgeError', error_kind: 'invalid-input' }]]);
    // 渡せていないので、鳴らす要求は出さない（キーごとの失敗も書かない）。
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    t.output.handleKeyDown(key('b'), 'medium', 'keyboard');
    expect(t.native.play).not.toHaveBeenCalled();
    expect(t.logs).toHaveLength(1);
    // 次に prepare（設定がオン、音色の選択、文書を開く）が呼ばれると、もう一度渡す。渡せたら、戻ったことと、何回目で戻ったかを書く。
    t.output.prepare('keyboard');
    await flush();
    expect(t.native.load).toHaveBeenCalledTimes(2);
    expect(t.logs).toEqual([
      ['warn', 'native.load-failed', { timbre: 'keyboard', error: 'BridgeError', error_kind: 'invalid-input' }],
      ['info', 'native.recovered', { what: 'load', timbre: 'keyboard', attempts: 2 }],
    ]);
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.native.play).toHaveBeenCalledTimes(1);
  });

  it('writes the start of a load failure once even if the hand-over is tried again and again (each document opened prepares again)', async () => {
    const t = setup();
    (t.native.load as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('bad wav'));
    t.output.bindNative(t.native);
    for (let i = 0; i < 4; i++) {
      t.output.prepare('keyboard');
      await flush();
    }
    expect(t.native.load).toHaveBeenCalledTimes(4);
    expect(t.logs.filter((l) => l[1] === 'native.load-failed')).toHaveLength(1);
    (t.native.load as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    t.output.prepare('keyboard');
    await flush();
    expect(t.logs.filter((l) => l[1] === 'native.recovered')).toEqual([['info', 'native.recovered', { what: 'load', timbre: 'keyboard', attempts: 5 }]]);
  });

  it('logs a fetch failure and tries again at the next prepare', async () => {
    const t = setup();
    t.fetchBytes.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }));
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    await flush();
    expect(t.logs.filter((l) => l[1] === 'fetch.failed')).toHaveLength(1);
    expect(t.native.load).not.toHaveBeenCalled();
    t.output.prepare('keyboard');
    await flush();
    expect(t.native.load).toHaveBeenCalledTimes(1);
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.native.play).toHaveBeenCalledTimes(1);
  });

  it('never uses Web Audio: no AudioContext is created whatever happens', async () => {
    const created = vi.fn();
    vi.stubGlobal('AudioContext', class { constructor() { created(); } });
    vi.stubGlobal('webkitAudioContext', class { constructor() { created(); } });
    try {
      const t = setup();
      t.output.bindNative(t.native);
      t.output.prepare('keyboard');
      await flush();
      t.playResults.push(() => Promise.reject(new Error('x')));
      t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
      await flush();
      const none = setup();
      none.output.bindNative(undefined);
      none.output.prepare('keyboard');
      none.output.handleKeyDown(key('a'), 'medium', 'keyboard');
      expect(created).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('closes the native output when the setting goes off, and hands the sounds over again when it comes back on', async () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    await flush();
    t.output.release('setting-off');
    expect(t.native.release).toHaveBeenCalledTimes(1);
    // オフの間は、鳴らす要求も、素材の受け渡しもない。
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.native.play).not.toHaveBeenCalled();
    // 再びオン。
    t.output.prepare('keyboard');
    await flush();
    expect(t.native.load).toHaveBeenCalledTimes(2);
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.native.play).toHaveBeenCalledTimes(1);
  });

  it('starts the failure log over after the setting is turned off and on', async () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    await flush();
    t.playResults.push(() => Promise.reject(new Error('x')));
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    await flush();
    t.output.release('setting-off');
    t.output.prepare('keyboard');
    await flush();
    t.playResults.push(() => Promise.reject(new Error('y')));
    t.output.handleKeyDown(key('b'), 'medium', 'keyboard');
    await flush();
    expect(t.logs.filter((l) => l[1] === 'native.play-failed')).toHaveLength(2);
  });

  it('does not ask the native sound to close when nothing was handed over', () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.release('setting-off');
    t.output.dispose();
    expect(t.native.release).not.toHaveBeenCalled();
  });

  it('ignores a hand-over that finishes after the setting went off', async () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    t.output.release('setting-off'); // 渡している途中でオフ
    await flush();
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.native.play).not.toHaveBeenCalled();
  });

  it('closes the native output and stops when the plugin is disposed', async () => {
    const t = setup();
    t.output.bindNative(t.native);
    t.output.prepare('keyboard');
    await flush();
    t.output.dispose();
    expect(t.native.release).toHaveBeenCalledTimes(1);
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    t.output.prepare('keyboard');
    expect(t.native.play).not.toHaveBeenCalled();
  });

  it('measures the start delay and the round trip only while logging is on, and reads no clock while it is off', async () => {
    const off = setup({ perfEnabled: false });
    off.output.bindNative(off.native);
    off.output.prepare('keyboard');
    await flush();
    off.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    await flush();
    expect(off.recorded).toEqual([]);
    expect(off.now).not.toHaveBeenCalled();

    const on = setup({ perfEnabled: true });
    on.output.bindNative(on.native);
    on.output.prepare('keyboard');
    await flush();
    on.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    // 返事の前に数えるのは、鳴らすキーを受け取ってから要求を出すまで（sound.start-delay）だけ。往復は返事のあと。
    expect(on.recorded).toEqual([['sound.start-delay', 2]]);
    await flush();
    expect(on.recorded).toEqual([
      ['sound.start-delay', 2],
      ['sound.native.roundtrip', 2],
    ]);
  });
});

describe('cacheFetchBytes', () => {
  it('fetches a URL once and shares the result, and forgets a failure', async () => {
    const inner = vi.fn(async (url: string) => new TextEncoder().encode(url).buffer as ArrayBuffer);
    const cached = cacheFetchBytes(inner);
    const [a, b] = await Promise.all([cached('x.wav'), cached('x.wav')]);
    expect(a).toBe(b);
    await cached('y.wav');
    expect(inner).toHaveBeenCalledTimes(2);
    inner.mockRejectedValueOnce(new Error('x'));
    await expect(cached('z.wav')).rejects.toThrow();
    await flush();
    await expect(cached('z.wav')).resolves.toBeInstanceOf(ArrayBuffer);
    expect(inner).toHaveBeenCalledTimes(4);
  });
});

describe('the timbres', () => {
  it('are the two the native side knows', () => {
    const timbres: TypingSoundTimbre[] = ['keyboard', 'typewriter'];
    expect(Object.keys(URLS)).toEqual(timbres);
  });
});

/*
 * 画面の側と本体（Rust）の約束。鳴らし方の数値は Rust だけが持つので、ここで見るのは、画面が送る名前を Rust が読めることと、
 * 本体のコマンドが窓に許可されていることだけ（素材の鳴り始めの位置の表と実物の WAV の一致は、Rust の cargo test が見る）。
 */
describe('the contract with the native side (src-tauri)', () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const rust = readFileSync(path.join(ROOT, 'src-tauri/src/typing_sound.rs'), 'utf8');

  it('the names the screen sends (timbre, volume, kind) are the ones Rust parses, and the sets of names are the same', () => {
    expect([...rust.matchAll(/"(\w+)" => Some\(Timbre::/g)].map((m) => m[1])).toEqual([...TIMBRES]);
    expect([...rust.matchAll(/"(\w+)" => Some\(Volume::/g)].map((m) => m[1])).toEqual([...VOLUME_LEVELS]);
    expect([...rust.matchAll(/"(\w+)" => Some\(Kind::/g)].map((m) => m[1])).toEqual(['key', 'enter']);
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

  it('the screen side holds none of the numbers of how to play (they are Rust constants only)', () => {
    for (const name of ['MIN_INTERVAL_MS', 'MAX_VOICES', 'ENTER_RATE', 'PITCH_JITTER', 'GAIN_JITTER', 'VOLUME_GAIN_LOW', 'TIMBRE_GAIN_TYPEWRITER', 'ONSET_THRESHOLD_RATIO', 'RETRY_INITIAL', 'RETRY_MAX']) {
      expect(rust, name).toMatch(new RegExp(`pub const ${name}: `));
    }
    const dir = path.dirname(fileURLToPath(import.meta.url));
    for (const file of ['native.ts', 'settings.ts', 'extension.ts', 'index.ts', 'keys.ts']) {
      const code = readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(code, file).not.toMatch(/\b(VOLUME_GAIN|TIMBRE_GAIN|ENTER_RATE|PITCH_JITTER|GAIN_JITTER|MIN_INTERVAL_MS|MAX_VOICES|ONSET_|AudioContext|createBufferSource|decodeAudioData)\b/);
    }
  });
});
