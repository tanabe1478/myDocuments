import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { backgroundImageId, resolveCanvas } from './canvas/canvas';
import { CanvasBackground } from './canvas/CanvasBackground';
import { countCharacters } from './canvas/charCount';
import { useBackgroundImage } from './canvas/useBackgroundImage';
import {
  describeError,
  type DiscardChoice,
  type Notice,
  type RecoveryChoice,
} from './document/controller';
import { TabbedDocumentController } from './document/tabs';
import { draftTitle } from './document/recovery';
import { isOpenableFile, textKindOf } from './document/fileKinds';
import { UNTITLED, documentTitle, isDirty } from './document/state';
import { ExplorerController, type MoveConflictChoice, type MoveConflictInfo, type TrashTarget } from './explorer/controller';
import type { EditorAdapter } from './editor/EditorAdapter';
import { createCodeMirrorAdapter } from './editor/codemirror/CodeMirrorAdapter';
import { documentImagePreview } from './editor/codemirror/documentImagePreview';
import { plainWikiCompletion, wikiLinks } from './editor/codemirror/wikiLinks';
import { documentsWithLink, indexWikiMentions, listWikiDocuments, relatedWikiDocuments, resolveWikiLink, wikiKey, wikiMentions, type WikiDocument } from './document/wikiLinks';
import { checkName as checkWikiFilename, isSameOrInside as wikiInside, parentOf as wikiParent } from './explorer/names';
import { imageMarkdown } from './document/documentImagePaths';
import { createImageDropHooks } from './document/imageDropHooks';
import { HOOK_STORAGE_KEY, parseHookScripts, readImageDropPlan, type HookEvent, type HookScript } from './document/registeredHookScripts';
import { useImageDrops } from './ui/useImageDrops';
import { applyLogSetting, errorKind, logger, perf } from './logging';
import { BridgeError, type DocumentBridge, type DraftSummary } from './platform';
import { createHostServices, createIsolatedServices } from './platform/hostServices';
import type { PermissionController } from './permissions/controller';
import { createDocumentFeed, type DocumentFeed } from './panels/documentFeed';
import type { PluginRegistry, RegisteredPanel } from './plugin-api';
import { applyPreferences } from './preferences/apply';
import { createCommandContext } from './preferences/commandContext';
import { normalizePreferences, type StoredPreferences } from './preferences/preferences';
import { useResolvedTheme } from './preferences/useResolvedTheme';
import { charsPerLine, columnWidth } from './editor/layout';
import { ConflictBar, isConflictBarVisible } from './ui/ConflictBar';
import { ConfirmDiscardDialog } from './ui/ConfirmDiscardDialog';
import { ConfirmRecreateDialog } from './ui/ConfirmRecreateDialog';
import { ConfirmMoveConflictDialog } from './ui/ConfirmMoveConflictDialog';
import { ConfirmTrashDialog } from './ui/ConfirmTrashDialog';
import { DiffDialog } from './ui/DiffDialog';
import { PermissionDialog } from './ui/PermissionDialog';
import { PluginPanels } from './ui/PluginPanels';
import { RecoveryDialog } from './ui/RecoveryDialog';
import { SettingsDialog } from './ui/SettingsDialog';
import { RIGHT_PANE_ID, RightPane } from './ui/RightPane';
import { Sidebar, SIDEBAR_ID } from './ui/Sidebar';
import { RepositorySync } from './ui/RepositorySync';
import { ArticleSearch } from './ui/ArticleSearch';
import { rightPaneMode, rightPaneReserve, sidebarMode, sidebarReserve } from './ui/sidebarLayout';
import { isMacPlatform, matchShortcut, shouldRunPluginCommand } from './ui/shortcuts';
import { Toast, type ToastNotice } from './ui/Toast';
import { toastLayout } from './ui/toastLayout';

/** 設定の変更から保存までの待ち（連続操作をまとめる）。 */
const SAVE_DEBOUNCE_MS = 300;

interface PendingConfirm {
  documentName: string;
  resolve(choice: DiscardChoice): void;
}

interface PendingRecreate {
  documentName: string;
  resolve(recreate: boolean): void;
}

interface PendingTrash {
  target: TrashTarget;
  resolve(confirmed: boolean): void;
}

interface PendingMoveConflict {
  info: MoveConflictInfo;
  resolve(choice: MoveConflictChoice): void;
}

interface PendingRecovery {
  draft: DraftSummary;
  others: number;
  resolve(choice: RecoveryChoice): void;
}

export function App({
  bridge,
  initialPreferences,
  plugins,
  permissions,
}: {
  bridge: DocumentBridge;
  initialPreferences: StoredPreferences;
  /** 読み込み済みの部品の一覧。ホストはここに登録されたものだけを使う。 */
  plugins: PluginRegistry;
  /** 段 2 の部品の権限の決定と確認の画面（レジストリが、権限を使うときに呼ぶ）。 */
  permissions: PermissionController;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const topbarRef = useRef<HTMLElement>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  const bottombarRef = useRef<HTMLElement>(null);
  const adapterRef = useRef<EditorAdapter | null>(null);
  /** 本文とカーソルの位置を、部品（パネルを持つ段 2 の部品）に届ける時機を決める。エディタの取り付けと一緒に作る。 */
  const feedRef = useRef<DocumentFeed | null>(null);
  const noticeId = useRef(0);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [recreate, setRecreate] = useState<PendingRecreate | null>(null);
  const [recovery, setRecovery] = useState<PendingRecovery | null>(null);
  const [trash, setTrash] = useState<PendingTrash | null>(null);
  const [moveConflict, setMoveConflict] = useState<PendingMoveConflict | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [wikiPanel, setWikiPanel] = useState<{ root: string; origin: string | null; title: string; destinations?: WikiDocument[]; files: WikiDocument[]; missing: string[]; partial: boolean }>();
  const wikiRelated = useRef<() => void>(() => {});
  const wikiCreate = useRef<(target: string) => void>(() => {});
  const [notice, setNotice] = useState<ToastNotice | null>(null);
  const [prefs, setPrefs] = useState<StoredPreferences>(initialPreferences);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [articleSearchOpen, setArticleSearchOpen] = useState(false);
  /** 入力で隠した状態（autoHideChrome が ON のときだけ効く）。ポインタ・フォーカス・F6 で戻る。 */
  const [typing, setTyping] = useState(false);
  const settingsOriginRef = useRef<HTMLElement | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const controller = useMemo(
    () =>
      new TabbedDocumentController({
        bridge,
        confirmDiscard: (documentName) =>
          new Promise<DiscardChoice>((resolve) => setConfirm({ documentName, resolve })),
        confirmRecreate: (documentName) =>
          new Promise<boolean>((resolve) => setRecreate({ documentName, resolve })),
        askRecovery: (draft, others) =>
          new Promise<RecoveryChoice>((resolve) => setRecovery({ draft, others, resolve })),
        notify: (n: Notice) => setNotice({ ...n, id: ++noticeId.current }),
        // アプリのログ（ADR-007）。失敗の操作の名前とエラーの種類だけ。ログが無効の間は何もしない。
        log: (level, event, data) => logger.log(level, 'document', event, data),
        // 性能の計測（R16）。保存と草稿の書き込みの区間。ログがオフの間は、何もしない。
        perf,
      }, {
        getText: () => adapterRef.current?.getText() ?? '',
        setText: (text) => adapterRef.current?.setText(text),
      }),
    [bridge],
  );

  const notify = useCallback((n: Notice) => setNotice({ ...n, id: ++noticeId.current }), []);

  const updatePrefs = useCallback(
    (patch: Partial<StoredPreferences>) => setPrefs((p) => normalizePreferences({ ...p, ...patch }, plugins.settings)),
    [plugins],
  );

  /** 部品のコマンドに渡す。設定の読み書きは、本体の設定と同じ経路（検証・保存）を通る。 */
  const commandContext = useMemo(
    () => createCommandContext(() => prefsRef.current, setPrefs, plugins.settings),
    [plugins],
  );

  // エクスプローラーから文書を開く。開けたら、本文へフォーカスを移す（すぐ書ける）。
  const openFromExplorer = useCallback(
    async (path: string) => {
      const opened = await controller.openPath(path);
      if (opened) adapterRef.current?.focus();
      return opened;
    },
    [controller],
  );

  const explorer = useMemo(
    () =>
      new ExplorerController({
        bridge,
        notify,
        confirmTrash: (target) => new Promise<boolean>((resolve) => setTrash({ target, resolve })),
        confirmMove: (info) => new Promise<MoveConflictChoice>((resolve) => setMoveConflict({ info, resolve })),
        // アプリのログ（ADR-007）。移動の失敗の、操作の名前・conflict の値・エラーの種類だけ（パスと名前は書かない）。ログが無効の間は何もしない。
        onMoveFailed: (conflict, error) => logger.log('error', 'explorer', 'move-failed', { op: 'move', conflict, ...errorKind(error) }),
        documents: {
          isDocumentInside: controller.isDocumentInside,
          rename: controller.renameEntry,
          checkExternal: controller.checkExternal,
          open: openFromExplorer,
        },
      }),
    [bridge, notify, controller, openFromExplorer],
  );
  const explorerState = useSyncExternalStore(explorer.subscribe, explorer.getState);
  const imageDropHooks = useMemo(createImageDropHooks, []);
  const [hookScripts, setHookScripts] = useState(() => {
    try { return parseHookScripts(localStorage.getItem(HOOK_STORAGE_KEY)); } catch { return {}; }
  });
  const runHookScript = bridge.runHookScript;
  useEffect(() => {
    if (!runHookScript) return;
    const script = hookScripts.beforeImageDrop;
    if (!script) return;
    return imageDropHooks.registerBeforeImageDrop(async (context) => {
      try { return readImageDropPlan(await runHookScript(script.source, context)); }
      catch { notify({ kind: 'error', message: '画像の移動前フックを実行できなかったため、既定の動作に戻しました。' }); return undefined; }
    });
  }, [hookScripts.beforeImageDrop, imageDropHooks, notify, runHookScript]);
  useEffect(() => {
    const script = hookScripts.onDidImportImages;
    if (!runHookScript || !script) return;
    let active = true;
    const off = imageDropHooks.onDidImportImages((event) => {
      void runHookScript(script.source, event).then((result) => {
        if (!active) return;
        const message = (result as { message?: unknown } | null)?.message;
        if (typeof message === 'string' && message.trim()) notify({ kind: 'info', message: message.slice(0, 240) });
      }, () => { if (active) notify({ kind: 'error', message: '画像の取り込み後のスクリプトを実行できませんでした。' }); });
    });
    return () => { active = false; off(); };
  }, [hookScripts.onDidImportImages, imageDropHooks, notify, runHookScript]);
  useImageDrops({ images: bridge.documentImages, editorHost: hostRef, adapter: adapterRef, controller, explorer, hooks: imageDropHooks, notify });
  const changeHookScript = (event: HookEvent, script: HookScript | undefined) => {
    const next = { ...hookScripts, [event]: script };
    try { localStorage.setItem(HOOK_STORAGE_KEY, JSON.stringify(next)); setHookScripts(next); }
    catch { notify({ kind: 'error', message: 'スクリプトの登録情報を保存できませんでした。' }); }
  };
  const permissionState = useSyncExternalStore(permissions.subscribe, permissions.getState);
  /** 部品（段 2）が足した、ツリーの右クリックの項目。部品が登録・停止するたびに変わる。 */
  const pluginMenuItems = useSyncExternalStore(plugins.subscribe, () => plugins.menuItems);
  /** 部品（段 2）が足したパネル（右ペインに出る）。部品が登録・停止し、項目を送るたびに変わる。 */
  const pluginPanels = useSyncExternalStore(plugins.subscribePanels, () => plugins.panels);
  /** たたんでいるパネルの id（保存しない。起動のたびに、すべて開いている）。 */
  const [collapsedPanels, setCollapsedPanels] = useState<ReadonlySet<string>>(() => new Set());
  /** 右ペインを開いているか（ADR-005 の R13。保存しない。起動時は必ず閉じている）。パネルが 1 つもないときは、閉じた扱い。 */
  const [rightPaneWanted, setRightPaneWanted] = useState(false);
  const hasPanels = pluginPanels.length > 0;
  const rightPaneOpen = rightPaneWanted && hasPanels;
  // パネルが 1 つもなくなったら、開いていた記憶も捨てる（あとでパネルが現れても、閉じた状態から始まる）。
  useEffect(() => {
    if (!hasPanels) setRightPaneWanted(false);
  }, [hasPanels]);

  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const external = useSyncExternalStore(controller.subscribe, controller.getExternal);
  const diskTextForDiff = diffOpen ? controller.getDiskTextForDiff() : null;
  const dirty = isDirty(state);
  const title = documentTitle(state);
  const documentTabs = controller.getTabs();
  const activeTabId = controller.getActiveTabId();
  useEffect(() => {
    document.getElementById(activeTabId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  // 編集エンジンの取り付け。最初の描画が済んだら、ネイティブ側へ知らせる（窓を表示する）。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // 本体が部品に貸す機能（外部の URL を開く、OS の判定）。部品は bridge を直接使わない。
    let wikiCache: { root: string; at: number; listing: ReturnType<typeof listWikiDocuments> } | undefined;
    const getWikiFiles = (root: string) => {
      if (wikiCache?.root === root && Date.now() - wikiCache.at < 2000) return wikiCache.listing;
      const listing = listWikiDocuments(bridge, root);
      wikiCache = { root, at: Date.now(), listing };
      return listing;
    };
    let mentionCache: { root: string; at: number; result: ReturnType<typeof indexWikiMentions> } | undefined;
    const mentionsFor = async (root: string, files: readonly WikiDocument[], fresh = false) => {
      if (!fresh && mentionCache?.root === root && Date.now() - mentionCache.at < 5000) return mentionCache.result;
      const result = indexWikiMentions(bridge, root, files);
      mentionCache = { root, at: Date.now(), result };
      return result;
    };
    let wikiRequest = 0;
    const showWiki = async (target?: string) => {
      const request = ++wikiRequest;
      setWikiPanel(undefined);
      const root = explorer.getState().root;
      if (!root) { notify({ kind: 'info', message: '内部リンクを使うにはフォルダを開いてください。' }); return; }
      const origin = controller.getState().path;
      const { files, complete } = await listWikiDocuments(bridge, root);
      const mentions = new Map(await mentionsFor(root, files, true));
      if (request !== wikiRequest || explorer.getState().root !== root || controller.getState().path !== origin) return;
      const current = wikiMentions(controller.getState().text, origin);
      if (origin) mentions.set(origin, current);
      const names = target ? [target] : current;
      const missing = complete ? [...new Map(names.filter((name) => resolveWikiLink(name, origin, files).length === 0).map((name) => [wikiKey(name), name])).values()] : [];
      const topic = target ? documentsWithLink(files, mentions, origin, target) : undefined;
      setTyping(false);
      setWikiPanel({ root, origin, title: target ?? '関連文書', destinations: topic?.destinations,
        files: topic?.linked ?? relatedWikiDocuments(files, mentions, origin, names), missing,
        partial: !complete || files.some((file) => !mentions.has(file.path)) });
    };
    wikiRelated.current = () => void showWiki().catch((error) => notify({ kind: 'error', message: describeError(error) }));
    wikiCreate.current = (target) => void (async () => {
      const root = explorer.getState().root;
      if (!root) return;
      const origin = controller.getState().path;
      const filename = isOpenableFile(target) ? target : `${target}.${textKindOf(origin) === 'plain' ? 'txt' : 'md'}`;
      if (!checkWikiFilename(filename, []).ok) { notify({ kind: 'info', message: '新規作成にはファイル名だけを指定してください。' }); return; }
      const parent = origin ? wikiParent(origin) : null;
      const destination = parent && wikiInside(parent, root) ? parent : root;
      const created = await bridge.createFile(destination, filename);
      wikiCache = undefined;
      mentionCache = undefined;
      setWikiPanel(undefined);
      void explorer.refresh();
      if (explorer.getState().root === root && controller.getState().path === origin) await openFromExplorer(created);
    })().catch((error) => notify({ kind: 'error', message: describeError(error) }));
    const wiki = wikiLinks(async () => {
      const root = explorer.getState().root;
      if (!root) return [];
      const { files } = await getWikiFiles(root);
      return explorer.getState().root === root ? files : [];
    }, (target) => void showWiki(target).catch((error) => notify({ kind: 'error', message: describeError(error) })), async () => {
      const root = explorer.getState().root;
      if (!root) return [];
      const { files } = await getWikiFiles(root);
      const mentions = await mentionsFor(root, files);
      if (explorer.getState().root !== root) return [];
      const names = new Map<string, string>();
      for (const [path, links] of [...mentions, [controller.getState().path, wikiMentions(controller.getState().text, controller.getState().path)] as const]) {
        for (const name of links) if (!resolveWikiLink(name, path, files).length) names.set(wikiKey(name), name);
      }
      return [...names.values()];
    }, () => controller.getState().path);
    const adapter = createCodeMirrorAdapter(plugins.editorExtensions, createHostServices({ bridge, notify, isMacPlatform }), perf,
      [wiki, bridge.documentImages ? documentImagePreview(() => controller.getState().path, bridge.documentImages.preview) : []],
      [wiki, plainWikiCompletion]);
    adapter.mount(host);
    adapter.focus();
    adapterRef.current = adapter;
    adapter.setTextKind(textKindOf(controller.getState().path));
    for (const extension of plugins.editorExtensions) {
      adapter.setPluginSetting(extension.settingKey, prefsRef.current[extension.settingKey]);
    }
    // 本文とカーソルの位置を部品に届ける時機（入力が止まった後、文書の切り替え、変換の確定の後）。入力のたびには届けない。
    // 届けるかどうか（権限 document.read、パネルが見えているか）は、レジストリが決める。
    const startState = controller.getState();
    const feed = createDocumentFeed(
      {
        publish: (document, selection) => plugins.publishDocument(document, selection),
        publishSelection: (selection) => plugins.publishSelection(selection),
        isComposing: () => adapter.isComposing(),
        getSelection: () => adapter.getSelection(),
        perf,
      },
      { text: startState.text, kind: textKindOf(startState.path) },
    );
    feedRef.current = feed;
    // ログの量の推移（R16）に書く、文書の長さと行数。本文は読まない。
    perf.setDocumentStats(() => adapter.getDocumentStats());
    const offSelection = adapter.onSelectionChange(() => feed.selectionChanged());
    // 文書を開いた・切り替えた・読み直した、種類が変わった（コントローラーの本文と種類が変わった）。
    const offDocument = controller.subscribe(() => {
      const st = controller.getState();
      feed.sync(st.text, textKindOf(st.path));
    });
    const off = adapter.onChange((text) => {
      // 利用者の入力。コントローラーに渡す前に知らせる（そのあとの sync は、同じ本文なので何もしない）。
      feed.typed(text);
      controller.handleEdit(text);
      wikiRequest++;
      setWikiPanel(undefined);
      setTyping(true);
    });
    feed.flush();
    if (__E2E__ && window.__mdeE2E) window.__mdeE2E.editor = adapter;

    // ネイティブ側からの通知: 監視中の文書の外部変更、窓を閉じる・終了する操作。
    // 終了の確認の受け手がそろってから、窓の表示（notifyReady）を知らせる。
    let cancelled = false;
    const subscriptions = Promise.all([
      bridge.onDocumentChanged((path) => {
        if (controller.getState().path === path) void controller.checkExternal();
      }),
      bridge.onCloseRequested(() => void controller.requestClose()),
    ]).catch(() => [] as Array<() => void>);
    // ウィンドウに戻ったら確かめる（監視の取りこぼし対策）。
    const onWindowFocus = () => void controller.checkExternal();
    window.addEventListener('focus', onWindowFocus);

    // 前回の草稿の復旧、または前回の文書の開き直し。
    void controller.start();

    // 窓は非表示で作られており、非表示の間は requestAnimationFrame が止まる。
    // rAF には頼らず、レイアウトが済む程度の短い待ちの後に知らせる。
    // 段 2 の部品（iframe と Worker）は、最初の描画（窓の表示）のあとに動かし始める。文書を開いて入力できるまでを待たせない。
    const readyTimer = setTimeout(() => {
      if (cancelled) return;
      void subscriptions
        .then(() => bridge.notifyReady())
        .catch(() => {})
        .then(() => {
          if (!cancelled) setTimeout(() => plugins.startDeferred(), 0);
        });
    }, 50);

    return () => {
      cancelled = true;
      clearTimeout(readyTimer);
      window.removeEventListener('focus', onWindowFocus);
      void subscriptions.then((offs) => offs.forEach((o) => o()));
      off();
      offSelection();
      offDocument();
      feed.dispose();
      feedRef.current = null;
      perf.setDocumentStats(null);
      adapter.destroy();
      adapterRef.current = null;
    };
  }, [bridge, controller, explorer, notify, openFromExplorer, plugins]);

  // 段 2 の部品が使う本体の機能（クリップボード、開いている文書のパス）と、権限の保存に失敗したときのトースト。
  useEffect(() => {
    const unbindServices = plugins.bindServices(
      createIsolatedServices({ bridge, notify, currentPath: () => controller.getState().path }),
    );
    const unbindNotify = permissions.bindNotify(notify);
    return () => {
      unbindServices();
      unbindNotify();
    };
  }, [bridge, controller, notify, plugins, permissions]);

  // 設定画面を開いたら、保存済みの権限の決定を読む（起動では読まない）。
  useEffect(() => {
    if (settingsOpen) void permissions.load();
  }, [settingsOpen, permissions]);

  // .txt と .text は素のテキストとして表示する（別名保存で拡張子が変わったときも追従する）。描画の前に切り替える。
  const textKind = textKindOf(state.path);
  useLayoutEffect(() => adapterRef.current?.setTextKind(textKind), [textKind]);

  // 前回のフォルダを復元する（開けなければ未選択のまま、トーストで知らせる）。
  useEffect(() => void explorer.restore(), [explorer]);

  // フォルダの項目の増減の通知（監視中のフォルダ）を、ツリーへ反映する。
  useEffect(() => {
    let off: (() => void) | null = null;
    let cancelled = false;
    void explorer.attach().then((unsubscribe) => {
      if (cancelled) unsubscribe();
      else off = unsubscribe;
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, [explorer]);

  // 部品が登録した設定の値を、エディタへ渡す（値が変わった部品の拡張だけが差し替わる）。
  useEffect(() => {
    for (const extension of plugins.editorExtensions) {
      adapterRef.current?.setPluginSetting(extension.settingKey, prefs[extension.settingKey]);
    }
  }, [plugins, prefs]);

  // 設定を CSS 変数と data-theme に反映する（即時）。
  useEffect(() => applyPreferences(prefs), [prefs]);

  // 診断の設定「ログを記録する」（ADR-007）をネイティブ側とロガーに伝える。起動時の値は main.tsx が先に伝えてあり、同じ値なら何もしない。
  useEffect(() => void applyLogSetting(prefs.appLog), [prefs.appLog]);

  // 保存は debounce。ウィンドウを閉じる直前の分は pagehide で出す。
  const savedRef = useRef(initialPreferences);
  useEffect(() => {
    if (prefs === savedRef.current) return;
    const timer = setTimeout(() => {
      savedRef.current = prefs;
      bridge.savePreferences(prefs).catch((e) => notify({ kind: 'error', message: describeError(e) }));
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [prefs, bridge, notify]);
  useEffect(() => {
    const flush = () => {
      if (prefsRef.current === savedRef.current) return;
      savedRef.current = prefsRef.current;
      void bridge.savePreferences(prefsRef.current).catch(() => {});
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [bridge]);

  const theme = useResolvedTheme(prefs.theme);
  const image = useBackgroundImage(bridge, backgroundImageId(prefs.background));
  const canvas = resolveCanvas(prefs, theme, image.average);
  const characters = useMemo(() => countCharacters(state.text), [state.text]);

  const viewportWidth = useViewportWidth();
  const sidebarOpen = prefs.sidebarOpen;

  // パネルが見えているか（右ペインが開いていて、節がたたまれていない）を部品の一覧に伝える。見えているパネルを持つ部品だけが、本文を受け取る。
  // 左サイドバーの開閉は関係しない。
  // 見えたときは、保留を待たず最新を届ける。依存は文字列にして、項目が届くたびには動かさない。
  const panelIdsKey = pluginPanels.map((p) => p.id).join('\n');
  const visiblePanelsKey = rightPaneOpen ? pluginPanels.filter((p) => !collapsedPanels.has(p.id)).map((p) => p.id).join('\n') : '';
  useEffect(() => {
    const visible = new Set(visiblePanelsKey === '' ? [] : visiblePanelsKey.split('\n'));
    for (const id of panelIdsKey === '' ? [] : panelIdsKey.split('\n')) plugins.setPanelVisible(id, visible.has(id));
    if (visible.size > 0) feedRef.current?.flush();
  }, [plugins, panelIdsKey, visiblePanelsKey]);

  const togglePanel = useCallback(
    (id: string) =>
      setCollapsedPanels((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    [],
  );

  /**
   * パネルの項目を押した。その行の先頭へカーソルを移し、表示し、本文にフォーカスを戻す（エディタの操作。部品は頼めない）。
   * 項目を作った本文の版が、今の本文の版と違うとき（入力のあとで、次の更新を待っている）は、移さない。
   */
  const activatePanelItem = useCallback((panel: RegisteredPanel, index: number) => {
    const item = panel.items[index];
    const feed = feedRef.current;
    if (!item || !feed || panel.version !== feed.version) return;
    adapterRef.current?.goToLineStart(item.offset);
  }, []);
  const sidebarLayoutMode = sidebarMode(viewportWidth);
  // 右ペインの push / overlay は、左の押し出し分を引いた残りで決まる。
  const leftReserve = sidebarReserve(sidebarOpen, viewportWidth);
  const rightPaneLayoutMode = rightPaneMode(viewportWidth, leftReserve);
  const rightReserve = rightPaneReserve(rightPaneOpen, viewportWidth, leftReserve);
  // 本文の領域（左右のペインを除いた領域）の幅。狭い窓では、ペインは本文の上に重なるので、引かない。
  const bodyWidth = viewportWidth - leftReserve - rightReserve;
  const lineChars = charsPerLine(
    columnWidth(bodyWidth, prefs.maxWidthPx),
    prefs.fontSizePx,
    prefs.letterSpacing,
  );

  // トースト: 本文の領域の中で、列の外に場所があれば右下、なければ本文に重ねる。重ねている間は、覆う高さをエディタのスクロール余白に渡す。
  const toast = useMemo(() => toastLayout(bodyWidth, prefs.maxWidthPx), [bodyWidth, prefs.maxWidthPx]);
  const setCoveredHeight = useCallback((px: number) => adapterRef.current?.setBottomInset(px), []);

  const reveal = useCallback(() => setTyping(false), []);
  const chromeHidden = prefs.autoHideChrome && typing && !settingsOpen;

  const openSettings = useCallback((origin: HTMLElement | null) => {
    settingsOriginRef.current = origin;
    setSettingsOpen(true);
  }, []);

  /** 閉じたら、開く前にフォーカスのあった場所へ戻す（なければ本文）。 */
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    const origin = settingsOriginRef.current;
    settingsOriginRef.current = null;
    if (origin?.isConnected && origin !== document.body) origin.focus();
    else adapterRef.current?.focus();
  }, []);

  const toggleSettings = useCallback(() => {
    if (settingsOpen) closeSettings();
    else openSettings(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }, [settingsOpen, closeSettings, openSettings]);

  const toggleSidebar = useCallback(() => setPrefs((p) => ({ ...p, sidebarOpen: !p.sidebarOpen })), []);

  /** 重ねて表示中のサイドバーを閉じる（中の閉じるボタン・Esc から）。 */
  const closeSidebar = useCallback(() => {
    setPrefs((p) => ({ ...p, sidebarOpen: false }));
    adapterRef.current?.focus();
  }, []);

  const toggleRightPane = useCallback(() => setRightPaneWanted((v) => !v), []);

  /** 重ねて表示中の右ペインを閉じる（中の閉じるボタン・Esc から）。本文にフォーカスを戻す。 */
  const closeRightPane = useCallback(() => {
    setRightPaneWanted(false);
    adapterRef.current?.focus();
  }, []);

  const pickImage = useCallback(async () => {
    try {
      const path = await bridge.pickImagePath();
      if (path === null) return;
      const imageId = await bridge.importBackgroundImage(path);
      // 部品の設定の定義も渡す（渡さないと、部品の設定が保存の形から落ちる）。
      setPrefs((p) =>
        normalizePreferences({ ...p, background: { ...p.background, kind: 'image', imageId }, hideBackground: false }, plugins.settings),
      );
    } catch (e) {
      const message =
        e instanceof BridgeError && e.kind === 'invalid-input'
          ? '画像を取り込めませんでした。png・jpeg・webp の 20 MiB 以下の画像を選んでください。'
          : describeError(e);
      notify({ kind: 'error', message });
    }
  }, [bridge, notify, plugins]);

  // 自動非表示: ポインタが動いたら戻す。座標が変わらない通知（描画の変化に伴うものなど）は無視する。
  useEffect(() => {
    let x = -1;
    let y = -1;
    const onMove = (e: PointerEvent) => {
      if (e.clientX === x && e.clientY === y) return;
      x = e.clientX;
      y = e.clientY;
      reveal();
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [reveal]);

  const cycleRegion = useCallback(
    (direction: 1 | -1) => {
      // 競合バーは、表示中（conflictRef が付いているとき）だけ巡回に含める。
      const all: Array<{ el: HTMLElement | null; focus(): void }> = [
        { el: hostRef.current, focus: () => adapterRef.current?.focus() },
        { el: topbarRef.current, focus: () => firstFocusable(topbarRef.current)?.focus() },
        { el: conflictRef.current, focus: () => firstFocusable(conflictRef.current)?.focus() },
        { el: bottombarRef.current, focus: () => firstFocusable(bottombarRef.current)?.focus() },
      ];
      const regions = all.filter((r) => r.el !== null);
      const active = document.activeElement;
      const current = regions.findIndex((r) => active !== null && r.el?.contains(active));
      const next = regions[(Math.max(current, 0) + direction + regions.length) % regions.length];
      reveal();
      next?.focus();
    },
    [reveal],
  );

  const runCommand = useCallback(async (command: () => Promise<unknown>) => {
    await command();
    adapterRef.current?.focus();
  }, []);

  const openArticleSearch = useCallback(() => {
    if (explorer.getState().root) setArticleSearchOpen(true);
    else notify({ kind: 'info', message: '記事を検索するには、先にフォルダを開いてください。' });
  }, [explorer, notify]);

  // ショートカット。ダイアログ表示中などの多重実行は controller が止める。
  useEffect(() => {
    const mac = isMacPlatform();
    const onKeyDown = (e: KeyboardEvent) => {
      if (articleSearchOpen) return;
      // F6: 本文 → 上部バー → 競合バー（表示中のみ）→ 下部バー → 本文（Shift で逆順）。バーが隠れていても届く。
      if (e.key === 'F6' && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        cycleRegion(e.shiftKey ? -1 : 1);
        return;
      }
      const action = matchShortcut(e, mac);
      if (!action) {
        // 本体の固定のショートカットに合わなければ、部品のコマンドのショートカット。
        const command = plugins.findCommandByKey(e, mac);
        if (!command || !shouldRunPluginCommand(command, e.target)) return;
        e.preventDefault();
        command.run(commandContext);
        return;
      }
      if (action === 'articleSearch' && (settingsOpen || !bridge.readWikiDocument)) return;
      e.preventDefault();
      switch (action) {
        case 'articleSearch':
          openArticleSearch();
          break;
        case 'new':
          void runCommand(controller.newDocument);
          break;
        case 'open':
          void runCommand(controller.openDocument);
          break;
        case 'save':
          void runCommand(controller.save);
          break;
        case 'saveAs':
          void runCommand(controller.saveAs);
          break;
        case 'closeTab':
          void controller.closeTab().then((closed) => { if (closed) adapterRef.current?.focus(); });
          break;
        case 'nextTab':
          controller.activateRelative(1);
          adapterRef.current?.focus();
          break;
        case 'previousTab':
          controller.activateRelative(-1);
          adapterRef.current?.focus();
          break;
        case 'settings':
          toggleSettings();
          break;
        case 'sidebar':
          // 設定画面（モーダル）を開いている間は、後ろのレイアウトを動かさない。
          if (!settingsOpen) toggleSidebar();
          break;
        case 'rightPane':
          // 設定画面（モーダル）を開いている間と、部品のパネルが 1 つもないときは、何もしない。
          if (!settingsOpen && hasPanels) toggleRightPane();
          break;
        case 'fullscreen':
          bridge.toggleFullscreen().catch((err) => notify({ kind: 'error', message: describeError(err) }));
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bridge, controller, runCommand, toggleSettings, toggleSidebar, toggleRightPane, hasPanels, settingsOpen, articleSearchOpen, openArticleSearch, cycleRegion, notify, plugins, commandContext]);

  useEffect(() => {
    document.title = `${dirty ? '● ' : ''}${title} - Immersive Markdown Editor`;
  }, [dirty, title]);

  const dismissNotice = useCallback((id: number) => setNotice((n) => (n?.id === id ? null : n)), []);

  const choose = (choice: DiscardChoice) => {
    confirm?.resolve(choice);
    setConfirm(null);
  };

  const chooseTrash = (confirmed: boolean) => {
    trash?.resolve(confirmed);
    setTrash(null);
  };

  const chooseMoveConflict = (choice: MoveConflictChoice) => {
    moveConflict?.resolve(choice);
    setMoveConflict(null);
  };

  const chooseRecreate = (ok: boolean) => {
    recreate?.resolve(ok);
    setRecreate(null);
  };

  const chooseRecovery = (choice: RecoveryChoice) => {
    recovery?.resolve(choice);
    setRecovery(null);
    adapterRef.current?.focus();
  };

  const closeDiff = useCallback(() => {
    setDiffOpen(false);
    adapterRef.current?.focus();
  }, []);

  return (
    <div
      className="app"
      data-chrome={chromeHidden ? 'hidden' : 'visible'}
      data-theme-mode={theme}
      data-surface={prefs.surfaceWidth}
      data-sidebar={sidebarOpen ? 'open' : 'closed'}
      data-sidebar-mode={sidebarLayoutMode}
      data-right-pane={rightPaneOpen ? 'open' : 'closed'}
      data-right-pane-mode={rightPaneLayoutMode}
      data-conflict={isConflictBarVisible(external) ? 'true' : 'false'}
    >
      <CanvasBackground layer={canvas.layer} imageUrl={image.url} />
      <Sidebar
        open={sidebarOpen}
        mode={sidebarLayoutMode}
        explorer={explorer}
        explorerState={explorerState}
        currentPath={state.path}
        documentImages={bridge.documentImages}
        onCopyImageMarkdown={async (path) => {
          const active = controller.getState().path;
          const markup = active === null ? null : imageMarkdown(path, active);
          if (!markup) {
            notify({ kind: 'info', message: '画像のMarkdownをコピーするには、同じドライブに文書を保存して開いてください。' });
            return;
          }
          try {
            await bridge.writeClipboardText(markup);
            notify({ kind: 'info', message: '画像のMarkdownをコピーしました。本文に貼り付けられます。' });
          } catch (e) {
            notify({ kind: 'error', message: describeError(e) });
          }
        }}
        onOpenFile={(path) => void openFromExplorer(path)}
        onClose={closeSidebar}
        pluginMenuItems={pluginMenuItems}
      />
      <div className="workspace" data-testid="workspace">
        <div className="canvas-surface" data-testid="canvas-surface" aria-hidden="true" style={{ opacity: canvas.surfaceOpacity }} />
        <header className="topbar" ref={topbarRef} aria-label="上部バー" onFocus={reveal}>
          <button
            type="button"
            className="chrome-button icon-button"
            data-testid="sidebar-toggle"
            aria-label="サイドバー"
            aria-expanded={sidebarOpen}
            aria-controls={SIDEBAR_ID}
            title={`サイドバー（${isMacPlatform() ? '⌘B' : 'Ctrl+B'}）`}
            onClick={toggleSidebar}
          >
            <SidebarIcon />
          </button>
          <div className="document-tabs" role="tablist" aria-label="開いている文書">
            {documentTabs.map((tab, index) => (
              <button
                key={tab.id}
                id={tab.id}
                type="button"
                role="tab"
                className="document-tab"
                aria-selected={tab.id === activeTabId}
                aria-label={`${tab.title}${tab.dirty ? '、未保存の変更あり' : ''}`}
                tabIndex={tab.id === activeTabId ? 0 : -1}
                title={tab.path ?? tab.title}
                onClick={(event) => { controller.activate(tab.id); if (event.detail > 0) adapterRef.current?.focus(); }}
                onAuxClick={(event) => { if (event.button === 1) void controller.closeTab(tab.id); }}
                onKeyDown={(event) => {
                  const last = documentTabs.length - 1;
                  const next = event.key === 'ArrowRight' ? (index + 1) % documentTabs.length
                    : event.key === 'ArrowLeft' ? (index - 1 + documentTabs.length) % documentTabs.length
                    : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
                  if (next < 0) return;
                  event.preventDefault();
                  const target = documentTabs[next];
                  if (target) {
                    controller.activate(target.id);
                    requestAnimationFrame(() => document.getElementById(target.id)?.focus());
                  }
                }}
              >
                <span className="document-tab-label" data-testid={tab.id === activeTabId ? 'doc-title' : undefined}>{tab.title}</span>
                {tab.dirty && <span className="unsaved-mark" data-testid={tab.id === activeTabId ? 'unsaved-mark' : undefined} aria-hidden="true">●</span>}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="chrome-button icon-button tab-close-button"
            aria-label={`${title} を閉じる`}
            title={`タブを閉じる（${isMacPlatform() ? '⌘W' : 'Ctrl+W'}）`}
            onClick={() => void controller.closeTab().then((closed) => { if (closed) adapterRef.current?.focus(); })}
          >
            <CloseIcon />
          </button>
          <span className="topbar-spacer" />
          {bridge.readWikiDocument && (
            <button type="button" className="chrome-button" title={`記事を検索（${isMacPlatform() ? '⌘' : 'Ctrl'}+Shift+O）`} onClick={openArticleSearch}>
              記事を検索
            </button>
          )}
          <button
            type="button"
            className="chrome-button icon-button"
            data-testid="settings-button"
            aria-label="設定"
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            title={`設定（${isMacPlatform() ? '⌘,' : 'Ctrl+,'}）`}
            onClick={(e) => (settingsOpen ? closeSettings() : openSettings(e.currentTarget))}
          >
            <GearIcon />
          </button>
          {hasPanels && (
            <button
              type="button"
              className="chrome-button icon-button"
              data-testid="right-pane-toggle"
              aria-label="パネル"
              aria-expanded={rightPaneOpen}
              aria-controls={RIGHT_PANE_ID}
              title={`パネル（${isMacPlatform() ? '⌥⌘B' : 'Ctrl+Alt+B'}）`}
              onClick={toggleRightPane}
            >
              <RightPaneIcon />
            </button>
          )}
        </header>
        <ConflictBar
          external={external}
          regionRef={conflictRef}
          onShowDiff={() => setDiffOpen(true)}
          onReload={() => void runCommand(controller.reloadFromDisk)}
          onKeepMine={() => {
            controller.keepMine();
            adapterRef.current?.focus();
          }}
          onRecreate={() => void runCommand(controller.save)}
        />
        <div className="editor-panel" role="tabpanel" aria-labelledby={activeTabId}>
          <main className="editor-host" ref={hostRef} />
        </div>
        <footer className="bottombar" ref={bottombarRef} aria-label="下部バー" onFocus={reveal}>
          {/* 環境音のコントロールの置き場所（Phase 2）。いまは中身を作らない。 */}
          {bridge.syncDocumentRepository && explorerState.root && <RepositorySync
            key={explorerState.root}
            root={explorerState.root}
            unsaved={controller.hasUnsavedChanges()}
            run={async (remote) => {
              const path = explorerState.root!;
              if (controller.hasUnsavedChanges() || explorer.getState().root !== path) throw new Error('開いている文書をすべて保存し、同期するフォルダを開き直してください。');
              const result = await bridge.syncDocumentRepository!(path, remote);
              if (remote && explorer.getState().root === path && result === 'GitHubから変更を取り込みました。') {
                void explorer.refresh();
                void controller.checkExternal();
              }
              return result;
            }}
          />}
          {explorerState.root && <div className="wiki-related-details">
            <button type="button" className="chrome-button" aria-expanded={wikiPanel?.root === explorerState.root && wikiPanel?.origin === state.path} onClick={() => {
              if (wikiPanel?.root === explorerState.root && wikiPanel?.origin === state.path) setWikiPanel(undefined);
              else wikiRelated.current();
            }}>関連文書</button>
            {wikiPanel?.root === explorerState.root && wikiPanel?.origin === state.path && <section className="wiki-related-panel" aria-label="関連文書">
              <button type="button" className="chrome-button" onClick={() => setWikiPanel(undefined)}>閉じる</button>
              <h3>{wikiPanel.title}</h3>
              {wikiPanel.partial && <p>一部の文書を検索できませんでした。</p>}
              {!!wikiPanel.destinations?.length && <><h4>リンク先</h4><ul>{wikiPanel.destinations.map((file) => <li key={file.path}>
                <button type="button" className="chrome-button" onClick={() => { setWikiPanel(undefined); void openFromExplorer(file.path); }}>{file.key}</button>
              </li>)}</ul></>}
              {wikiPanel.destinations && <h4>このリンクを含む文書（{wikiPanel.files.length}件）</h4>}
              {wikiPanel.files.length ? <ul>{wikiPanel.files.map((file) => <li key={file.path}>
                {file.path === wikiPanel.origin ? <span aria-current="page">{file.key}（編集中）</span> : <button type="button" className="chrome-button" title={file.key} onClick={() => { setWikiPanel(undefined); void openFromExplorer(file.path); }}>{file.key}</button>}
              </li>)}</ul> : <p>関連文書が見つかりませんでした。</p>}
              {!!wikiPanel.missing.length && <><h4>未作成リンク</h4><ul>{wikiPanel.missing.map((name) => <li key={name}><button type="button" className="chrome-button" onClick={() => wikiCreate.current(name)}>「{name}」を作成</button></li>)}</ul></>}
            </section>}
          </div>}
          <div className="bottombar-slot" data-slot="ambient" />
          <span className="char-count" data-testid="char-count" tabIndex={0}>
            {characters.toLocaleString('ja-JP')} 文字
          </span>
        </footer>
        {articleSearchOpen && explorerState.root && <ArticleSearch key={explorerState.root} root={explorerState.root} bridge={bridge} onClose={() => setArticleSearchOpen(false)} onOpen={(result) => {
          void (async () => {
            if (controller.getState().path !== result.path && !await openFromExplorer(result.path)) return;
            if (result.line !== null) {
              const lines = controller.getState().text.split('\n');
              if (result.line <= lines.length) adapterRef.current?.goToLineStart(lines.slice(0, result.line - 1).join('\n').length + (result.line > 1 ? 1 : 0));
            } else adapterRef.current?.focus();
          })();
        }} />}
        <Toast notice={notice} layout={toast} onDismiss={dismissNotice} onCoveredHeight={setCoveredHeight} />
      </div>
      {hasPanels && (
        <RightPane open={rightPaneOpen} mode={rightPaneLayoutMode} onClose={closeRightPane}>
          <PluginPanels panels={pluginPanels} collapsed={collapsedPanels} onToggle={togglePanel} onActivate={activatePanelItem} />
        </RightPane>
      )}
      {settingsOpen && (
        <SettingsDialog
          prefs={prefs}
          mode={theme}
          contrast={canvas.contrast}
          lineChars={lineChars}
          imageStatus={image.status}
          settingsItems={plugins.settingsItems}
          hookScripts={bridge.documentImages && runHookScript ? { scripts: hookScripts, onChange: changeHookScript } : undefined}
          onChange={updatePrefs}
          onPickImage={() => void pickImage()}
          onClose={closeSettings}
          pluginPermissions={{
            decisions: permissionState.decisions,
            nameOf: (id) => plugins.records.find((r) => r.id === id)?.name ?? id,
            onRevoke: permissions.revoke,
          }}
        />
      )}
      {diskTextForDiff !== null && <DiffDialog mine={state.text} disk={diskTextForDiff} onClose={closeDiff} />}
      {confirm && <ConfirmDiscardDialog documentName={confirm.documentName} onChoose={choose} />}
      {recreate && <ConfirmRecreateDialog documentName={recreate.documentName} onChoose={chooseRecreate} />}
      {trash && <ConfirmTrashDialog target={trash.target} onChoose={chooseTrash} />}
      {moveConflict && <ConfirmMoveConflictDialog info={moveConflict.info} onChoose={chooseMoveConflict} />}
      {permissionState.prompt && <PermissionDialog prompt={permissionState.prompt} onChoose={permissions.answer} />}
      {recovery && (
        <RecoveryDialog
          documentName={draftTitle(recovery.draft, UNTITLED)}
          updatedAt={recovery.draft.updatedAt}
          others={recovery.others}
          onChoose={chooseRecovery}
        />
      )}
    </div>
  );
}

function SidebarIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4">
      <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="1.8" />
      <line x1="6" y1="2.7" x2="6" y2="13.3" />
    </svg>
  );
}

function RightPaneIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4">
      <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="1.8" />
      <line x1="10" y1="2.7" x2="10" y2="13.3" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M3 3l8 8M11 3l-8 8" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

/** 窓の幅（resize に追従）。 */
function useViewportWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

function firstFocusable(el: HTMLElement | null): HTMLElement | null {
  return el?.querySelector<HTMLElement>('button, [tabindex="0"]') ?? null;
}
