import { isOpenableFile, textKindOf } from './fileKinds';
import { basename } from './state';
import type { DocumentBridge } from '../platform/DocumentBridge';
import { parentOf } from '../explorer/names';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';

export const wikiPattern = /(?<![\\!])\[\[([^\[\]\r\n]+)\]\](?!\()/g;
export const wikiKey = (value: string) => value.trim().normalize('NFC').toLowerCase();
export function wikiExcluded(state: EditorState, pos: number) {
  for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent!) {
    if (['FencedCode', 'CodeBlock', 'InlineCode', 'Link', 'Image', 'HTMLBlock', 'Comment'].includes(n.name)) return true;
  }
  return false;
}

export function wikiMentions(text: string, path: string | null = null): string[] {
  if (!text.includes('[[')) return [];
  const state = textKindOf(path) === 'markdown' ? EditorState.create({ doc: text, extensions: [markdown()] }) : null;
  if (state && !ensureSyntaxTree(state, state.doc.length, 100)) return [];
  return [...(state?.doc.toString() ?? text).matchAll(wikiPattern)]
    .filter((hit) => !state || !wikiExcluded(state, hit.index))
    .map((hit) => hit[1]!.trim()).filter(Boolean);
}

/** A topic is a link, not a second tag namespace. Include the origin, but not unrelated two-hop neighbors. */
export function documentsWithLink(files: readonly WikiDocument[], mentions: ReadonlyMap<string, readonly string[]>, origin: string | null, target: string) {
  const destinations = resolveWikiLink(target, origin, files);
  const linked = files.filter((file) => mentions.get(file.path)?.some((name) => {
    const resolved = resolveWikiLink(name, file.path, files);
    if (destinations.length === 1) return resolved.length === 1 && resolved[0]!.path === destinations[0]!.path;
    return wikiKey(name) === wikiKey(target) && resolved.length === destinations.length;
  }));
  return { destinations, linked };
}

export async function indexWikiMentions(bridge: Pick<DocumentBridge, 'readWikiDocument'>, root: string, files: readonly WikiDocument[]) {
  const result = new Map<string, string[]>();
  const queue = files.slice(0, 256);
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      try { result.set(file.path, wikiMentions(await bridge.readWikiDocument!(root, file.path), file.path)); } catch { /* unreadable documents aren't indexed */ }
    }
  }));
  return result;
}

export function relatedWikiDocuments(files: readonly WikiDocument[], mentions: ReadonlyMap<string, readonly string[]>, current: string | null, names: readonly string[]) {
  const identities = (source: string | null, links: readonly string[]) => new Set(links.flatMap((name) => {
    const resolved = resolveWikiLink(name, source, files);
    return resolved.length === 1 ? [`file:${resolved[0]!.path}`] : resolved.length ? [] : [`empty:${wikiKey(name)}`];
  }));
  const outgoing = identities(current, names);
  const through = new Set<string>();
  for (const file of files) {
    if (!outgoing.has(`file:${file.path}`)) continue;
    for (const identity of identities(file.path, mentions.get(file.path) ?? [])) through.add(identity);
  }
  return files.filter((file) => {
    if (file.path === current) return false;
    const referenced = identities(file.path, mentions.get(file.path) ?? []);
    return outgoing.has(`file:${file.path}`) || through.has(`file:${file.path}`) || (current !== null && referenced.has(`file:${current}`)) || [...outgoing].some((key) => referenced.has(key));
  });
}

export interface WikiDocument { path: string; key: string; title: string }
const withoutExtension = (name: string) => name.replace(/\.[^.]+$/, '');

export async function listWikiDocuments(bridge: Pick<DocumentBridge, 'listFolder'>, root: string): Promise<{ files: WikiDocument[]; complete: boolean }> {
  const dirs = [{ path: root, prefix: '' }];
  const files: WikiDocument[] = [];
  let complete = true;
  for (let i = 0; i < dirs.length && i < 128; i++) {
    const { path, prefix } = dirs[i]!;
    try {
      const listing = await bridge.listFolder(path);
      if (listing.entries.length < listing.total) complete = false;
      for (const entry of listing.entries) {
        if (entry.kind === 'dir' && dirs.length < 129) dirs.push({ path: entry.path, prefix: `${prefix}${entry.name}/` });
        else if (entry.kind === 'dir') complete = false;
        else if (entry.kind === 'file' && isOpenableFile(entry.name) && !/[\[\]\\\r\n]/.test(prefix + entry.name)) {
          files.push({ path: entry.path, key: prefix + entry.name, title: withoutExtension(entry.name) });
        }
      }
    } catch { complete = false; }
  }
  return { files, complete: complete && dirs.length <= 128 };
}

export function resolveWikiLink(name: string, currentPath: string | null, files: readonly WikiDocument[]) {
  const original = name.trim().normalize('NFC').toLowerCase();
  const qualified = original.includes('/');
  const key = original.replace(/^\.\//, '');
  const matches = files.filter((file) => (qualified ? [file.key, withoutExtension(file.key)] : [file.title, basename(file.path)])
    .some((candidate) => candidate.normalize('NFC').toLowerCase() === key));
  const nearby = currentPath && !qualified ? matches.filter((file) => parentOf(file.path) === parentOf(currentPath)) : [];
  return nearby.length ? nearby : matches;
}
