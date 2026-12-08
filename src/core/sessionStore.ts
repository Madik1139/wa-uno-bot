export type SessionStoreErrorCode = 'SESSION_NOT_FOUND' | 'SESSION_BUSY';

export class SessionStoreError extends Error {
  readonly code: SessionStoreErrorCode;

  constructor(code: SessionStoreErrorCode) {
    super(code);
    this.name = 'SessionStoreError';
    this.code = code;
  }
}

export interface LockableSession {
  isProcessing: boolean;
}

/**
 * Generic in-memory session store with per-chat mutex locking and named timers.
 * Reusable across any isolated game module without sharing game-specific state.
 */
export class SessionStore<TSession extends LockableSession> {
  private readonly sessions = new Map<string, TSession>();
  private readonly timers = new Map<string, Map<string, NodeJS.Timeout>>();

  get(chatJid: string): TSession | undefined {
    return this.sessions.get(chatJid);
  }

  has(chatJid: string): boolean {
    return this.sessions.has(chatJid);
  }

  set(chatJid: string, session: TSession): void {
    this.sessions.set(chatJid, session);
  }

  delete(chatJid: string): boolean {
    this.clearAllTimers(chatJid);
    return this.sessions.delete(chatJid);
  }

  list(): Array<[string, TSession]> {
    return Array.from(this.sessions.entries());
  }

  /**
   * Acquires the per-session `isProcessing` mutex lock and guarantees release in `finally`.
   */
  async withLock<T>(
    chatJid: string,
    fn: (session: TSession) => Promise<T> | T,
  ): Promise<T> {
    const session = this.sessions.get(chatJid);
    if (!session) {
      throw new SessionStoreError('SESSION_NOT_FOUND');
    }
    if (session.isProcessing) {
      throw new SessionStoreError('SESSION_BUSY');
    }

    session.isProcessing = true;
    try {
      return await fn(session);
    } finally {
      session.isProcessing = false;
      const latest = this.sessions.get(chatJid);
      if (latest) {
        latest.isProcessing = false;
      }
    }
  }

  setTimer(
    chatJid: string,
    key: string,
    delayMs: number,
    callback: () => Promise<void> | void,
  ): void {
    this.clearTimer(chatJid, key);
    let chatTimers = this.timers.get(chatJid);
    if (!chatTimers) {
      chatTimers = new Map<string, NodeJS.Timeout>();
      this.timers.set(chatJid, chatTimers);
    }

    const timer = setTimeout(() => {
      const currentMap = this.timers.get(chatJid);
      if (currentMap) {
        currentMap.delete(key);
        if (currentMap.size === 0) {
          this.timers.delete(chatJid);
        }
      }
      void Promise.resolve(callback()).catch(() => {
        // Prevent unhandled rejection from timer callbacks
      });
    }, delayMs);

    chatTimers.set(key, timer);
  }

  clearTimer(chatJid: string, key: string): void {
    const chatTimers = this.timers.get(chatJid);
    if (!chatTimers) return;
    const existing = chatTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      chatTimers.delete(key);
    }
    if (chatTimers.size === 0) {
      this.timers.delete(chatJid);
    }
  }

  clearAllTimers(chatJid: string): void {
    const chatTimers = this.timers.get(chatJid);
    if (!chatTimers) return;
    for (const timer of chatTimers.values()) {
      clearTimeout(timer);
    }
    this.timers.delete(chatJid);
  }

  clearAll(): void {
    for (const chatTimers of this.timers.values()) {
      for (const timer of chatTimers.values()) {
        clearTimeout(timer);
      }
    }
    this.timers.clear();
    this.sessions.clear();
  }
}
