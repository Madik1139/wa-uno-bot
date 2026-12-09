import { GameRulesCache } from '../../core/rulesCache.js';
import type { BotIncomingContext, BotServices } from '../../core/botServices.js';
import type { GameModule } from '../../core/gameModule.js';
import { SessionStore, SessionStoreError } from '../../core/sessionStore.js';
import { isTriviaStartCommand, parseTriviaCommand } from './commands.js';
import {
  advanceTriviaQuestion,
  createTriviaSession,
  DEFAULT_TRIVIA_RULES,
  getEffectiveTriviaRules,
  getFallbackTriviaQuestions,
  getTriviaStandings,
  submitTriviaAnswer,
  updateTriviaRules,
} from './engine.js';
import {
  buildTriviaGenerationPrompt,
  parseTriviaQuestionsJson,
  TRIVIA_SYSTEM_INSTRUCTION,
} from './prompts.js';
import {
  formatTriviaCorrectMessage,
  formatTriviaHelp,
  formatTriviaQuestionMessage,
  formatTriviaRulesMessage,
  formatTriviaSummaryMessage,
  formatTriviaTimeoutMessage,
} from './templates.js';
import type { TriviaQuestion, TriviaRules, TriviaSession } from './types.js';

export interface TriviaControllerOptions {
  questionTimeoutMs?: number;
  nextQuestionDelayMs?: number;
  rng?: () => number;
}

const DEFAULT_NEXT_QUESTION_DELAY_MS = 3_000;

/**
 * Isolated GameModule controller for Kuis / Trivia Topik Bebas.
 */
export class TriviaController implements GameModule {
  readonly id = 'trivia';
  readonly displayName = 'Kuis Trivia';
  readonly aliases = ['kuis', 'trivia'] as const;

  private readonly services: BotServices;
  private readonly store = new SessionStore<TriviaSession>();
  private readonly rulesCache: GameRulesCache<TriviaRules>;
  private readonly questionTimeoutMsOverride?: number;
  private readonly nextQuestionDelayMs: number;
  private readonly rng: () => number;

  constructor(services: BotServices, options: TriviaControllerOptions = {}) {
    this.services = services;
    this.questionTimeoutMsOverride = options.questionTimeoutMs;
    this.nextQuestionDelayMs =
      options.nextQuestionDelayMs ?? DEFAULT_NEXT_QUESTION_DELAY_MS;
    this.rng = options.rng ?? Math.random;
    this.rulesCache = new GameRulesCache(
      this.id,
      DEFAULT_TRIVIA_RULES,
      (base, patch) => getEffectiveTriviaRules({ rules: { ...base, ...patch } }),
      () => this.services.stats,
    );
  }

  private getSavedRules(chatJid: string): TriviaRules {
    return this.rulesCache.get(chatJid);
  }

  private saveRules(chatJid: string, rules: TriviaRules): void {
    this.rulesCache.save(chatJid, rules);
  }

  private getQuestionTimeoutMs(session?: TriviaSession): number {
    return (
      this.questionTimeoutMsOverride ??
      getEffectiveTriviaRules(session).questionTimeoutSec * 1000
    );
  }

  hasActiveSession(chatJid: string): boolean {
    return this.store.has(chatJid);
  }

  isStartCommand(rawText: string, prefix: string): boolean {
    return isTriviaStartCommand(rawText, prefix);
  }

  getHelpText(prefix: string): string {
    return formatTriviaHelp(prefix);
  }

  getAiContextSummary(chatJid: string): string | null {
    const session = this.store.get(chatJid);
    if (!session) return null;
    return [
      '[KONTEKS GAME AKTIF: KUIS TRIVIA]',
      `Topik: ${session.topic}`,
      `Soal saat ini: ${session.currentIndex + 1}/${session.questions.length}`,
      'Jangan membocorkan jawaban soal kuis yang sedang berlangsung.',
    ].join('\n');
  }

  clearAll(): void {
    this.rulesCache.clear();
    this.store.clearAll();
  }

  private async fetchQuestions(
    topic: string,
    count: number,
  ): Promise<{ questions: TriviaQuestion[]; source: 'ai' | 'local' }> {
    if (this.services.aiClient?.generate) {
      try {
        const raw = await this.services.aiClient.generate({
          systemInstruction: TRIVIA_SYSTEM_INSTRUCTION,
          prompt: buildTriviaGenerationPrompt(topic, count),
          maxOutputTokens: Math.min(1200, count * 160),
          temperature: 0.7,
        });
        const parsed = parseTriviaQuestionsJson(raw);
        if (parsed && parsed.length >= Math.min(3, count)) {
          return { questions: parsed.slice(0, count), source: 'ai' };
        }
      } catch (err) {
        this.services.onError?.('trivia.generate', err);
      }
    }
    return {
      questions: getFallbackTriviaQuestions(topic, count, this.rng),
      source: 'local',
    };
  }

  private scheduleQuestionTimer(chatJid: string, questionIndex: number): void {
    const session = this.store.get(chatJid);
    const timeoutMs = this.getQuestionTimeoutMs(session);
    this.store.setTimer(chatJid, 'question', timeoutMs, async () => {
      await this.handleQuestionTimeout(chatJid, questionIndex);
    });
  }

  private async handleQuestionTimeout(
    chatJid: string,
    expectedIndex: number,
  ): Promise<void> {
    try {
      const result = await this.store.withLock(chatJid, (session) => {
        if (session.status !== 'PLAYING' || session.currentIndex !== expectedIndex) {
          return null;
        }
        const question = session.questions[session.currentIndex];
        const next: TriviaSession = {
          ...session,
          status: 'BETWEEN_QUESTIONS',
          updatedAt: this.services.nowFn(),
        };
        this.store.set(chatJid, next);
        return { session: next, question };
      });

      if (!result) return;
      const hasNext = result.session.currentIndex + 1 < result.session.questions.length;
      await this.services.enqueueText(
        chatJid,
        formatTriviaTimeoutMessage(
          result.question,
          'timeout',
          hasNext,
          result.session.roundCorrectNames ?? [],
        ),
      );
      await this.scheduleNextOrFinish(chatJid, result.session);
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('trivia.timeout', err);
      }
    }
  }

  private async scheduleNextOrFinish(
    chatJid: string,
    session: TriviaSession,
  ): Promise<void> {
    const hasNext = session.currentIndex + 1 < session.questions.length;
    if (!hasNext) {
      await this.finishSession(chatJid, false);
      return;
    }

    this.store.setTimer(chatJid, 'next', this.nextQuestionDelayMs, async () => {
      try {
        const nextQuestionState = await this.store.withLock(chatJid, (current) => {
          const { session: advanced, finished } = advanceTriviaQuestion(
            current,
            this.services.nowFn(),
          );
          if (finished) {
            return { finished: true as const, session: advanced };
          }
          this.store.set(chatJid, advanced);
          return {
            finished: false as const,
            session: advanced,
            question: advanced.questions[advanced.currentIndex],
          };
        });

        if (nextQuestionState.finished) {
          await this.finishSession(chatJid, false);
          return;
        }

        const prefix = this.services.getPrefix();
        await this.services.enqueueText(
          chatJid,
          formatTriviaQuestionMessage(
            nextQuestionState.session,
            nextQuestionState.question,
            prefix,
            Math.round(this.getQuestionTimeoutMs(nextQuestionState.session) / 1000),
          ),
        );
        this.scheduleQuestionTimer(chatJid, nextQuestionState.session.currentIndex);
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('trivia.next', err);
        }
      }
    });
  }

  private async finishSession(
    chatJid: string,
    stoppedEarly: boolean,
  ): Promise<void> {
    let finalSession: TriviaSession | undefined;
    try {
      finalSession = await this.store.deleteWithLock(chatJid);
    } catch (err) {
      if (err instanceof SessionStoreError && err.code === 'SESSION_NOT_FOUND') {
        return;
      }
      if (err instanceof SessionStoreError && err.code === 'SESSION_BUSY') {
        finalSession = this.store.get(chatJid);
        if (!finalSession) return;
        this.store.delete(chatJid);
      } else {
        throw err;
      }
    }
    if (!finalSession || finalSession.status === 'PREPARING') {
      if (stoppedEarly) {
        await this.services.enqueueText(
          chatJid,
          '🛑 *Kuis Trivia Dihentikan.* Sesi kuis telah ditutup.',
        );
      }
      return;
    }

    const standings = getTriviaStandings(finalSession);
    const isGroupChat = chatJid.endsWith('@g.us');
    if (!stoppedEarly && isGroupChat && standings.length > 0 && this.services.stats) {
      const topPoints = standings[0].points;
      try {
        this.services.stats.recordMinigameResult({
          gameType: this.id,
          participants: standings.map((s) => ({
            jid: s.jid,
            name: s.name,
            isWinner: topPoints > 0 && s.points === topPoints,
            points: s.points,
          })),
          endedAt: this.services.nowFn(),
        });
      } catch (err) {
        this.services.onError?.('trivia.stats', err);
      }
    }

    await this.services.enqueueText(
      chatJid,
      formatTriviaSummaryMessage(finalSession, stoppedEarly),
    );
  }

  async handleMessage(ctx: BotIncomingContext): Promise<boolean> {
    const prefix = this.services.getPrefix();
    const cmd = parseTriviaCommand(ctx.text, prefix);
    if (!cmd) return false;

    const chatJid = ctx.chatJid;

    if (cmd.type === 'start') {
      if (this.store.has(chatJid)) {
        await this.services.enqueueText(
          chatJid,
          `ℹ️ Kuis Trivia sedang berlangsung! Jawab dengan \`${prefix}a\`/\`${prefix}b\`/\`${prefix}c\`/\`${prefix}d\` atau hentikan dengan \`${prefix}stop\`.`,
        );
        return true;
      }

      const rules = this.getSavedRules(chatJid);
      const hasExplicitCount = /\s+\d+$/.test(ctx.text.trim());
      const count = hasExplicitCount ? cmd.count : rules.defaultCount;

      const placeholder = createTriviaSession(
        chatJid,
        ctx.senderJid,
        ctx.senderName,
        cmd.topic,
        getFallbackTriviaQuestions(cmd.topic, count, this.rng),
        'local',
        this.services.nowFn(),
        rules,
      );
      placeholder.status = 'PREPARING';
      this.store.set(chatJid, placeholder);
      const startEpoch = this.store.getEpoch(chatJid);

      try {
        await this.services.enqueueText(
          chatJid,
          `🧠 Menyiapkan *${count} soal* kuis topik *${cmd.topic}*...`,
        );

        const { questions, source } = await this.fetchQuestions(cmd.topic, count);

        const startedSession = await this.store.withLock(chatJid, (current) => {
          if (
            this.store.getEpoch(chatJid) !== startEpoch ||
            current.status !== 'PREPARING'
          ) {
            return null;
          }
          const ready = createTriviaSession(
            chatJid,
            ctx.senderJid,
            ctx.senderName,
            cmd.topic,
            questions,
            source,
            this.services.nowFn(),
            rules,
          );
          this.store.set(chatJid, ready);
          return ready;
        });

        if (!startedSession) {
          return true;
        }

        await this.services.enqueueText(
          chatJid,
          formatTriviaQuestionMessage(
            startedSession,
            startedSession.questions[0],
            prefix,
            Math.round(this.getQuestionTimeoutMs(startedSession) / 1000),
          ),
        );
        this.scheduleQuestionTimer(chatJid, 0);
      } catch (err) {
        if (this.store.getEpoch(chatJid) === startEpoch) {
          await this.store.deleteWithLock(chatJid).catch(() => {});
        }
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('trivia.start', err);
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

    if (cmd.type === 'stop') {
      const existing = this.store.get(chatJid);
      if (
        existing &&
        ctx.isGroup &&
        ctx.senderJid !== existing.hostJid &&
        !ctx.isGroupAdmin
      ) {
        await this.services.enqueueText(
          chatJid,
          '⚠️ Hanya host kuis atau admin grup yang bisa menghentikan kuis.',
        );
        return true;
      }
      await this.finishSession(chatJid, true);
      return true;
    }

    if (cmd.type === 'skip') {
      const existing = this.store.get(chatJid);
      if (
        existing &&
        ctx.isGroup &&
        ctx.senderJid !== existing.hostJid &&
        !ctx.isGroupAdmin
      ) {
        await this.services.enqueueText(
          chatJid,
          '⚠️ Hanya host kuis atau admin grup yang bisa melewati soal.',
        );
        return true;
      }
      try {
        const skipped = await this.store.withLock(chatJid, (session) => {
          if (session.status !== 'PLAYING') return null;
          this.store.clearTimer(chatJid, 'question');
          const question = session.questions[session.currentIndex];
          const next: TriviaSession = {
            ...session,
            status: 'BETWEEN_QUESTIONS',
            updatedAt: this.services.nowFn(),
          };
          this.store.set(chatJid, next);
          return { session: next, question };
        });
        if (!skipped) return true;
        const hasNext =
          skipped.session.currentIndex + 1 < skipped.session.questions.length;
        await this.services.enqueueText(
          chatJid,
          formatTriviaTimeoutMessage(skipped.question, 'skip', hasNext),
        );
        await this.scheduleNextOrFinish(chatJid, skipped.session);
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('trivia.skip', err);
        }
      }
      return true;
    }

    if (cmd.type === 'answer') {
      try {
        const answerOutcome = await this.store.withLock(chatJid, (session) => {
          const result = submitTriviaAnswer(
            session,
            ctx.senderJid,
            ctx.senderName,
            cmd.optionIndex,
            this.services.nowFn(),
          );
          this.store.set(chatJid, result.session);
          if (result.outcome === 'correct' && result.closeQuestion) {
            this.store.clearTimer(chatJid, 'question');
          }
          return {
            result,
            question: session.questions[session.currentIndex],
          };
        });

        if (answerOutcome.result.outcome === 'correct') {
          if (answerOutcome.result.closeQuestion) {
            const hasNext =
              answerOutcome.result.session.currentIndex + 1 <
              answerOutcome.result.session.questions.length;
            await this.services.enqueueText(
              chatJid,
              formatTriviaCorrectMessage(
                ctx.senderName,
                answerOutcome.question,
                answerOutcome.result.pointsAwarded,
                hasNext,
              ),
              [ctx.senderJid],
            );
            await this.scheduleNextOrFinish(chatJid, answerOutcome.result.session);
          } else {
            await this.services.enqueueText(
              chatJid,
              `📩 Jawaban *${ctx.senderName}* sudah tercatat! Menunggu waktu habis untuk pemain lain.`,
              [ctx.senderJid],
            );
          }
        }
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('trivia.answer', err);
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
      ? getEffectiveTriviaRules(session)
      : this.getSavedRules(chatJid);

    if (args.length === 0) {
      await this.services.enqueueText(
        chatJid,
        formatTriviaRulesMessage(currentRules, prefix),
      );
      return true;
    }

    if (session) {
      await this.services.enqueueText(
        chatJid,
        `⚠️ Aturan Kuis Trivia tidak bisa diubah saat sesi sedang berlangsung. Ubah setelah sesi selesai dengan \`${prefix}rule kuis <opsi> <nilai>\`.`,
      );
      return true;
    }

    if (ctx.isGroup && !ctx.isGroupAdmin) {
      await this.services.enqueueText(
        chatJid,
        '🚫 Hanya Admin Grup yang dapat mengubah aturan default Kuis Trivia di grup ini.',
      );
      return true;
    }

    const key = args[0].toLowerCase();
    const val = args[1]?.toLowerCase();
    let nextRules: TriviaRules | null = null;

    if (key === 'reset' || key === 'default' || key === 'standar') {
      nextRules = { ...DEFAULT_TRIVIA_RULES };
    } else if (key === 'count' || key === 'soal' || key === 'jumlah') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 3 || n > 10) {
        await this.services.enqueueText(
          chatJid,
          `❓ Jumlah soal default harus antara *3 sampai 10*. Contoh: \`${prefix}rule kuis count 8\``,
        );
        return true;
      }
      nextRules = updateTriviaRules(currentRules, { defaultCount: n });
    } else if (key === 'timer' || key === 'waktu') {
      const sec = Number(val);
      if (!Number.isInteger(sec) || sec < 15 || sec > 60) {
        await this.services.enqueueText(
          chatJid,
          `❓ Waktu per soal harus antara *15 sampai 60 detik*. Contoh: \`${prefix}rule kuis timer 30\``,
        );
        return true;
      }
      nextRules = updateTriviaRules(currentRules, { questionTimeoutSec: sec });
    } else if (key === 'mode' || key === 'jawab') {
      if (val === 'first' || val === 'rebutan' || val === 'cepat') {
        nextRules = updateTriviaRules(currentRules, { answerMode: 'first' });
      } else if (val === 'all' || val === 'semua') {
        nextRules = updateTriviaRules(currentRules, { answerMode: 'all' });
      } else {
        await this.services.enqueueText(
          chatJid,
          `❓ Nilai \`mode\` tidak valid. Pilih: \`first\` atau \`all\`. Contoh: \`${prefix}rule kuis mode all\``,
        );
        return true;
      }
    } else if (key === 'penalty' || key === 'penalti' || key === 'minus') {
      if (val === 'on' || val === 'aktif' || val === 'ya') {
        nextRules = updateTriviaRules(currentRules, { wrongPenalty: true });
      } else if (val === 'off' || val === 'mati' || val === 'tidak') {
        nextRules = updateTriviaRules(currentRules, { wrongPenalty: false });
      } else {
        nextRules = updateTriviaRules(currentRules, {
          wrongPenalty: !currentRules.wrongPenalty,
        });
      }
    } else {
      await this.services.enqueueText(
        chatJid,
        `❓ Opsi aturan Kuis Trivia tidak dikenal: \`${args[0]}\`.\n\n${formatTriviaRulesMessage(currentRules, prefix)}`,
      );
      return true;
    }

    this.saveRules(chatJid, nextRules);
    await this.services.enqueueText(
      chatJid,
      `✅ Aturan Kuis Trivia diperbarui!\n\n${formatTriviaRulesMessage(nextRules, prefix)}`,
    );
    return true;
  }
}
