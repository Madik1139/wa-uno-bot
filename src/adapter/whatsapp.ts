import { mkdirSync } from 'node:fs';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type CacheStore,
  type GroupMetadata,
  type WAMessage,
  type WAMessageContent,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { BOT_JID_PREFIX } from '../engine/unoEngine.js';
import {
  formatDmGreetingMessage,
  formatGroupMentionMessage,
  formatGroupWelcomeMessage,
  formatHelpMessage,
  formatLeaderboardMessage,
  formatPlayerRankMessage,
} from '../formatter/messageTemplates.js';
import { RoomStore, roomStore as defaultRoomStore } from '../store/roomStore.js';
import type { StatsRepository } from '../store/statsRepository.js';
import type { BotServices } from '../core/botServices.js';
import { GameRegistry } from '../core/gameRegistry.js';
import { CangkulanController } from '../games/cangkulan/controller.js';
import { DominoController } from '../games/domino/controller.js';
import { TriviaController } from '../games/trivia/controller.js';
import { TwentyQuestionsController } from '../games/twentyQuestions/controller.js';
import { UndercoverController } from '../games/undercover/controller.js';
import { UnoGameController } from '../games/uno/controller.js';
import { GeminiAiClient, parseFallbackModels, type AiResponder } from './aiClient.js';
import {
  IncomingRateLimiter,
  isDmGreeting,
  isGroupAllowed,
  MAX_AI_PROMPT_LENGTH,
  normalizePlayerJid,
  parseCommand,
} from './commandParser.js';
import { OutgoingQueue } from './outgoingQueue.js';

export interface MessageTransport {
  sendText(jid: string, text: string, mentions?: string[]): Promise<void>;
  sendSticker(jid: string, webpBuffer: Buffer): Promise<void>;
}

export interface IncomingMessageContext {
  chatJid: string;
  senderJid: string;
  senderName: string;
  text: string;
  isGroup: boolean;
  groupName?: string;
  isGroupAdmin?: boolean;
  isBotMentioned?: boolean;
  quotedText?: string;
  isReplyingToBot?: boolean;
}

export interface UnoBotControllerOptions {
  transport: MessageTransport;
  queue?: OutgoingQueue;
  store?: RoomStore;
  rateLimiter?: IncomingRateLimiter;
  aiRateLimiter?: IncomingRateLimiter;
  aiGroupCooldownMs?: number;
  aiDailyLimit?: number;
  aiFaqCacheTtlMs?: number;
  aiClient?: AiResponder;
  enableAiCommentary?: boolean;
  enableAiRecap?: boolean;
  commentaryCooldownMs?: number;
  maxCommentaryPerRound?: number;
  botTurnDelayMs?: number;
  allowStacking?: boolean;
  afkMode?: 'auto_play' | 'auto_draw';
  stats?: StatsRepository;
  nowFn?: () => number;
  onError?: (context: string, err: unknown) => void;
}

const DEFAULT_AI_COOLDOWN_MS = 8000;
const DEFAULT_AI_GROUP_COOLDOWN_MS = 15000;
const DEFAULT_AI_DAILY_LIMIT = 150;
const DEFAULT_AI_FAQ_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_AI_FAQ_CACHE_MAX_ENTRIES = 200;
const DEFAULT_BOT_TURN_DELAY_MS = 1500;
const MAX_QUOTED_TEXT_LENGTH = 500;
const DEFAULT_QUOTED_AI_PROMPT = 'Tolong tanggapi atau jelaskan pesan yang saya reply.';

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

/**
 * Multi-game WhatsApp bot router & shared services facade.
 * Delegates game-specific logic to isolated GameModule plugins (UNO, Trivia, 20Q, Undercover).
 */
export class UnoBotController {
  private readonly transport: MessageTransport;
  private readonly queue: OutgoingQueue;
  private readonly store: RoomStore;
  private readonly rateLimiter: IncomingRateLimiter;
  private readonly aiRateLimiter: IncomingRateLimiter;
  private readonly aiGroupRateLimiter: IncomingRateLimiter;
  private readonly aiDailyLimit: number;
  private readonly aiFaqCacheTtlMs: number;
  private readonly aiClient?: AiResponder;
  private readonly botTurnDelayMs: number;
  private readonly stats?: StatsRepository;
  private readonly nowFn: () => number;
  private readonly onError?: (context: string, err: unknown) => void;
  private readonly faqCache = new Map<string, { answer: string; expiresAt: number }>();
  private aiDailyUsage = { dayKey: '', count: 0 };
  private readonly gameRegistry = new GameRegistry();
  private readonly unoController: UnoGameController;

  constructor(options: UnoBotControllerOptions) {
    this.transport = options.transport;
    this.queue = options.queue ?? new OutgoingQueue();
    this.store = options.store ?? defaultRoomStore;
    this.rateLimiter = options.rateLimiter ?? new IncomingRateLimiter();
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
    this.aiClient = options.aiClient;
    this.botTurnDelayMs =
      options.botTurnDelayMs ??
      (Number(process.env.BOT_TURN_DELAY_MS) || DEFAULT_BOT_TURN_DELAY_MS);
    this.stats = options.stats;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.onError = options.onError;

    const services: BotServices = {
      getPrefix: () => process.env.BOT_PREFIX || '.',
      enqueueText: (jid, text, mentions) => this.enqueueText(jid, text, mentions),
      enqueueSticker: (jid, buffer) => this.enqueueSticker(jid, buffer),
      safeEnqueueDm: (playerJid, playerName, text, fallbackGroupJid) =>
        this.safeEnqueueDm(playerJid, playerName, text, fallbackGroupJid),
      aiClient: this.aiClient,
      stats: this.stats,
      nowFn: () => this.nowFn(),
      botTurnDelayMs: this.botTurnDelayMs,
      onError: this.onError,
    };

    this.unoController = new UnoGameController(services, {
      store: this.store,
      enableAiCommentary: options.enableAiCommentary,
      enableAiRecap: options.enableAiRecap,
      commentaryCooldownMs: options.commentaryCooldownMs,
      maxCommentaryPerRound: options.maxCommentaryPerRound,
      allowStacking: options.allowStacking,
      afkMode: options.afkMode,
    });

    this.gameRegistry.register(this.unoController);
    this.gameRegistry.register(new DominoController(services));
    this.gameRegistry.register(new CangkulanController(services));
    this.gameRegistry.register(new TriviaController(services));
    this.gameRegistry.register(new TwentyQuestionsController(services));
    this.gameRegistry.register(new UndercoverController(services));
  }

  /**
   * Clears all active game sessions and timers across all registered game modules.
   */
  clearAllGames(): void {
    this.gameRegistry.clearAll();
  }

  private enqueueText(jid: string, text: string, mentions?: string[]): Promise<void> {
    const validMentions = mentions?.filter((m) => !m.startsWith(BOT_JID_PREFIX));
    return this.queue.enqueue(() =>
      this.transport.sendText(
        jid,
        text,
        validMentions && validMentions.length > 0 ? validMentions : undefined,
      ),
    );
  }

  private enqueueSticker(jid: string, buffer: Buffer): Promise<void> {
    return this.queue.enqueue(() => this.transport.sendSticker(jid, buffer));
  }

  private async safeEnqueueDm(
    playerJid: string,
    playerName: string,
    text: string,
    fallbackGroupJid?: string,
  ): Promise<boolean> {
    if (playerJid.startsWith(BOT_JID_PREFIX)) {
      return true;
    }
    try {
      await this.enqueueText(playerJid, text);
      return true;
    } catch {
      if (fallbackGroupJid) {
        try {
          await this.enqueueText(
            fallbackGroupJid,
            `⚠️ Gagal mengirim DM ke *${playerName}*. Pastikan bot tidak diblokir lalu coba cek ulang di DM.`,
          );
        } catch {
          // Ignore secondary fallback failure
        }
      }
      return false;
    }
  }

  private resolveHelpMessage(target?: string): string {
    const prefix = process.env.BOT_PREFIX || '.';
    if (target) {
      const mod = this.gameRegistry.getModuleByAlias(target);
      if (mod) {
        return mod.getHelpText(prefix);
      }
    }
    return formatHelpMessage(prefix);
  }

  private resolveRankMessage(
    senderJid: string,
    senderName: string,
    target?: string,
  ): string {
    const prefix = process.env.BOT_PREFIX || '.';
    const normalized = target?.trim().toLowerCase();
    if (!normalized || normalized === 'all' || normalized === 'global' || normalized === 'semua') {
      const rank = this.stats?.getCombinedPlayerRank(senderJid) ?? null;
      return formatPlayerRankMessage(rank, senderName, 'GLOBAL (SEMUA GAME)');
    }
    if (normalized === 'uno') {
      const rank = this.stats?.getPlayerRank(senderJid) ?? null;
      return formatPlayerRankMessage(rank, senderName, 'UNO');
    }
    const mod = this.gameRegistry.getModuleByAlias(normalized);
    if (mod) {
      const rank = this.stats?.getMinigamePlayerRank(senderJid, mod.id) ?? null;
      return formatPlayerRankMessage(rank, senderName, mod.displayName);
    }
    return `❓ Game *${target}* tidak ditemukan. Gunakan \`${prefix}rank\` untuk semua game, atau \`${prefix}rank uno|domino|cangkulan|kuis|tebakkata|undercover\`.`;
  }

  private resolveLeaderboardMessage(target?: string): string {
    const prefix = process.env.BOT_PREFIX || '.';
    const normalized = target?.trim().toLowerCase();
    if (!normalized || normalized === 'all' || normalized === 'global' || normalized === 'semua') {
      const entries = this.stats?.getCombinedLeaderboard(10) ?? [];
      return formatLeaderboardMessage(entries, 'GLOBAL (SEMUA GAME)');
    }
    if (normalized === 'uno') {
      const entries = this.stats?.getLeaderboard(10) ?? [];
      return formatLeaderboardMessage(entries, 'UNO');
    }
    const mod = this.gameRegistry.getModuleByAlias(normalized);
    if (mod) {
      const entries = this.stats?.getMinigameLeaderboard(mod.id, 10) ?? [];
      return formatLeaderboardMessage(entries, mod.displayName);
    }
    return `❓ Game *${target}* tidak ditemukan. Gunakan \`${prefix}lb\` untuk semua game, atau \`${prefix}lb uno|domino|cangkulan|kuis|tebakkata|undercover\`.`;
  }

  private isBotOrGamePrompt(prompt: string): boolean {
    if (!prompt) return false;
    return /\b(game|games|permainan|main|bermain|uno|uno!|domino|gaple|cangkulan|cangkul|remi|bot|perintah|aturan|rule|rules|kartu|batu|combo|rank|leaderboard|lb|top|lobi|lobby|giliran|wild|draw|hint|saran|addbot|delbot|catch|help|menu|statistik|poin|skor|kuis|trivia|tebakkata|20q|undercover|mr\.?\s*white|clue|vote)\b/i.test(
      prompt,
    );
  }

  private buildBotAiContext(
    chatJid: string,
    senderJid: string,
    isGroup: boolean,
    prompt = '',
    quoted?: { text?: string; isBot?: boolean },
  ): string {
    const p = process.env.BOT_PREFIX || '.';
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
        lines.push('Status game di chat ini: Tidak ada permainan atau lobi aktif saat ini.');
      }
    }

    if (quotedText) {
      lines.push(
        '',
        '[PESAN YANG DI-REPLY PENGGUNA]',
        `Pengirim pesan yang di-reply: ${quoted?.isBot ? 'Bot (kamu sendiri)' : 'Peserta chat'}`,
        `Isi pesan yang di-reply:\n"""\n${quotedText}\n"""`,
        'Gunakan isi pesan yang di-reply di atas sebagai konteks utama untuk menjawab pesan pengguna saat ini.',
      );
    }

    return lines.join('\n');
  }

  private normalizeFaqKey(prompt: string): string {
    return prompt.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  private isFaqCacheable(normalizedPrompt: string, hasActiveGame: boolean): boolean {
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

  private consumeDailyAiQuota(now: number): boolean {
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

  private async handleAiQuestion(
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
        (!isGroup && this.unoController.hasActiveRoomForPlayer(senderJid)),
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

    if (!this.consumeDailyAiQuota(now)) {
      await this.enqueueText(
        replyJid,
        '⚠️ Kuota harian chat *.ai* sudah habis agar kuota fitur game AI tetap aman. Coba lagi besok!',
        mentionSender ? [senderJid] : undefined,
      );
      return;
    }

    try {
      const context = this.buildBotAiContext(replyJid, senderJid, isGroup, prompt, quoted);
      const answer = await this.aiClient.ask(
        prompt.slice(0, MAX_AI_PROMPT_LENGTH),
        senderName,
        { sessionKey: replyJid, context },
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
      this.onError?.('ai.ask', err);
      await this.enqueueText(
        replyJid,
        '⚠️ Maaf, AI sedang sibuk atau kuota tercapai. Coba lagi beberapa saat.',
      );
    }
  }

  async handleMessage(ctx: IncomingMessageContext): Promise<void> {
    const now = this.nowFn();
    const prefix = process.env.BOT_PREFIX || '.';
    const isPrefixed = ctx.text.trim().startsWith(prefix);
    const cmd = parseCommand(ctx.text, prefix);

    if (isPrefixed) {
      if (ctx.isGroup && !isGroupAllowed(ctx.chatJid)) {
        return;
      }

      if (cmd?.type !== 'uno!' && !this.rateLimiter.allow(ctx.senderJid, now)) {
        return;
      }

      const route = await this.gameRegistry.routeMessage(ctx, prefix);
      if (route.status === 'handled') {
        return;
      }
      if (route.status === 'blocked') {
        await this.enqueueText(
          ctx.chatJid,
          `⚠️ Sedang ada permainan *${route.activeGameName}* aktif di chat ini. Selesaikan dulu atau ketik \`${prefix}stop\` sebelum memulai game lain.`,
        );
        return;
      }
    }

    const quoted = ctx.quotedText
      ? { text: ctx.quotedText, isBot: ctx.isReplyingToBot }
      : undefined;

    if (!cmd) {
      if (ctx.isGroup) {
        if (
          ctx.isBotMentioned &&
          isGroupAllowed(ctx.chatJid) &&
          this.rateLimiter.allow(ctx.senderJid, now)
        ) {
          const cleanedPrompt = ctx.text.replace(/@\S+/g, '').trim();
          const handledLobby = await this.unoController.tryHandleNaturalLobbyMention(
            ctx,
            cleanedPrompt,
          );
          if (handledLobby) {
            return;
          }
          if (this.aiClient && (cleanedPrompt.length >= 4 || Boolean(ctx.quotedText))) {
            await this.handleAiQuestion(
              ctx.chatJid,
              ctx.senderJid,
              ctx.senderName,
              cleanedPrompt || DEFAULT_QUOTED_AI_PROMPT,
              true,
              true,
              quoted,
            );
          } else {
            await this.enqueueText(
              ctx.chatJid,
              formatGroupMentionMessage(ctx.senderName),
              [ctx.senderJid],
            );
          }
        } else if (
          ctx.isReplyingToBot &&
          this.aiClient &&
          isGroupAllowed(ctx.chatJid) &&
          ctx.text.trim().length >= 2 &&
          this.rateLimiter.allow(ctx.senderJid, now)
        ) {
          await this.handleAiQuestion(
            ctx.chatJid,
            ctx.senderJid,
            ctx.senderName,
            ctx.text.trim(),
            true,
            true,
            quoted,
          );
        }
      } else if (
        ctx.isReplyingToBot &&
        this.aiClient &&
        ctx.text.trim().length >= 2 &&
        this.rateLimiter.allow(ctx.senderJid, now)
      ) {
        await this.handleAiQuestion(
          ctx.chatJid,
          ctx.senderJid,
          ctx.senderName,
          ctx.text.trim(),
          false,
          false,
          quoted,
        );
      } else if (isDmGreeting(ctx.text) && this.rateLimiter.allow(ctx.senderJid, now)) {
        await this.enqueueText(ctx.senderJid, formatDmGreetingMessage(ctx.senderName));
      }
      return;
    }

    // Global commands supported in both DM & Group
    if (cmd.type === 'ai_empty') {
      if (ctx.quotedText) {
        await this.handleAiQuestion(
          ctx.chatJid,
          ctx.senderJid,
          ctx.senderName,
          DEFAULT_QUOTED_AI_PROMPT,
          ctx.isGroup,
          ctx.isGroup,
          quoted,
        );
        return;
      }
      await this.enqueueText(
        ctx.chatJid,
        '❓ Tulis pertanyaan setelah *.ai*. Contoh: *.ai ada game apa saja di bot ini?*',
      );
      return;
    }
    if (cmd.type === 'ai') {
      await this.handleAiQuestion(
        ctx.chatJid,
        ctx.senderJid,
        ctx.senderName,
        cmd.prompt,
        ctx.isGroup,
        ctx.isGroup,
        quoted,
      );
      return;
    }
    if (cmd.type === 'help') {
      await this.enqueueText(ctx.chatJid, this.resolveHelpMessage(cmd.target));
      return;
    }
    if (cmd.type === 'rank') {
      await this.enqueueText(
        ctx.chatJid,
        this.resolveRankMessage(ctx.senderJid, ctx.senderName, cmd.target),
      );
      return;
    }
    if (cmd.type === 'leaderboard') {
      await this.enqueueText(
        ctx.chatJid,
        this.resolveLeaderboardMessage(cmd.target),
      );
      return;
    }
    if (cmd.type === 'rule') {
      const ruleArgs =
        cmd.args ??
        [cmd.action, cmd.value].filter((v): v is string => Boolean(v));
      if (ruleArgs.length > 0) {
        const targetMod = this.gameRegistry.getModuleByAlias(ruleArgs[0]);
        if (targetMod && targetMod.id !== 'uno' && targetMod.handleRuleCommand) {
          await targetMod.handleRuleCommand(ctx, ruleArgs.slice(1));
          return;
        }
        if (ruleArgs[0].toLowerCase() === 'uno') {
          const rewritten = `${prefix}rule${ruleArgs.length > 1 ? ` ${ruleArgs.slice(1).join(' ')}` : ''}`;
          await this.unoController.handleMessage({ ...ctx, text: rewritten });
          return;
        }
      }
      await this.enqueueText(
        ctx.chatJid,
        [
          '⚙️ *ATURAN PERMAINAN*',
          'Belum ada game aktif di chat ini.',
          `Untuk melihat atau mengatur aturan per game, ketik \`${prefix}rule <game>\`:`,
          `• \`${prefix}rule uno\` (saat lobi UNO aktif)`,
          `• \`${prefix}rule domino\` | \`${prefix}rule cangkulan\``,
          `• \`${prefix}rule kuis\` | \`${prefix}rule tebakkata\` | \`${prefix}rule undercover\``,
        ].join('\n'),
      );
      return;
    }

    // Shared multi-game commands when no game session is active in this chat
    if (
      cmd.type === 'join' ||
      cmd.type === 'addbot' ||
      cmd.type === 'delbot' ||
      cmd.type === 'leave' ||
      cmd.type === 'start' ||
      cmd.type === 'stop' ||
      cmd.type === 'draw' ||
      cmd.type === 'hand' ||
      cmd.type === 'play_index'
    ) {
      await this.enqueueText(
        ctx.chatJid,
        `ℹ️ Belum ada permainan aktif di chat ini. Mulai game dulu dengan \`${prefix}uno\`, \`${prefix}domino\`, \`${prefix}cangkulan\`, \`${prefix}undercover\`, \`${prefix}kuis\`, atau \`${prefix}tebakkata\`.`,
      );
      return;
    }

    if (cmd.type === 'hint' && ctx.isGroup) {
      await this.enqueueText(
        ctx.chatJid,
        `ℹ️ Tidak ada permainan aktif di grup ini. Untuk saran langkah UNO gunakan \`${prefix}hint\` lewat *DM pribadi* saat bermain, atau mulai Tebak Kata dengan \`${prefix}tebakkata\`.`,
      );
      return;
    }

    // Fallback to UNO module for explicitly UNO-only commands (e.g. .uno!, .catch, .wild)
    await this.unoController.handleMessage(ctx);
  }

  async executeBotTurn(
    groupJid: string,
    botJid: string,
    groupLabel?: string,
  ): Promise<void> {
    return this.unoController.executeBotTurn(groupJid, botJid, groupLabel);
  }

  async handleTurnTimeout(
    groupJid: string,
    playerJid: string,
    groupLabel?: string,
  ): Promise<void> {
    return this.unoController.handleTurnTimeout(groupJid, playerJid, groupLabel);
  }

  async handleBotAddedToGroup(groupJid: string): Promise<void> {
    if (!isGroupAllowed(groupJid)) {
      return;
    }
    await this.enqueueText(groupJid, formatGroupWelcomeMessage());
  }
}

function unwrapMessageContent(
  m: WAMessageContent | null | undefined,
): WAMessageContent | undefined {
  if (!m) return undefined;
  if (m.ephemeralMessage?.message) {
    return unwrapMessageContent(m.ephemeralMessage.message);
  }
  if (m.viewOnceMessage?.message) {
    return unwrapMessageContent(m.viewOnceMessage.message);
  }
  if (m.viewOnceMessageV2?.message) {
    return unwrapMessageContent(m.viewOnceMessageV2.message);
  }
  return m;
}

function extractContentText(content: WAMessageContent | null | undefined): string {
  const m = unwrapMessageContent(content);
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  );
}

function extractMessageText(msg: WAMessage): string {
  return extractContentText(msg.message);
}

/**
 * Starts the Baileys WhatsApp Multi-Device bot with auto-reconnect and QR/Pairing support.
 */
export async function startWhatsAppBot(
  authDir = 'auth_info',
  initialAttempt = 0,
  stats?: StatsRepository,
): Promise<void> {
  mkdirSync(authDir, { recursive: true, mode: 0o700 });
  const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
  let activeSock: ReturnType<typeof makeWASocket> | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  const sentMessages = new Map<string, WAMessageContent>();
  const dmJidMap = new Map<string, string>();
  const MAX_SENT_CACHE = 500;

  function resolveTransportJid(jid: string): string {
    if (jid.endsWith('@g.us')) return jid;
    return dmJidMap.get(jid) ?? jid;
  }

  function rememberSentMessage(sent: WAMessage | undefined): void {
    const id = sent?.key?.id;
    const message = sent?.message;
    if (!id || !message) return;
    if (sentMessages.size >= MAX_SENT_CACHE) {
      const oldestKey = sentMessages.keys().next().value;
      if (oldestKey) sentMessages.delete(oldestKey);
    }
    sentMessages.set(id, message);
  }

  const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
  const aiClient = geminiApiKey
    ? new GeminiAiClient({
        apiKey: geminiApiKey,
        model: process.env.GEMINI_MODEL,
        fallbackModels: parseFallbackModels(process.env.GEMINI_FALLBACK_MODELS),
      })
    : undefined;

  const controller = new UnoBotController({
    stats,
    aiClient,
    onError(context, err) {
      logger.error({ err, context }, 'UnoBotController error');
    },
    transport: {
      async sendText(jid, text, mentions) {
        if (!activeSock) throw new Error('WhatsApp socket not connected');
        const targetJid = resolveTransportJid(jid);
        const sent = await activeSock.sendMessage(targetJid, { text, mentions });
        rememberSentMessage(sent);
      },
      async sendSticker(jid, webpBuffer) {
        if (!activeSock) throw new Error('WhatsApp socket not connected');
        const targetJid = resolveTransportJid(jid);
        const sent = await activeSock.sendMessage(targetJid, { sticker: webpBuffer });
        rememberSentMessage(sent);
      },
    },
  });

  const msgRetryMap = new Map<string, unknown>();
  const msgRetryCounterCache: CacheStore = {
    get<T>(key: string): T | undefined {
      return msgRetryMap.get(key) as T | undefined;
    },
    set<T>(key: string, value: T): void {
      if (msgRetryMap.size >= 1000) {
        const oldest = msgRetryMap.keys().next().value;
        if (oldest) msgRetryMap.delete(oldest);
      }
      msgRetryMap.set(key, value);
    },
    del(key: string): void {
      msgRetryMap.delete(key);
    },
    flushAll(): void {
      msgRetryMap.clear();
    },
  };

  const groupMetaCache = new Map<
    string,
    { meta: GroupMetadata; adminJids: Set<string>; expiresAt: number }
  >();
  const GROUP_META_TTL_MS = 5 * 60 * 1000;

  async function getCachedGroupEntry(
    sock: ReturnType<typeof makeWASocket>,
    chatJid: string,
  ): Promise<{ meta: GroupMetadata; adminJids: Set<string>; expiresAt: number } | undefined> {
    const now = Date.now();
    let cached = groupMetaCache.get(chatJid);
    if (!cached || cached.expiresAt <= now) {
      try {
        const meta = await sock.groupMetadata(chatJid);
        const adminJids = new Set<string>();
        for (const p of meta.participants) {
          if (p.admin === 'admin' || p.admin === 'superadmin') {
            const norm = normalizePlayerJid({
              participant: p.id,
              participantPn: (p as { phoneNumber?: string }).phoneNumber ?? null,
            });
            if (norm) adminJids.add(norm);
          }
        }
        cached = {
          meta,
          adminJids,
          expiresAt: now + GROUP_META_TTL_MS,
        };
        groupMetaCache.set(chatJid, cached);
      } catch {
        return cached;
      }
    }
    return cached;
  }

  async function resolveGroupContext(
    sock: ReturnType<typeof makeWASocket>,
    chatJid: string,
    senderJid: string,
  ): Promise<{ groupName?: string; isGroupAdmin: boolean }> {
    const cached = await getCachedGroupEntry(sock, chatJid);
    if (!cached) {
      return { isGroupAdmin: false };
    }
    return {
      groupName: cached.meta.subject,
      isGroupAdmin: cached.adminJids.has(senderJid),
    };
  }

  async function connect(attempt: number): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    const { version } = await fetchLatestBaileysVersion();
    const baileysLogger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'warn' });

    const sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      logger: baileysLogger,
      printQRInTerminal: false,
      syncFullHistory: false,
      fireInitQueries: false,
      shouldSyncHistoryMessage: () => false,
      shouldIgnoreJid: (jid) =>
        Boolean(jid) &&
        (jid === 'status@broadcast' || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')),
      markOnlineOnConnect: false,
      msgRetryCounterCache,
      cachedGroupMetadata: async (jid) => (await getCachedGroupEntry(sock, jid))?.meta,
      getMessage: async (key) => (key.id ? sentMessages.get(key.id) : undefined),
    });
    activeSock = sock;
    let bufferFlushTimer: NodeJS.Timeout | null = null;

    // Auto-ACK top-level <status> stanzas that Baileys v6.7.x does not handle natively,
    // preventing the 50-minute WhatsApp stream:error (status 500) disconnect loop.
    sock.ws.on('CB:status', async (node) => {
      try {
        await sock.sendMessageAck(node);
      } catch (err) {
        logger.warn({ err, id: node?.attrs?.id }, 'Failed to ack CB:status stanza');
      }
    });

    sock.ev.on('creds.update', saveCreds);

    const pairingPhone = process.env.PAIRING_PHONE_NUMBER?.trim();
    if (pairingPhone && !state.creds.registered) {
      setTimeout(async () => {
        try {
          const code = await sock.requestPairingCode(pairingPhone);
          logger.info({ code }, 'WhatsApp Pairing Code generated');
        } catch (err) {
          logger.error({ err }, 'Failed to request pairing code');
        }
      }, 3000);
    }

    sock.ev.on('connection.update', (update) => {
      if (activeSock !== sock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr && !pairingPhone) {
        qrcode.generate(qr, { small: true });
      }

      if (connection === 'open') {
        attempt = 0;
        logger.info('WA-UNO Bot connected to WhatsApp');
        if (bufferFlushTimer) {
          clearTimeout(bufferFlushTimer);
        }
        // Guard against Baileys 6.7.x createBufferedFunction leaving ev buffered after offline decrypts.
        bufferFlushTimer = setTimeout(() => {
          bufferFlushTimer = null;
          if (activeSock === sock && sock.ev.isBuffering()) {
            logger.warn('Flushing lingering Baileys event buffer after connect');
            sock.ev.flush();
          }
        }, 5000);
      } else if (connection === 'close') {
        if (bufferFlushTimer) {
          clearTimeout(bufferFlushTimer);
          bufferFlushTimer = null;
        }
        const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
        if (statusCode === DisconnectReason.loggedOut) {
          logger.error(
            { statusCode },
            'Session logged out. Delete auth_info/ and re-link device.',
          );
          return;
        }

        const delayMs =
          statusCode === DisconnectReason.badSession || statusCode === 405
            ? Math.min(3000 * 2 ** attempt, 30000)
            : Math.min(2000 * 2 ** attempt, 8000);
        logger.warn({ statusCode, delayMs }, 'Connection closed. Reconnecting...');
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
        }
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          void connect(attempt + 1);
        }, delayMs);
      }
    });

    function getBotIds(): { jids: Set<string>; users: Set<string> } {
      const jids = new Set<string>();
      const users = new Set<string>();
      const candidates = [
        sock.user?.id,
        (sock.user as { lid?: string } | undefined)?.lid,
        state.creds.me?.id,
        (state.creds.me as { lid?: string } | undefined)?.lid,
      ];
      for (const raw of candidates) {
        if (!raw) continue;
        const norm = normalizePlayerJid({ remoteJid: raw });
        if (norm) {
          jids.add(norm);
          const userPart = norm.split('@')[0];
          if (userPart) users.add(userPart);
        }
      }
      return { jids, users };
    }

    sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
      if (action !== 'add' || !id.endsWith('@g.us')) return;
      const { jids: botJids } = getBotIds();
      const addedBot = participants.some((p) => {
        const norm = normalizePlayerJid({ remoteJid: p });
        return norm !== '' && botJids.has(norm);
      });
      if (!addedBot) return;
      try {
        await controller.handleBotAddedToGroup(id);
      } catch (err) {
        logger.error({ err, groupJid: id }, 'Failed to send group welcome message');
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      const { jids: botJids, users: botUsers } = getBotIds();

      for (const msg of messages) {
        if (msg.key.fromMe) continue;
        const chatJid = msg.key.remoteJid;
        if (!chatJid || chatJid === 'status@broadcast') continue;

        const unwrapped = msg.message ? unwrapMessageContent(msg.message) : undefined;
        const text = msg.message ? extractMessageText(msg) : '';
        logger.info(
          {
            chatJid,
            hasMessage: Boolean(msg.message),
            hasText: Boolean(text),
            stubType: msg.messageStubType,
          },
          'Incoming WA message',
        );
        if (!msg.message || !text) continue;

        const isGroup = chatJid.endsWith('@g.us');
        const senderJid = normalizePlayerJid(
          msg.key as {
            remoteJid?: string | null;
            participant?: string | null;
            participantPn?: string | null;
          },
        );
        if (!senderJid) continue;

        const nativeTransportJid = normalizePlayerJid({
          remoteJid: isGroup ? msg.key.participant : msg.key.remoteJid,
        });
        if (nativeTransportJid && !nativeTransportJid.endsWith('@g.us')) {
          dmJidMap.set(senderJid, nativeTransportJid);
        }

        const senderName = msg.pushName || senderJid.split('@')[0];
        const contextInfo =
          unwrapped?.extendedTextMessage?.contextInfo ??
          unwrapped?.imageMessage?.contextInfo ??
          unwrapped?.videoMessage?.contextInfo ??
          unwrapped?.documentMessage?.contextInfo;
        const mentionedJids = contextInfo?.mentionedJid ?? [];
        const isBotMentioned =
          mentionedJids.some((m) => {
            const norm = normalizePlayerJid({ remoteJid: m });
            const userPart = norm.split('@')[0];
            return (norm !== '' && botJids.has(norm)) || (userPart !== '' && botUsers.has(userPart));
          }) || Array.from(botUsers).some((u) => text.includes(`@${u}`));

        const quotedMessage = contextInfo?.quotedMessage;
        const rawQuotedText = quotedMessage ? extractContentText(quotedMessage).trim() : '';
        const quotedText = rawQuotedText
          ? rawQuotedText.slice(0, MAX_QUOTED_TEXT_LENGTH)
          : undefined;
        const quotedStanzaId = contextInfo?.stanzaId ?? undefined;
        const quotedParticipantNorm = contextInfo?.participant
          ? normalizePlayerJid({ remoteJid: contextInfo.participant })
          : '';
        const quotedParticipantUser = quotedParticipantNorm.split('@')[0] ?? '';
        const isReplyingToBot = Boolean(
          quotedMessage &&
            ((quotedStanzaId && sentMessages.has(quotedStanzaId)) ||
              (quotedParticipantNorm !== '' && botJids.has(quotedParticipantNorm)) ||
              (quotedParticipantUser !== '' && botUsers.has(quotedParticipantUser))),
        );

        const groupCtx = isGroup
          ? await resolveGroupContext(sock, chatJid, senderJid)
          : { groupName: undefined, isGroupAdmin: false };

        try {
          await controller.handleMessage({
            chatJid,
            senderJid,
            senderName,
            text,
            isGroup,
            groupName: groupCtx.groupName,
            isGroupAdmin: groupCtx.isGroupAdmin,
            isBotMentioned,
            quotedText,
            isReplyingToBot,
          });
        } catch (err) {
          logger.error({ err, chatJid }, 'Error handling incoming WhatsApp command');
        }
      }
    });
  }

  await connect(initialAttempt);
}
