import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoom, joinRoom, startGame } from '../src/engine/unoEngine.js';
import {
  DEFAULT_TURN_TIMEOUT_MS,
  RoomStore,
  RoomStoreError,
} from '../src/store/roomStore.js';

describe('RoomStore & Watchdog Timer (Milestone 3)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stores, retrieves, lists, and deletes rooms cleanly', () => {
    const store = new RoomStore();
    const room = createRoom('group1@g.us', 'host@s.whatsapp.net', 'Host');
    store.setRoom(room);

    expect(store.hasRoom('group1@g.us')).toBe(true);
    expect(store.getRoom('group1@g.us')?.hostJid).toBe('host@s.whatsapp.net');
    expect(store.listRooms()).toHaveLength(1);

    expect(store.deleteRoom('group1@g.us')).toBe(true);
    expect(store.hasRoom('group1@g.us')).toBe(false);
    expect(store.listRooms()).toHaveLength(0);
  });

  it('withRoomLock rejects concurrent access with ROOM_BUSY and releases lock in finally', async () => {
    const store = new RoomStore();
    const room = createRoom('group1@g.us', 'host@s.whatsapp.net', 'Host');
    store.setRoom(room);

    let releaseFirst!: () => void;
    const firstLockPromise = store.withRoomLock('group1@g.us', async (lockedRoom) => {
      expect(lockedRoom.isProcessing).toBe(true);
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      return 'first-done';
    });

    await expect(
      store.withRoomLock('group1@g.us', () => 'second'),
    ).rejects.toThrow(RoomStoreError);

    await expect(
      store.withRoomLock('group1@g.us', () => 'second'),
    ).rejects.toThrow('ROOM_BUSY');

    releaseFirst();
    await expect(firstLockPromise).resolves.toBe('first-done');
    expect(store.getRoom('group1@g.us')?.isProcessing).toBe(false);

    // Verify lock is also released when callback throws or replaces the room object
    await expect(
      store.withRoomLock('group1@g.us', (current) => {
        store.setRoom({ ...current, updatedAt: Date.now() });
        throw new Error('BOOM');
      }),
    ).rejects.toThrow('BOOM');

    expect(store.getRoom('group1@g.us')?.isProcessing).toBe(false);
  });

  it('startTurnTimer fires onTimeout after 45 seconds and resets on restart or clear', () => {
    vi.useFakeTimers();
    const store = new RoomStore();
    let room = createRoom('group1@g.us', 'p0@s.whatsapp.net', 'P0');
    room = joinRoom(room, 'p1@s.whatsapp.net', 'P1');
    room = startGame(room, () => 0.1);
    store.setRoom(room);

    const onTimeout = vi.fn();
    store.startTurnTimer('group1@g.us', onTimeout);

    vi.advanceTimersByTime(DEFAULT_TURN_TIMEOUT_MS - 1000);
    expect(onTimeout).not.toHaveBeenCalled();

    // Restart timer before expiry -> resets the 45s countdown
    store.startTurnTimer('group1@g.us', onTimeout);
    vi.advanceTimersByTime(2000);
    expect(onTimeout).not.toHaveBeenCalled();

    vi.advanceTimersByTime(DEFAULT_TURN_TIMEOUT_MS - 2000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(onTimeout).toHaveBeenCalledWith(
      'group1@g.us',
      room.players[room.turnIndex].jid,
    );
  });

  it('clearTurnTimer and deleteRoom prevent scheduled timeout from firing', () => {
    vi.useFakeTimers();
    const store = new RoomStore();
    let room = createRoom('group1@g.us', 'p0@s.whatsapp.net', 'P0');
    room = joinRoom(room, 'p1@s.whatsapp.net', 'P1');
    room = startGame(room, () => 0.1);
    store.setRoom(room);

    const onTimeout = vi.fn();
    store.startTurnTimer('group1@g.us', onTimeout);
    store.clearTurnTimer('group1@g.us');

    vi.advanceTimersByTime(DEFAULT_TURN_TIMEOUT_MS + 5000);
    expect(onTimeout).not.toHaveBeenCalled();

    store.startTurnTimer('group1@g.us', onTimeout);
    store.deleteRoom('group1@g.us');
    vi.advanceTimersByTime(DEFAULT_TURN_TIMEOUT_MS + 5000);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});
