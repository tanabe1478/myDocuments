import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { indexArticles, searchArticles, type ArticleMatch } from '../document/articleSearch';
import type { DocumentBridge } from '../platform/DocumentBridge';

export function ArticleSearch({ root, bridge, onClose, onOpen }: { root: string; bridge: DocumentBridge; onClose(): void; onOpen(result: ArticleMatch): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const hint = useId();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [index, setIndex] = useState<Awaited<ReturnType<typeof indexArticles>>>();
  const [limit, setLimit] = useState(40);
  useLayoutEffect(() => {
    if (dialog.current?.open) return;
    dialog.current?.showModal();
    dialog.current?.querySelector('input')?.focus();
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    void indexArticles(bridge, root, abort.signal).then((data) => { if (!abort.signal.aborted) setIndex(data); }, () => {}).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [bridge, root]);
  useEffect(() => { const id = window.setTimeout(() => { setFilter(query); setLimit(40); }, 100); return () => window.clearTimeout(id); }, [query]);
  const results = useMemo(() => searchArticles(index?.articles ?? [], filter), [index, filter]);
  const open = (result: ArticleMatch) => { dialog.current?.close(); onOpen(result); };

  return <dialog ref={dialog} className="article-search-dialog" aria-labelledby={title} onClose={onClose}>
    <header><h1 id={title}>記事を検索</h1><button type="button" className="chrome-button" onClick={() => dialog.current?.close()}>閉じる</button></header>
    <input autoFocus type="text" role="searchbox" enterKeyHint="search" aria-label="記事を検索" aria-describedby={hint} placeholder="文書名、本文、内部リンク" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229 || filter !== query) return;
      if (event.key === 'Enter' && results[0]) { event.preventDefault(); open(results[0]); }
      if (event.key === 'ArrowDown' && results.length) { event.preventDefault(); dialog.current?.querySelector<HTMLButtonElement>('.article-search-result')?.focus(); }
    }} />
    <p id={hint}>フォルダをまたいで検索します。語を空白で区切るとすべてを含む記事、<code>[[名前]]</code> で同じ内部リンクを含む記事を探せます。</p>
    <p role="status">{loading ? '記事を読み込み中…' : !index ? '記事を読み込めませんでした。' : filter.trim() ? `${results.length}件${results.length > limit ? `（先頭${limit}件を表示）` : ''}` : 'キーワードを入力してください。'}{index?.partial ? ' 一部の記事は検索対象に含まれていません。' : ''}</p>
    {results.length > 0 && <ul>{results.slice(0, limit).map((result) => <li key={result.path}>
      <button type="button" className="article-search-result" title={result.key} onClick={() => open(result)} onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const row = event.currentTarget.parentElement;
        const next = event.key === 'ArrowDown' ? row?.nextElementSibling : row?.previousElementSibling;
        if (next) next.querySelector('button')?.focus();
        else if (event.key === 'ArrowUp') dialog.current?.querySelector('input')?.focus();
      }}><strong>{result.heading}</strong> <small>{result.kind}{results.some((other) => other.path !== result.path && other.heading === result.heading) ? ` · ${result.key}` : ''}</small>
        {result.snippet && <span>{result.snippet}</span>}
      </button>
    </li>)}</ul>}
    {results.length > limit && <button type="button" className="chrome-button" onClick={() => setLimit((n) => n + 40)}>さらに表示</button>}
  </dialog>;
}
