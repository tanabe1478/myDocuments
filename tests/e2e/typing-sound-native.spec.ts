import { expect, type Page } from '@playwright/test';
import { docTitle, launch, test, utf8 } from './helpers';

// ADR-008（R23）: タイピング音は、本体（Rust）のネイティブの音だけで鳴らす。Web Audio の控えはない。e2e のビルドのメモリ bridge には、ネイティブの音の
// 代わり（記録するだけ）を、seed の nativeSound を書いたときだけ持たせる。ここで確かめるのは、画面の側の動き: ネイティブがあれば、素材を 1 度だけ渡し、
// 鳴らすキーだけ頼み、オフで閉じる。ネイティブがなければ（ブラウザ、偽のネイティブなしの e2e）、設定がオンでも何もしない。失敗しても Web Audio に切り替えない。
// 実際の音（Rust、OS の出力）は、このテストでは確かめられない。出力を開けないときの待ちと開き直しは、Rust の cargo test が見る。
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
const probe = (page: Page) => page.evaluate(() => (window as unknown as { __mdeE2ETypingSound?: { fetches: number; fetchedTimbres: string[]; unavailable: number } }).__mdeE2ETypingSound ?? null);
/** Web Audio が使われていないことの見張り（ページを開く前に入れる）。AudioContext が作られたら数える。 */
async function countAudioContexts(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & { __audioCreated: number };
    w.__audioCreated = 0;
    for (const name of ['AudioContext', 'webkitAudioContext']) {
      const Real = w[name] as (new (...args: unknown[]) => unknown) | undefined;
      if (!Real) continue;
      w[name] = function (...args: unknown[]) {
        w.__audioCreated += 1;
        return new Real(...args);
      };
    }
  });
}
const audioCreated = (page: Page) => page.evaluate(() => (window as unknown as { __audioCreated: number }).__audioCreated);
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
    await countAudioContexts(page);
    await launchWith(page, { nativeSound: {} });
    await expect.poll(async () => (await native(page))!.loads.length).toBe(1);
    const state = (await native(page))!;
    expect(state.loads[0]!.set).toBe('keyboard');
    expect(state.loads[0]!.sizes).toHaveLength(10);
    expect(state.loads[0]!.sizes.every((n) => n > 1000)).toBe(true);
    expect(await probe(page)).toEqual({ fetches: 1, fetchedTimbres: ['keyboard'], unavailable: 0 });
    // 鳴らすキーを打っても、渡し直さない。AudioContext は作られない。
    await type(page, 'abc');
    await expect.poll(async () => (await native(page))!.plays.length).toBe(3);
    expect((await native(page))!.loads).toHaveLength(1);
    expect(await audioCreated(page)).toBe(0);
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
    expect(await probe(page)).toMatchObject({ fetches: 1 });
    // オンに戻す。素材は取り直さず、本体へ渡し直す。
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
    expect(await probe(page)).toEqual({ fetches: 0, fetchedTimbres: [], unavailable: 0 });
  });
});

test.describe('ネイティブの音がない環境（ブラウザ、偽のネイティブを持たせない e2e）', () => {
  test('設定がオンでも、素材を取らず、鳴らさず、AudioContext も作らず、native.unavailable を 1 度だけ書く', async ({ page }) => {
    await countAudioContexts(page);
    const wavs: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('.wav')) wavs.push(request.url());
    });
    await launchWith(page, { preferences: { appLog: true } });
    expect(await native(page)).toBeNull();
    await expect.poll(async () => (await probe(page))!.unavailable).toBe(1);
    await type(page, 'abc');
    await page.keyboard.press('Enter');
    expect(await text(page)).toBe('abc\n');
    // 設定のオフとオンを繰り返しても、音色を選び直しても、同じ。
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).uncheck();
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).check();
    await dialog(page).getByTestId('settings-sound').getByRole('radio', { name: 'タイプライター' }).check();
    await page.keyboard.press('Escape');
    await page.locator('.cm-content').click();
    await type(page, 'd');
    await page.waitForTimeout(1500);
    expect(wavs).toEqual([]);
    expect(await probe(page)).toEqual({ fetches: 0, fetchedTimbres: [], unavailable: 1 });
    expect(await audioCreated(page)).toBe(0);
    expect((await logEntries(page)).map((e) => [e.level, e.event])).toEqual([['info', 'native.unavailable']]);
  });

  test('設定の画面は、ネイティブがなくても、そのまま使える（隠さない）', async ({ page }) => {
    await launchWith(page);
    await page.keyboard.press('ControlOrMeta+,');
    await expect(dialog(page).getByRole('checkbox', { name: 'タイピング音' })).toBeChecked();
    await expect(dialog(page).getByTestId('settings-sound').getByRole('radio')).toHaveCount(5);
    await dialog(page).getByTestId('settings-sound').getByRole('radio', { name: '大' }).check();
    await expect.poll(() => page.evaluate(() => window.__mdeE2E!.savedPreferences.at(-1))).toMatchObject({ typingSoundVolume: 'high' });
  });

  test('設定がオフのまま起動したら、native.unavailable も書かない', async ({ page }) => {
    await launchWith(page, { preferences: { appLog: true, typingSound: false } });
    await type(page, 'abc');
    await page.waitForTimeout(1200);
    expect(await logEntries(page)).toEqual([]);
    expect(await probe(page)).toEqual({ fetches: 0, fetchedTimbres: [], unavailable: 0 });
  });
});

test.describe('ネイティブの音が失敗した（Web Audio に切り替えない）', () => {
  test('鳴らす要求が失敗し続けても、切り替えず、閉じるよう頼まず、始まりを 1 度だけ書く。戻ったら、何回目で戻ったかを 1 度書く', async ({ page }) => {
    await countAudioContexts(page);
    await launchWith(page, { nativeSound: {}, preferences: { appLog: true } });
    await expect.poll(async () => (await native(page))!.loads.length).toBe(1);
    await page.evaluate(() => {
      window.__mdeE2E!.nativeSound!.failPlay = true;
    });
    await type(page, 'abc');
    await expect.poll(async () => (await logEntries(page)).filter((e) => e.event === 'native.play-failed').map((e) => ({ level: e.level, error: e.data?.error, kind: e.data?.error_kind }))).toEqual([
      { level: 'warn', error: 'BridgeError', kind: 'io' },
    ]);
    await type(page, 'de');
    await page.waitForTimeout(300);
    expect((await logEntries(page)).filter((e) => e.event === 'native.play-failed')).toHaveLength(1);
    expect((await native(page))!.releases).toBe(0);
    expect(await text(page)).toBe('abcde');
    await page.evaluate(() => {
      window.__mdeE2E!.nativeSound!.failPlay = false;
    });
    await type(page, 'f');
    await expect.poll(async () => (await logEntries(page)).filter((e) => e.event === 'native.recovered').map((e) => e.data)).toEqual([{ what: 'play', attempts: 6 }]);
    // 戻ったら、また頼む。素材は取り直さず、渡し直さない。
    await type(page, 'g');
    await expect.poll(async () => (await native(page))!.plays.length).toBe(2);
    expect((await native(page))!.loads).toHaveLength(1);
    expect(await audioCreated(page)).toBe(0);
    expect((await probe(page))!.fetches).toBe(1);
  });

  test('素材を渡せなかったときも、切り替えず、始まりを 1 度書く。設定のオフとオンで、もう一度渡す', async ({ page }) => {
    await countAudioContexts(page);
    await launchWith(page, { nativeSound: { failLoad: true }, preferences: { appLog: true } });
    await expect
      .poll(async () => (await logEntries(page)).filter((e) => e.event === 'native.load-failed').map((e) => ({ timbre: e.data?.timbre, kind: e.data?.error_kind })))
      .toEqual([{ timbre: 'keyboard', kind: 'invalid-input' }]);
    await type(page, 'abc');
    expect((await native(page))!.plays).toEqual([]);
    expect((await native(page))!.loads).toEqual([]);
    expect(await audioCreated(page)).toBe(0);
    await page.evaluate(() => {
      window.__mdeE2E!.nativeSound!.failLoad = false;
    });
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).uncheck();
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).check();
    await expect.poll(async () => (await native(page))!.loads.length).toBe(1);
    await page.keyboard.press('Escape');
    await page.locator('.cm-content').click();
    await type(page, 'd');
    await expect.poll(async () => (await native(page))!.plays.length).toBe(1);
    expect((await logEntries(page)).filter((e) => e.event === 'native.load-failed')).toHaveLength(1);
  });
});
