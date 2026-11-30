import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { basename } from '../document/state';
import type { DocumentBridge } from '../platform/DocumentBridge';
import { isDocumentImage } from '../document/documentImagePaths';
import type { Notice } from '../document/controller';
import type { ExplorerController, ExplorerState } from '../explorer/controller';
import { buildTree, flattenRows } from '../explorer/tree';
import { FileTree } from './FileTree';
import type { SidebarMode } from './sidebarLayout';
import type { MenuTarget, RegisteredMenuItem } from '../plugin-api';
import { TreeContextMenu, type MenuItem } from './TreeContextMenu';

export const SIDEBAR_ID = 'app-sidebar';

interface Props {
  open: boolean;
  /** push: 本文を押し出す。overlay: 窓が狭いので本文の上に重ねる（閉じるボタンを出す）。 */
  mode: SidebarMode;
  explorer: ExplorerController;
  explorerState: ExplorerState;
  /** 開いている文書のパス（ツリー上で強調する）。 */
  currentPath: string | null;
  onOpenFile(path: string): void;
  onCopyImageMarkdown?(path: string): void;
  onImageNotice?(notice: Notice): void;
  documentImages?: DocumentBridge['documentImages'];
  onClose(): void;
  /** 部品（段 2）が、ツリーの右クリックに足した項目。ファイルとフォルダの行のメニューに、本体の項目のあと、区切りを入れて並ぶ。 */
  pluginMenuItems?: readonly RegisteredMenuItem[];
}

/** 右クリックメニューの対象。path が null なら、ツリーの空き領域（作成先はルート）。 */
interface MenuState {
  readonly x: number;
  readonly y: number;
  readonly path: string | null;
  /** メニューを閉じた後に、フォーカスを戻す先。 */
  readonly origin: HTMLElement | null;
}

const CREATE_ITEMS: readonly MenuItem[] = [
  { id: 'new-file', label: '新しいファイル' },
  { id: 'new-folder', label: '新しいフォルダ' },
];
/** 項目のメニュー。「貼り付け」は、切り取りの印があるときだけ選べる。ゴミ箱への移動は、本体の項目の末尾（部品の項目の区切りの前）。 */
const itemItems = (canPaste: boolean): readonly MenuItem[] => [
  ...CREATE_ITEMS,
  { id: 'rename', label: '名前を変更' },
  { id: 'cut', label: '切り取り' },
  { id: 'paste', label: '貼り付け', disabled: !canPaste },
  { id: 'trash', label: 'ゴミ箱に移動' },
];
/** 空き領域のメニュー。貼り付けの先はルート。 */
const areaItems = (canPaste: boolean): readonly MenuItem[] => [...CREATE_ITEMS, { id: 'paste', label: '貼り付け', disabled: !canPaste }];

/**
 * 左サイドバー。中身はエクスプローラー（フォルダのツリー）だけ（部品のパネルは、R13 から右ペイン。src/ui/RightPane.tsx）。フォルダを選ぶまでは「フォルダを開く」ボタンだけ
 * （前回のフォルダを開けなかったときは、その旨と「再試行」も）。
 * 閉じているときは、見えず、フォーカスも受けない（inert）。開閉は上部バーの左端のボタンか Mod+B。
 * 重ねて表示するとき（狭い窓）は、上部バーの開閉ボタンが隠れるので、中に閉じるボタンを置く。Esc でも閉じる。
 * 見出しの「新しいファイル」「新しいフォルダ」と、ツリーの右クリックメニューから、作成・名前の変更・ゴミ箱への移動ができる。
 */
export function Sidebar({ open, mode, explorer, explorerState, currentPath, onOpenFile, onClose, onCopyImageMarkdown, onImageNotice, documentImages, pluginMenuItems = [] }: Props) {
  const { root, dirs, expanded, selected, edit, restoreFailure, cut } = explorerState;
  const nodes = useMemo(() => (root === null ? [] : buildTree(root, dirs, expanded)), [root, dirs, expanded]);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const treeAreaRef = useRef<HTMLDivElement>(null);
  const folderHeader = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!documentImages || !open || root === null) return;
    let disposed = false;
    const subscription = documentImages.onDrop(([id, x, y]) => {
      if (disposed || explorer.getState().root !== root) return;
      const hit = document.elementFromPoint(x / window.devicePixelRatio, y / window.devicePixelRatio);
      if (!hit || (!treeAreaRef.current?.contains(hit) && !folderHeader.current?.contains(hit))) return;
      const row = hit.closest<HTMLElement>('[data-row-id]');
      if (row && row.dataset.kind !== 'dir') return;
      const dest = row?.dataset.rowId ?? root;
      void documentImages.move(id, dest).then(({ moved, failed }) => {
        if (explorer.getState().root === root) {
          if (dest !== root && moved) explorer.expand(dest);
          void explorer.refresh();
        }
        onImageNotice?.({ kind: failed ? 'error' : 'info', message: failed
          ? `画像を ${moved} 件移動しました。${failed} 件は移動できませんでした（同名ファイル・未対応形式など）。`
          : `画像を ${moved} 件移動しました。右クリックで画像のMarkdownをコピーできます。` });
      }, () => onImageNotice?.({ kind: 'error', message: '画像を移動できませんでした。' }));
    });
    void subscription.catch(() => undefined);
    return () => { disposed = true; void subscription.then((off) => off(), () => undefined); };
  }, [documentImages, explorer, onImageNotice, open, root]);

  /** フォーカスがどこにも残っていないとき、ツリーの Tab で入る項目へ戻す（ダイアログを閉じた後など）。 */
  const refocusTree = useCallback(() => {
    const active = document.activeElement;
    if (!active || active === document.body) treeAreaRef.current?.querySelector<HTMLElement>('[role=treeitem][tabindex="0"]')?.focus();
  }, []);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenu((m) => {
      if (restoreFocus && m?.origin?.isConnected) m.origin.focus();
      return null;
    });
  }, []);

  const openMenu = (path: string | null, x: number, y: number) => {
    const active = document.activeElement;
    setMenu({ x, y, path, origin: active instanceof HTMLElement && active !== document.body ? active : null });
  };

  const onTreeContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rowEl = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-row-id]') : null;
    const path = rowEl?.dataset.kind !== 'note' ? (rowEl?.dataset.rowId ?? null) : null;
    explorer.select(path);
    openMenu(path, e.clientX, e.clientY);
  };

  /** 行のパスが、部品に渡せる対象（ファイルかフォルダ。補足の行、壊れたリンクなどは対象にしない）か。 */
  const targetOf = (path: string | null): MenuTarget | null => {
    const row = path === null ? undefined : nodes.find((n) => n.row.id === path)?.row;
    if (!row || path === null) return null;
    return row.kind === 'file' ? { path, kind: 'file' } : row.kind === 'dir' || row.kind === 'symlinkDir' ? { path, kind: 'folder' } : null;
  };
  const menuTarget = menu ? targetOf(menu.path) : null;
  const visiblePluginItems = menuTarget ? pluginMenuItems.filter((i) => i.where === 'tree') : [];

  const choosePlugin = (id: string) => {
    const item = visiblePluginItems.find((i) => i.id === id);
    const origin = menu?.origin;
    setMenu(null);
    // 権限の確認の画面が出ても、閉じたあとに行へ戻れるよう、先にフォーカスを戻す。
    if (origin?.isConnected) origin.focus();
    if (item && menuTarget) void item.run(menuTarget);
  };

  /** 移したあと、移した項目（選択になっている）の行へフォーカスを移す。移さなかったときは、フォーカスが残っていなければツリーへ戻す。 */
  const afterMove = (moved: boolean) => {
    if (!moved) {
      refocusTree();
      return;
    }
    const focusSelected = () => {
      const id = explorer.getState().selected;
      const rows = Array.from(treeAreaRef.current?.querySelectorAll<HTMLElement>('[role=treeitem]') ?? []);
      rows.find((el) => el.dataset.rowId === id)?.focus();
    };
    focusSelected();
    // 移し先の読み直しの描画が、まだ済んでいないことがある。
    requestAnimationFrame(focusSelected);
  };

  const move = (path: string, rowId: string | null) => {
    const dest = explorer.dropDirFor(rowId);
    if (dest !== null) void explorer.move(path, dest).then(afterMove);
  };

  /** 切り取りの印のある項目を、行の場所（行がなければルート）へ貼り付ける。 */
  const paste = (rowId: string | null) => void explorer.paste(rowId).then(afterMove);

  const choose = (id: MenuItem['id']) => {
    const path = menu?.path ?? null;
    setMenu(null);
    if (id === 'new-file') explorer.beginCreate('file');
    else if (id === 'new-folder') explorer.beginCreate('folder');
    else if (id === 'copy-image-markdown' && path !== null) {
      menu?.origin?.focus();
      onCopyImageMarkdown?.(path);
    }
    else if (id === 'rename' && path !== null) explorer.beginRename(path);
    else if (id === 'cut' && path !== null) {
      explorer.cut(path);
      // メニューを閉じたあと、フォーカスを行へ戻す（印の付いた行から、続けて操作できるように）。
      const origin = menu?.origin;
      if (origin?.isConnected) origin.focus();
    } else if (id === 'paste') paste(path);
    else if (id === 'trash' && path !== null) void explorer.requestTrash(path).then(refocusTree);
  };

  const trash = (path: string) => void explorer.requestTrash(path).then(refocusTree);

  return (
    <aside
      id={SIDEBAR_ID}
      className="sidebar"
      aria-label="サイドバー"
      data-testid="sidebar"
      data-open={open ? 'true' : 'false'}
      data-mode={mode}
      inert={!open}
      onKeyDown={(e) => {
        if (mode === 'overlay' && e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="sidebar-inner">
        <div className="sidebar-header">
          <h2>エクスプローラー</h2>
          {mode === 'overlay' && (
            <button type="button" className="sidebar-close" data-testid="sidebar-close" aria-label="サイドバーを閉じる" onClick={onClose}>
              ×
            </button>
          )}
        </div>
        {root === null ? (
          <div className="sidebar-empty" data-testid="sidebar-empty">
            {restoreFailure ? (
              <p data-testid="restore-failure" role="status">
                前回のフォルダ「{basename(restoreFailure.path)}」を開けませんでした（{restoreFailure.message.replace(/。$/, '')}）
              </p>
            ) : (
              <p>フォルダはまだ開かれていません</p>
            )}
            <div className="sidebar-empty-actions">
              {restoreFailure && (
                <button type="button" className="sidebar-button" data-testid="retry-folder" onClick={() => void explorer.retryRestore()}>
                  再試行
                </button>
              )}
              <button type="button" className="sidebar-button" data-testid="open-folder" onClick={() => void explorer.chooseFolder()}>
                フォルダを開く
              </button>
            </div>
          </div>
        ) : (
          <>
            <div ref={folderHeader} className="explorer-folder">
              <span className="explorer-folder-name" data-testid="folder-name" title={root}>
                {basename(root)}
              </span>
              <button
                type="button"
                className="sidebar-icon-button"
                data-testid="new-file"
                aria-label="新しいファイル"
                title="新しいファイル"
                onClick={() => explorer.beginCreate('file')}
              >
                <NewFileIcon />
              </button>
              <button
                type="button"
                className="sidebar-icon-button"
                data-testid="new-folder"
                aria-label="新しいフォルダ"
                title="新しいフォルダ"
                onClick={() => explorer.beginCreate('folder')}
              >
                <NewFolderIcon />
              </button>
              <button
                type="button"
                className="sidebar-icon-button"
                data-testid="refresh-folder"
                aria-label="再読み込み"
                title="再読み込み"
                onClick={() => void explorer.refresh()}
              >
                <RefreshIcon />
              </button>
            </div>
            <button type="button" className="sidebar-button explorer-change" data-testid="change-folder" onClick={() => void explorer.chooseFolder()}>
              別のフォルダを開く
            </button>
            <div
              ref={treeAreaRef}
              className="explorer-tree"
              data-testid="explorer-tree-area"
              onContextMenu={onTreeContextMenu}
              onClick={(e) => {
                // 空き領域を押すと、選択を外す（作成先がルートになる）。
                if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.testid === 'file-tree') explorer.select(null);
              }}
            >
              <FileTree
                nodes={nodes}
                pointerDrag={documentImages !== undefined}
                currentPath={currentPath}
                selectedId={selected}
                edit={edit}
                rootPath={root}
                onSelect={explorer.select}
                onToggle={explorer.toggle}
                onExpand={explorer.expand}
                onCollapse={explorer.collapse}
                onOpenFile={onOpenFile}
                onRename={explorer.beginRename}
                onTrash={trash}
                onMenuKey={(path, x, y) => {
                  explorer.select(path);
                  openMenu(path, x, y);
                }}
                onEditCommit={(value) => void explorer.commitEdit(value)}
                onEditCancel={explorer.cancelEdit}
                // フォーカスが外れたとき: 空なら取り消し、そうでなければ確定を試みる（拒否されたら入力欄を残して理由を出す）。
                onEditBlur={(value) => (value.trim() === '' ? explorer.cancelEdit() : void explorer.commitEdit(value))}
                onEditChange={explorer.clearEditError}
                cutId={cut}
                dropDirFor={explorer.dropDirFor}
                canDrop={explorer.canDrop}
                onMove={move}
                onCut={explorer.cut}
                onPaste={paste}
                onCancelCut={explorer.cancelCut}
              />
            </div>
          </>
        )}
      </div>
      {menu && (
        <TreeContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.path === null ? areaItems(cut !== null) : [
            ...(onCopyImageMarkdown && isDocumentImage(menu.path) && flattenRows(nodes).some((row) => row.id === menu.path && row.kind === 'file')
              ? [{ id: 'copy-image-markdown' as const, label: '画像のMarkdownをコピー' }] : []),
            ...itemItems(cut !== null),
          ]}
          pluginItems={visiblePluginItems.map((i) => ({ id: i.id, label: i.title }))}
          onChoose={choose}
          onChoosePlugin={choosePlugin}
          onClose={() => closeMenu(true)}
        />
      )}
    </aside>
  );
}

function NewFileIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 1.8H3.5c-.3 0-.5.2-.5.5v11.4c0 .3.2.5.5.5h9c.3 0 .5-.2.5-.5V5.8z" />
      <path d="M8.8 1.9v4h4" />
      <path d="M8 8.2v3.6M6.2 10h3.6" />
    </svg>
  );
}

function NewFolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.6H13c.7 0 1.2.5 1.2 1.2v6c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z" />
      <path d="M8 7v3.6M6.2 8.8h3.6" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13.4 8a5.4 5.4 0 1 1-1.6-3.8" />
      <path d="M13.5 2.2v3h-3" />
    </svg>
  );
}
