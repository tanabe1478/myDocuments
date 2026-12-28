import { useCallback, useEffect, useRef, useState } from 'react';

const AUTO_INTERVAL = 3 * 60_000;
const AFTER_SAVE_DELAY = 10_000;
const keyFor = (root: string) => `mydocuments.repositorySync.v1:${root}`;

export function RepositorySync({ root, run, unsaved }: { root: string; run(expectedRemote?: string): Promise<string>; unsaved: boolean }) {
  const [pending, setPending] = useState<string>();
  const [remote, setRemote] = useState(() => {
    try { return localStorage.getItem(keyFor(root)) ?? undefined; } catch { return undefined; }
  });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [paused, setPaused] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const latest = useRef({ run, unsaved, remote, paused });
  latest.current = { run, unsaved, remote, paused };

  const sync = useCallback(async (target: string | undefined, automatic = false) => {
    const current = latest.current;
    if (busyRef.current || (automatic && (current.paused || current.remote !== target))) return;
    if (current.unsaved) {
      if (!automatic) setMessage('文書を保存してから同期してください。');
      return;
    }
    if (!automatic) { setMessage(''); setFailed(false); }
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await current.run(target);
      if (target) {
        latest.current.paused = false;
        setPaused(false);
        setFailed(false);
        setPending(undefined);
        setMessage(automatic && result === 'すでに同期されています。' ? '' : result);
      } else setPending(result);
    } catch (error) {
      setFailed(true);
      if (target && latest.current.remote === target) {
        latest.current.paused = true;
        setPaused(true);
      }
      setMessage(error instanceof Error ? error.message : '同期できませんでした。');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!remote) return;
    const startup = window.setTimeout(() => void sync(remote, true), 0);
    const interval = window.setInterval(() => void sync(remote, true), AUTO_INTERVAL);
    return () => { window.clearTimeout(startup); window.clearInterval(interval); };
  }, [remote, sync]);

  const previouslyUnsaved = useRef(false);
  useEffect(() => {
    if (unsaved) { previouslyUnsaved.current = true; return; }
    if (!previouslyUnsaved.current) return;
    previouslyUnsaved.current = false;
    if (!remote) return;
    const timer = window.setTimeout(() => void sync(remote, true), AFTER_SAVE_DELAY);
    return () => window.clearTimeout(timer);
  }, [remote, sync, unsaved]);

  function remember(target: string | undefined) {
    try {
      if (target) localStorage.setItem(keyFor(root), target);
      else localStorage.removeItem(keyFor(root));
    } catch { setMessage('自動同期の設定を保存できませんでした。'); return; }
    latest.current.remote = target;
    latest.current.paused = false;
    setRemote(target);
    setPaused(false);
    setPending(undefined);
    setFailed(false);
    setMessage(target ? '自動同期を有効にしました。' : '自動同期をオフにしました。');
  }

  const status = busy ? '同期中…' : paused ? '同期停止' : failed ? '同期エラー' : remote ? (unsaved ? '保存待ち' : '自動同期オン') : '自動同期オフ';
  return <div className="repository-sync">
    <details className="repository-sync-details">
      <summary className="chrome-button" title={message || 'GitHub同期の状態と設定'}>
        <span>GitHub</span> <span role="status">{status}<span className="repository-sync-announcement">{message && `。${message}`}</span></span>
      </summary>
      <div className="repository-sync-panel">
        {message && <p>{message}</p>}
        {remote ? <>
          <p>同期先: {remote}</p>
          <p>起動時と3分ごとに同期します。文書を保存したあとも少し待って同期します。</p>
          <button type="button" className="chrome-button" disabled={busy} onClick={() => remember(undefined)}>自動同期をオフ</button>
        </> : pending ? <>
          <p>同期先: {pending}</p>
          <p>自動同期をオンにすると、保存済みの文書・画像と未送信コミットをこのリポジトリへ送ります。信頼できる同期先か確認してください。</p>
          <button type="button" className="chrome-button" disabled={busy} onClick={() => remember(pending)}>自動同期をオン</button>
          <button type="button" className="chrome-button" disabled={busy} onClick={() => void sync(pending)}>今回だけ同期</button>
          <button type="button" className="chrome-button" disabled={busy} onClick={() => setPending(undefined)}>キャンセル</button>
        </> : <button type="button" className="chrome-button" disabled={busy} onClick={() => void sync(undefined)}>同期先を確認</button>}
      </div>
    </details>
    {remote && <button type="button" className="chrome-button" disabled={busy} onClick={() => void sync(remote)}>今すぐ同期</button>}
  </div>;
}
