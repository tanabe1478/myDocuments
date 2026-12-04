import type { TypingSoundEvent } from './native';

/**
 * e2e のビルド（VITE_E2E=1）だけが使う、画面の側の動きの数え方（観測用）。呼び出しは index.ts の __E2E__ の中にあり、
 * 本番の dist には入らない（印の文字列 __mdeE2ETypingSound が dist に出ないことを、check-probe-absent.mjs と architecture のテストが見る）。
 * 鳴らす要求の中身（種類、音量、音色）と、本体へ渡した素材は、メモリ bridge の nativeSound（window.__mdeE2E.nativeSound）が記録する。
 * ここが数えるのは、素材の fetch と、ネイティブがなくて何もしなかったことだけ。実際の音は鳴らさない（鳴らす経路は本体の Rust だけ）。
 */
export interface TypingSoundE2EProbe {
  /** 素材の fetch を始めた回数（設定がオフの間は 0。ネイティブがないときも 0。音色ごとに 1 回）。 */
  fetches: number;
  /** fetch を始めた音色（順）。 */
  fetchedTimbres: string[];
  /** ネイティブがなくて、設定がオンでも何もしなかった回数（音色の選び直しで増えない。1 を超えない）。 */
  unavailable: number;
}

declare global {
  interface Window {
    __mdeE2ETypingSound?: TypingSoundE2EProbe;
  }
}

export function createTypingSoundE2EProbe(): (event: TypingSoundEvent) => void {
  const probe: TypingSoundE2EProbe = { fetches: 0, fetchedTimbres: [], unavailable: 0 };
  window.__mdeE2ETypingSound = probe;
  return (event) => {
    if (event.type === 'fetch') {
      probe.fetches += 1;
      probe.fetchedTimbres.push(event.timbre);
    } else {
      probe.unavailable += 1;
    }
  };
}
