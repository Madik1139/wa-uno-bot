import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionStore, SessionStoreError } from '../../src/core/sessionStore.js';

interface DummySession {
  value: number;
  isProcessing: boolean;
}

describe('SessionStore', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stores, retrieves, lists, and deletes sessions cleanly', () => {
    const store = new SessionStore<DummySession>();
    expect(store.has('g1')).toBe(false);

    store.set('g1', { value: 1, isProcessing: false });
    expect(store.has('g1')).toBe(true);
    expect(store.get('g1')?.value).toBe(1);
    expect(store.list()).toHaveLength(1);

    expect(store.delete('g1')).toBe(true);
    expect(store.has('g1')).toBe(false);
  });

  it('enforces per-session mutex lock and releases in finally even on throw', async () => {
    const store = new SessionStore<DummySession>();
    store.set('g1', { value: 10, isProcessing: false });

    await expect(
      store.withLock('missing', () => 1),
    ).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND' });

    let releaseInner!: () => void;
    const lockPromise = store.withLock('g1', async (session) => {
      expect(session.isProcessing).toBe(true);
      await new Promise<void>((resolve) => {
        releaseInner = resolve;
      });
      return session.value + 5;
    });

    await expect(
      store.withLock('g1', () => 99),
    ).rejects.toBeInstanceOf(SessionStoreError);
    await expect(
      store.withLock('g1', () => 99),
    ).rejects.toMatchObject({ code: 'SESSION_BUSY' });

    releaseInner();
    expect(await lockPromise).toBe(15);
    expect(store.get('g1')?.isProcessing).toBe(false);

    await expect(
      store.withLock('g1', () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(store.get('g1')?.isProcessing).toBe(false);
  });

  it('manages named timers and clears them on delete or clearAll', () => {
    vi.useFakeTimers();
    const store = new SessionStore<DummySession>();
    store.set('g1', { value: 1, isProcessing: false });

    const cb1 = vi.fn();
    const cb2 = vi.fn();
    store.setTimer('g1', 'turn', 1000, cb1);
    store.setTimer('g1', 'turn', 2000, cb2);

    vi.advanceTimersByTime(1000);
    expect(cb1).not.toHaveBeenCalled();
    expect(cb2).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(cb2).toHaveBeenCalledTimes(1);

    const cb3 = vi.fn();
    store.setTimer('g1', 'idle', 1000, cb3);
    store.delete('g1');
    vi.advanceTimersByTime(5000);
    expect(cb3).not.toHaveBeenCalled();
  });
});
