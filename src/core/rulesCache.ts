import type { StatsRepository } from '../store/statsRepository.js';

const DEFAULT_MAX_CACHED_RULES = 500;

/**
 * Bounded per-chat rules cache backed by SQLite `StatsRepository.getGameRules` / `saveGameRules`.
 */
export class GameRulesCache<TRules extends object> {
  private readonly cache = new Map<string, TRules>();
  private readonly maxEntries: number;

  constructor(
    private readonly gameId: string,
    private readonly defaults: TRules,
    private readonly mergeFn: (base: TRules, patch?: Partial<TRules> | null) => TRules,
    private readonly getStats: () => StatsRepository | undefined,
    maxEntries = DEFAULT_MAX_CACHED_RULES,
  ) {
    this.maxEntries = maxEntries;
  }

  get(chatJid: string): TRules {
    const cached = this.cache.get(chatJid);
    if (cached) return cached;
    const fromDb = this.getStats()?.getGameRules<TRules>(chatJid, this.gameId);
    const effective = this.mergeFn(this.defaults, fromDb);
    if (fromDb) {
      this.setCacheEntry(chatJid, effective);
    }
    return effective;
  }

  save(chatJid: string, rules: TRules): void {
    this.setCacheEntry(chatJid, rules);
    this.getStats()?.saveGameRules(chatJid, this.gameId, rules);
  }

  clear(): void {
    this.cache.clear();
  }

  private setCacheEntry(chatJid: string, rules: TRules): void {
    if (!this.cache.has(chatJid) && this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(chatJid, rules);
  }
}
