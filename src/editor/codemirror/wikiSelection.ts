import { EditorSelection, StateEffect, StateField, type EditorState } from '@codemirror/state';
import { keymap, showTooltip, type EditorView, type Tooltip } from '@codemirror/view';
import { suspendReadingMargins } from '../../plugin-api';
import { wikiExcluded, wikiPattern } from '../../document/wikiLinks';

function selection(state: EditorState) {
  const { main, ranges } = state.selection;
  if (state.readOnly || ranges.length !== 1 || main.empty || main.to - main.from > 300) return null;
  const text = state.sliceDoc(main.from, main.to);
  if (!text.trim() || /[\[\]\\\r\n]/.test(text) || wikiExcluded(state, main.from) || wikiExcluded(state, main.to - 1)) return null;
  const line = state.doc.lineAt(main.from);
  if ([...line.text.matchAll(wikiPattern)].some((hit) => line.from + hit.index < main.to && line.from + hit.index + hit[0].length > main.from)) return null;
  const leading = text.length - text.trimStart().length;
  const trailing = text.length - text.trimEnd().length;
  return { from: main.from + leading, to: main.to - trailing, title: text.trim() };
}

export function linkSelectedText(view: EditorView): boolean {
  if (view.composing || view.compositionStarted) return false;
  const link = selection(view.state);
  if (!link) return false;
  view.dispatch({ changes: { from: link.from, to: link.to, insert: `[[${link.title}]]` }, selection: EditorSelection.cursor(link.from + link.title.length + 4), userEvent: 'input.wiki-link' });
  view.focus();
  return true;
}

const dismiss = StateEffect.define<void>();
function action(state: EditorState): Tooltip | null {
  const link = selection(state);
  if (!link) return null;
  return { pos: link.from, end: link.to, above: true, arrow: false, create(view) {
    const button = view.dom.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'cm-wiki-selection-button';
    button.textContent = '内部リンクにする';
    button.title = '内部リンクにする (Ctrl / ⌘ + Alt + K)';
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => linkSelectedText(view));
    return { dom: button };
  } };
}

const selectionAction = StateField.define<Tooltip | null>({
  create: action,
  update(value, transaction) {
    if (transaction.effects.some((effect) => effect.is(dismiss))) return null;
    return transaction.docChanged || !transaction.startState.selection.eq(transaction.newSelection) ? action(transaction.state) : value;
  },
  provide: (field) => showTooltip.from(field),
});

export const wikiSelection = [selectionAction, suspendReadingMargins.of((state) => state.field(selectionAction) !== null), keymap.of([
  { key: 'Mod-Alt-k', run: linkSelectedText },
  { key: 'Escape', run(view) {
    if (!view.state.field(selectionAction)) return false;
    view.dispatch({ effects: dismiss.of() });
    view.focus();
    return true;
  } },
])];
