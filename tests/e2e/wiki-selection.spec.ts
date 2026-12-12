import { expect, type Page } from '@playwright/test';
import { docTitle, fileBytes, launch, redoKeys, test, utf8 } from './helpers';

const DOC = '/docs/selection.md';
const text = (page: Page) => page.evaluate(() => window.__mdeE2E!.editor!.getText());
const action = (page: Page) => page.getByRole('button', { name: '内部リンクにする' });

async function open(page: Page, body: string, path = DOC) {
  await launch(page, { files: { [path]: utf8(body) }, openPath: path, preferences: { theme: 'light' } });
  await page.keyboard.press('ControlOrMeta+o');
  await expect(docTitle(page)).toHaveText(path.split('/').pop()!);
  await page.locator('.cm-content').focus();
  await page.keyboard.press('ControlOrMeta+Home');
}

async function selectAll(page: Page) { await page.keyboard.press('ControlOrMeta+a'); }

async function dragFirstWord(page: Page, length: number) {
  const pos = await page.locator('.cm-line').first().evaluate((line, count) => {
    const node = line.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, count);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { left, right, y: top + height / 2 };
  }, length);
  await page.mouse.move(pos.left + 1, pos.y);
  await page.mouse.down();
  await page.mouse.move(pos.right, pos.y, { steps: 12 });
  await page.mouse.up();
}

test('mouse selection shows a clickable popup; link edits and undo/redo are preserved', async ({ page, platform }) => {
  await open(page, '集計の不整合 と別の話題');
  await dragFirstWord(page, '集計の不整合'.length);
  await expect(action(page)).toBeVisible();
  await action(page).click();
  await expect.poll(() => text(page)).toBe('[[集計の不整合]] と別の話題');
  await expect(action(page)).toBeHidden();
  expect(await fileBytes(page, DOC)).toEqual(utf8('集計の不整合 と別の話題'));
  expect(await fileBytes(page, '/docs/集計の不整合.md')).toBeNull();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => text(page)).toBe('集計の不整合 と別の話題');
  await page.keyboard.press(redoKeys(platform)[0]!);
  await expect.poll(() => text(page)).toBe('[[集計の不整合]] と別の話題');
});

test('backward keyboard selection, Escape, and shortcut preserve whitespace', async ({ page }) => {
  const body = '  関連する話題  ';
  await open(page, body);
  await page.keyboard.press('ControlOrMeta+End');
  for (let i = 0; i < body.length; i++) await page.keyboard.press('Shift+ArrowLeft');
  await expect(action(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(action(page)).toBeHidden();
  expect(await text(page)).toBe(body);
  await page.keyboard.press('ControlOrMeta+Alt+k');
  await expect.poll(() => text(page)).toBe('  [[関連する話題]]  ');
});

test('plain text supports explicit link creation without treating # as a tag', async ({ page }) => {
  await open(page, '本文', '/docs/selection.txt');
  await selectAll(page);
  await action(page).click();
  await expect.poll(() => text(page)).toBe('[[本文]]');
  await page.keyboard.type(' #topic');
  await expect(page.locator('[data-wiki-target]')).toHaveCount(1);
  expect(await text(page)).toBe('[[本文]] #topic');
});

test('selection can be collapsed without editing', async ({ page }) => {
  await open(page, '共有リンク');
  await selectAll(page);
  await expect(action(page)).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(action(page)).toBeHidden();
  expect(await text(page)).toBe('共有リンク');
});

test('does not offer a popup for text selected inside a code block', async ({ page }) => {
  await open(page, '```txt\nexample\n```');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
  for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => page.evaluate(() => window.__mdeE2E!.editor!.getSelection())).toMatchObject({ anchor: 7, head: 14 });
  await expect(action(page)).toBeHidden();
  await page.keyboard.press('ControlOrMeta+Alt+k');
  expect(await text(page)).toBe('```txt\nexample\n```');
});

for (const [label, body, path] of [
  ['multiline', 'first\nsecond', DOC],
  ['only spaces', '   ', DOC],
  ['existing wiki link', '[[既存リンク]]', DOC],
  ['inline code', '`example`', DOC],
] as const) {
  test(`does not convert ${label}`, async ({ page }) => {
    await open(page, body, path);
    await selectAll(page);
    await expect(action(page)).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Alt+k');
    expect(await text(page)).toBe(body);
  });
}
