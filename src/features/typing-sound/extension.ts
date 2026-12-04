import { Facet, type Extension } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import type { NativeSound } from '../../plugin-api';
import type { TypingSoundOutput } from './native';
import { DEFAULT_TIMBRE, DEFAULT_VOLUME, type TypingSoundTimbre, type TypingSoundVolume } from './settings';

/** 音量の設定の値を、エディタの state に持たせる（音量の設定は別の登録で、値が変わると差し替わる）。 */
export const volumeFacet = Facet.define<TypingSoundVolume, TypingSoundVolume>({
  combine: (values) => values[values.length - 1] ?? DEFAULT_VOLUME,
});

/** 音色の設定の値を、エディタの state に持たせる（音量と同じ作り）。 */
export const timbreFacet = Facet.define<TypingSoundTimbre, TypingSoundTimbre>({
  combine: (values) => values[values.length - 1] ?? DEFAULT_TIMBRE,
});

/** タイピング音の拡張が state に入っているか。拡張が外れた（設定がオフになった）ことを、destroy で見分けるために使う。 */
const activeFacet = Facet.define<true, boolean>({ combine: (values) => values.length > 0 });

/**
 * 本文の keydown を観察して、音を鳴らす。
 * keydown は preventDefault せず、止めもしない。ほかの keydown の処理（リストの継続の Enter など、先に処理して止めるもの）に
 * 隠れないよう、CodeMirror の処理の連鎖ではなく、エディタの外枠の capture 段階で受ける（本文の中のイベントだけ数える）。
 * 拡張が入るのは、設定がオンのときだけ。入った時点で、選んでいる音色の素材の読み込みを始める。音色が変わったら、新しい音色の素材を読み込む。
 * 設定がオフになって拡張が外れたときは、本体の出力を閉じて素材を捨てる（player.release）。次にオンにしたとき、素材を渡し直す。
 * 文書を開き直したとき（state の作り直し）や、エディタを片付けるときは、拡張が state に残っているので閉じない。
 * native は、本体が貸すネイティブの音（ADR-008。ない環境では undefined。そのときは何もしない）。拡張が入るとき、素材の読み込みの前に、鳴らし手に結びつける。
 */
export function typingSoundExtension(player: TypingSoundOutput, native?: NativeSound): Extension {
  const plugin = ViewPlugin.define((view: EditorView) => {
    const onKeyDown = (event: KeyboardEvent) => {
      try {
        if (!(event.target instanceof Node) || !view.contentDOM.contains(event.target)) return;
        player.handleKeyDown(event, view.state.facet(volumeFacet), view.state.facet(timbreFacet));
      } catch {
        // 音の失敗を入力に影響させない。
      }
    };
    view.dom.addEventListener('keydown', onKeyDown, true);
    try {
      player.bindNative(native);
      player.prepare(view.state.facet(timbreFacet));
    } catch {
      // 読み込みを始められなくても、入力は妨げない。
    }
    return {
      update(update: ViewUpdate) {
        const timbre = update.state.facet(timbreFacet);
        if (timbre === update.startState.facet(timbreFacet)) return;
        try {
          player.prepare(timbre);
        } catch {
          // 読み込みを始められなくても、入力は妨げない。
        }
      },
      destroy() {
        view.dom.removeEventListener('keydown', onKeyDown, true);
        try {
          // 外れたのが、設定のオフによるものか（今の state に、この拡張がない）。
          if (!view.state.facet(activeFacet)) player.release('setting-off');
        } catch {
          // 閉じられなくても、入力は妨げない。
        }
      },
    };
  });
  return [activeFacet.of(true), plugin];
}
