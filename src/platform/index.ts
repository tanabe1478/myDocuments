import type { DocumentBridge } from './DocumentBridge';

export type {
  BackgroundImageData,
  BridgeErrorKind,
  DiskState,
  DocumentBridge,
  Draft,
  DraftSummary,
  FolderEntry,
  FolderEntryKind,
  FolderListing,
  MoveConflict,
  OpenedDocument,
  SaveOptions,
  SaveOutcome,
  SaveResult,
  SessionInfo,
} from './DocumentBridge';
export { BridgeError, FOLDER_LISTING_LIMIT } from './DocumentBridge';
export { bridgeSpanName, instrumentBridge, MEASURED_BRIDGE_METHODS } from './instrument';

/**
 * 実行環境に合った DocumentBridge を返す。
 * __E2E__ は VITE_E2E=1 のビルドでだけ true。本番ビルドでは定数 false になり、
 * メモリ実装（./memory）は import ごと取り除かれる。
 */
export async function createBridge(): Promise<DocumentBridge> {
  if (__E2E__) {
    const { createMemoryBridge } = await import('./memory/memoryBridge');
    return createMemoryBridge();
  }
  const { createTauriBridge } = await import('./tauriBridge');
  const bridge = createTauriBridge();
  // 隔離の検証用のビルド（VITE_ISOLATION_PROBE=1）だけ。環境変数 MDE_PROBE_HANDOFF=1 の起動のとき、受け渡しの遅れを測る（ADR-008）。
  if (__ISOLATION_PROBE__) void import('./handoffProbe').then((m) => m.runHandoffProbe(bridge)).catch(() => {});
  return bridge;
}
