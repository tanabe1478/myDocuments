import { describe, expect, it, vi } from 'vitest';
import type { NativeSound, NativeSoundRequest, PluginPerf } from '../../plugin-api';
import { cacheFetchBytes, createTypingSoundOutput } from './native';
import type { TypingSoundLog, TypingSoundPlayer, TypingSoundTimbre } from './player';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const key = (k: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean }> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra });

const URLS = { keyboard: ['k1.wav', 'k2.wav', 'k3.wav'], typewriter: ['t1.wav', 't2.wav'] } as const;

function setup(options: { perfEnabled?: boolean } = {}) {
  const fetched: string[] = [];
  const fetchBytes = vi.fn(async (url: string) => {
    fetched.push(url);
    return new TextEncoder().encode(url).buffer as ArrayBuffer;
  });
  const web: TypingSoundPlayer = { prepare: vi.fn(), handleKeyDown: vi.fn(), release: vi.fn(), dispose: vi.fn() };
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
  const output = createTypingSoundOutput({ web, urls: URLS, fetchBytes, log, perf, now, epochNow: () => 1_700_000_000_000 });
  return { output, web, native, calls, fetched, fetchBytes, logs, recorded, now, playResults };
}

describe('without the native sound (the Web build and e2e)', () => {
  it('hands everything to the Web Audio player and fetches nothing itself', () => {
    const t = setup();
    t.output.bindNative?.(undefined);
    t.output.prepare('keyboard');
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    t.output.release('setting-off');
    t.output.dispose();
    expect(t.web.prepare).toHaveBeenCalledWith('keyboard');
    expect(t.web.handleKeyDown).toHaveBeenCalledTimes(1);
    expect(t.web.release).toHaveBeenCalledWith('setting-off');
    expect(t.web.dispose).toHaveBeenCalledTimes(1);
    expect(t.fetchBytes).not.toHaveBeenCalled();
    expect(t.logs).toEqual([]);
  });

  it('does nothing while the setting is off: nothing is fetched or sent before prepare', () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    expect(t.fetchBytes).not.toHaveBeenCalled();
    expect(t.native.load).not.toHaveBeenCalled();
    expect(t.native.play).not.toHaveBeenCalled();
    expect(t.web.prepare).not.toHaveBeenCalled();
  });
});

describe('with the native sound', () => {
  it('fetches the chosen timbre once and hands it over once (not the other timbre, not the Web Audio player)', async () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    t.output.prepare('keyboard');
    t.output.prepare('keyboard');
    await flush();
    t.output.prepare('keyboard');
    expect(t.fetched).toEqual(['k1.wav', 'k2.wav', 'k3.wav']);
    expect(t.native.load).toHaveBeenCalledTimes(1);
    expect(t.calls[0]).toEqual({ method: 'load', args: ['keyboard', ['k1.wav', 'k2.wav', 'k3.wav']] });
    expect(t.web.prepare).not.toHaveBeenCalled();
    // 音色を切り替えると、その音色だけを 1 度渡す。戻っても、渡し直さない。
    t.output.prepare('typewriter');
    await flush();
    t.output.prepare('keyboard');
    t.output.prepare('typewriter');
    await flush();
    expect(t.native.load).toHaveBeenCalledTimes(2);
    expect(t.calls[1]).toEqual({ method: 'load', args: ['typewriter', ['t1.wav', 't2.wav']] });
    expect(t.fetchBytes).toHaveBeenCalledTimes(5);
  });

  it('asks the native sound to play a sound key with the kind, the volume, the timbre and the send time', async () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    t.output.prepare('typewriter');
    await flush();
    t.output.handleKeyDown(key('a'), 'low', 'typewriter');
    t.output.handleKeyDown(key('Enter'), 'high', 'typewriter');
    const plays = t.calls.filter((c) => c.method === 'play').map((c) => c.args[0]);
    expect(plays).toEqual([
      { kind: 'key', volume: 'low', set: 'typewriter', sentAt: 1_700_000_000_000 },
      { kind: 'enter', volume: 'high', set: 'typewriter', sentAt: 1_700_000_000_000 },
    ]);
    expect(t.web.handleKeyDown).not.toHaveBeenCalled();
  });

  it('does not ask for keys that make no sound, nor before the sounds are handed over, nor for a timbre that was not handed over', async () => {
    const t = setup();
    t.output.bindNative?.(t.native);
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

  it('switches to Web Audio once when a play request fails, logs why, closes the native output and prepares the wanted timbre', async () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    t.output.prepare('keyboard');
    await flush();
    // 同時に 2 つ失敗しても、切り替えと記録は 1 回。
    t.playResults.push(
      () => Promise.reject(Object.assign(new Error('x'), { name: 'BridgeError', kind: 'io' })),
      () => Promise.reject(new Error('y')),
    );
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    t.output.handleKeyDown(key('b'), 'medium', 'keyboard');
    await flush();
    const fallbacks = t.logs.filter((l) => l[1] === 'native.fallback');
    expect(fallbacks).toEqual([['warn', 'native.fallback', { reason: 'play-failed', error: 'BridgeError', error_kind: 'io', timbre: 'keyboard' }]]);
    expect(t.native.release).toHaveBeenCalledTimes(1);
    expect(t.web.prepare).toHaveBeenCalledWith('keyboard');
    // 以降のキーは Web Audio で鳴らす。ネイティブには頼まない。
    t.output.handleKeyDown(key('c'), 'medium', 'keyboard');
    expect(t.web.handleKeyDown).toHaveBeenCalledTimes(1);
    expect(t.native.play).toHaveBeenCalledTimes(2);
    // 素材は取り直さない（共有のバイト列。ここでは fetchBytes を直接数えているので、控えの prepare は呼ばれただけ）。
    expect(t.fetchBytes).toHaveBeenCalledTimes(3);
  });

  it('also switches when a play call throws at once', async () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    t.output.prepare('keyboard');
    await flush();
    (t.native.play as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
      throw new TypeError('boom');
    });
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.logs.find((l) => l[1] === 'native.fallback')?.[2]).toMatchObject({ reason: 'play-failed', error: 'TypeError' });
    t.output.handleKeyDown(key('b'), 'medium', 'keyboard');
    expect(t.web.handleKeyDown).toHaveBeenCalledTimes(1);
  });

  it('switches to Web Audio when the native sound cannot load the sounds', async () => {
    const t = setup();
    (t.native.load as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('bad wav'));
    t.output.bindNative?.(t.native);
    t.output.prepare('keyboard');
    await flush();
    expect(t.logs.filter((l) => l[1] === 'native.fallback')).toEqual([['warn', 'native.fallback', { reason: 'load-failed', error: 'Error', error_kind: null, timbre: 'keyboard' }]]);
    expect(t.web.prepare).toHaveBeenCalledWith('keyboard');
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.web.handleKeyDown).toHaveBeenCalledTimes(1);
    expect(t.native.play).not.toHaveBeenCalled();
    // 切り替えたあとの prepare は、Web Audio へ。ネイティブへ渡し直さない。
    t.output.prepare('typewriter');
    expect(t.web.prepare).toHaveBeenCalledWith('typewriter');
    await flush();
    expect(t.native.load).toHaveBeenCalledTimes(1);
  });

  it('logs a fetch failure and tries again at the next prepare, without switching', async () => {
    const t = setup();
    t.fetchBytes.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }));
    t.output.bindNative?.(t.native);
    t.output.prepare('keyboard');
    await flush();
    expect(t.logs.filter((l) => l[1] === 'fetch.failed')).toHaveLength(1);
    expect(t.logs.some((l) => l[1] === 'native.fallback')).toBe(false);
    expect(t.native.load).not.toHaveBeenCalled();
    t.output.prepare('keyboard');
    await flush();
    expect(t.native.load).toHaveBeenCalledTimes(1);
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.native.play).toHaveBeenCalledTimes(1);
  });

  it('closes the native output when the setting goes off, and hands the sounds over again when it comes back on', async () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    t.output.prepare('keyboard');
    await flush();
    t.output.release('setting-off');
    expect(t.native.release).toHaveBeenCalledTimes(1);
    expect(t.web.release).toHaveBeenCalledWith('setting-off');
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

  it('tries the native sound again after the setting is turned off and on (the switch to Web Audio lasts until then)', async () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    t.output.prepare('keyboard');
    await flush();
    t.playResults.push(() => Promise.reject(new Error('x')));
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    await flush();
    expect(t.native.release).toHaveBeenCalledTimes(1);
    t.output.release('setting-off');
    t.output.prepare('keyboard');
    await flush();
    expect(t.native.load).toHaveBeenCalledTimes(2);
    t.output.handleKeyDown(key('b'), 'medium', 'keyboard');
    expect(t.native.play).toHaveBeenCalledTimes(2);
    expect(t.logs.filter((l) => l[1] === 'native.fallback')).toHaveLength(1);
  });

  it('does not ask the native sound to close when nothing was handed over', () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    t.output.release('setting-off');
    t.output.dispose();
    expect(t.native.release).not.toHaveBeenCalled();
    expect(t.web.release).toHaveBeenCalledTimes(1);
    expect(t.web.dispose).toHaveBeenCalledTimes(1);
  });

  it('ignores a hand-over that finishes after the setting went off', async () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    t.output.prepare('keyboard');
    t.output.release('setting-off'); // 渡している途中でオフ
    await flush();
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    expect(t.native.play).not.toHaveBeenCalled();
  });

  it('closes the native output and stops when the plugin is disposed', async () => {
    const t = setup();
    t.output.bindNative?.(t.native);
    t.output.prepare('keyboard');
    await flush();
    t.output.dispose();
    expect(t.native.release).toHaveBeenCalledTimes(1);
    expect(t.web.dispose).toHaveBeenCalledTimes(1);
    t.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    t.output.prepare('keyboard');
    expect(t.native.play).not.toHaveBeenCalled();
    expect(t.web.handleKeyDown).not.toHaveBeenCalled();
  });

  it('measures the start delay and the round trip only while logging is on, and reads no clock while it is off', async () => {
    const off = setup({ perfEnabled: false });
    off.output.bindNative?.(off.native);
    off.output.prepare('keyboard');
    await flush();
    off.output.handleKeyDown(key('a'), 'medium', 'keyboard');
    await flush();
    expect(off.recorded).toEqual([]);
    expect(off.now).not.toHaveBeenCalled();

    const on = setup({ perfEnabled: true });
    on.output.bindNative?.(on.native);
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
