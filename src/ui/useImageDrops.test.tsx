// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { createImageDropHooks } from '../document/imageDropHooks';
import type { EditorAdapter } from '../editor/EditorAdapter';
import type { ExplorerController } from '../explorer/controller';
import type { DocumentState } from '../document/state';
import { useImageDrops } from './useImageDrops';

it('leaves text alone, pastes PNG at the caret, and never inserts into a different tab', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const view = document.createElement('div');
  const root = createRoot(view);
  const hooks = createImageDropHooks();
  const insertAt = vi.fn(() => true);
  const adapter = { current: { insertAt, getSelection: () => ({ head: 1 }) } as unknown as EditorAdapter };
  let state = { path: '/notes/a.md', text: 'ab' } as DocumentState;
  const savePng = vi.fn(async () => ({ files: ['/notes/images/screenshot_001.png'], failed: 0 }));
  function Editor() {
    const editorHost = useRef<HTMLDivElement>(null);
    useImageDrops({ editorHost, adapter, hooks, notify: vi.fn(),
      controller: { getState: () => ({ ...state }), openPath: vi.fn() },
      explorer: { getState: () => ({ root: '/notes' }), refresh: vi.fn() } as unknown as ExplorerController,
      images: { savePng, onDrop: async () => () => {}, move: vi.fn(), preview: vi.fn() },
    });
    return <div ref={editorHost}><div className="cm-content" /></div>;
  }
  function paste(files: File[]) {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { files } });
    view.querySelector('.cm-content')!.dispatchEvent(event);
    return event.defaultPrevented;
  }
  try {
    act(() => root.render(<Editor />));
    expect(paste([])).toBe(false);
    const png = new File(['png'], 'image.png', { type: 'image/png' });
    const unregister = hooks.registerBeforeImageDrop(() => undefined);
    await act(async () => { expect(paste([png])).toBe(true); });
    unregister();
    expect(savePng).toHaveBeenCalledWith(png, '/notes', { subfolder: 'images', stem: 'screenshot' });
    expect(insertAt).toHaveBeenCalledWith(1, '\n\n![screenshot_001](images/screenshot_001.png)\n\n');
    hooks.registerBeforeImageDrop(() => ({ subfolder: 'fig', stem: 'a', numbering: 'dash2', insert: true }));
    await act(async () => { paste([png]); state = { ...state, path: '/notes/b.md' }; });
    expect(savePng).toHaveBeenLastCalledWith(png, '/notes', { subfolder: 'fig', stem: 'a', numbering: 'dash2' });
    expect(insertAt).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
