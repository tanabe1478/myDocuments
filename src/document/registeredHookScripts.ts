import type { ImageDropPlan } from './imageDropHooks';

export const HOOK_EVENTS = ['beforeImageDrop', 'onDidImportImages'] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
export type HookScript = Readonly<{ filename: string; source: string }>;
export type HookScripts = Partial<Record<HookEvent, HookScript>>;
export const MAX_HOOK_SCRIPT_BYTES = 32 * 1024;
export const HOOK_STORAGE_KEY = 'mydocuments.hookScripts.v1';

export function parseHookScripts(raw: string | null): HookScripts {
  try {
    const parsed = JSON.parse(raw ?? '{}');
    const result: HookScripts = {};
    for (const event of HOOK_EVENTS) {
      const script = parsed?.[event];
      if (typeof script?.filename === 'string' && script.filename.length <= 255 && /\.js$/i.test(script.filename)
        && typeof script.source === 'string' && new TextEncoder().encode(script.source).length <= MAX_HOOK_SCRIPT_BYTES) {
        result[event] = { filename: script.filename, source: script.source };
      }
    }
    return result;
  } catch { return {}; }
}

export function readImageDropPlan(value: unknown): ImageDropPlan | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !['subfolder', 'stem', 'numbering', 'insert'].includes(key))) throw new Error('Invalid hook plan');
  const { subfolder, stem, numbering, insert } = value as Record<string, unknown>;
  const name = (candidate: unknown) => {
    if (candidate === undefined) return undefined;
    if (typeof candidate !== 'string' || !candidate || new TextEncoder().encode(candidate).length > 192 || /^[. ]|[. ]$|[<>:"/\\|?*\x00-\x1f\x7f]/.test(candidate)) throw new Error('Invalid hook name');
    return candidate;
  };
  if (insert !== undefined && typeof insert !== 'boolean') throw new Error('Invalid insert flag');
  if (numbering !== undefined && ((numbering !== 'dash' && numbering !== 'dash2') || stem === undefined)) throw new Error('Invalid numbering');
  return { subfolder: name(subfolder), stem: name(stem), numbering, insert: insert === true };
}
