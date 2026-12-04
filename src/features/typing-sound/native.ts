import type { NativeSound, PluginPerf } from '../../plugin-api';
import { soundKindOf, type KeyEventLike } from './keys';
import type { TypingSoundTimbre, TypingSoundVolume } from './settings';

/**
 * タイピング音の鳴らし手（ADR-008）。鳴らすのは、本体が貸すネイティブの音（HostServices.nativeSound。本体の Rust が OS の音の仕組みで
 * 鳴らす）だけ。Web Audio では鳴らさない（控えはない）。
 *
 * - 画面の側がするのは、鳴らすキーかどうかの判定（keys.ts）と、種類と音量と音色を本体へ頼むことだけ（結果は待たない）。間引き、素材の選び方、
 *   揺れ、頭の無音を飛ばす位置などの数値は、Rust だけが持つ。
 * - 素材は、音色ごとに 1 度だけ fetch して、1 度だけ本体へ渡す（prepare）。設定がオフの間は、fetch も本体への呼び出しもない。
 * - ネイティブがない環境（Web のビルド、開発用の画面、e2e で偽のネイティブを持たせないとき）では、設定がオンでも何もしない
 *   （素材も取らない）。ログに native.unavailable を 1 度だけ書く。
 * - 本体で失敗したとき（出力を開けない、音のスレッドが止まった、など）は、本体がログに書き、間をあけて、あとのキーで開き直す。
 *   こちらは切り替えも、開き直しの判断もしない。素材を渡せなかったとき（本体が読めない素材）と、鳴らす要求が失敗し続けるときだけ、
 *   始まりを 1 度ログに書く（鳴らすたびには書かない）。
 * - 設定がオフになったら、本体に出力を閉じて素材を捨てるよう頼む（release）。
 */

/** アプリのログ（ADR-007）への記録口。source は部品の id に固定済み（index.ts が ctx.log を渡す）。無効の間は何もしない。 */
export type TypingSoundLog = (level: 'info' | 'warn' | 'error', event: string, data?: Record<string, string | number | boolean | null>) => void;

/** 観測用の出来事（e2e のビルドだけが記録する。本番では受け手がない）。 */
export type TypingSoundEvent =
  | { readonly type: 'fetch'; readonly timbre: TypingSoundTimbre; readonly urls: number }
  | { readonly type: 'unavailable' };

/** 素材の取得が、HTTP の失敗の状態で終わった。ログに状態を残すため、status を持つ。 */
export class SoundHttpError extends Error {
  constructor(readonly status: number) {
    super(`素材を読めません（${status}）`);
    this.name = 'SoundHttpError';
  }
}

export async function defaultFetchBytes(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new SoundHttpError(res.status);
  return res.arrayBuffer();
}

export const errorName = (e: unknown): string => (e instanceof Error ? e.name : typeof e === 'object' && e !== null ? 'object' : typeof e);

/** 本体の呼び出しが返したエラーの種類（BridgeError.kind など。なければ null）。 */
const errorKind = (e: unknown): string | null => (typeof e === 'object' && e !== null && typeof (e as { kind?: unknown }).kind === 'string' ? (e as { kind: string }).kind : null);

/** 素材のバイト列の取り方。同じ URL は 1 度だけ取る（設定のオフとオンで取り直さない。取れなかったものは覚えない）。 */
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

/** 部品が使う鳴らし手。 */
export interface TypingSoundOutput {
  /** 本体が貸すネイティブの音を結びつける（なければ undefined）。拡張が入るとき（prepare の前）に呼ぶ。同じものを何度渡してもよい。 */
  bindNative(native: NativeSound | undefined): void;
  /** 設定がオン、または音色が変わった。その音色の素材を fetch して、本体へ渡す（出力は開かない）。渡したものは保持するので、何度呼んでもよい。 */
  prepare(timbre: TypingSoundTimbre): void;
  /** 本文の keydown。鳴らすキーなら、本体へ鳴らす要求を 1 つ出す。例外は外へ出さない（鳴らないだけ）。 */
  handleKeyDown(event: KeyEventLike, volume: TypingSoundVolume, timbre: TypingSoundTimbre): void;
  /** 設定がオフになった。本体に、出力を閉じて素材を捨てるよう頼む。次にオンになったら、素材を渡し直す。 */
  release(reason: 'setting-off'): void;
  /** 部品を外す。本体の出力も閉じ、以降は鳴らさない。 */
  dispose(): void;
}

export interface TypingSoundOutputOptions {
  /** 音色ごとの素材の URL（本体と同じオリジン）。 */
  readonly urls: Readonly<Record<TypingSoundTimbre, readonly string[]>>;
  /** 素材の取り方（省略は cacheFetchBytes()）。 */
  readonly fetchBytes?: (url: string) => Promise<ArrayBuffer>;
  readonly log?: TypingSoundLog;
  /** 性能の計測（R16。index.ts が ctx.perf を渡す）。省略、またはログが無効の間は、何も数えない。 */
  readonly perf?: PluginPerf;
  readonly observe?: (event: TypingSoundEvent) => void;
  /** 今の時刻（ミリ秒。計測用）。 */
  readonly now?: () => number;
  /** 今の UNIX 時間（ミリ秒。本体が受け取るまでの遅れの計測のため、要求に添える）。 */
  readonly epochNow?: () => number;
}

export function createTypingSoundOutput(options: TypingSoundOutputOptions): TypingSoundOutput {
  const { urls, observe } = options;
  const fetchBytes = options.fetchBytes ?? cacheFetchBytes();
  const now = options.now ?? (() => performance.now());
  const epochNow = options.epochNow ?? (() => performance.timeOrigin + performance.now());

  let native: NativeSound | undefined;
  let disposed = false;
  let unavailableLogged = false;
  /** 今の使い始めから、本体へ素材を渡し終えた音色と、渡している途中の音色。 */
  const loaded = new Set<TypingSoundTimbre>();
  const loading = new Set<TypingSoundTimbre>();
  /** 世代。オフと片付けで増やし、古い非同期の結果を捨てる。 */
  let generation = 0;
  /** この世代で、本体に素材を渡し始めたか（オフにするとき、本体に閉じるよう頼むかの判断）。 */
  let touched = false;
  /** 鳴らす要求の失敗が続いている回数（始まりと戻りだけログに書く）。 */
  let playFailures = 0;
  /** 素材を渡せなかった回数（音色ごと。続けて失敗した数。始まりと戻りだけログに書く。文書を開き直すたびの prepare で、同じ失敗を書き続けない）。 */
  const loadFailures = new Map<TypingSoundTimbre, number>();
  /** 素材の fetch を始めた音色（観測用の数え方が、キャッシュで取り直さない分まで数えないため）。失敗したら外す。 */
  const fetchStarted = new Set<TypingSoundTimbre>();

  const log: TypingSoundLog = (level, event, data) => {
    try {
      options.log?.(level, event, data);
    } catch {
      // ログは、鳴らす処理を妨げない。
    }
  };

  const emit = (event: TypingSoundEvent) => {
    try {
      observe?.(event);
    } catch {
      // 観測は、鳴らす処理を妨げない。
    }
  };

  /** 本体に、出力を閉じて素材を捨てるよう頼む（待たない。失敗は無視）。 */
  const releaseNative = (target: NativeSound): void => {
    try {
      void target.release().catch(() => {});
    } catch {
      // 頼めなくても、以降は鳴らさない。
    }
  };

  function prepareNative(target: NativeSound, timbre: TypingSoundTimbre): void {
    if (loaded.has(timbre) || loading.has(timbre)) return;
    const list = urls[timbre];
    if (!list || list.length === 0) return;
    const gen = generation;
    loading.add(timbre);
    touched = true;
    if (!fetchStarted.has(timbre)) {
      fetchStarted.add(timbre);
      emit({ type: 'fetch', timbre, urls: list.length });
    }
    void Promise.all(list.map((u) => fetchBytes(u))).then(
      (files) => {
        if (gen !== generation) return;
        return target.load(timbre, files).then(
          () => {
            if (gen !== generation) return;
            loading.delete(timbre);
            loaded.add(timbre);
            const failures = loadFailures.get(timbre) ?? 0;
            if (failures > 0) {
              loadFailures.delete(timbre);
              log('info', 'native.recovered', { what: 'load', timbre, attempts: failures + 1 });
            }
          },
          (error: unknown) => {
            // 本体が読めない素材。切り替えない。始まりを 1 度書く（続けての失敗は書かない）。次に prepare（設定がオン、音色の選択、文書を開く）が
            // 呼ばれたとき、もう一度渡す。
            if (gen !== generation) return;
            loading.delete(timbre);
            const failures = (loadFailures.get(timbre) ?? 0) + 1;
            loadFailures.set(timbre, failures);
            if (failures === 1) log('warn', 'native.load-failed', { timbre, error: errorName(error), error_kind: errorKind(error) });
          },
        );
      },
      (error: unknown) => {
        // 読めなかった。次に prepare が呼ばれたとき、もう一度試す。
        if (gen !== generation) return;
        loading.delete(timbre);
        fetchStarted.delete(timbre);
        log('warn', 'fetch.failed', { timbre, status: error instanceof SoundHttpError ? error.status : null, error: errorName(error) });
      },
    );
  }

  function prepare(timbre: TypingSoundTimbre): void {
    if (disposed) return;
    if (!native) {
      // ネイティブがない環境では、何もしない（素材も取らない）。書くのは 1 度だけ。
      if (!unavailableLogged) {
        unavailableLogged = true;
        emit({ type: 'unavailable' });
        log('info', 'native.unavailable');
      }
      return;
    }
    prepareNative(native, timbre);
  }

  function handleKeyDown(event: KeyEventLike, volume: TypingSoundVolume, timbre: TypingSoundTimbre): void {
    const target = native;
    if (disposed || !target) return;
    const entryAt = options.perf?.enabled === true ? now() : 0;
    try {
      const kind = soundKindOf(event);
      if (!kind || !loaded.has(timbre)) return;
      const perf = options.perf;
      const measuring = perf?.enabled === true;
      const startedAt = measuring ? now() : 0;
      const pending = target.play({ kind, volume, set: timbre, sentAt: epochNow() });
      // 計測（R16 と同じく、ログが有効の間だけ）: 鳴らすキーを受け取ってから、本体へ要求を出すまで（要求を出したあとに記録する）。
      if (measuring && perf) perf.record('sound.start-delay', startedAt - entryAt);
      const gen = generation;
      void pending.then(
        () => {
          if (gen !== generation) return;
          if (playFailures > 0) {
            log('info', 'native.recovered', { what: 'play', attempts: playFailures + 1 });
            playFailures = 0;
          }
          // 計測: 要求を出してから、本体が受け取って返事をするまでの往復。
          if (measuring && perf) perf.record('sound.native.roundtrip', now() - startedAt);
        },
        (error: unknown) => {
          if (gen !== generation) return;
          playFailures += 1;
          if (playFailures === 1) log('warn', 'native.play-failed', { error: errorName(error), error_kind: errorKind(error) });
        },
      );
    } catch {
      // 音が鳴らないだけにする。入力は妨げない。
    }
  }

  function release(_reason: 'setting-off'): void {
    if (disposed) return;
    const target = native;
    generation += 1;
    loaded.clear();
    loading.clear();
    playFailures = 0;
    loadFailures.clear();
    if (target && touched) releaseNative(target);
    touched = false;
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
  }

  function bindNative(next: NativeSound | undefined): void {
    if (disposed || next === native) return;
    native = next;
  }

  return { bindNative, prepare, handleKeyDown, release, dispose };
}
