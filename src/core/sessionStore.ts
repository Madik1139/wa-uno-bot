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
  /**
   * Generation counter per chat. A new epoch starts whenever a session is created
   * for a chat that had none, so timers from an older (deleted) session never fire
   * against a newer session in the same chat.
   */
  private readonly epochs = new Map<string, number>();
  private epochCounter = 0;
  private readonly onTimerError?: (key: string, err: unknown) => void;

  constructor(options: { onTimerError?: (key: string, err: unknown) => void } = {}) {
    this.onTimerError = options.onTimerError;
  }

  get(chatJid: string): TSession | undefined {
    return this.sessions.get(chatJid);
  }

  has(chatJid: string): boolean {
    return this.sessions.has(chatJid);
  }

  set(chatJid: string, session: TSession): void {
    if (!this.sessions.has(chatJid)) {
      this.epochCounter += 1;
      this.epochs.set(chatJid, this.epochCounter);
    }
    this.sessions.set(chatJid, session);
  }

  /** Returns the current session generation for a chat (undefined if no session). */
  getEpoch(chatJid: string): number | undefined {
    return this.epochs.get(chatJid);
  }

  delete(chatJid: string): boolean {
    this.clearAllTimers(chatJid);
    this.epochs.delete(chatJid);
    return this.sessions.delete(chatJid);
  }

  /**
   * Deletes a session while holding its `isProcessing` lock (AGENTS.md Rule 3).
   * Returns the removed session, or `undefined` if `predicate` rejected it.
   * Throws `SessionStoreError` (`SESSION_NOT_FOUND` / `SESSION_BUSY`) like `withLock`.
   */
  async deleteWithLock(
    chatJid: string,
    predicate?: (session: TSession) => boolean,
  ): Promise<TSession | undefined> {
    return this.withLock(chatJid, (session) => {
      if (predicate && !predicate(session)) return undefined;
      this.delete(chatJid);
      return session;
    });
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
    // Never attach timers to a session that was already deleted (e.g. `.stop`
    // happened while the caller was awaiting an outgoing message).
    if (!this.sessions.has(chatJid)) return;
    const epoch = this.epochs.get(chatJid);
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
      if (this.epochs.get(chatJid) !== epoch) return;
      try {
        void Promise.resolve(callback()).catch((err) => {
          // Prevent unhandled rejection from timer callbacks, but surface it for logging
          this.onTimerError?.(key, err);
        });
      } catch (err) {
        this.onTimerError?.(key, err);
      }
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
    this.epochs.clear();
  }
}
