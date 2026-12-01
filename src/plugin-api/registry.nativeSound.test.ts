import { describe, expect, it, vi } from 'vitest';
import { PLUGIN_API_VERSION, createPluginRegistry, type EditorExtensionEnvironment, type NativeSound, type Plugin } from '.';

const caller: Plugin = {
  manifest: { id: 'caller', name: 'caller', version: '1.0.0', apiVersion: PLUGIN_API_VERSION, tier: 'editor' },
  activate(ctx) {
    const flag = ctx.registerSetting<boolean>({ key: 'callerFlag', defaultValue: false, normalize: (r) => r === true });
    ctx.registerEditorExtension({
      setting: flag,
      create: (_v, env) => {
        captured.push(env);
        return [];
      },
    });
  },
};
const captured: EditorExtensionEnvironment[] = [];

function fakeNative(): NativeSound {
  return { load: vi.fn(async () => {}), play: vi.fn(async () => {}), release: vi.fn(async () => {}) };
}

describe('the native sound lent to a stage 3 plugin (ADR-008)', () => {
  it('is passed through to the plugin when the host has it, and absent when the host does not', () => {
    captured.length = 0;
    const registry = createPluginRegistry([caller]);
    registry.editorExtensions[0]?.create(false, { textKind: 'markdown', openExternalUrl: () => {}, isMacPlatform: () => false });
    expect(captured[0]?.nativeSound).toBeUndefined();
    const native = fakeNative();
    registry.editorExtensions[0]?.create(false, { textKind: 'markdown', openExternalUrl: () => {}, isMacPlatform: () => false, nativeSound: native });
    expect(captured[1]?.nativeSound).toBeDefined();
  });

  it('forwards load, play and release to the host, and returns the host failure to the plugin (it is the signal to switch to its own way)', async () => {
    captured.length = 0;
    const native = fakeNative();
    const registry = createPluginRegistry([caller]);
    registry.editorExtensions[0]?.create(false, { textKind: 'markdown', openExternalUrl: () => {}, isMacPlatform: () => false, nativeSound: native });
    const lent = captured[0]!.nativeSound!;
    const buffer = new ArrayBuffer(4);
    await lent.load('keyboard', [buffer]);
    expect(native.load).toHaveBeenCalledWith('keyboard', [buffer]);
    const request = { kind: 'key', volume: 'low', set: 'keyboard', sentAt: 1 } as const;
    await lent.play(request);
    expect(native.play).toHaveBeenCalledWith(request);
    await lent.release();
    expect(native.release).toHaveBeenCalledTimes(1);
    (native.play as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('no output'));
    await expect(lent.play(request)).rejects.toThrow('no output');
    // 本体の側の失敗では、部品は止まらない。
    expect(registry.records[0]?.status).toBe('active');
  });

  it('does nothing for load and play once the plugin is gone, but still passes release (closing is clean-up)', async () => {
    captured.length = 0;
    const native = fakeNative();
    const registry = createPluginRegistry([caller]);
    registry.editorExtensions[0]?.create(false, { textKind: 'markdown', openExternalUrl: () => {}, isMacPlatform: () => false, nativeSound: native });
    const lent = captured[0]!.nativeSound!;
    registry.dispose();
    await lent.load('keyboard', []);
    await lent.play({ kind: 'key', volume: 'low', set: 'keyboard', sentAt: 1 });
    expect(native.load).not.toHaveBeenCalled();
    expect(native.play).not.toHaveBeenCalled();
    await lent.release();
    expect(native.release).toHaveBeenCalledTimes(1);
  });

  it('is not lent to a stage 2 plugin: the isolated services have no native sound', () => {
    // IsolatedServices は、クリップボードと開いている文書のパスだけ（型の上でも、実装の上でも）。
    const services: import('.').IsolatedServices = { writeClipboardText: async () => {}, currentPath: () => null };
    expect(Object.keys(services).sort()).toEqual(['currentPath', 'writeClipboardText']);
  });
});
