// @vitest-environment jsdom
import { defaultKeymap, history } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPluginRegistry, type EditorExtensionEnvironment } from '../../plugin-api';
import { planFenceEnter, planFenceExit } from './codeFence';
import { markdownPlugin } from '.';

// 構文木を読む 2 つの関数の呼び出しを数える（中身は本物）。Enter の速い見切りが、どちらも呼ばないことを確かめる。
vi.mock('@codemirror/language', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@codemirror/language')>();
  return { ...actual, ensureSyntaxTree: vi.fn(actual.ensureSyntaxTree), syntaxTree: vi.fn(actual.syntaxTree) };
});

const ensureSpy = vi.mocked(ensureSyntaxTree);
const treeSpy = vi.mocked(syntaxTree);

/** `^` の位置にカーソルを置いた state。構文解析は、Markdown の言語が最初に済ませた分だけ（ensureSyntaxTree で進めない）。 */
function stateOf(marked: string): EditorState {
  const at = marked.indexOf('^');
  return EditorState.create({
    doc: marked.replace('^', ''),
    selection: EditorSelection.cursor(at),
    extensions: [markdown({ base: markdownLanguage })],
  });
}

beforeEach(() => {
  ensureSpy.mockClear();
  treeSpy.mockClear();
});

describe('Enter: the early exit for a line without a fence mark (R21)', () => {
  const nonFenceLines: Array<[string, string]> = [
    ['a plain paragraph', 'plain text^'],
    ['the end of a paragraph that follows a closed block', '```ts\nx\n```\n\nafter^'],
    ['a bullet list item', '- item^'],
    ['a numbered list item', '1. item^'],
    ['a task list item', '- [ ] todo^'],
    ['a nested list item', '- a\n  - b^'],
    ['a table row', '| a | b |\n| - | - |\n| 1 | 2 |^'],
    ['a table header row', '| a | b |^'],
    ['a blockquote line', '> quoted^'],
    ['a nested blockquote line', '> > quoted^'],
    ['a heading', '# heading^'],
    ['a line of code inside an unclosed block', '```ts\nconst a = 1^'],
    ['a line of code inside a closed block', '```ts\nconst a = 1^\n```'],
    ['a line with only two backticks', '``^'],
    ['an inline code span', 'use `code`^'],
    ['an empty line', '^'],
  ];

  for (const [name, marked] of nonFenceLines) {
    it(`returns null without reading the syntax tree: ${name}`, () => {
      const state = stateOf(marked);
      ensureSpy.mockClear();
      treeSpy.mockClear();
      expect(planFenceEnter(state)).toBeNull();
      expect(ensureSpy).not.toHaveBeenCalled();
      expect(treeSpy).not.toHaveBeenCalled();
    });
  }

  it('still reads the tree on a fence line: opening, closing, in a quote, in a list, and ~~~', () => {
    for (const marked of ['```ts^', '~~~^', '> ```ts^', '- ```ts^', '```ts\nx\n```^\n```']) {
      const state = stateOf(marked);
      ensureSpy.mockClear();
      planFenceEnter(state);
      expect(ensureSpy, marked).toHaveBeenCalled();
    }
  });

  it('keeps the behavior on fence lines: the closing fence is added, and a duplicate is removed', () => {
    const open = stateOf('```ts^');
    const plan = planFenceEnter(open);
    expect(open.update(plan!.spec).state.doc.toString()).toBe('```ts\n\n```');
    const dup = stateOf('```ts\nx\n```^\n```');
    expect(planFenceEnter(dup)).not.toBeNull();
  });

  it('does not wait for the parser on a big document whose tree is not finished: no parse work is added by Enter in a paragraph', () => {
    // 木が最後まで済んでいない大きな文書（コードブロックが多い）。
    const block = '```ts\nconst a = 1;\n```\n\nparagraph text\n\n';
    const doc = block.repeat(60_000);
    const marked = `${doc}last paragraph^`;
    const state = stateOf(marked);
    // 作った直後の木は、文書の最後まで済んでいない（済んでいたら、この文書は小さすぎる）。
    expect(syntaxTree(state).length).toBeLessThan(state.doc.length);
    ensureSpy.mockClear();
    treeSpy.mockClear();
    const t0 = performance.now();
    expect(planFenceEnter(state)).toBeNull();
    const early = performance.now() - t0;
    expect(ensureSpy).not.toHaveBeenCalled();
    expect(treeSpy).not.toHaveBeenCalled();
    // 同じ文書の ⌘Enter は、解析を待つ（上限 25ms）。Enter の早い見切りは、その待ちを含まない。
    const t1 = performance.now();
    planFenceExit(state);
    const exit = performance.now() - t1;
    expect(ensureSpy).toHaveBeenCalled();
    expect(early).toBeLessThan(5);
    expect(exit).toBeGreaterThan(early);
  });
});

describe('Mod-Enter: the only key that waits for the parser (R21)', () => {
  it('reads the tree on any line, because it works from every line of a code block', () => {
    for (const marked of ['```ts\nfo^o\n```', 'plain^', '- item^', '> q^']) {
      const state = stateOf(marked);
      ensureSpy.mockClear();
      planFenceExit(state);
      expect(ensureSpy, marked).toHaveBeenCalled();
    }
  });
});

// 本体と同じ並び（Markdown の言語、部品、既定のキー割り当て）で、キーを押したときに構文木の解析を待つかを、view の全体で数える。
describe('in a whole editor: which keys wait for the parser (R21)', () => {
  beforeAll(() => {
    const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
    const rects = Object.assign([], { item: () => null });
    Range.prototype.getClientRects = () => rects as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => rect as DOMRect;
    Element.prototype.getClientRects = () => rects as unknown as DOMRectList;
  });

  const env: EditorExtensionEnvironment = { textKind: 'markdown', openExternalUrl: () => {}, isMacPlatform: () => false };
  let host: HTMLElement;
  let view: EditorView | null = null;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
  });
  afterEach(() => {
    view?.destroy();
    view = null;
    host.remove();
  });

  function mount(marked: string): EditorView {
    const [ext] = createPluginRegistry([markdownPlugin]).editorExtensions;
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: marked.replace('^', ''),
        selection: { anchor: marked.indexOf('^') },
        extensions: [history(), markdown({ base: markdownLanguage }), ext!.create('cursorLine', env), keymap.of(defaultKeymap)],
      }),
    });
    return view;
  }

  const press = (v: EditorView, init: KeyboardEventInit = {}) =>
    v.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true, ...init }));

  it('Enter in a paragraph, a list, a table, a quote, and code does not wait for the parser; Mod-Enter does', () => {
    for (const marked of ['plain^', '- item^', '1. item^', '| a | b |\n| - | - |\n| 1 | 2 |^', '> quote^', '```ts\nfoo^\n```']) {
      const v = mount(marked);
      ensureSpy.mockClear();
      press(v);
      expect(ensureSpy, `Enter: ${marked}`).not.toHaveBeenCalled();
      v.destroy();
      view = null;
      const w = mount(marked);
      ensureSpy.mockClear();
      press(w, { ctrlKey: true });
      expect(ensureSpy, `Mod-Enter: ${marked}`).toHaveBeenCalled();
      w.destroy();
      view = null;
    }
  });

  it('Enter on a fence line still adds the closing fence (the early exit does not take the key from it)', () => {
    const v = mount('```ts^');
    press(v);
    expect(v.state.doc.toString()).toBe('```ts\n\n```');
  });
});
