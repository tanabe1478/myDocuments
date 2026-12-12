import type { DocumentBridge } from '../platform/DocumentBridge';
import { textKindOf } from './fileKinds';
import { listWikiDocuments, wikiMentions, type WikiDocument } from './wikiLinks';

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
interface Article extends WikiDocument { heading: string; body: string; searchable: string; links: string[] }
export interface ArticleMatch extends WikiDocument { heading: string; snippet: string; line: number | null; kind: 'タイトル' | '内部リンク' | '本文' }

export async function indexArticles(bridge: Pick<DocumentBridge, 'listFolder' | 'readWikiDocument'>, root: string, signal?: AbortSignal) {
  const { files, complete } = await listWikiDocuments(bridge, root);
  let partial = !complete || files.length > 256;
  const queue = files.slice(0, 256).entries();
  const articles: Article[] = [];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (const [index, file] of queue) {
      if (signal?.aborted) return;
      let body = '';
      try { body = (await bridge.readWikiDocument!(root, file.path)).replace(/\r\n/g, '\n').replace(/^\uFEFF/, ''); }
      catch { partial = true; }
      const heading = textKindOf(file.path) === 'markdown' ? /^# +(.+?)\s*$/m.exec(body)?.[1] : undefined;
      articles[index] = { ...file, heading: heading || file.title, body, searchable: normalize(body), links: wikiMentions(body, file.path).map(normalize) };
    }
  }));
  return { articles: articles.filter(Boolean), partial };
}

export function searchArticles(articles: readonly Article[], query: string): ArticleMatch[] {
  const explicit = [...query.matchAll(/\[\[([^\[\]]+)\]\]/g)].map((part) => normalize(part[1]!)).filter(Boolean);
  const plain = normalize(query.replace(/\[\[([^\[\]]+)\]\]/g, ' '));
  const terms = plain.split(' ').filter(Boolean);
  if (!terms.length && !explicit.length) return [];
  const matches: { rank: number; result: ArticleMatch }[] = [];
  for (const item of articles) {
    const heading = normalize(item.heading);
    const title = normalize(item.title);
    if (!terms.every((term) => heading.includes(term) || title.includes(term) || item.searchable.includes(term))) continue;
    if (!explicit.every((name) => item.links.includes(name))) continue;
    const titleMatch = terms.length > 0 && terms.every((term) => heading.includes(term) || title.includes(term));
    const needle = explicit[0] ?? terms.find((term) => item.links.some((link) => link.includes(term)));
    const fromLink = needle !== undefined;
    const lines = item.body.split('\n');
    let line = needle === undefined ? -1 : lines.findIndex((text) => [...text.matchAll(/\[\[([^\[\]]+)\]\]/g)].some((m) => normalize(m[1]!).includes(needle)));
    if (line === -1 && !titleMatch) {
      const bodyTerms = terms.filter((term) => !title.includes(term) && !heading.includes(term));
      line = lines.findIndex((text) => {
        const normalized = normalize(text);
        return bodyTerms.some((term) => normalized.includes(term));
      });
    }
    const excerpt = line >= 0 ? lines[line]!.trim().replace(/\[\[([^\[\]]+)\]\]/g, '$1') : '';
    const snippet = excerpt ? `${excerpt.slice(0, 160)}${excerpt.length > 160 ? '…' : ''}` : '';
    const rank = plain && (title === plain || heading === plain) ? 0 : titleMatch ? 1 : fromLink ? 2 : 3;
    matches.push({ rank, result: { path: item.path, key: item.key, title: item.title, heading: item.heading, kind: rank < 2 ? 'タイトル' : fromLink ? '内部リンク' : '本文', snippet, line: line < 0 ? null : line + 1 } });
  }
  return matches.sort((a, b) => a.rank - b.rank || a.result.heading.localeCompare(b.result.heading, 'ja') || a.result.key.localeCompare(b.result.key)).map(({ result }) => result);
}
