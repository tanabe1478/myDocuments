// @vitest-environment jsdom
import { CompletionContext } from '@codemirror/autocomplete';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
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
