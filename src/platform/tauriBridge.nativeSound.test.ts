import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_command: string, _args?: unknown) => undefined as unknown);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (command: string, args?: unknown) => invoke(command, args) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

const { createTauriBridge, encodeBase64 } = await import('./tauriBridge');

beforeEach(() => invoke.mockClear());

describe('the native sound of the Tauri bridge (ADR-008)', () => {
  it('encodes bytes as base64 (small and large)', () => {
    expect(encodeBase64(new TextEncoder().encode('RIFF').buffer as ArrayBuffer)).toBe('UklGRg==');
    const big = new Uint8Array(100_000).map((_, i) => i % 251);
    const decoded = Uint8Array.from(atob(encodeBase64(big.buffer)), (c) => c.charCodeAt(0));
    expect(decoded).toEqual(big);
  });

  it('hands the sounds over once with the Rust argument names (timbre, sounds as base64)', async () => {
    const native = createTauriBridge().nativeSound!;
    await native.load('typewriter', [new TextEncoder().encode('ab').buffer as ArrayBuffer, new TextEncoder().encode('c').buffer as ArrayBuffer]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('typing_sound_load', { timbre: 'typewriter', sounds: ['YWI=', 'Yw=='] });
  });

  it('asks to play with only a few small values, and does not wait for a result beyond the call itself', async () => {
    const native = createTauriBridge().nativeSound!;
    await native.play({ kind: 'enter', volume: 'high', set: 'keyboard', sentAt: 1_700_000_000_123.5 });
    expect(invoke).toHaveBeenCalledWith('typing_sound_key', { kind: 'enter', volume: 'high', timbre: 'keyboard', sentAt: 1_700_000_000_123.5 });
  });

  it('closes with no arguments, and turns a Rust error into a rejection (the plugin switches to its own way)', async () => {
    const native = createTauriBridge().nativeSound!;
    await native.release();
    expect(invoke).toHaveBeenLastCalledWith('typing_sound_release', undefined);
    invoke.mockRejectedValueOnce({ kind: 'io', message: 'native output unavailable' });
    await expect(native.play({ kind: 'key', volume: 'low', set: 'keyboard', sentAt: 1 })).rejects.toMatchObject({ name: 'BridgeError', kind: 'io' });
  });
});
