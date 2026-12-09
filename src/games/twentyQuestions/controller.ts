import { GameRulesCache } from '../../core/rulesCache.js';
import type { BotIncomingContext, BotServices } from '../../core/botServices.js';
import type { GameModule } from '../../core/gameModule.js';
import { SessionStore, SessionStoreError } from '../../core/sessionStore.js';
import {
  isTwentyQuestionsStartCommand,
  parseTwentyQuestionsCommand,
} from './commands.js';
import {
  checkSecretGuess,
  createTwentyQuestionsSession,
  DEFAULT_TWENTY_QUESTIONS_RULES,
  evaluateYesNoLocally,
  getEffectiveTwentyQuestionsRules,
  MAX_HINTS,
  pickFallbackSecret,
  recordQuestion,
  revealNextHint,
  updateTwentyQuestionsRules,
} from './engine.js';
import {
  buildSecretPickerPrompt,
  buildYesNoJudgePrompt,
  parseSecretTargetJson,
  parseYesNoResponseJson,
  SECRET_PICKER_SYSTEM_INSTRUCTION,
  YES_NO_JUDGE_SYSTEM_INSTRUCTION,
} from './prompts.js';
import {
  formatTwentyQuestionsHelp,
  formatTwentyQuestionsReveal,
  formatTwentyQuestionsRulesMessage,
  formatTwentyQuestionsStart,
  formatTwentyQuestionsWin,
  formatTwentyQuestionsWrongGuess,
  formatYesNoAnswer,
} from './templates.js';
import type {
  SecretTarget,
  TwentyQuestionsRules,
  TwentyQuestionsSession,
  YesNoVerdict,
} from './types.js';

export interface TwentyQuestionsControllerOptions {
  idleTimeoutMs?: number;
  rng?: () => number;
}

/**
 * Isolated GameModule controller for Tebak Kata / 20 Pertanyaan (AI Game Master).
 */
export class TwentyQuestionsController implements GameModule {
  readonly id = 'twenty_questions';
  readonly displayName = 'Tebak Kata (20 Pertanyaan)';
  readonly aliases = ['tebakkata', 'tk', '20q'] as const;

  private readonly services: BotServices;
  private readonly store = new SessionStore<TwentyQuestionsSession>();
  private readonly rulesCache: GameRulesCache<TwentyQuestionsRules>;
  private readonly idleTimeoutMsOverride?: number;
  private readonly rng: () => number;

  constructor(
    services: BotServices,
    options: TwentyQuestionsControllerOptions = {},
  ) {
    this.services = services;
    this.idleTimeoutMsOverride = options.idleTimeoutMs;
    this.rng = options.rng ?? Math.random;
    this.rulesCache = new GameRulesCache(
      this.id,
      DEFAULT_TWENTY_QUESTIONS_RULES,
      (base, patch) => getEffectiveTwentyQuestionsRules({ rules: { ...base, ...patch } }),
      () => this.services.stats,
    );
  }

  private getSavedRules(chatJid: string): TwentyQuestionsRules {
    return this.rulesCache.get(chatJid);
  }

  private saveRules(chatJid: string, rules: TwentyQuestionsRules): void {
    this.rulesCache.save(chatJid, rules);
  }

  hasActiveSession(chatJid: string): boolean {
    return this.store.has(chatJid);
  }

  isStartCommand(rawText: string, prefix: string): boolean {
    return isTwentyQuestionsStartCommand(rawText, prefix);
  }

  getHelpText(prefix: string): string {
    return formatTwentyQuestionsHelp(prefix);
  }

  getAiContextSummary(chatJid: string): string | null {
    const session = this.store.get(chatJid);
    if (!session) return null;
    return [
      '[KONTEKS GAME AKTIF: TEBAK KATA 20 PERTANYAAN]',
      `Kategori: ${session.target.category}`,
      `Pertanyaan digunakan: ${session.questionsAsked.length}/${session.maxQuestions}`,
      'DILARANG keras menebak atau membocorkan kata rahasia.',
    ].join('\n');
  }

  clearAll(): void {
    this.rulesCache.clear();
    this.store.clearAll();
  }

  private resetIdleTimer(chatJid: string): void {
    const session = this.store.get(chatJid);
    if (!session) return;
    const expectedStartedAt = session.startedAt;
    const idleMs =
      this.idleTimeoutMsOverride ??
      getEffectiveTwentyQuestionsRules(session).idleTimeoutMin * 60 * 1000;
    this.store.setTimer(chatJid, 'idle', idleMs, async () => {
      try {
        const removed = await this.store.deleteWithLock(
          chatJid,
          (s) => s.startedAt === expectedStartedAt,
        );
        if (!removed) return;
        await this.services.enqueueText(
          chatJid,
          formatTwentyQuestionsReveal(removed.target.word, 'timeout'),
        );
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('twentyQuestions.idle', err);
        }
      }
    });
  }

  private async pickSecret(
    category?: string,
  ): Promise<{ target: SecretTarget; source: 'ai' | 'local' }> {
    if (this.services.aiClient?.generate) {
      try {
        const raw = await this.services.aiClient.generate({
          systemInstruction: SECRET_PICKER_SYSTEM_INSTRUCTION,
          prompt: buildSecretPickerPrompt(category),
          maxOutputTokens: 220,
          temperature: 0.9,
        });
        const parsed = parseSecretTargetJson(raw);
        if (parsed) {
          return { target: parsed, source: 'ai' };
        }
      } catch (err) {
        this.services.onError?.('twentyQuestions.pickSecret', err);
      }
    }
    return {
      target: pickFallbackSecret(category, this.rng),
      source: 'local',
    };
  }

  private async judgeQuestion(
    target: SecretTarget,
    question: string,
    source: 'ai' | 'local',
  ): Promise<{ verdict: YesNoVerdict; note?: string } | null> {
    if (this.services.aiClient?.generate) {
      try {
        const raw = await this.services.aiClient.generate({
          systemInstruction: YES_NO_JUDGE_SYSTEM_INSTRUCTION,
          prompt: buildYesNoJudgePrompt(target, question),
          maxOutputTokens: 80,
          temperature: 0.2,
        });
        const parsed = parseYesNoResponseJson(raw);
        if (parsed) {
          return parsed;
        }
      } catch (err) {
        this.services.onError?.('twentyQuestions.judge', err);
      }
    }
    if (source === 'ai' && (!target.traits || target.traits.length === 0)) {
      return null;
    }
    return evaluateYesNoLocally(question, target);
  }

  async handleMessage(ctx: BotIncomingContext): Promise<boolean> {
    const prefix = this.services.getPrefix();
    const cmd = parseTwentyQuestionsCommand(ctx.text, prefix);
    if (!cmd) return false;

    const chatJid = ctx.chatJid;

    if (cmd.type === 'start') {
      if (this.store.has(chatJid)) {
        await this.services.enqueueText(
          chatJid,
          `ℹ️ Sesi Tebak Kata sudah aktif! Ketik \`${prefix}tanya ...\` atau \`${prefix}tebak ...\`.`,
        );
        return true;
      }

      const rules = this.getSavedRules(chatJid);
      const placeholder = createTwentyQuestionsSession(
        chatJid,
        ctx.senderJid,
        ctx.senderName,
        pickFallbackSecret(cmd.category, this.rng),
        'local',
        this.services.nowFn(),
        rules,
      );
      placeholder.status = 'PREPARING';
      this.store.set(chatJid, placeholder);
      const startEpoch = this.store.getEpoch(chatJid);

      try {
        const { target, source } = await this.pickSecret(cmd.category);
        const session = await this.store.withLock(chatJid, (current) => {
          if (
            this.store.getEpoch(chatJid) !== startEpoch ||
            current.status !== 'PREPARING'
          ) {
            return null;
          }
          const ready = createTwentyQuestionsSession(
            chatJid,
            ctx.senderJid,
            ctx.senderName,
            target,
            source,
            this.services.nowFn(),
            rules,
          );
          this.store.set(chatJid, ready);
          return ready;
        });

        if (!session) return true;
        this.resetIdleTimer(chatJid);

        await this.services.enqueueText(
          chatJid,
          formatTwentyQuestionsStart(session, prefix),
        );
      } catch (err) {
        if (this.store.getEpoch(chatJid) === startEpoch) {
          await this.store.deleteWithLock(chatJid).catch(() => {});
        }
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('twentyQuestions.start', err);
        }
      }
      return true;
    }

    if (!this.store.has(chatJid)) {
      return false;
    }

    if (cmd.type === 'rule') {
      return this.handleRuleCommand(ctx, cmd.args);
    }

    if (cmd.type === 'give_up') {
      try {
        const existing = this.store.get(chatJid);
        if (!existing) return true;
        if (
          ctx.isGroup &&
          ctx.senderJid !== existing.hostJid &&
          !ctx.isGroupAdmin
        ) {
          await this.services.enqueueText(
            chatJid,
            '⚠️ Hanya pemulai sesi atau admin grup yang bisa mengakhiri Tebak Kata.',
          );
          return true;
        }
        const revealedWord = await this.store.withLock(chatJid, (session) => {
          this.store.delete(chatJid);
          return session.target.word;
        });
        await this.services.enqueueText(
          chatJid,
          formatTwentyQuestionsReveal(revealedWord, 'give_up'),
        );
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('twentyQuestions.giveUp', err);
        }
      }
      return true;
    }

    if (cmd.type === 'hint') {
      try {
        const res = await this.store.withLock(chatJid, (session) => {
          if (session.status !== 'PLAYING') return null;
          const revealed = revealNextHint(session, this.services.nowFn());
          this.store.set(chatJid, revealed.session);
          return revealed;
        });
        if (!res) {
          await this.services.enqueueText(
            chatJid,
            '⏳ Sesi Tebak Kata sedang disiapkan, tunggu sebentar...',
          );
          return true;
        }
        this.resetIdleTimer(chatJid);
        const maxHints = res.session.maxHints ?? MAX_HINTS;
        if (!res.hint) {
          await this.services.enqueueText(
            chatJid,
            maxHints === 0
              ? 'ℹ️ Fitur petunjuk (.hint) sedang dimatikan di aturan sesi ini.'
              : `ℹ️ Semua petunjuk (${maxHints}/${maxHints}) sudah dibuka!`,
          );
          return true;
        }
        await this.services.enqueueText(
          chatJid,
          `💡 *Petunjuk ${res.hintNumber}/${maxHints}:* ${res.hint}`,
        );
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('twentyQuestions.hint', err);
        }
      }
      return true;
    }

    if (cmd.type === 'ask') {
      try {
        const snapshot = this.store.get(chatJid);
        if (!snapshot) return true;
        if (snapshot.status !== 'PLAYING') {
          await this.services.enqueueText(
            chatJid,
            '⏳ Sesi Tebak Kata sedang disiapkan, tunggu sebentar...',
          );
          return true;
        }
        const expectedStartedAt = snapshot.startedAt;
        const judged = await this.judgeQuestion(
          snapshot.target,
          cmd.question,
          snapshot.source,
        );
        if (!judged) {
          await this.services.enqueueText(
            chatJid,
            '⚠️ Maaf, AI sedang sibuk menilai pertanyaanmu. Coba kirim ulang sebentar lagi (kuota pertanyaan tidak berkurang).',
          );
          return true;
        }

        const outcome = await this.store.withLock(chatJid, (session) => {
          if (session.startedAt !== expectedStartedAt) {
            return null;
          }
          const recorded = recordQuestion(
            session,
            ctx.senderJid,
            ctx.senderName,
            cmd.question,
            judged.verdict,
            judged.note,
            this.services.nowFn(),
          );
          if (recorded.exhausted) {
            this.store.delete(chatJid);
          } else {
            this.store.set(chatJid, recorded.session);
          }
          return {
            judged,
            recorded,
            word: session.target.word,
          };
        });

        if (!outcome) return true;

        const lastLog =
          outcome.recorded.session.questionsAsked[
            outcome.recorded.session.questionsAsked.length - 1
          ];

        await this.services.enqueueText(
          chatJid,
          formatYesNoAnswer(
            lastLog.verdict,
            lastLog.note,
            outcome.recorded.session.questionsAsked.length,
            outcome.recorded.session.maxQuestions,
          ),
        );

        if (outcome.recorded.exhausted) {
          await this.services.enqueueText(
            chatJid,
            formatTwentyQuestionsReveal(
              outcome.word,
              'exhausted',
              outcome.recorded.session.maxQuestions,
            ),
          );
        } else {
          this.resetIdleTimer(chatJid);
        }
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('twentyQuestions.ask', err);
        }
      }
      return true;
    }

    if (cmd.type === 'guess') {
      try {
        const outcome = await this.store.withLock(chatJid, (session) => {
          if (session.status !== 'PLAYING') return null;
          const checked = checkSecretGuess(
            session,
            ctx.senderJid,
            ctx.senderName,
            cmd.guess,
            this.services.nowFn(),
          );
          if (checked.correct) {
            this.store.delete(chatJid);
          } else {
            this.store.set(chatJid, checked.session);
          }
          return checked;
        });
        if (!outcome) {
          await this.services.enqueueText(
            chatJid,
            '⏳ Sesi Tebak Kata sedang disiapkan, tunggu sebentar...',
          );
          return true;
        }

        if (outcome.correct) {
          if (this.services.stats && chatJid.endsWith('@g.us')) {
            try {
              const participants = Object.entries(
                outcome.session.participants,
              ).map(([jid, name]) => ({
                jid,
                name,
                isWinner: jid === ctx.senderJid,
                points: jid === ctx.senderJid ? outcome.points : 0,
              }));
              this.services.stats.recordMinigameResult({
                gameType: this.id,
                participants,
                endedAt: this.services.nowFn(),
              });
            } catch (err) {
              this.services.onError?.('twentyQuestions.stats', err);
            }
          }

          await this.services.enqueueText(
            chatJid,
            formatTwentyQuestionsWin(
              ctx.senderName,
              outcome.session.target.word,
              outcome.points,
              outcome.session.questionsAsked.length,
            ),
            [ctx.senderJid],
          );
        } else {
          this.resetIdleTimer(chatJid);
          await this.services.enqueueText(
            chatJid,
            formatTwentyQuestionsWrongGuess(ctx.senderName, cmd.guess),
          );
        }
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('twentyQuestions.guess', err);
        }
      }
      return true;
    }

    return false;
  }

  async handleRuleCommand(
    ctx: BotIncomingContext,
    args: string[],
  ): Promise<boolean> {
    const prefix = this.services.getPrefix();
    const chatJid = ctx.chatJid;
    const session = this.store.get(chatJid);
    const currentRules = session
      ? getEffectiveTwentyQuestionsRules(session)
      : this.getSavedRules(chatJid);

    if (args.length === 0) {
      await this.services.enqueueText(
        chatJid,
        formatTwentyQuestionsRulesMessage(currentRules, prefix),
      );
      return true;
    }

    if (session) {
      await this.services.enqueueText(
        chatJid,
        `⚠️ Aturan Tebak Kata tidak bisa diubah saat sesi sedang berlangsung. Ubah setelah sesi selesai dengan \`${prefix}rule tebakkata <opsi> <nilai>\`.`,
      );
      return true;
    }

    if (ctx.isGroup && !ctx.isGroupAdmin) {
      await this.services.enqueueText(
        chatJid,
        '🚫 Hanya Admin Grup yang dapat mengubah aturan default Tebak Kata di grup ini.',
      );
      return true;
    }

    const key = args[0].toLowerCase();
    const val = args[1]?.toLowerCase();
    let nextRules: TwentyQuestionsRules | null = null;

    if (key === 'reset' || key === 'default' || key === 'standar') {
      nextRules = { ...DEFAULT_TWENTY_QUESTIONS_RULES };
    } else if (key === 'questions' || key === 'pertanyaan' || key === 'q') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 10 || n > 30) {
        await this.services.enqueueText(
          chatJid,
          `❓ Batas pertanyaan harus antara *10 sampai 30*. Contoh: \`${prefix}rule tebakkata questions 15\``,
        );
        return true;
      }
      nextRules = updateTwentyQuestionsRules(currentRules, { maxQuestions: n });
    } else if (key === 'hints' || key === 'hint' || key === 'petunjuk') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 0 || n > MAX_HINTS) {
        await this.services.enqueueText(
          chatJid,
          `❓ Batas petunjuk harus antara *0 sampai ${MAX_HINTS}*. Contoh: \`${prefix}rule tebakkata hints 1\``,
        );
        return true;
      }
      nextRules = updateTwentyQuestionsRules(currentRules, { maxHints: n });
    } else if (key === 'timeout' || key === 'idle' || key === 'waktu') {
      const mins = Number(val);
      if (!Number.isInteger(mins) || mins < 2 || mins > 10) {
        await this.services.enqueueText(
          chatJid,
          `❓ Waktu idle harus antara *2 sampai 10 menit*. Contoh: \`${prefix}rule tebakkata timeout 5\``,
        );
        return true;
      }
      nextRules = updateTwentyQuestionsRules(currentRules, { idleTimeoutMin: mins });
    } else {
      await this.services.enqueueText(
        chatJid,
        `❓ Opsi aturan Tebak Kata tidak dikenal: \`${args[0]}\`.\n\n${formatTwentyQuestionsRulesMessage(currentRules, prefix)}`,
      );
      return true;
    }

    this.saveRules(chatJid, nextRules);
    await this.services.enqueueText(
      chatJid,
      `✅ Aturan Tebak Kata diperbarui!\n\n${formatTwentyQuestionsRulesMessage(nextRules, prefix)}`,
    );
    return true;
  }
}
