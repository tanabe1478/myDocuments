import { useId, useState } from 'react';
import { HOOK_EVENTS, MAX_HOOK_SCRIPT_BYTES, type HookEvent, type HookScripts, type HookScript } from '../document/registeredHookScripts';

export interface HookScriptsSettingsProps {
  scripts: HookScripts;
  onChange(event: HookEvent, script: HookScript | undefined): void;
}

const caption: Record<HookEvent, string> = {
  beforeImageDrop: '画像の移動前',
  onDidImportImages: '画像の取り込み後',
};

function HookScriptSetting({ event, registered, onChange }: { event: HookEvent; registered?: HookScript; onChange: HookScriptsSettingsProps['onChange'] }) {
  const id = useId();
  const [pending, setPending] = useState<HookScript>();
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  async function select(file: File) {
    setPending(undefined);
    setError('');
    if (!/\.js$/i.test(file.name) || !file.size || file.size > MAX_HOOK_SCRIPT_BYTES || file.name.length > 255) {
      setError('32 KiB以下の空でない .js ファイルを選んでください。');
      return;
    }
    setReading(true);
    try {
      const source = await file.text();
      setPending({ filename: file.name, source });
    } catch { setError('スクリプトを読み込めませんでした。'); }
    finally { setReading(false); }
  }
  return <fieldset>
    <legend>{caption[event]}（{event}）</legend>
    <p className="hint">登録済み: {registered?.filename ?? 'なし'}</p>
    <label htmlFor={id}>JavaScriptファイルを選ぶ</label>
    <input type="file" id={id} accept=".js" disabled={reading} onChange={(e) => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      if (file) void select(file);
    }} />
    {pending && <button type="button" onClick={() => { onChange(event, pending); setPending(undefined); }}>{pending.filename} を登録</button>}
    {registered && <button type="button" onClick={() => { onChange(event, undefined); setPending(undefined); }}>登録を解除</button>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}

export function HookScriptsSettings({ scripts, onChange }: HookScriptsSettingsProps) {
  const id = useId();
  return <section className="settings-section" aria-labelledby={id}>
    <h3 id={id}>フック・イベント</h3>
    <p className="hint">イベントごとに実行する .js ファイルを登録できます。登録時の内容を使います。変更したら再登録してください。</p>
    {HOOK_EVENTS.map((event) => <HookScriptSetting key={event} event={event} registered={scripts[event]} onChange={onChange} />)}
  </section>;
}
