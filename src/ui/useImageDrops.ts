import { useEffect, useRef, type RefObject } from 'react';
import type { Notice } from '../document/controller';
import type { DocumentState } from '../document/state';
import { imageMarkdown } from '../document/documentImagePaths';
import { extensionOf, MARKDOWN_EXTENSIONS } from '../document/fileKinds';
import type { createImageDropHooks, ImageDropContext } from '../document/imageDropHooks';
import { basename } from '../document/state';
import type { EditorAdapter } from '../editor/EditorAdapter';
import type { ExplorerController } from '../explorer/controller';
import { isSameOrInside, parentOf } from '../explorer/names';
import type { DocumentBridge } from '../platform/DocumentBridge';

interface ImageDropDocumentController {
  getState(): DocumentState;
  openPath(path: string): Promise<boolean>;
}

interface Inputs {
  images: DocumentBridge['documentImages'];
  editorHost: RefObject<HTMLDivElement | null>;
  adapter: RefObject<EditorAdapter | null>;
  controller: ImageDropDocumentController;
  explorer: ExplorerController;
  hooks: ReturnType<typeof createImageDropHooks>;
  notify(notice: Notice): void;
}

const markdown = (path: string | null): path is string => path !== null && MARKDOWN_EXTENSIONS.includes(extensionOf(path));
const documentDirectory = (path: string): string | null => {
  const parent = parentOf(path);
  if (parent && /^[A-Za-z]:$/.test(parent)) return path.slice(0, 3);
  return parent ?? (path.startsWith('/') ? '/' : null);
};

export function useImageDrops({ images, editorHost, adapter, controller, explorer, hooks, notify }: Inputs) {
  const busy = useRef(false);
  useEffect(() => {
    if (!images) return;
    let disposed = false;
    const off = images.onDrop(([id, x, y]) => {
      if (!disposed) void process({ id, x: x / window.devicePixelRatio, y: y / window.devicePixelRatio });
    });
    const host = editorHost.current;
    function paste(event: ClipboardEvent) {
      if (event.defaultPrevented || !(event.target instanceof Element) || !event.target.closest('.cm-content')) return;
      const file = Array.from(event.clipboardData?.files ?? []).find((entry) => entry.type === 'image/png');
      if (!file) return;
      event.preventDefault();
      event.stopPropagation();
      if (file.size > 12 * 1024 * 1024 || busy.current) {
        notify({ kind: 'error', message: busy.current ? '画像の取り込み中です。少し待って貼り付けてください。' : '貼り付けられる画像は12 MiBまでです。' });
        return;
      }
      void process({ file });
    }
    host?.addEventListener('paste', paste, true);
    async function process(source: { id: number; x: number; y: number } | { file: File }) {
      if (!images || busy.current) return;
      const root = explorer.getState().root;
      const initial = controller.getState();
      const active = markdown(initial.path) ? initial.path : null;
      if ('file' in source && (!root || !active || !isSameOrInside(active, root))) {
        notify({ kind: 'error', message: '画像を貼り付けるには、開いているフォルダ内にMarkdown文書を保存してください。' });
        return;
      }
      if (!root) return;
      const hit = 'file' in source ? host : document.elementFromPoint(source.x, source.y);
      if (!hit) return;
      let target: ImageDropContext['target'];
      let documentPath = active;
      let destination: string | null;
      let position: number | null = null;
      if (hit.closest('[data-image-drop-area]')) {
        const row = hit.closest<HTMLElement>('[data-row-id]');
        if (!row || row.dataset.kind === 'dir') {
          target = 'folder';
          destination = row?.dataset.rowId ?? root;
          position = adapter.current?.getSelection().head ?? null;
        } else if (row.dataset.kind === 'file' && markdown(row.dataset.rowId ?? null)) {
          target = 'file';
          documentPath = row.dataset.rowId!;
          destination = documentDirectory(documentPath);
        } else return;
      } else if (active && editorHost.current?.contains(hit)) {
        target = 'editor';
        destination = documentDirectory(active);
        position = 'file' in source ? adapter.current?.getSelection().head ?? null
          : adapter.current?.positionAtPoint?.(source.x, source.y) ?? null;
      } else return;
      if (!destination || !isSameOrInside(destination, root)) return;
      // Don't enable automatic events from arbitrary workspace files; the host selects the active policy.
      busy.current = true;
      try {
        const documentParent = documentPath ? documentDirectory(documentPath) : null;
        const plan = await hooks.beforeImageDrop({
          target, documentName: documentPath ? basename(documentPath) : null,
          documentFolder: documentParent ? basename(documentParent) : undefined,
          destinationName: basename(destination),
          destinationInDocumentFolder: documentParent !== null && (destination === documentParent || parentOf(destination) === documentParent),
        }, 'file' in source ? { subfolder: 'images', stem: 'screenshot', insert: true } : undefined);
        if (disposed || explorer.getState().root !== root || (!plan && target !== 'folder')) return;
        const options = plan && { subfolder: plan.subfolder, stem: plan.stem, numbering: plan.numbering };
        const { files, failed } = 'file' in source
          ? await images.savePng(source.file, destination, options ?? {})
          : await images.move(source.id, destination, options);
        hooks.didImportImages({ target, filenames: files.map(basename), failed });
        if (disposed) return;
        if (explorer.getState().root === root && files.length) {
          if (destination !== root) explorer.expand(destination);
          void explorer.refresh();
        }
        let inserted = false;
        if (files.length && plan?.insert && documentPath && explorer.getState().root === root) {
          // Never insert into an unrelated document, or at a stale offset after edits during import.
          const current = controller.getState();
          if (current.path === initial.path && current.text === initial.text) {
            if (target === 'file' && current.path !== documentPath && await controller.openPath(documentPath)) position = controller.getState().text.length;
            else if (target === 'file' && current.path === documentPath) position = current.text.length;
            if (!disposed && position !== null && controller.getState().path === documentPath) {
              const links = files.map((path) => imageMarkdown(path, documentPath)).filter((value) => value !== null);
              const text = controller.getState().text;
              if (links.length) inserted = adapter.current?.insertAt?.(position,
                (position > 0 ? '\n\n' : '') + links.join('\n\n') + (position < text.length ? '\n\n' : '')) ?? false;
            }
          }
        }
        notify({ kind: failed ? 'error' : 'info', message: `画像を ${files.length} 件${'file' in source ? '保存' : '移動'}しました。${failed ? `${failed} 件は移動できませんでした。` : ''}${inserted ? '本文に画像リンクを挿入しました。' : files.length ? '画像リンクは右クリックからコピーできます。' : ''}` });
      } catch {
        if (!disposed) notify({ kind: 'error', message: '画像の取り込み処理を完了できませんでした。' });
      } finally { busy.current = false; }
    }
    void off.catch(() => undefined);
    return () => {
      disposed = true;
      host?.removeEventListener('paste', paste, true);
      void off.then((unlisten) => unlisten(), () => undefined);
    };
  }, [adapter, controller, editorHost, explorer, hooks, images, notify]);
}
