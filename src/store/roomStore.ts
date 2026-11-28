import type { GameRoom } from '../types/game.js';

export type RoomStoreErrorCode = 'ROOM_NOT_FOUND' | 'ROOM_BUSY';

export class RoomStoreError extends Error {
  readonly code: RoomStoreErrorCode;

  constructor(code: RoomStoreErrorCode) {
    super(code);
    this.name = 'RoomStoreError';
    this.code = code;
  }
}

export const DEFAULT_TURN_TIMEOUT_MS = 45_000;
export const DEFAULT_LOBBY_TIMEOUT_MS = 300_000;

/**
 * In-memory store for active UNO GameRooms with per-room mutex locking and watchdog timers.
 */
export class RoomStore {
  private readonly rooms = new Map<string, GameRoom>();
  private readonly lobbyTimers = new Map<string, NodeJS.Timeout>();

  getRoom(groupJid: string): GameRoom | undefined {
    return this.rooms.get(groupJid);
  }

  hasRoom(groupJid: string): boolean {
    return this.rooms.has(groupJid);
  }

  setRoom(room: GameRoom): void {
    const existing = this.rooms.get(room.groupJid);
    if (existing?.turnTimer && !room.turnTimer) {
      room.turnTimer = existing.turnTimer;
    }
    this.rooms.set(room.groupJid, room);
  }

  deleteRoom(groupJid: string): boolean {
    this.clearTurnTimer(groupJid);
    this.clearLobbyTimer(groupJid);
    return this.rooms.delete(groupJid);
  }

  listRooms(): GameRoom[] {
    return Array.from(this.rooms.values());
  }

  clearAllRooms(): void {
    for (const groupJid of this.rooms.keys()) {
      this.clearTurnTimer(groupJid);
      this.clearLobbyTimer(groupJid);
    }
    for (const timer of this.lobbyTimers.values()) {
      clearTimeout(timer);
    }
    this.lobbyTimers.clear();
    this.rooms.clear();
  }

  /**
   * Acquires the per-room `isProcessing` mutex lock, executes `fn`, and guarantees unlock in `finally`.
   */
  async withRoomLock<T>(
    groupJid: string,
    fn: (room: GameRoom) => Promise<T> | T,
  ): Promise<T> {
    const room = this.rooms.get(groupJid);
    if (!room) {
      throw new RoomStoreError('ROOM_NOT_FOUND');
    }
    if (room.isProcessing) {
      throw new RoomStoreError('ROOM_BUSY');
    }

    room.isProcessing = true;
    try {
      return await fn(room);
    } finally {
      room.isProcessing = false;
      const latest = this.rooms.get(groupJid);
      if (latest) {
        latest.isProcessing = false;
      }
    }
  }

  /**
   * Starts (or restarts) the 45-second AFK watchdog timer for the current turn.
   */
  startTurnTimer(
    groupJid: string,
    onTimeout: (groupJid: string, playerJid: string) => Promise<void> | void,
    timeoutMs?: number,
  ): void {
    this.clearTurnTimer(groupJid);

    const room = this.rooms.get(groupJid);
    if (!room || room.status !== 'PLAYING') {
      return;
    }

    const effectiveTimeout =
      timeoutMs ?? (Number(process.env.TURN_TIMEOUT_MS) || DEFAULT_TURN_TIMEOUT_MS);

    room.turnTimer = setTimeout(() => {
      const latest = this.rooms.get(groupJid);
      if (!latest) {
        return;
      }
      latest.turnTimer = undefined;
      if (latest.status !== 'PLAYING') {
        return;
      }
      const currentPlayer = latest.players[latest.turnIndex];
      if (!currentPlayer) {
        return;
      }
      void Promise.resolve(onTimeout(groupJid, currentPlayer.jid)).catch(() => {
        // Prevent unhandled rejection from timer callback
      });
    }, effectiveTimeout);
  }

  clearTurnTimer(groupJid: string): void {
    const room = this.rooms.get(groupJid);
    if (room?.turnTimer) {
      clearTimeout(room.turnTimer);
      room.turnTimer = undefined;
    }
  }

  /**
   * Starts (or restarts) the lobby inactivity timeout (default 5 minutes).
   */
  startLobbyTimer(
    groupJid: string,
    onTimeout: (groupJid: string) => Promise<void> | void,
    timeoutMs?: number,
  ): void {
    this.clearLobbyTimer(groupJid);

    const room = this.rooms.get(groupJid);
    if (!room || room.status !== 'LOBBY') {
      return;
    }

    const effectiveTimeout =
      timeoutMs ?? (Number(process.env.LOBBY_TIMEOUT_MS) || DEFAULT_LOBBY_TIMEOUT_MS);

    const timer = setTimeout(() => {
      this.lobbyTimers.delete(groupJid);
      const latest = this.rooms.get(groupJid);
      if (!latest || latest.status !== 'LOBBY') {
        return;
      }
      void Promise.resolve(onTimeout(groupJid)).catch(() => {
        // Prevent unhandled rejection from timer callback
      });
    }, effectiveTimeout);

    this.lobbyTimers.set(groupJid, timer);
  }

  clearLobbyTimer(groupJid: string): void {
    const timer = this.lobbyTimers.get(groupJid);
    if (timer) {
      clearTimeout(timer);
      this.lobbyTimers.delete(groupJid);
    }
  }
}

export const roomStore = new RoomStore();
