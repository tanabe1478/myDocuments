import { autocompletion, type CompletionSource } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { resolveWikiLink, wikiExcluded, wikiKey, wikiPattern } from '../../document/wikiLinks';
import { wikiCompletion } from '../../plugin-api/conventions';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import type { WikiDocument } from '../../document/wikiLinks';
import { wikiSelection } from './wikiSelection';

// Markdown shares its completion UI with code fences; plain text has no language plugin.
export const plainWikiCompletion = autocompletion({ override: [(ctx) => ctx.state.facet(wikiCompletion)[0]?.(ctx) ?? null], icons: false });

const refresh = StateEffect.define<void>();
export function wikiLinks(list: () => Promise<readonly WikiDocument[]>, open: (target: string) => void,
  emptyNames: () => Promise<readonly string[]> = async () => [], currentPath: () => string | null = () => null) {
  const complete: CompletionSource = async (ctx) => {
    const match = ctx.matchBefore(/\[\[[^\[\]\r\n]*$/);
    if (!match || wikiExcluded(ctx.state, match.from)) return null;
    const query = match.text.slice(2).trim().toLowerCase();
    const [files, names] = await Promise.all([list(), emptyNames()]);
    if (ctx.aborted) return null;
    const matches = (value: string) => {
      const key = wikiKey(value);
      let index = 0;
      for (const char of key) if (char === query[index]) index++;
      return index === query.length;
    };
    return { from: match.from, to: ctx.state.sliceDoc(ctx.pos, ctx.pos + 2) === ']]' ? ctx.pos + 2 : ctx.pos, filter: false,
      options: [...files.filter(({ key }) => matches(key))
        .map(({ title, key }) => ({ label: title, detail: key, apply: `[[${key.includes('/') ? key : `./${key}`}]]`, type: 'text' })),
        ...names.filter(matches).map((name) => ({ label: name, detail: '未作成', apply: `[[${name}]]`, type: 'text' }))].slice(0, 100) };
  };
  const collect = (view: EditorView, files?: readonly WikiDocument[]) => {
    const ranges = [];
    for (const { from, to } of view.visibleRanges) {
      for (const match of view.state.sliceDoc(from, to).matchAll(wikiPattern)) {
        const start = from + match.index;
        const missing = files && resolveWikiLink(match[1]!, currentPath(), files).length === 0;
        if (!wikiExcluded(view.state, start)) ranges.push(Decoration.mark({ class: missing ? 'cm-wiki-link cm-wiki-missing' : 'cm-wiki-link', attributes: { 'data-wiki-target': match[1]!.trim(), title: 'Ctrl / ⌘ + クリックでリンク先とこのリンクを含む文書を表示' } }).range(start, start + match[0].length));
      }
    }
    return Decoration.set(ranges, true);
  };
  return [wikiSelection, wikiCompletion.of(complete), ViewPlugin.fromClass(class {
    decorations;
    files?: readonly WikiDocument[];
    timer?: ReturnType<typeof setTimeout>;
    alive = true;
    constructor(view: EditorView) { this.decorations = collect(view); this.load(view); }
    load(view: EditorView) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        if (!view.dom.querySelector('[data-wiki-target]')) return;
        void list().then((files) => { if (this.alive) { this.files = files; view.dispatch({ effects: refresh.of() }); } }, () => {});
      }, 200);
    }
    update({ view, docChanged, viewportChanged, startState, state, transactions }: import('@codemirror/view').ViewUpdate) {
      if (docChanged || viewportChanged) this.load(view);
      if (docChanged || viewportChanged || syntaxTree(startState) !== syntaxTree(state) || transactions.some((tr) => tr.effects.some((effect) => effect.is(refresh)))) this.decorations = collect(view, this.files);
    }
    destroy() { this.alive = false; clearTimeout(this.timer); }
  }, { decorations: (plugin) => plugin.decorations }), EditorView.domEventHandlers({
    click(event) {
      if (event.button !== 0 || (!event.ctrlKey && !event.metaKey)) return false;
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-wiki-target]')?.dataset.wikiTarget : undefined;
      if (!target) return false;
      event.preventDefault();
      open(target);
      return true;
    },
  }), EditorView.theme({ '.cm-wiki-link': { color: 'var(--md-color-link)', textDecoration: 'underline', cursor: 'pointer' }, '.cm-wiki-missing': { textDecorationStyle: 'dashed', color: '#be5a16' } })];
}
