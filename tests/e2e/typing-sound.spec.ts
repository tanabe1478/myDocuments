import path from 'node:path';
import { expect, type CDPSession, type Page } from '@playwright/test';
import { docTitle, launch, test, unsavedMark, utf8 } from './helpers';

// R9: 同梱の部品「タイピング音」。キーを押すたびに打鍵音を鳴らす（既定はオフ）。R10: 音色（キーボード、タイプライター）。
// R23（ADR-008）: 鳴らすのは本体（Rust）のネイティブの音だけ。Web Audio はなくなった。e2e のビルドのメモリ bridge には、ネイティブの音の代わり
// （記録するだけ。seed の nativeSound）を持たせる。ここで確かめるのは、画面の側が本体へ頼む内容（素材を渡す、鳴らすキーだけ種類と音量と音色を頼む、
// オフで閉じる）と、設定画面、入力が変わらないこと。間引き、素材の選び方、揺れ、鳴り始めの位置など、鳴らし方の数値は Rust の cargo test が見る。
// 実際の音（本体の出力、スピーカー）は、このテストでは確かめられない（未確認）。ネイティブがない環境と、失敗したときは、typing-sound-native.spec.ts が見る。

const DOC = '/docs/sound.md';

interface NativeRecord {
  loads: Array<{ set: string; sizes: number[] }>;
  plays: Array<{ kind: string; volume: string; set: string; sentAt: number }>;
  releases: number;
}
interface Probe {
  fetches: number;
  fetchedTimbres: string[];
  unavailable: number;
}
const EMPTY_PROBE: Probe = { fetches: 0, fetchedTimbres: [], unavailable: 0 };

const dialog = (page: Page) => page.getByRole('dialog', { name: '設定' });
const probe = (page: Page) => page.evaluate(() => (window as unknown as { __mdeE2ETypingSound?: Probe }).__mdeE2ETypingSound ?? null);
const native = (page: Page) => page.evaluate(() => window.__mdeE2E!.nativeSound as NativeRecord);
const plays = async (page: Page) => (await native(page)).plays;
const soundRadios = (page: Page) => dialog(page).getByTestId('settings-sound');
const savedPreferences = (page: Page) => page.evaluate(() => window.__mdeE2E!.savedPreferences.at(-1) as Record<string, unknown> | undefined);
const text = (page: Page) => page.evaluate(() => window.__mdeE2E!.editor!.getText());

async function launchWith(page: Page, body = '', preferences: Record<string, unknown> = {}): Promise<void> {
  await launch(page, { files: { [DOC]: utf8(body) }, openPath: DOC, nativeSound: {}, preferences: { theme: 'light', autoHideChrome: false, ...preferences } });
  await page.keyboard.press('ControlOrMeta+o');
  await expect(docTitle(page)).toHaveText('sound.md');
}

/** 本文にフォーカスして、末尾へ。 */
async function focusEnd(page: Page): Promise<void> {
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
}

/** 素材を本体へ渡し終えるまで待つ（渡す前のキーは、要求にならない）。count は、渡した音色の数。 */
async function loaded(page: Page, count = 1): Promise<void> {
  await expect.poll(async () => (await native(page)).loads.length).toBe(count);
}

/** 素材の WAV の fetch（ネットワークの要求）を、ファイル名で記録する。launchWith の前に呼ぶ。 */
function recordWavRequests(page: Page): string[] {
  const names: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('.wav')) names.push(path.basename(url.pathname));
  });
  return names;
}
const isKeyboardWav = (name: string) => /^keypress-\d{3}-/.test(name);
const isTypewriterWav = (name: string) => /^typewriter-[1-8]-/.test(name);

test.describe('設定画面 (Q1)', () => {
  test('「執筆の補助」に「タイピング音」（既定オフ）、新しい「音」の節に音量（小・中・大、既定は中）がある', async ({ page }) => {
    await launchWith(page);
    await page.keyboard.press('ControlOrMeta+,');
    await expect(dialog(page)).toBeVisible();

    const check = dialog(page).getByRole('checkbox', { name: 'タイピング音' });
    await expect(check).not.toBeChecked();
    // 「執筆の補助」の枠の中の、最後の項目。
    const aids = dialog(page).locator('fieldset', { has: page.locator('legend', { hasText: '執筆の補助' }) });
    await expect(aids.getByRole('checkbox')).toHaveCount(4);
    await expect(aids.getByRole('checkbox').last()).toHaveAccessibleName('タイピング音');

    const sound = dialog(page).getByTestId('settings-sound');
    await expect(sound.getByRole('heading', { name: '音' })).toBeVisible();
    await expect(sound.getByRole('radio')).toHaveCount(5);
    // 音色（キーボード、タイプライター）が、音量（小・中・大）の前。
    await expect(sound.locator('legend')).toHaveText(['タイピング音の音色', 'タイピング音の大きさ']);
    await expect(sound.getByRole('radio').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).resolves.toEqual(['keyboard', 'typewriter', 'low', 'medium', 'high']);
    await expect(sound.getByRole('radio', { name: 'キーボード' })).toBeChecked();
    await expect(sound.getByRole('radio', { name: 'タイプライター' })).not.toBeChecked();
    await expect(sound.getByRole('radio', { name: '小' })).not.toBeChecked();
    await expect(sound.getByRole('radio', { name: '中' })).toBeChecked();
    await expect(sound.getByRole('radio', { name: '大' })).not.toBeChecked();
    // 節の並び: 外観、編集、音、診断（診断は R14 で最後に足した節）。
    await expect(dialog(page).locator('.settings-section h3')).toHaveText(['外観', '編集', '音', '診断']);
  });

  test('チェックと音量を操作すると保存され、再読み込み（起動し直し）のあとも残る', async ({ page }) => {
    await launchWith(page);
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).check();
    await dialog(page).getByTestId('settings-sound').getByRole('radio', { name: '大' }).check();
    await expect.poll(() => savedPreferences(page)).toMatchObject({ typingSound: true, typingSoundVolume: 'high' });
    const saved = (await savedPreferences(page))!;
    // 保存の形は、ほかの部品の設定と同じ（最上位の真偽値と文字列）。
    expect(saved.typingSound).toBe(true);
    expect(saved.typingSoundVolume).toBe('high');

    // 起動し直し: メモリ bridge は、同じタブでの再読み込みで、保存した設定を読み直す。
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await page.keyboard.press('ControlOrMeta+,');
    await expect(dialog(page).getByRole('checkbox', { name: 'タイピング音' })).toBeChecked();
    await expect(dialog(page).getByTestId('settings-sound').getByRole('radio', { name: '大' })).toBeChecked();
    // 音色は触っていないので、既定のキーボードのまま保存されている。
    await expect(dialog(page).getByTestId('settings-sound').getByRole('radio', { name: 'キーボード' })).toBeChecked();
    expect(saved.typingSoundTimbre ?? 'keyboard').toBe('keyboard');
    // オンで起動したので、素材の読み込みが始まり、本体へ渡している。
    await expect.poll(async () => (await probe(page))!.fetches).toBe(1);
    await loaded(page);
  });

  test('音量は「小」に変えても保存され、オフのままなら素材も取らず、本体にも頼まない', async ({ page }) => {
    await launchWith(page);
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByTestId('settings-sound').getByRole('radio', { name: '小' }).check();
    await expect.poll(() => savedPreferences(page)).toMatchObject({ typingSound: false, typingSoundVolume: 'low' });
    await page.keyboard.press('Escape');
    await focusEnd(page);
    await page.keyboard.type('abc');
    expect(await probe(page)).toEqual(EMPTY_PROBE);
    expect(await native(page)).toMatchObject({ loads: [], plays: [], releases: 0 });
  });

  test('ショートカットでは、タイピング音は切り替わらない（タイプライターモードの Mod+Shift+T は、これまでどおり切り替わる）', async ({ page }) => {
    await launchWith(page);
    // どのキーの組み合わせも、タイピング音のオンには結びつかない。
    await page.keyboard.press('ControlOrMeta+Shift+S');
    await page.keyboard.press('ControlOrMeta+t');
    await expect.poll(async () => (await savedPreferences(page))?.typingSound ?? false).toBe(false);
    // タイプライターモード（Mod+Shift+T）は、これまでどおり切り替わる。
    await page.keyboard.press('ControlOrMeta+Shift+T');
    await expect.poll(() => savedPreferences(page)).toMatchObject({ typewriterMode: true });
    expect(await probe(page)).toEqual(EMPTY_PROBE);
    expect((await native(page)).plays).toEqual([]);
  });
});

test.describe('本体への要求 (Q3)', () => {
  test('オフの間は、キーを押しても素材の fetch も本体への呼び出しもない', async ({ page }) => {
    await launchWith(page, 'a');
    expect(await probe(page)).toEqual(EMPTY_PROBE);
    await focusEnd(page);
    for (const key of ['b', 'Enter', 'Backspace', 'Tab', 'Delete', ' ']) await page.keyboard.press(key);
    await page.keyboard.type('日本語');
    expect(await probe(page)).toEqual(EMPTY_PROBE);
    expect(await native(page)).toMatchObject({ loads: [], plays: [], releases: 0 });
  });

  test('オンで起動すると素材（キーボードの 10 個）を 1 度だけ本体へ渡し、鳴らすキー 1 回につき要求が 1 回', async ({ page }) => {
    await launchWith(page, '', { typingSound: true });
    await expect.poll(async () => (await probe(page))!.fetches).toBe(1);
    await loaded(page);
    expect((await native(page)).loads).toEqual([{ set: 'keyboard', sizes: expect.any(Array) }]);
    expect((await native(page)).loads[0]!.sizes).toHaveLength(10);
    expect(await plays(page)).toEqual([]);

    await focusEnd(page);
    for (const key of ['a', 'b', ' ', 'Backspace', 'Delete', 'Tab']) await page.keyboard.press(key);
    await expect.poll(async () => (await plays(page)).length).toBe(6);
    // 1 つのキーにつき 1 つ。種類は key、音量は既定の中、音色は既定のキーボード。
    for (const p of await plays(page)) expect([p.kind, p.volume, p.set]).toEqual(['key', 'medium', 'keyboard']);
    expect((await native(page)).loads).toHaveLength(1);
  });

  test('鳴らさないキー（修飾キーだけ、Cmd/Ctrl のショートカット、矢印などの移動、Escape、ファンクション）は要求を出さない', async ({ page }) => {
    await launchWith(page, 'abc\ndef', { typingSound: true });
    await loaded(page);
    await focusEnd(page);
    for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'ArrowLeft', 'ArrowUp', 'Home', 'End', 'PageUp', 'Escape', 'F7', 'ControlOrMeta+a', 'ControlOrMeta+ArrowLeft', 'Shift+ArrowRight']) {
      await page.keyboard.press(key);
    }
    expect(await plays(page)).toEqual([]);
    // そのあとでも、文字は 1 回ずつ要求になる。
    await page.keyboard.press('z');
    await expect.poll(async () => (await plays(page)).length).toBe(1);
  });

  test('Enter は種類 enter で頼む（少し低い音にするのは本体の側）', async ({ page }) => {
    await launchWith(page, 'abc', { typingSound: true });
    await loaded(page);
    await focusEnd(page);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await plays(page)).map((p) => p.kind)).toEqual(['enter']);
  });

  test('音量の段階（小・中・大）が、頼む内容の音量に出る。変えた次のキーから効く', async ({ page }) => {
    await launchWith(page, '', { typingSound: true });
    await loaded(page);
    for (const [label, volume] of [['小', 'low'], ['中', 'medium'], ['大', 'high']] as const) {
      await page.keyboard.press('ControlOrMeta+,');
      await dialog(page).getByTestId('settings-sound').getByRole('radio', { name: label }).check();
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toHaveCount(0);
      await focusEnd(page);
      const before = (await plays(page)).length;
      await page.keyboard.press('a');
      await expect.poll(async () => (await plays(page)).length).toBe(before + 1);
      expect((await plays(page)).at(-1)!.volume).toBe(volume);
    }
  });

  test('設定画面でオンにすると素材の読み込みと本体への受け渡しが始まり、オフにすると本体に閉じるよう頼み、以降の要求は出ない', async ({ page }) => {
    await launchWith(page, 'a');
    expect(await probe(page)).toEqual(EMPTY_PROBE);
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).check();
    await expect.poll(async () => (await probe(page))!.fetches).toBe(1);
    await loaded(page);
    await page.keyboard.press('Escape');
    await focusEnd(page);
    await page.keyboard.press('a');
    await expect.poll(async () => (await plays(page)).length).toBe(1);

    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).uncheck();
    await expect.poll(async () => (await native(page)).releases).toBe(1);
    await page.keyboard.press('Escape');
    await focusEnd(page);
    await page.keyboard.press('b');
    await page.keyboard.press('Enter');
    expect(await plays(page)).toHaveLength(1);
    // もう一度オンにすると、素材を本体へ渡し直す。fetch は取り直さない（読み込み済み）。
    await page.keyboard.press('ControlOrMeta+,');
    await dialog(page).getByRole('checkbox', { name: 'タイピング音' }).check();
    await loaded(page, 2);
    expect((await probe(page))!.fetches).toBe(1);
  });
});

test.describe('音色（キーボード、タイプライター）(R10)', () => {
  const pickTimbre = async (page: Page, label: 'キーボード' | 'タイプライター') => {
    await page.keyboard.press('ControlOrMeta+,');
    await expect(dialog(page)).toBeVisible();
    await soundRadios(page).getByRole('radio', { name: label }).check();
    // 閉じるボタンで閉じる（WebKit は、ラジオをクリックしてもフォーカスが移らず、Escape が設定画面に届かない）。
    await page.getByTestId('settings-close').click();
    await expect(dialog(page)).toHaveCount(0);
    await focusEnd(page);
  };

  test('音色のラジオを操作すると保存され、再読み込み（起動し直し）のあとも残る。知らない保存値はキーボードに戻る', async ({ page }) => {
    await launchWith(page);
    await page.keyboard.press('ControlOrMeta+,');
    await soundRadios(page).getByRole('radio', { name: 'タイプライター' }).check();
    await expect.poll(() => savedPreferences(page)).toMatchObject({ typingSound: false, typingSoundTimbre: 'typewriter' });
    await expect(soundRadios(page).getByRole('radio', { name: 'キーボード' })).not.toBeChecked();
    // オフのままなので、音色を変えても素材は読まない。
    expect(await probe(page)).toEqual(EMPTY_PROBE);
    expect((await native(page)).loads).toEqual([]);

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    await page.keyboard.press('ControlOrMeta+,');
    await expect(soundRadios(page).getByRole('radio', { name: 'タイプライター' })).toBeChecked();
    await soundRadios(page).getByRole('radio', { name: 'キーボード' }).check();
    await expect.poll(() => savedPreferences(page)).toMatchObject({ typingSoundTimbre: 'keyboard' });
  });

  test('保存値が知らない値（型違いを含む）のときはキーボード（素材もキーボードを読む）', async ({ page }) => {
    const wavs = recordWavRequests(page);
    await launchWith(page, '', { typingSound: true, typingSoundTimbre: 'piano' });
    await expect.poll(async () => (await probe(page))!.fetches).toBe(1);
    expect((await probe(page))!.fetchedTimbres).toEqual(['keyboard']);
    await page.keyboard.press('ControlOrMeta+,');
    await expect(soundRadios(page).getByRole('radio', { name: 'キーボード' })).toBeChecked();
    await expect.poll(() => wavs.filter(isKeyboardWav).length).toBe(10);
    expect(wavs.filter(isTypewriterWav)).toEqual([]);
  });

  test('オフの間は、音色が何でも、素材の fetch（ネットワーク）も本体への呼び出しもない', async ({ page }) => {
    const wavs = recordWavRequests(page);
    await launchWith(page, 'a', { typingSoundTimbre: 'typewriter' });
    await focusEnd(page);
    for (const key of ['b', 'Enter', 'Backspace', ' ']) await page.keyboard.press(key);
    await pickTimbre(page, 'キーボード');
    await pickTimbre(page, 'タイプライター');
    await page.keyboard.press('c');
    expect(await probe(page)).toEqual(EMPTY_PROBE);
    expect(await native(page)).toMatchObject({ loads: [], plays: [], releases: 0 });
    expect(wavs).toEqual([]);
  });

  test('タイプライターで起動すると、タイプライターの素材 8 個だけを fetch して本体へ渡し、鳴らすキー 1 回につき要求が 1 回（音色は typewriter）', async ({ page }) => {
    const wavs = recordWavRequests(page);
    await launchWith(page, '', { typingSound: true, typingSoundTimbre: 'typewriter' });
    await expect.poll(async () => (await probe(page))!.fetches).toBe(1);
    expect((await probe(page))!.fetchedTimbres).toEqual(['typewriter']);
    await expect.poll(() => wavs.filter(isTypewriterWav).length).toBe(8);
    expect(new Set(wavs.filter(isTypewriterWav)).size).toBe(8);
    expect(wavs.filter(isKeyboardWav)).toEqual([]);
    await loaded(page);
    expect((await native(page)).loads[0]!.set).toBe('typewriter');
    expect((await native(page)).loads[0]!.sizes).toHaveLength(8);

    await focusEnd(page);
    for (const key of ['a', 'b', ' ', 'Backspace', 'Delete', 'Tab', 'Enter']) await page.keyboard.press(key);
    await expect.poll(async () => (await plays(page)).length).toBe(7);
    const all = await plays(page);
    expect(all.map((p) => p.kind)).toEqual(['key', 'key', 'key', 'key', 'key', 'key', 'enter']);
    for (const p of all) expect([p.set, p.volume]).toEqual(['typewriter', 'medium']);
    expect((await probe(page))!.fetches).toBe(1);
  });

  test('オン（キーボード）で使ってから設定画面でタイプライターを選ぶと、そのときにタイプライターの素材だけを読む。キーボードに戻すと、読み直さず、キーボードで頼む', async ({ page }) => {
    const wavs = recordWavRequests(page);
    await launchWith(page, '', { typingSound: true });
    await expect.poll(async () => (await probe(page))!.fetches).toBe(1);
    await expect.poll(() => wavs.length).toBe(10);
    await loaded(page);
    await focusEnd(page);
    await page.keyboard.press('a');
    await expect.poll(async () => (await plays(page)).map((p) => p.set)).toEqual(['keyboard']);

    // タイプライターへ: そのとき、タイプライターの 8 個だけを読む（キーボードは読み直さない）。
    await pickTimbre(page, 'タイプライター');
    await expect.poll(async () => (await probe(page))!.fetches).toBe(2);
    expect((await probe(page))!.fetchedTimbres).toEqual(['keyboard', 'typewriter']);
    await expect.poll(() => wavs.length).toBe(18);
    expect(wavs.slice(10).every(isTypewriterWav)).toBe(true);
    expect(new Set(wavs.slice(10)).size).toBe(8);
    // 本体へ渡し終えてから、頼む音色が typewriter になる（渡す前のキーは、要求にならない）。
    await loaded(page, 2);
    expect((await native(page)).loads.map((l) => l.set)).toEqual(['keyboard', 'typewriter']);
    for (const key of ['b', 'c', 'd']) await page.keyboard.press(key);
    await expect.poll(async () => (await plays(page)).slice(1).map((p) => p.set)).toEqual(['typewriter', 'typewriter', 'typewriter']);

    // キーボードに戻す: 読み直さず、渡し直さず、キーボードで頼む。
    await pickTimbre(page, 'キーボード');
    for (const key of ['e', 'f', 'g']) await page.keyboard.press(key);
    await expect.poll(async () => (await plays(page)).slice(4).map((p) => p.set)).toEqual(['keyboard', 'keyboard', 'keyboard']);
    expect((await probe(page))!.fetches).toBe(2);
    expect((await native(page)).loads).toHaveLength(2);
    expect(wavs).toHaveLength(18);
  });
});

test.describe('入力は変わらない (Q2)', () => {
  test('入力した文字と Backspace がそのまま入る（オンのとき）', async ({ page }) => {
    await launchWith(page, '', { typingSound: true });
    await loaded(page);
    await focusEnd(page);
    await page.keyboard.press('Backspace');
    await page.keyboard.type('hello, 世界');
    expect(await text(page)).toBe('hello, 世界');
    await page.keyboard.press('Backspace');
    expect(await text(page)).toBe('hello, 世');
    await expect(unsavedMark(page)).toBeVisible();
  });

  test('Enter でリストの項目が続き、続けて書いた文字が新しい項目に入る（オンのとき）', async ({ page }) => {
    await launchWith(page, '- 一つ目\n  - 入れ子', { typingSound: true });
    await loaded(page);
    await focusEnd(page);
    await page.keyboard.press('Enter');
    expect(await text(page)).toBe('- 一つ目\n  - 入れ子\n  - ');
    await page.keyboard.type('次');
    expect(await text(page)).toBe('- 一つ目\n  - 入れ子\n  - 次');
    // Enter はリストの継続が処理しても、鳴らす要求は出る（1 回）。
    await expect.poll(async () => (await plays(page)).filter((p) => p.kind === 'enter').length).toBe(1);
  });

  test('ショートカット（保存、設定画面）の振る舞いは変わらず、要求も出ない', async ({ page }) => {
    await launchWith(page, '', { typingSound: true });
    await loaded(page);
    await focusEnd(page);
    // 日本語の文字は、Playwright が keydown なしで入れる。ここは、keydown の出る文字で打つ。
    await page.keyboard.type('save it');
    await expect(unsavedMark(page)).toBeVisible();
    await expect.poll(async () => (await plays(page)).length).toBe(7);
    await page.keyboard.press('ControlOrMeta+s');
    await expect(unsavedMark(page)).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+,');
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    expect((await plays(page)).length).toBe(7);
    expect(await page.evaluate(() => window.__mdeE2E!.readFile('/docs/sound.md'))).toEqual(utf8('save it'));
  });

  test('日本語入力: 変換中の keydown（key が Process、keyCode が 229）は 1 回の要求になり、変換と確定は壊れない', async ({ page }) => {
    await launchWith(page, '前。', { typingSound: true });
    await loaded(page);
    await focusEnd(page);
    const client: CDPSession = await page.context().newCDPSession(page);

    // 変換中のキー: 実ブラウザの IME が送る keydown（Process、229）を、CDP で本物のキーイベントとして送る。
    await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', code: 'KeyN', windowsVirtualKeyCode: 229 });
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'n', code: 'KeyN', windowsVirtualKeyCode: 78 });
    await expect.poll(async () => (await plays(page)).length).toBe(1);
    expect((await plays(page))[0]).toMatchObject({ kind: 'key', set: 'keyboard' });

    for (const reading of ['に', 'にほ', 'にほん', 'にほんご']) {
      await client.send('Input.imeSetComposition', { text: reading, selectionStart: reading.length, selectionEnd: reading.length });
      expect(await text(page)).toBe(`前。${reading}`);
    }
    await client.send('Input.insertText', { text: '日本語' });
    expect(await text(page)).toBe('前。日本語');
    // 変換の操作そのもの（imeSetComposition、insertText）は keydown ではないので、要求にならない。
    expect((await plays(page)).length).toBe(1);
  });
});
