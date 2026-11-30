import { syntaxTree } from '@codemirror/language';
import type { Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';
import { resolveDocumentImage } from '../../document/documentImagePaths';

class Preview extends WidgetType {
  private disposed = false;
  constructor(readonly path: string, readonly alt: string, readonly load: (path: string) => Promise<string>) { super(); }
  eq(other: Preview) { return this.path === other.path && this.alt === other.alt; }
  toDOM(view: EditorView) {
    const span = document.createElement('span');
    span.className = 'cm-document-image';
    span.textContent = '画像を読み込み中…';
    const failed = () => { span.textContent = '画像を表示できません'; view.requestMeasure(); };
    void this.load(this.path).then((url) => {
      if (this.disposed) return;
      if (!/^data:image\/(png|jpeg|gif|webp|bmp|avif);base64,/.test(url)) { failed(); return; }
      const img = document.createElement('img');
      img.alt = this.alt;
      img.decoding = 'async';
      img.onload = () => { if (!this.disposed) view.requestMeasure(); };
      img.onerror = () => { if (!this.disposed) failed(); };
      img.src = url;
      span.replaceChildren(img);
    }, () => { if (!this.disposed) failed(); });
    return span;
  }
  destroy() { this.disposed = true; }
}

export function documentImagePreview(currentPath: () => string | null, load: (path: string) => Promise<string>) {
  const collect = (view: EditorView) => {
    const ranges: Range<Decoration>[] = [];
    const seen = new Set<number>();
    for (const { from, to } of view.visibleRanges) {
      syntaxTree(view.state).iterate({ from, to, enter(node) {
        if (node.name !== 'Image' || seen.has(node.from)) return;
        seen.add(node.from);
        const url = node.node.getChild('URL');
        // A backslash in a bare Windows path may stop the Markdown parser at `![alt]`.
        const suffix = url ? null : /^\(((?:[a-z]:[/\\]|\\\\)[^\r\n)]+)\)/i.exec(
          view.state.sliceDoc(node.to, view.state.doc.lineAt(node.to).to),
        );
        const raw = url ? view.state.sliceDoc(url.from, url.to) : suffix?.[1];
        if (!raw) return;
        const path = resolveDocumentImage(raw, currentPath());
        if (!path) return;
        const rawAlt = /^!\[((?:\\.|[^\]\\])*)\]/.exec(view.state.sliceDoc(node.from, node.to))?.[1] ?? '';
        const alt = rawAlt.replace(/\\([\\[\]])/g, '$1');
        ranges.push(Decoration.widget({ widget: new Preview(path, alt, load), side: 1 }).range(node.to + (suffix?.[0].length ?? 0)));
        return false;
      } });
    }
    return Decoration.set(ranges, true);
  };
  return ViewPlugin.fromClass(class {
    decorations;
    constructor(view: EditorView) { this.decorations = collect(view); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = collect(update.view);
    }
  }, { decorations: (value) => value.decorations });
}
