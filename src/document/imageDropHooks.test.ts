import { expect, it, vi } from 'vitest';
import { createImageDropHooks } from './imageDropHooks';
import { parseHookScripts, readImageDropPlan } from './registeredHookScripts';

it('runs one opt-in asynchronous policy and discards a proposal after unregistering it', async () => {
  const hooks = createImageDropHooks();
  const context = { target: 'file', documentName: '会議.md' } as const;
  const policy = vi.fn(async () => ({ stem: '会議', subfolder: 'images', insert: true }));
  expect(await hooks.beforeImageDrop(context)).toBeUndefined();
  const off = hooks.registerBeforeImageDrop(policy);
  expect(() => hooks.registerBeforeImageDrop(policy)).toThrow();
  expect(await hooks.beforeImageDrop(context)).toEqual({ stem: '会議', subfolder: 'images', insert: true });
  expect(policy).toHaveBeenCalledWith(context);
  const pending = hooks.beforeImageDrop(context);
  off();
  expect(await pending).toBeUndefined();
  expect(await hooks.beforeImageDrop(context)).toBeUndefined();
});

it('notifies observers of final basenames and failures without giving one observer control over others', () => {
  const hooks = createImageDropHooks();
  const observer = vi.fn();
  hooks.onDidImportImages(() => { throw new Error('observer failure'); });
  const unsubscribe = hooks.onDidImportImages(observer);
  const event = { target: 'editor', filenames: ['note_002.png'], failed: 1 } as const;
  hooks.didImportImages(event);
  expect(observer).toHaveBeenCalledWith(event);
  expect(Object.isFrozen(observer.mock.calls[0]?.[0]?.filenames)).toBe(true);
  unsubscribe();
  hooks.didImportImages(event);
  expect(observer).toHaveBeenCalledTimes(1);
});

it('only accepts known registration events and validates proposals before native operations', () => {
  const script = { filename: 'hook.js', source: '() => null' };
  expect(parseHookScripts(JSON.stringify({ beforeImageDrop: script, unknown: script }))).toEqual({ beforeImageDrop: script });
  expect(readImageDropPlan({ subfolder: 'images', stem: '会議', insert: true })).toEqual({ subfolder: 'images', stem: '会議', insert: true });
  expect(readImageDropPlan({ stem: 'diagram2', numbering: 'dash' })).toMatchObject({ stem: 'diagram2', numbering: 'dash' });
  for (const value of [{ numbering: 'dash' }, { numbering: 'path' }, { subfolder: '../secret' }, { stem: 'C:\\something' }, { insert: 'true' }, { exec: 'anything' }]) {
    expect(() => readImageDropPlan(value)).toThrow();
  }
});
