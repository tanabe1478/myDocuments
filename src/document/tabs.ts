import type { DocumentBridge } from '../platform';
import { isSameOrInside, relocatePath } from '../explorer/names';
import { DocumentController, describeError, type ControllerDeps, type SaveResult } from './controller';
import { documentTitle, isDirty, type DocumentState } from './state';
import type { ExternalState } from './external';

export interface DocumentTab {
  readonly id: string;
  readonly title: string;
  readonly path: string | null;
  readonly dirty: boolean;
}

type TabRecord = {
  readonly id: string;
  readonly controller: DocumentController;
  buffer: string;
  unsubscribe: () => void;
};

/**
 * 複数の DocumentController を束ね、既存の単一文書 API をアクティブなタブへ委譲する。
 * 各タブは本文・保存状態・草稿を独立して持ち、エディタには選択中の本文だけを載せる。
 */
export class TabbedDocumentController {
  private readonly listeners = new Set<() => void>();
  private readonly tabs: TabRecord[] = [];
  private activeId: string;
  private serial = 0;
  private opening = false;

  constructor(
    private readonly deps: Omit<ControllerDeps, 'io'>,
    private readonly editor: ControllerDeps['io'],
  ) {
    const first = this.createTab(true);
    this.tabs.push(first);
    this.activeId = first.id;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(): void {
    this.listeners.forEach((listener) => listener());
  }

  private createTab(active: boolean): TabRecord {
    const id = `document-tab-${++this.serial}`;
    const tab = { id, buffer: '', unsubscribe: () => {}, controller: null as unknown as DocumentController };
    const controller = new DocumentController({
      ...this.deps,
      active,
      io: {
        getText: () => (this.activeId === id ? this.editor.getText() : tab.buffer),
        setText: (text) => {
          tab.buffer = text;
          if (this.activeId === id) this.editor.setText(text);
        },
      },
    });
    tab.controller = controller;
    tab.unsubscribe = controller.subscribe(() => {
      tab.buffer = controller.getState().text;
      if (this.activeId === id) this.emit();
      else this.emit();
    });
    return tab;
  }

  private active(): TabRecord {
    return this.tabs.find((tab) => tab.id === this.activeId)!;
  }

  getState = (): DocumentState => this.active().controller.getState();
  getExternal = (): ExternalState => this.active().controller.getExternal();
  getDiskTextForDiff = (): string | null => this.active().controller.getDiskTextForDiff();

  getTabs = (): readonly DocumentTab[] =>
    this.tabs.map(({ id, controller }) => {
      const state = controller.getState();
      return { id, title: documentTitle(state), path: state.path, dirty: isDirty(state) };
    });

  getActiveTabId = (): string => this.activeId;
  hasUnsavedChanges = (): boolean => this.tabs.some((tab) => isDirty(tab.controller.getState()));

  activate = (id: string): boolean => {
    const next = this.tabs.find((tab) => tab.id === id);
    if (!next || next.id === this.activeId) return Boolean(next);
    const previous = this.active();
    previous.buffer = this.editor.getText();
    previous.controller.handleEdit(previous.buffer);
    previous.controller.setActive(false);
    this.activeId = next.id;
    next.controller.setActive(true);
    next.buffer = next.controller.getState().text;
    this.editor.setText(next.buffer);
    this.emit();
    void next.controller.checkExternal();
    return true;
  };

  activateRelative = (offset: 1 | -1): void => {
    if (this.tabs.length < 2) return;
    const current = this.tabs.findIndex((tab) => tab.id === this.activeId);
    const next = (current + offset + this.tabs.length) % this.tabs.length;
    this.activate(this.tabs[next]!.id);
  };

  handleEdit = (text: string): void => {
    const tab = this.active();
    tab.buffer = text;
    tab.controller.handleEdit(text);
  };

  start = (): Promise<void> => this.active().controller.start();
  save = (): Promise<SaveResult> => this.active().controller.save();
  saveAs = (): Promise<SaveResult> => this.active().controller.saveAs();
  checkExternal = async (): Promise<void> => {
    await Promise.all(this.tabs.map((tab) => tab.controller.checkExternal()));
  };
  reloadFromDisk = (): Promise<void> => this.active().controller.reloadFromDisk();
  keepMine = (): void => this.active().controller.keepMine();
  isDeletedOnDisk = (): boolean => this.active().controller.isDeletedOnDisk();

  /** 新規は従来どおり現在のタブを置き換える。ファイルを開く操作は新しいタブを使う。 */
  newDocument = (): Promise<void> => this.active().controller.newDocument();

  openDocument = async (): Promise<void> => {
    let path: string | null;
    try {
      path = await this.deps.bridge.pickOpenPath();
    } catch (error) {
      this.deps.notify({ kind: 'error', message: describeError(error) });
      return;
    }
    if (path !== null) await this.openPath(path);
  };

  openPath = async (path: string): Promise<boolean> => {
    const existing = this.tabs.find((tab) => tab.controller.getState().path === path);
    if (existing) {
      this.activate(existing.id);
      return true;
    }
    if (this.opening) return false;
    this.opening = true;
    try {
      const current = this.active();
      const state = current.controller.getState();
      if (state.path === null && !isDirty(state) && state.text === '') {
        return current.controller.openPath(path);
      }
      const created = this.createTab(false);
      const opened = await created.controller.openPath(path);
      if (!opened) {
        created.unsubscribe();
        return false;
      }
      this.tabs.push(created);
      this.activate(created.id);
      return true;
    } finally {
      this.opening = false;
    }
  };

  closeTab = async (id = this.activeId): Promise<boolean> => {
    const index = this.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return false;
    const closing = this.tabs[index]!;
    if (!(await closing.controller.confirmClose())) return false;

    const wasActive = closing.id === this.activeId;
    closing.unsubscribe();
    this.tabs.splice(index, 1);
    if (this.tabs.length === 0) {
      const replacement = this.createTab(true);
      this.tabs.push(replacement);
      this.activeId = replacement.id;
      this.editor.setText('');
    } else if (wasActive) {
      const next = this.tabs[Math.min(index, this.tabs.length - 1)]!;
      this.activeId = next.id;
      next.controller.setActive(true);
      this.editor.setText(next.controller.getState().text);
    }
    this.emit();
    return true;
  };

  isDocumentInside = (path: string): boolean => this.tabs.some((tab) => tab.controller.isDocumentInside(path));

  renameEntry = async (oldPath: string, perform: () => Promise<string>): Promise<string | null> => {
    const active = this.active().controller;
    const moved = await active.renameEntry(oldPath, perform);
    if (moved === null) return null;
    for (const tab of this.tabs) {
      if (tab.controller === active) continue;
      const path = tab.controller.getState().path;
      if (path === null || !isSameOrInside(path, oldPath)) continue;
      const relocated = relocatePath(path, oldPath, moved);
      if (relocated !== null) tab.controller.relocate(path, relocated);
    }
    return moved;
  };

  requestClose = async (): Promise<void> => {
    const original = this.activeId;
    for (const tab of [...this.tabs]) {
      if (!isDirty(tab.controller.getState())) continue;
      this.activate(tab.id);
      for (;;) {
        const result = await tab.controller.confirmCloseStatus();
        if (result === 'busy') {
          await new Promise((resolve) => setTimeout(resolve, 10));
          continue;
        }
        if (result === 'cancelled') {
          this.activate(original);
          return;
        }
        break;
      }
    }
    try {
      await (this.deps.bridge as DocumentBridge).closeApp();
    } catch (error) {
      this.deps.notify({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  };
}
