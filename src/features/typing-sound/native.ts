import type { NativeSound, PluginPerf } from '../../plugin-api';
import { SoundHttpError, defaultFetchBytes, errorName, type TypingSoundLog, type TypingSoundPlayer, type TypingSoundTimbre, type TypingSoundVolume } from './player';
import { soundKindOf, type KeyEventLike } from './keys';

/**
 * 鳴らし方の選び方（ADR-008）。タイピング音は、本体が貸すネイティブの音（HostServices.nativeSound。本体の Rust が OS の音の仕組みで鳴らす）が
 * あれば、それで鳴らす。WebKit の Web Audio を通さないので、WebKit の出力の遅れを受けない。ない環境（Web のビルド、e2e）と、
 * ネイティブが失敗したときは、今までの Web Audio の鳴らし方（player.ts。控え）で鳴らす。
 *
 * - ネイティブのとき、決めるのは Rust 側（間引き、素材の選び方、高さと大きさの揺れ、頭の無音を飛ばす位置）。こちらは、鳴らすキーかどうかだけを見て、
 *   種類と音量と音色を頼む（結果は待たない）。数値が控えと食い違わないことは、nativeParity.test.ts が見る。
 * - 素材は、音色ごとに 1 度だけ fetch して、1 度だけ本体へ渡す（prepare）。設定がオフの間は、fetch も本体への呼び出しもない。
 * - 失敗（素材を渡せない、鳴らす要求が失敗した＝出力を開けない、など）では、Web Audio に切り替えて、ログに書く。切り替えは 1 回だけで、
 *   設定をオフにするまで戻らない（オフにして、またオンにすると、ネイティブをもう一度試す）。
 * - 設定がオフになったら、本体に出力を閉じて素材を捨てるよう頼む（release）。
 */

/** 素材のバイト列の取り方。同じ URL は 1 度だけ取って、ネイティブと控えで共有する（取れなかったものは覚えない）。 */
export function cacheFetchBytes(fetchBytes: (url: string) => Promise<ArrayBuffer> = defaultFetchBytes): (url: string) => Promise<ArrayBuffer> {
  const cache = new Map<string, Promise<ArrayBuffer>>();
  return (url) => {
    let hit = cache.get(url);
    if (!hit) {
      hit = fetchBytes(url);
      cache.set(url, hit);
      hit.catch(() => cache.delete(url));
    }
    return hit;
  };
}

/** 部品が使う鳴らし手。控えの player と同じ口に、ネイティブを結びつける口がある。 */
export interface TypingSoundOutput extends TypingSoundPlayer {
  /** 本体が貸すネイティブの音を結びつける（なければ undefined）。拡張が入るとき（prepare の前）に呼ぶ。同じものを何度渡してもよい。 */
  bindNative?(native: NativeSound | undefined): void;
}

export interface TypingSoundOutputOptions {
  /** 控え（Web Audio）。 */
  readonly web: TypingSoundPlayer;
  readonly urls: Readonly<Record<TypingSoundTimbre, readonly string[]>>;
  /** 素材の取り方（cacheFetchBytes で包んだもの。控えにも同じものを渡す）。 */
  readonly fetchBytes: (url: string) => Promise<ArrayBuffer>;
  readonly log?: TypingSoundLog;
  readonly perf?: PluginPerf;
  /** 今の時刻（ミリ秒。計測用）。 */
  readonly now?: () => number;
  /** 今の UNIX 時間（ミリ秒。本体が受け取るまでの遅れの計測のため、要求に添える）。 */
  readonly epochNow?: () => number;
}

/** 本体の呼び出しが返したエラーの種類（BridgeError.kind など。なければ null）。 */
const errorKind = (e: unknown): string | null => (typeof e === 'object' && e !== null && typeof (e as { kind?: unknown }).kind === 'string' ? (e as { kind: string }).kind : null);

export type NativeFallbackReason = 'load-failed' | 'play-failed';

export function createTypingSoundOutput(options: TypingSoundOutputOptions): TypingSoundOutput {
  const { web, urls, fetchBytes } = options;
  const now = options.now ?? (() => performance.now());
  const epochNow = options.epochNow ?? (() => performance.timeOrigin + performance.now());

  let native: NativeSound | undefined;
  let disposed = false;
  /** ネイティブから Web Audio に切り替えた（オフにするまで、戻らない）。 */
  let fellBack = false;
  /** 今のネイティブの使い始めから、本体へ素材を渡し終えた音色と、渡している途中の音色。 */
  const loaded = new Set<TypingSoundTimbre>();
  const loading = new Set<TypingSoundTimbre>();
  /** prepare で求められた音色（切り替えたとき、控えに用意させる）。 */
  const wanted = new Set<TypingSoundTimbre>();
  /** 世代。オフ、切り替え、片付けで増やし、古い非同期の結果を捨てる。 */
  let generation = 0;
  /** この世代で、本体に素材を渡し始めたか（オフにするとき、本体に閉じるよう頼むかの判断）。 */
  let touched = false;

  const log: TypingSoundLog = (level, event, data) => {
    try {
      options.log?.(level, event, data);
    } catch {
      // ログは、鳴らす処理を妨げない。
    }
  };

  const usingNative = (): boolean => native !== undefined && !fellBack && !disposed;

  /** 本体に、出力を閉じて素材を捨てるよう頼む（待たない。失敗は無視）。 */
  const releaseNative = (target: NativeSound): void => {
    try {
      void target.release().catch(() => {});
    } catch {
      // 頼めなくても、以降は鳴らさない。
    }
  };

  function fallBack(reason: NativeFallbackReason, error: unknown, timbre?: TypingSoundTimbre): void {
    const target = native;
    if (fellBack || !target) return;
    fellBack = true;
    generation += 1;
    loaded.clear();
    loading.clear();
    log('warn', 'native.fallback', { reason, error: errorName(error), error_kind: errorKind(error), ...(timbre ? { timbre } : {}) });
    releaseNative(target);
    // 控えで、求められていた音色の素材を用意する（バイト列は共有しているので、取り直さない）。
    for (const t of wanted) {
      try {
        web.prepare(t);
      } catch {
        // 用意できなくても、入力は妨げない。
      }
    }
  }

  function prepareNative(target: NativeSound, timbre: TypingSoundTimbre): void {
    if (loaded.has(timbre) || loading.has(timbre)) return;
    const list = urls[timbre];
    if (!list || list.length === 0) return;
    const gen = generation;
    loading.add(timbre);
    touched = true;
    void Promise.all(list.map((u) => fetchBytes(u))).then(
      (files) => {
        if (gen !== generation) return;
        return target.load(timbre, files).then(
          () => {
            if (gen !== generation) return;
            loading.delete(timbre);
            loaded.add(timbre);
          },
          (error: unknown) => {
            if (gen !== generation) return;
            loading.delete(timbre);
            fallBack('load-failed', error, timbre);
          },
        );
      },
      (error: unknown) => {
        // 読めなかった。次に設定がオンになったとき、または音色が選ばれたとき、もう一度試す（控えと同じ）。
        if (gen !== generation) return;
        loading.delete(timbre);
        log('warn', 'fetch.failed', { timbre, status: error instanceof SoundHttpError ? error.status : null, error: errorName(error) });
      },
    );
  }

  function prepare(timbre: TypingSoundTimbre): void {
    if (disposed) return;
    wanted.add(timbre);
    if (!usingNative()) {
      web.prepare(timbre);
      return;
    }
    prepareNative(native as NativeSound, timbre);
  }

  function handleKeyDown(event: KeyEventLike, volume: TypingSoundVolume, timbre: TypingSoundTimbre): void {
    if (disposed) return;
    if (!usingNative()) {
      web.handleKeyDown(event, volume, timbre);
      return;
    }
    const target = native as NativeSound;
    const entryAt = options.perf?.enabled === true ? now() : 0;
    try {
      const kind = soundKindOf(event);
      if (!kind || !loaded.has(timbre)) return;
      const perf = options.perf;
      const measuring = perf?.enabled === true;
      const startedAt = measuring ? now() : 0;
      const pending = target.play({ kind, volume, set: timbre, sentAt: epochNow() });
      // 計測（R16 と同じく、ログが有効の間だけ）: 鳴らすキーを受け取ってから、本体へ要求を出すまで（sound.start-delay と同じ起点。要求を出したあとに記録する）。
      if (measuring && perf) perf.record('sound.start-delay', startedAt - entryAt);
      const gen = generation;
      void pending.then(
        () => {
          // 計測: 要求を出してから、本体が受け取って返事をするまでの往復。
          if (measuring && perf) perf.record('sound.native.roundtrip', now() - startedAt);
        },
        (error: unknown) => {
          if (gen === generation) fallBack('play-failed', error, timbre);
        },
      );
    } catch (error) {
      fallBack('play-failed', error, timbre);
    }
  }

  function release(reason: 'setting-off'): void {
    if (disposed) return;
    const target = native;
    generation += 1;
    loaded.clear();
    loading.clear();
    wanted.clear();
    fellBack = false;
    if (target && touched) releaseNative(target);
    touched = false;
    web.release(reason);
  }

  function dispose(): void {
    if (disposed) return;
    const target = native;
    generation += 1;
    loaded.clear();
    loading.clear();
    if (target && touched) releaseNative(target);
    touched = false;
    disposed = true;
    web.dispose();
  }

  function bindNative(next: NativeSound | undefined): void {
    if (disposed || next === native) return;
    native = next;
  }

  return { prepare, handleKeyDown, release, dispose, bindNative };
}
