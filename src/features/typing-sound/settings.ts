/**
 * タイピング音の設定の型と既定値。設定ファイル（preferences.json）には、この文字列で保存する。
 * 鳴らし方の数値（音量の gain、音色の gain、間引き、同時の上限、揺れ、Enter の高さ、頭の無音を飛ばす位置）は、
 * ここには置かない。本体（src-tauri/src/typing_sound.rs）だけが持つ（ADR-008）。
 */

/** 音量の段階。 */
export const VOLUME_LEVELS = ['low', 'medium', 'high'] as const;
export type TypingSoundVolume = (typeof VOLUME_LEVELS)[number];
export const DEFAULT_VOLUME: TypingSoundVolume = 'medium';

/** 音色。keyboard は R9 の音（既定）、typewriter は CC0 のタイプライターの録音を柔らかく加工したもの。 */
export const TIMBRES = ['keyboard', 'typewriter'] as const;
export type TypingSoundTimbre = (typeof TIMBRES)[number];
export const DEFAULT_TIMBRE: TypingSoundTimbre = 'keyboard';

export const isVolume = (raw: unknown): raw is TypingSoundVolume => typeof raw === 'string' && (VOLUME_LEVELS as readonly string[]).includes(raw);
export const isTimbre = (raw: unknown): raw is TypingSoundTimbre => typeof raw === 'string' && (TIMBRES as readonly string[]).includes(raw);
