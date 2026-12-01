import { expect, type Page } from '@playwright/test';
import { docTitle, launch, test, utf8 } from './helpers';

// ADR-008: タイピング音を、本体（Rust）のネイティブの音で鳴らす。e2e のビルドのメモリ bridge には、ネイティブの音の代わり（記録するだけ）を、
// seed の nativeSound を書いたときだけ持たせる。ここで確かめるのは、画面の側の選び方（ネイティブがあればネイティブ、なければ Web Audio、
// 失敗したら Web Audio に切り替えてログに書く）と、素材を 1 度だけ渡すこと、オフで閉じること。実際の音（Rust、OS の出力）は、このテストでは確かめられない。
// Playwright の chromium は --mute-audio で起動する（Web Audio に切り替わる場合も、音は出ない）。
// 所要時間を抑えるため、ホストの OS（chromium）と Windows の偽装（chromium-windows）だけで動かす。

test.beforeEach(({}, testInfo) => {
  test.skip(['chromium-mac', 'chromium-linux'].includes(testInfo.project.name), 'chromium と chromium-windows だけ');
});

const DOC = '/docs/native.md';
const dialog = (page: Page) => page.getByRole('dialog', { name: '設定' });

interface NativeRecord {
  loads: Array<{ set: string; sizes: number[] }>;
  plays: Array<{ kind: string; volume: string; set: string; sentAt: number }>;
  releases: number;
  failLoad: boolean;
  failPlay: boolean;
}
const native = (page: Page) => page.evaluate(() => window.__mdeE2E!.nativeSound as NativeRecord | null);
const webProbe = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mdeE2ETypingSound?: { fetches: number; contexts: number; decoded: number; requests: unknown[] } }).__mdeE2ETypingSound ?? null);
const text = (page: Page) => page.evaluate(() => window.__mdeE2E!.editor!.getText());
const logEntries = (page: Page) => page.evaluate(() => window.__mdeE2E!.logging.entries.filter((e) => e.source === 'typing-sound'));

async function launchWith(page: Page, options: { nativeSound?: { failLoad?: boolean; failPlay?: boolean }; preferences?: Record<string, unknown> } = {}): Promise<void> {
  await launch(page, {
    files: { [DOC]: utf8('') },
    openPath: DOC,
    ...(options.nativeSound ? { nativeSound: options.nativeSound } : {}),
    preferences: { theme: 'light', autoHideChrome: false, typingSound: true, ...options.preferences },
  });
  await page.keyboard.press('ControlOrMeta+o');
  await expect(docTitle(page)).toHaveText('native.md');
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
}

/** 間引きは Rust の側（ここでは記録するだけ）なので、画面の側は、鳴らすキーのたびに頼む。間は空けなくてよい。 */
const type = (page: Page, keys: string) => page.keyboard.type(keys);

test.describe('ネイティブの音がある（Tauri の窓と同じ構成）', () => {
  test('選んでいる音色の素材を 1 度だけ渡し、Web Audio は使わない', async ({ page }) => {
    await launchWith(page, { nativeSound: {} });
    await expect.poll(async () => (await native(page))!.loads.length).toBe(1);
    const state = (await native(page))!;
    expect(state.loads[0]!.set).toBe('keyboard');
    expect(state.loads[0]!.sizes).toHaveLength(10);
    expect(state.loads[0]!.sizes.every((n) => n > 1000)).toBe(true);
    // Web Audio（控え）は、素材の fetch の記録も AudioContext もない。
    expect(await webProbe(page)).toMatchObject({ contexts: 0, decoded: 0 });
    expect((await webProbe(page))!.requests).toEqual([]);
    // 鳴らすキーを打っても、渡し直さない。
    await type(page, 'abc');
    expect((await native(page))!.loads).toHaveLength(1);
  });

  test('鳴らすキーだけ、種類と音量と音色を頼む（Enter は enter、移動やショートカットは頼まない）', async ({ page }) => {
    await launchWith(page, { nativeSound: {}, preferences: { typingSoundVolume: 'high' } });
    await expect.poll(async () => (await native(page))!.loads.length).toBe(1);
    await type(page, 'ab');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Shift');
    await expect.poll(async () => (await native(page))!.plays.length).toBe(4);
    const plays = (await native(page))!.plays;
    expect(plays.map((p) => [p.kind, p.volume, p.set])).toEqual([
      ['key', 'high', 'keyboard'],
      ['key', 'high', 'keyboard'],
      ['enter', 'high', 'keyboard'],
      ['key', 'high', 'keyboard'],
    ]);
    // 本体が受け取るまでの遅れを測るための時刻が、UNIX 時間のミリ秒で添えられている。
    for (const p of plays) expect(Math.abs(p.sentAt - Date.now())).toBeLessThan(60_000);
    // 文字の入力は、音の有無に関わらず通る。
    expect(await text(page)).toBe('ab');
  });

  test('音色を切り替えると、その音色の素材だけを 1 度渡し、戻っても渡し直さない', async ({ page }) => {
    await launchWith(page, { nativeSound: {} });
    await expect.poll(async () => (await native(page))!.loads.length).toBe(1);
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByTestId('settings-sound').getByRole('radio', { name: 'タイプライター' }).check();
    await expect.poll(async () => (await native(page))!.loads.map((l) => l.set)).toEqual(['keyboard', 'typewriter']);
    expect((await native(page))!.loads[1]!.sizes).toHaveLength(8);
    await dialog(page).getByTestId('settings-sound').getByRole('radio', { name: 'キーボード' }).check();
    await dialog(page).getByTestId('settings-sound').getByRole('radio', { name: 'タイプライター' }).check();
    await page.keyboard.press('Escape');
    await page.locator('.cm-content').click();
    await type(page, 'z');
    await expect.poll(async () => (await native(page))!.plays.map((p) => p.set)).toEqual(['typewriter']);
    expect((await native(page))!.loads).toHaveLength(2);
  });

  test('オフにすると本体に閉じるよう頼み、オフの間は何も頼まない。オンに戻すと素材を渡し直す', async ({ page }) => {
    await launchWith(page, { nativeSound: {} });
    await expect.poll(async () => (await native(page))!.loads.length).toBe(1);
    expect((await native(page))!.releases).toBe(0);
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).uncheck();
    await expect.poll(async () => (await native(page))!.releases).toBe(1);
    await page.keyboard.press('Escape');
    await page.locator('.cm-content').click();
    await type(page, 'abc');
    expect((await native(page))!.plays).toEqual([]);
    expect((await native(page))!.loads).toHaveLength(1);
    expect(await webProbe(page)).toMatchObject({ fetches: 0, contexts: 0 });
    // オンに戻す。
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).check();
    await expect.poll(async () => (await native(page))!.loads.length).toBe(2);
    await page.keyboard.press('Escape');
    await page.locator('.cm-content').click();
    await type(page, 'd');
    await expect.poll(async () => (await native(page))!.plays.length).toBe(1);
  });

  test('設定がオフのまま起動したら、素材の取得も本体への呼び出しもない', async ({ page }) => {
    await launchWith(page, { nativeSound: {}, preferences: { typingSound: false } });
    await type(page, 'abc');
    const state = (await native(page))!;
    expect([state.loads.length, state.plays.length, state.releases]).toEqual([0, 0, 0]);
    expect(await webProbe(page)).toEqual({ fetches: 0, fetchedTimbres: [], contexts: 0, decoded: 0, decodedTimbres: [], decodedOffsets: {}, decodedCount: 0, requests: [] });
  });
});

test.describe('ネイティブの音がない、または失敗した', () => {
  test('ネイティブの音がない環境（Web のビルド）では、Web Audio で素材を取得して鳴らす（これまでどおり）', async ({ page }) => {
    await launchWith(page);
    expect(await native(page)).toBeNull();
    await expect.poll(async () => (await webProbe(page))!.fetches).toBe(1);
    await type(page, 'a');
    await expect.poll(async () => (await webProbe(page))!.contexts).toBe(1);
  });

  test('鳴らす要求が失敗したら Web Audio に切り替え、ログに理由を書く。切り替えは 1 回で、入力は止まらない', async ({ page }) => {
    await launchWith(page, { nativeSound: {}, preferences: { appLog: true } });
    await expect.poll(async () => (await native(page))!.loads.length).toBe(1);
    expect((await webProbe(page))!.contexts).toBe(0);
    await page.evaluate(() => {
      window.__mdeE2E!.nativeSound!.failPlay = true;
    });
    await type(page, 'a');
    await expect.poll(async () => (await native(page))!.releases).toBe(1);
    await type(page, 'b');
    await expect.poll(async () => (await webProbe(page))!.contexts).toBe(1);
    expect(await text(page)).toBe('ab');
    // 以降は Web Audio で鳴らす（素材のデコードのあと）。ネイティブには頼まない。
    await expect.poll(async () => (await webProbe(page))!.decoded).toBe(1);
    const playsAfterSwitch = (await native(page))!.plays.length;
    await page.waitForTimeout(50);
    await type(page, 'c');
    await expect.poll(async () => (await webProbe(page))!.requests.length).toBeGreaterThan(0);
    expect((await native(page))!.plays).toHaveLength(playsAfterSwitch);
    expect((await native(page))!.releases).toBe(1);
    await expect
      .poll(async () => (await logEntries(page)).filter((e) => e.event === 'native.fallback').map((e) => ({ level: e.level, reason: e.data?.reason, error: e.data?.error, kind: e.data?.error_kind })))
      .toEqual([{ level: 'warn', reason: 'play-failed', error: 'BridgeError', kind: 'io' }]);
  });

  test('素材を渡せなかったときも、Web Audio に切り替える', async ({ page }) => {
    await launchWith(page, { nativeSound: { failLoad: true }, preferences: { appLog: true } });
    await expect.poll(async () => (await webProbe(page))!.fetches).toBe(1);
    await expect
      .poll(async () => (await logEntries(page)).filter((e) => e.event === 'native.fallback').map((e) => ({ reason: e.data?.reason, kind: e.data?.error_kind })))
      .toEqual([{ reason: 'load-failed', kind: 'invalid-input' }]);
    await type(page, 'a');
    await expect.poll(async () => (await webProbe(page))!.contexts).toBe(1);
    expect((await native(page))!.plays).toEqual([]);
  });

  test('切り替えたあと、設定をオフにしてオンに戻すと、ネイティブをもう一度試す', async ({ page }) => {
    await launchWith(page, { nativeSound: { failPlay: true } });
    await expect.poll(async () => (await native(page))!.loads.length).toBe(1);
    await type(page, 'a');
    // 失敗した要求の返事で切り替わる（本体に閉じるよう頼む）。次のキーから Web Audio。
    await expect.poll(async () => (await native(page))!.releases).toBe(1);
    await type(page, 'x');
    await expect.poll(async () => (await webProbe(page))!.contexts).toBe(1);
    await page.evaluate(() => {
      window.__mdeE2E!.nativeSound!.failPlay = false;
    });
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).uncheck();
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).check();
    await expect.poll(async () => (await native(page))!.loads.length).toBe(2);
    await page.keyboard.press('Escape');
    await page.locator('.cm-content').click();
    await type(page, 'b');
    await expect.poll(async () => (await native(page))!.plays.length).toBe(1);
  });
});
