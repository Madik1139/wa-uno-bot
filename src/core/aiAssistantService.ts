import type { AiResponder } from '../adapter/aiClient.js';
import {
  IncomingRateLimiter,
  MAX_AI_PROMPT_LENGTH,
} from '../adapter/commandParser.js';
import type { GameRegistry } from './gameRegistry.js';
import { parseNonNegativeInt } from './utils.js';

export const DEFAULT_AI_COOLDOWN_MS = 8000;
export const DEFAULT_AI_GROUP_COOLDOWN_MS = 15000;
export const DEFAULT_AI_DAILY_LIMIT = 150;
export const DEFAULT_AI_FAQ_CACHE_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_AI_FAQ_CACHE_MAX_ENTRIES = 200;
export const MAX_QUOTED_TEXT_LENGTH = 500;
export const DEFAULT_QUOTED_AI_PROMPT =
  'Tolong tanggapi atau jelaskan pesan yang saya reply.';

export interface AiAssistantServiceOptions {
  aiClient?: AiResponder;
  aiRateLimiter?: IncomingRateLimiter;
  aiGroupCooldownMs?: number;
  aiDailyLimit?: number;
  aiFaqCacheTtlMs?: number;
  nowFn: () => number;
  getPrefix: () => string;
  enqueueText: (jid: string, text: string, mentions?: string[]) => Promise<void>;
  gameRegistry: GameRegistry;
  hasActiveUnoForPlayer: (senderJid: string) => boolean;
  onError?: (context: string, err: unknown) => void;
}

/**
 * Coordinates general `.ai` chat, FAQ caching, rate limits, daily quota,
 * and quota-aware `generate()` wrapping for isolated game modules.
 */
export class AiAssistantService {
  private readonly aiClient?: AiResponder;
  private readonly aiRateLimiter: IncomingRateLimiter;
  private readonly aiGroupRateLimiter: IncomingRateLimiter;
  private readonly aiDailyLimit: number;
  private readonly aiFaqCacheTtlMs: number;
  private readonly nowFn: () => number;
  private readonly getPrefix: () => string;
  private readonly enqueueText: (
    jid: string,
    text: string,
    mentions?: string[],
  ) => Promise<void>;
  private readonly gameRegistry: GameRegistry;
  private readonly hasActiveUnoForPlayer: (senderJid: string) => boolean;
  private readonly onError?: (context: string, err: unknown) => void;
  private readonly faqCache = new Map<
    string,
    { answer: string; expiresAt: number }
  >();
  private aiDailyUsage = { dayKey: '', count: 0 };

  constructor(options: AiAssistantServiceOptions) {
    this.aiClient = options.aiClient;
    this.aiRateLimiter =
      options.aiRateLimiter ??
      new IncomingRateLimiter(
        parseNonNegativeInt(process.env.AI_COOLDOWN_MS, DEFAULT_AI_COOLDOWN_MS),
      );
    this.aiGroupRateLimiter = new IncomingRateLimiter(
      options.aiGroupCooldownMs ??
        parseNonNegativeInt(
          process.env.AI_GROUP_COOLDOWN_MS,
          DEFAULT_AI_GROUP_COOLDOWN_MS,
        ),
    );
    this.aiDailyLimit =
      options.aiDailyLimit ??
      parseNonNegativeInt(process.env.AI_DAILY_LIMIT, DEFAULT_AI_DAILY_LIMIT);
    this.aiFaqCacheTtlMs =
      options.aiFaqCacheTtlMs ?? DEFAULT_AI_FAQ_CACHE_TTL_MS;
    this.nowFn = options.nowFn;
    this.getPrefix = options.getPrefix;
    this.enqueueText = options.enqueueText;
    this.gameRegistry = options.gameRegistry;
    this.hasActiveUnoForPlayer = options.hasActiveUnoForPlayer;
    this.onError = options.onError;
  }

  get hasClient(): boolean {
    return Boolean(this.aiClient);
  }

  createQuotaAwareClient(): AiResponder | undefined {
    if (!this.aiClient) return undefined;
    const base = this.aiClient;
    return {
      ask: (prompt, senderName, opts) => base.ask(prompt, senderName, opts),
      generate: base.generate
        ? async (genOpts) => {
            const now = this.nowFn();
            if (!this.consumeDailyQuota(now)) {
              throw new Error('AI_DAILY_QUOTA_EXCEEDED');
            }
            try {
              return await base.generate!(genOpts);
            } catch (err) {
              this.refundDailyQuota(now);
              throw err;
            }
          }
        : undefined,
      comment: base.comment
        ? (eventSummary, sessionKey) => base.comment!(eventSummary, sessionKey)
        : undefined,
      chooseUnoMove: base.chooseUnoMove
        ? (movePrompt) => base.chooseUnoMove!(movePrompt)
        : undefined,
      recapGame: base.recapGame
        ? (recapPrompt) => base.recapGame!(recapPrompt)
        : undefined,
      suggestUnoMove: base.suggestUnoMove
        ? (hintPrompt) => base.suggestUnoMove!(hintPrompt)
        : undefined,
      parseLobbyCommand: base.parseLobbyCommand
        ? (instruction, lobbyContext) =>
            base.parseLobbyCommand!(instruction, lobbyContext)
        : undefined,
      clearHistory: base.clearHistory
        ? (sessionKey) => base.clearHistory!(sessionKey)
        : undefined,
    };
  }

  isBotOrGamePrompt(prompt: string): boolean {
    if (!prompt) return false;
    return /\b(game|games|permainan|main|bermain|uno|uno!|domino|gaple|cangkulan|cangkul|remi|bot|perintah|aturan|rule|rules|kartu|batu|combo|rank|leaderboard|lb|top|lobi|lobby|giliran|wild|draw|hint|saran|addbot|delbot|catch|help|menu|statistik|poin|skor|kuis|trivia|tebakkata|20q|undercover|mr\.?\s*white|clue|vote)\b/i.test(
      prompt,
    );
  }

  buildBotAiContext(
    chatJid: string,
    senderJid: string,
    isGroup: boolean,
    prompt = '',
    quoted?: { text?: string; isBot?: boolean },
  ): string {
    const p = this.getPrefix();
    const activeGameSummary = this.gameRegistry.getAiContextSummary(
      chatJid,
      isGroup,
      senderJid,
    );
    const quotedText = quoted?.text?.trim().slice(0, MAX_QUOTED_TEXT_LENGTH) || '';
    const includeBotContext =
      Boolean(activeGameSummary) ||
      this.isBotOrGamePrompt(prompt) ||
      this.isBotOrGamePrompt(quotedText);

    const lines: string[] = [];

    if (!includeBotContext) {
      lines.push(`Lokasi chat: ${isGroup ? 'GRUP' : 'DM PRIBADI'}`);
    } else {
      lines.push(
        `[DAFTAR PERINTAH BOT (Multi-Game, Prefix: "${p}")]`,
        `1) UNO (Grup): ${p}uno (buka meja), ${p}join/${p}j (2-10 pemain), ${p}addbot [1-3], ${p}delbot, ${p}leave, ${p}start, ${p}rule (${p}rule standar / ${p}rule seru), ${p}1/${p}2 (main kartu), ${p}2 4 (combo), ${p}draw/${p}d, ${p}uno!/${p}u, ${p}catch/${p}c, ${p}hand/${p}h, ${p}hint (DM), ${p}stop.`,
        `2) Kuis Trivia AI (Grup & DM): ${p}kuis [topik] [jumlah] (3-10 soal), jawab ${p}a/${p}b/${p}c/${p}d (1 kesempatan/soal), ${p}skip, ${p}stop.`,
        `3) Tebak Kata / 20 Pertanyaan AI (Grup & DM): ${p}tebakkata/${p}tk [kategori], ${p}tanya/${p}q <pertanyaan Ya/Tidak>, ${p}tebak/${p}g <kata>, ${p}hint (maks 3x), ${p}nyerah/${p}stop.`,
        `4) Undercover / Mr. White (Grup, min 3 pemain): ${p}undercover/${p}uc [tema], ${p}join, ${p}addbot, ${p}start (1 DM kata rahasia), ${p}clue <teks>, ${p}vote <nomor>, ${p}tebak <kata> (khusus Mr. White), ${p}kata (DM), ${p}stop.`,
        `5) Domino / Gaple (Grup, 2-4 pemain): ${p}domino/${p}gaple, ${p}join, ${p}addbot [1-3], ${p}start (7 batu via DM), ${p}1/${p}1 kiri/${p}1 kanan/${p}3-5 (buang batu), ${p}pass/${p}draw, ${p}hand, ${p}meja, ${p}stop.`,
        `6) Remi Cangkulan (Grup, 2-6 pemain): ${p}cangkulan/${p}remi [5-7], ${p}join, ${p}addbot [1-5], ${p}start (kartu via DM), ${p}1/${p}as sekop (ikut kembang, kartu tertinggi tentukan kembang berikutnya), ${p}cangkul/${p}d, ${p}hand, ${p}meja, ${p}stop.`,
        `Umum: ${p}help [uno|domino|cangkulan|kuis|tebakkata|undercover], ${p}rule [game] (atur aturan tiap game), ${p}rank [game] (default semua game), ${p}lb [game] (default semua game), ${p}ai <tanya> (${p}ai reset).`,
        `Lokasi chat: ${isGroup ? 'GRUP' : 'DM PRIBADI'}`,
      );

      if (activeGameSummary) {
        lines.push('', activeGameSummary);
      } else {
        lines.push(
          'Status game di chat ini: Tidak ada permainan atau lobi aktif saat ini.',
        );
      }
    }

    return lines.join('\n');
  }

  private normalizeFaqKey(prompt: string): string {
    return prompt.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  private isFaqCacheable(
    normalizedPrompt: string,
    hasActiveGame: boolean,
  ): boolean {
    if (hasActiveGame) return false;
    if (
      /\b(sekarang|giliran|kartu saya|kartuku|sisa|meja|lobi|peringkatku|rankku|skor saya|siapa menang)\b/i.test(
        normalizedPrompt,
      )
    ) {
      return false;
    }
    return this.isBotOrGamePrompt(normalizedPrompt);
  }

  private getCachedFaqAnswer(key: string, now: number): string | undefined {
    const entry = this.faqCache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.faqCache.delete(key);
      return undefined;
    }
    return entry.answer;
  }

  private setCachedFaqAnswer(key: string, answer: string, now: number): void {
    if (this.aiFaqCacheTtlMs <= 0) return;
    if (
      !this.faqCache.has(key) &&
      this.faqCache.size >= DEFAULT_AI_FAQ_CACHE_MAX_ENTRIES
    ) {
      const oldestKey = this.faqCache.keys().next().value;
      if (oldestKey) this.faqCache.delete(oldestKey);
    }
    this.faqCache.set(key, {
      answer,
      expiresAt: now + this.aiFaqCacheTtlMs,
    });
  }

  consumeDailyQuota(now: number): boolean {
    if (this.aiDailyLimit <= 0) return true;
    const dayKey = new Date(now).toISOString().slice(0, 10);
    if (this.aiDailyUsage.dayKey !== dayKey) {
      this.aiDailyUsage = { dayKey, count: 0 };
    }
    if (this.aiDailyUsage.count >= this.aiDailyLimit) {
      return false;
    }
    this.aiDailyUsage.count += 1;
    return true;
  }

  refundDailyQuota(now: number): void {
    if (this.aiDailyLimit <= 0) return;
    const dayKey = new Date(now).toISOString().slice(0, 10);
    if (this.aiDailyUsage.dayKey === dayKey && this.aiDailyUsage.count > 0) {
      this.aiDailyUsage.count -= 1;
    }
  }

  async handleAiQuestion(
    replyJid: string,
    senderJid: string,
    senderName: string,
    prompt: string,
    isGroup: boolean,
    mentionSender = false,
    quoted?: { text?: string; isBot?: boolean },
  ): Promise<void> {
    if (!this.aiClient) {
      await this.enqueueText(
        replyJid,
        '⚠️ Fitur AI belum aktif. Admin perlu mengisi `GEMINI_API_KEY` di file `.env`.',
      );
      return;
    }

    const normalized = prompt.trim().toLowerCase();
    if (normalized === 'reset' || normalized === 'clear') {
      this.aiClient.clearHistory?.(replyJid);
      await this.enqueueText(
        replyJid,
        '🧹 Riwayat percakapan AI untuk chat ini sudah direset.',
        mentionSender ? [senderJid] : undefined,
      );
      return;
    }

    const now = this.nowFn();
    if (!this.aiRateLimiter.allow(senderJid, now)) {
      return;
    }

    const hasQuotedText = Boolean(quoted?.text?.trim());
    const hasActiveGame = Boolean(
      this.gameRegistry.getActiveModule(replyJid) ||
        (!isGroup && this.hasActiveUnoForPlayer(senderJid)),
    );
    const faqKey = this.normalizeFaqKey(prompt);
    const cacheable = !hasQuotedText && this.isFaqCacheable(faqKey, hasActiveGame);

    if (cacheable) {
      const cached = this.getCachedFaqAnswer(faqKey, now);
      if (cached) {
        await this.enqueueText(
          replyJid,
          `🤖 ${cached}`,
          mentionSender ? [senderJid] : undefined,
        );
        return;
      }
    }

    if (isGroup && !this.aiGroupRateLimiter.allow(replyJid, now)) {
      return;
    }

    if (!this.consumeDailyQuota(now)) {
      await this.enqueueText(
        replyJid,
        '⚠️ Kuota harian chat *.ai* sudah habis agar kuota fitur game AI tetap aman. Coba lagi besok!',
        mentionSender ? [senderJid] : undefined,
      );
      return;
    }

    try {
      const context = this.buildBotAiContext(
        replyJid,
        senderJid,
        isGroup,
        prompt,
        quoted,
      );
      const safeQuotedText = quoted?.text?.trim().slice(0, MAX_QUOTED_TEXT_LENGTH);
      const answer = await this.aiClient.ask(
        prompt.slice(0, MAX_AI_PROMPT_LENGTH),
        senderName,
        {
          sessionKey: replyJid,
          context,
          ...(safeQuotedText
            ? { quoted: { text: safeQuotedText, isBot: quoted?.isBot } }
            : {}),
        },
      );
      if (cacheable && answer.trim()) {
        this.setCachedFaqAnswer(faqKey, answer.trim(), now);
      }
      await this.enqueueText(
        replyJid,
        `🤖 ${answer}`,
        mentionSender ? [senderJid] : undefined,
      );
    } catch (err) {
      this.refundDailyQuota(now);
      this.onError?.('ai.ask', err);
      await this.enqueueText(
        replyJid,
        '⚠️ Maaf, AI sedang sibuk atau kuota tercapai. Coba lagi beberapa saat.',
      );
    }
  }
}
