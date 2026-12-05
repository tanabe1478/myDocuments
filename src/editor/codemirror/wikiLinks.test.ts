// @vitest-environment jsdom
import { CompletionContext } from '@codemirror/autocomplete';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { undo, history } from '@codemirror/commands';
import { linkSelectedText } from './wikiSelection';
import { expect, it, vi } from 'vitest';
import { wikiCompletion } from '../../plugin-api/conventions';
import { wikiLinks } from './wikiLinks';

it('offers wiki targets and opens only real wiki links, not code examples', async () => {
  const open = vi.fn();
  const doc = '[[chapter2]]\n\n`[[example]]`\n\n```md\n[[code]]\n```\n\n[[chap';
  const view = new EditorView({ doc, extensions: [markdown(), wikiLinks(async () => [{ key: 'chapter2.md', title: 'chapter2', path: '/docs/chapter2.md' }], open)] });
  try {
    const links = view.dom.querySelectorAll<HTMLElement>('[data-wiki-target]');
    expect(Array.from(links, (node) => node.dataset.wikiTarget)).toEqual(['chapter2']);
    links[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    expect(open).toHaveBeenCalledWith('chapter2');
    const result = await view.state.facet(wikiCompletion)[0]!(new CompletionContext(view.state, doc.length, false));
    expect(result?.options[0]?.apply).toBe('[[./chapter2.md]]');
  } finally { view.destroy(); }
});

it('wraps selected text from the popup, preserves surrounding spaces, and can undo', () => {
  const doc = '前 集計の不整合 後';
  const view = new EditorView({ doc, selection: { anchor: 1, head: doc.length - 1 }, extensions: [markdown(), history(), wikiLinks(async () => [], () => {})] });
  try {
    const button = view.dom.querySelector<HTMLButtonElement>('.cm-wiki-selection-button');
    expect(button?.textContent).toBe('内部リンクにする');
    button!.click();
    expect(view.state.doc.toString()).toBe('前 [[集計の不整合]] 後');
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
  } finally { view.destroy(); }
});

it('does not offer links for code, existing links, or multiline selections', () => {
  for (const doc of ['`code`', '[[note]]', 'a\nb', '```\ncode\n```']) {
    const view = new EditorView({ doc, selection: { anchor: 1, head: doc.length - (doc === 'a\nb' ? 0 : 1) }, extensions: [markdown(), wikiLinks(async () => [], () => {})] });
    try { expect(linkSelectedText(view)).toBe(false); }
    finally { view.destroy(); }
  }
});
