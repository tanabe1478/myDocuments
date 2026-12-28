import { describe, expect, it, vi } from 'vitest';
import { TabbedDocumentController } from './tabs';
import { setup } from './testKit';

function makeTabs(confirm: 'save' | 'discard' | 'cancel' = 'cancel') {
  const base = setup({ files: { '/a.md': 'A', '/b.md': 'B' } });
  let editor = '';
  const confirmDiscard = vi.fn(async () => confirm);
  const tabs = new TabbedDocumentController({
    bridge: base.bridge,
    confirmDiscard,
    confirmRecreate: vi.fn(async () => true),
    askRecovery: vi.fn(async () => 'later' as const),
    notify: vi.fn(),
    newDraftId: (() => { let id = 0; return () => `tab-draft-${++id}`; })(),
  }, {
    getText: () => editor,
    setText: (text) => { editor = text; },
  });
  return {
    tabs,
    confirmDiscard,
    editor: () => editor,
    type(text: string) { editor = text; tabs.handleEdit(text); },
  };
}

describe('document tabs', () => {
  it('reuses the initial empty tab for the first opened path', async () => {
    const t = makeTabs();
    expect(await t.tabs.openPath('/a.md')).toBe(true);
    expect(t.tabs.getTabs()).toHaveLength(1);
    expect(t.tabs.getState().path).toBe('/a.md');
    expect(t.editor()).toBe('A');
  });

  it('opens another path in a new tab and preserves unsaved text while switching', async () => {
    const t = makeTabs();
    await t.tabs.openPath('/a.md');
    t.type('A edited');
    await t.tabs.openPath('/b.md');

    expect(t.tabs.getTabs().map((tab) => [tab.title, tab.dirty])).toEqual([
      ['a.md', true],
      ['b.md', false],
    ]);
    expect(t.editor()).toBe('B');

    const first = t.tabs.getTabs()[0]!;
    t.tabs.activate(first.id);
    expect(t.editor()).toBe('A edited');
  });

  it('activates an existing path instead of opening a duplicate tab', async () => {
    const t = makeTabs();
    await t.tabs.openPath('/a.md');
    t.type('changed');
    await t.tabs.openPath('/b.md');
    await t.tabs.openPath('/a.md');

    expect(t.tabs.getTabs()).toHaveLength(2);
    expect(t.tabs.getState().path).toBe('/a.md');
    expect(t.editor()).toBe('changed');
  });

  it('keeps a dirty tab open when closing is cancelled', async () => {
    const t = makeTabs('cancel');
    await t.tabs.openPath('/a.md');
    t.type('changed');

    expect(await t.tabs.closeTab()).toBe(false);
    expect(t.tabs.getTabs()).toHaveLength(1);
    expect(t.confirmDiscard).toHaveBeenCalledWith('a.md');
  });
});
