import { GameRulesCache } from '../../core/rulesCache.js';
import type { BotIncomingContext, BotServices } from '../../core/botServices.js';
import type { GameModule } from '../../core/gameModule.js';
import { SessionStore, SessionStoreError } from '../../core/sessionStore.js';
import {
  isUndercoverDmWordCommand,
  isUndercoverStartCommand,
  parseUndercoverCommand,
} from './commands.js';
import {
  addUndercoverBots,
  buildLocalBotClue,
  createUndercoverLobby,
  DEFAULT_UNDERCOVER_RULES,
  getAlivePlayers,
  getCurrentCluePlayer,
  getEffectiveUndercoverRules,
  joinUndercoverLobby,
  leaveUndercoverLobby,
  pickFallbackWordPair,
  pickLocalBotVoteNumber,
  removeUndercoverBot,
  resolveUndercoverVoting,
  skipCurrentUndercoverClue,
  startUndercoverGame,
  submitMrWhiteGuess,
  submitUndercoverClue,
  submitUndercoverVote,
  UC_MIN_PLAYERS,
  UndercoverEngineError,
  updateUndercoverRules,
} from './engine.js';
import {
  buildBotCluePrompt,
  buildWordPairPrompt,
  parseWordPairJson,
  UNDERCOVER_CLUE_SYSTEM_INSTRUCTION,
  UNDERCOVER_PAIR_SYSTEM_INSTRUCTION,
} from './prompts.js';
import {
  formatMrWhiteLastChance,
  formatUndercoverClueTurn,
  formatUndercoverEliminated,
  formatUndercoverGameOver,
  formatUndercoverHelp,
  formatUndercoverLobby,
  formatUndercoverRulesMessage,
  formatUndercoverSecretDm,
  formatUndercoverTie,
  formatUndercoverVotingPrompt,
} from './templates.js';
import type {
  UndercoverPlayer,
  UndercoverRules,
  UndercoverSession,
  UndercoverWordPair,
} from './types.js';

export interface UndercoverControllerOptions {
  lobbyTimeoutMs?: number;
  clueTimeoutMs?: number;
  voteTimeoutMs?: number;
  mrWhiteGuessTimeoutMs?: number;
  rng?: () => number;
}

const DEFAULT_LOBBY_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_MR_WHITE_TIMEOUT_MS = 30_000;

/**
 * Isolated GameModule controller for Undercover / Mr. White.
 */
export class UndercoverController implements GameModule {
  readonly id = 'undercover';
  readonly displayName = 'Undercover';
  readonly aliases = ['undercover', 'uc'] as const;

  private readonly services: BotServices;
  private readonly store = new SessionStore<UndercoverSession>();
  private readonly rulesCache: GameRulesCache<UndercoverRules>;
  private readonly lobbyTimeoutMs: number;
  private readonly clueTimeoutMsOverride?: number;
  private readonly voteTimeoutMsOverride?: number;
  private readonly mrWhiteGuessTimeoutMs: number;
  private readonly rng: () => number;

  constructor(
    services: BotServices,
    options: UndercoverControllerOptions = {},
  ) {
    this.services = services;
    this.lobbyTimeoutMs = options.lobbyTimeoutMs ?? DEFAULT_LOBBY_TIMEOUT_MS;
    this.clueTimeoutMsOverride = options.clueTimeoutMs;
    this.voteTimeoutMsOverride = options.voteTimeoutMs;
    this.mrWhiteGuessTimeoutMs =
      options.mrWhiteGuessTimeoutMs ?? DEFAULT_MR_WHITE_TIMEOUT_MS;
    this.rng = options.rng ?? Math.random;
    this.rulesCache = new GameRulesCache(
      this.id,
      DEFAULT_UNDERCOVER_RULES,
      (base, patch) => getEffectiveUndercoverRules({ rules: { ...base, ...patch } }),
      () => this.services.stats,
    );
  }

  private getSavedRules(chatJid: string): UndercoverRules {
    return this.rulesCache.get(chatJid);
  }

  private saveRules(chatJid: string, rules: UndercoverRules): void {
    this.rulesCache.save(chatJid, rules);
  }

  hasActiveSession(chatJid: string): boolean {
    return this.store.has(chatJid);
  }

  isStartCommand(rawText: string, prefix: string): boolean {
    return isUndercoverStartCommand(rawText, prefix);
  }

  canHandleDmCommand(ctx: BotIncomingContext, prefix: string): boolean {
    return !ctx.isGroup && isUndercoverDmWordCommand(ctx.text, prefix);
  }

  getHelpText(prefix: string): string {
    return formatUndercoverHelp(prefix);
  }

  getAiContextSummary(chatJid: string): string | null {
    const session = this.store.get(chatJid);
    if (!session) return null;
    return [
      '[KONTEKS GAME AKTIF: UNDERCOVER]',
      `Fase: ${session.phase} | Ronde: ${session.round} | Pemain hidup: ${getAlivePlayers(session).length}/${session.players.length}`,
      'DILARANG keras menebak atau membocorkan kata rahasia atau peran pemain.',
    ].join('\n');
  }

  clearAll(): void {
    this.rulesCache.clear();
    this.store.clearAll();
  }

  private async fetchWordPair(
    theme?: string,
  ): Promise<{ pair: UndercoverWordPair; source: 'ai' | 'local' }> {
    if (this.services.aiClient?.generate) {
      try {
        const raw = await this.services.aiClient.generate({
          systemInstruction: UNDERCOVER_PAIR_SYSTEM_INSTRUCTION,
          prompt: buildWordPairPrompt(theme),
          maxOutputTokens: 120,
          temperature: 0.9,
        });
        const parsed = parseWordPairJson(raw);
        if (parsed) {
          return { pair: parsed, source: 'ai' };
        }
      } catch (err) {
        this.services.onError?.('undercover.wordPair', err);
      }
    }
    return { pair: pickFallbackWordPair(theme, this.rng), source: 'local' };
  }

  private async generateBotClue(
    bot: UndercoverPlayer,
    session: UndercoverSession,
  ): Promise<string> {
    if (this.services.aiClient?.generate) {
      try {
        const raw = await this.services.aiClient.generate({
          systemInstruction: UNDERCOVER_CLUE_SYSTEM_INSTRUCTION,
          prompt: buildBotCluePrompt(bot, session),
          maxOutputTokens: 50,
          temperature: 0.8,
        });
        const cleaned = raw.replace(/^["']|["']$/g, '').trim().slice(0, 80);
        if (cleaned) return cleaned;
      } catch (err) {
        this.services.onError?.('undercover.botClue', err);
      }
    }
    return buildLocalBotClue(bot, session);
  }

  private scheduleLobbyTimeout(groupJid: string): void {
    this.store.setTimer(groupJid, 'lobby', this.lobbyTimeoutMs, async () => {
      try {
        const removed = await this.store.deleteWithLock(
          groupJid,
          (s) => s.phase === 'LOBBY',
        );
        if (!removed) return;
        await this.services.enqueueText(
          groupJid,
          '⌛ Lobi Undercover ditutup otomatis karena tidak dimulai dalam 5 menit.',
        );
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('undercover.lobbyTimeout', err);
        }
      }
    });
  }

  private async promptCurrentClueOrBot(groupJid: string): Promise<void> {
    const session = this.store.get(groupJid);
    if (!session || session.phase !== 'CLUE_PHASE') return;
    const current = getCurrentCluePlayer(session);
    if (!current) return;

    if (current.isBot) {
      this.store.setTimer(
        groupJid,
        'botTurn',
        this.services.botTurnDelayMs,
        async () => {
          await this.executeBotClueTurn(groupJid, current.jid);
        },
      );
      return;
    }

    const prefix = this.services.getPrefix();
    await this.services.enqueueText(
      groupJid,
      formatUndercoverClueTurn(session, current, prefix),
      [current.jid],
    );

    const expectedTurn = session.clueTurnIndex;
    const expectedRound = session.round;
    const clueMs =
      this.clueTimeoutMsOverride ??
      getEffectiveUndercoverRules(session).phaseTimeoutSec * 1000;
    this.store.setTimer(groupJid, 'clue', clueMs, async () => {
      await this.handleClueTimeout(groupJid, expectedRound, expectedTurn);
    });
  }

  private async executeBotClueTurn(
    groupJid: string,
    botJid: string,
  ): Promise<void> {
    const snapshot = this.store.get(groupJid);
    if (!snapshot || snapshot.phase !== 'CLUE_PHASE') return;
    const bot = getCurrentCluePlayer(snapshot);
    if (!bot || bot.jid !== botJid) return;

    let clueText = await this.generateBotClue(bot, snapshot);
    try {
      const res = await this.store.withLock(groupJid, (session) => {
        if (session.phase !== 'CLUE_PHASE') return null;
        try {
          const submitted = submitUndercoverClue(
            session,
            botJid,
            clueText,
            this.services.nowFn(),
          );
          this.store.set(groupJid, submitted.session);
          return submitted;
        } catch (err) {
          if (
            err instanceof UndercoverEngineError &&
            err.code === 'CLUE_CONTAINS_SECRET'
          ) {
            clueText = buildLocalBotClue(bot, session);
            const fallback = submitUndercoverClue(
              session,
              botJid,
              clueText,
              this.services.nowFn(),
            );
            this.store.set(groupJid, fallback.session);
            return fallback;
          }
          throw err;
        }
      });

      if (!res) return;
      await this.services.enqueueText(
        groupJid,
        `🤖 *${bot.name}:* "${clueText}"`,
      );
      if (res.enteredVoting) {
        await this.enterVotingPhase(groupJid);
      } else {
        await this.promptCurrentClueOrBot(groupJid);
      }
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('undercover.botClueTurn', err);
      }
    }
  }

  private async handleClueTimeout(
    groupJid: string,
    expectedRound: number,
    expectedTurn: number,
  ): Promise<void> {
    try {
      const res = await this.store.withLock(groupJid, (session) => {
        if (
          session.phase !== 'CLUE_PHASE' ||
          session.round !== expectedRound ||
          session.clueTurnIndex !== expectedTurn
        ) {
          return null;
        }
        const skipped = skipCurrentUndercoverClue(session, this.services.nowFn());
        this.store.set(groupJid, skipped.session);
        return skipped;
      });
      if (!res) return;
      if (res.skippedPlayer) {
        await this.services.enqueueText(
          groupJid,
          `⌛ Waktu petunjuk *${res.skippedPlayer.name}* habis, giliran dilewati.`,
        );
      }
      if (res.enteredVoting) {
        await this.enterVotingPhase(groupJid);
      } else {
        await this.promptCurrentClueOrBot(groupJid);
      }
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('undercover.clueTimeout', err);
      }
    }
  }

  private async enterVotingPhase(groupJid: string): Promise<void> {
    const session = this.store.get(groupJid);
    if (!session || session.phase !== 'VOTING_PHASE') return;

    const prefix = this.services.getPrefix();
    await this.services.enqueueText(
      groupJid,
      formatUndercoverVotingPrompt(session, prefix),
    );

    // Cast automatic bot votes after a short delay
    const aliveBots = getAlivePlayers(session).filter((p) => p.isBot);
    if (aliveBots.length > 0) {
      this.store.setTimer(
        groupJid,
        'botVote',
        this.services.botTurnDelayMs,
        async () => {
          await this.castBotVotes(groupJid);
        },
      );
    }

    const expectedRound = session.round;
    const voteMs =
      this.voteTimeoutMsOverride ??
      getEffectiveUndercoverRules(session).phaseTimeoutSec * 1000;
    this.store.setTimer(groupJid, 'vote', voteMs, async () => {
      await this.finalizeVoting(groupJid, expectedRound);
    });
  }

  private async castBotVotes(groupJid: string): Promise<void> {
    try {
      const shouldResolve = await this.store.withLock(groupJid, (session) => {
        if (session.phase !== 'VOTING_PHASE') return false;
        let current = session;
        let allVoted = false;
        const aliveBots = getAlivePlayers(current).filter(
          (p) => p.isBot && !current.votes[p.jid],
        );
        for (const bot of aliveBots) {
          const targetNum = pickLocalBotVoteNumber(bot, current, this.rng);
          const res = submitUndercoverVote(
            current,
            bot.jid,
            targetNum,
            this.services.nowFn(),
          );
          current = res.session;
          allVoted = res.allAliveVoted;
        }
        this.store.set(groupJid, current);
        return allVoted;
      });
      if (shouldResolve) {
        const latest = this.store.get(groupJid);
        if (latest) {
          await this.finalizeVoting(groupJid, latest.round);
        }
      }
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('undercover.botVotes', err);
      }
    }
  }

  private async finalizeVoting(
    groupJid: string,
    expectedRound: number,
  ): Promise<void> {
    try {
      const outcome = await this.store.withLock(groupJid, (session) => {
        if (session.phase !== 'VOTING_PHASE' || session.round !== expectedRound) {
          return null;
        }
        this.store.clearTimer(groupJid, 'vote');
        this.store.clearTimer(groupJid, 'botVote');
        const resolved = resolveUndercoverVoting(
          session,
          this.rng,
          this.services.nowFn(),
        );
        if (resolved.outcome === 'finished' || resolved.outcome === 'draw_timeout') {
          this.store.delete(groupJid);
        } else {
          this.store.set(groupJid, resolved.session);
        }
        return resolved;
      });

      if (!outcome) return;
      const prefix = this.services.getPrefix();

      if (outcome.outcome === 'draw_timeout') {
        await this.services.enqueueText(
          groupJid,
          '⌛ *Undercover Berakhir Seri!* Terlalu banyak ronde voting tanpa eliminasi (seri/tidak ada suara). Sesi ditutup otomatis.',
        );
        return;
      }

      if (outcome.outcome === 'tie') {
        await this.services.enqueueText(
          groupJid,
          formatUndercoverTie(outcome.session.round),
        );
        await this.promptCurrentClueOrBot(groupJid);
        return;
      }

      if (outcome.outcome === 'mr_white_chance') {
        await this.services.enqueueText(
          groupJid,
          formatMrWhiteLastChance(outcome.eliminated, prefix),
          [outcome.eliminated.jid],
        );
        if (outcome.eliminated.isBot) {
          // Bot Mr. White makes a random/fallback guess after delay
          this.store.setTimer(
            groupJid,
            'mrWhite',
            this.services.botTurnDelayMs,
            async () => {
              await this.handleMrWhiteGuessAction(
                groupJid,
                outcome.eliminated.jid,
                'tidak tahu',
              );
            },
          );
        } else {
          this.store.setTimer(
            groupJid,
            'mrWhite',
            this.mrWhiteGuessTimeoutMs,
            async () => {
              await this.handleMrWhiteGuessAction(
                groupJid,
                outcome.eliminated.jid,
                '',
              );
            },
          );
        }
        return;
      }

      if (outcome.outcome === 'finished') {
        await this.services.enqueueText(
          groupJid,
          formatUndercoverEliminated(outcome.eliminated),
        );
        this.recordStats(outcome.session);
        await this.services.enqueueText(
          groupJid,
          formatUndercoverGameOver(outcome.session),
        );
        return;
      }

      await this.services.enqueueText(
        groupJid,
        formatUndercoverEliminated(outcome.eliminated, outcome.session.round),
      );
      await this.promptCurrentClueOrBot(groupJid);
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('undercover.finalizeVoting', err);
      }
    }
  }

  private async handleMrWhiteGuessAction(
    groupJid: string,
    playerJid: string,
    guess: string,
  ): Promise<void> {
    try {
      const outcome = await this.store.withLock(groupJid, (session) => {
        if (
          session.phase !== 'MR_WHITE_GUESS' ||
          session.pendingMrWhiteJid !== playerJid
        ) {
          return null;
        }
        this.store.clearTimer(groupJid, 'mrWhite');
        const res = submitMrWhiteGuess(
          session,
          playerJid,
          guess,
          this.rng,
          this.services.nowFn(),
        );
        if (res.session.phase === 'FINISHED') {
          this.store.delete(groupJid);
        } else {
          this.store.set(groupJid, res.session);
        }
        return res;
      });

      if (!outcome) return;

      if (outcome.correct) {
        this.recordStats(outcome.session);
        await this.services.enqueueText(
          groupJid,
          `🎯 *TEBAKAN MR. WHITE TEPAT!* ("${guess}")`,
        );
        await this.services.enqueueText(
          groupJid,
          formatUndercoverGameOver(outcome.session),
        );
        return;
      }

      await this.services.enqueueText(
        groupJid,
        guess
          ? `❌ Tebakan Mr. White ("${guess}") meleset!`
          : '⌛ Waktu tebakan Mr. White habis!',
      );

      if (outcome.session.phase === 'FINISHED') {
        this.recordStats(outcome.session);
        await this.services.enqueueText(
          groupJid,
          formatUndercoverGameOver(outcome.session),
        );
      } else {
        await this.services.enqueueText(
          groupJid,
          `🔄 Permainan berlanjut ke *Ronde ${outcome.session.round}*!`,
        );
        await this.promptCurrentClueOrBot(groupJid);
      }
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('undercover.mrWhiteGuess', err);
      }
    }
  }

  private recordStats(session: UndercoverSession): void {
    if (!this.services.stats || !session.winningFaction) return;
    const humanPlayers = session.players.filter((p) => !p.isBot);
    // Prevent solo vs Bot farming from polluting leaderboard
    if (humanPlayers.length < 2) return;

    try {
      this.services.stats.recordMinigameResult({
        gameType: this.id,
        participants: humanPlayers.map((p) => {
          const isWinner = p.role === session.winningFaction;
          return {
            jid: p.jid,
            name: p.name,
            isWinner,
            points: isWinner ? 150 : 25,
          };
        }),
        endedAt: this.services.nowFn(),
      });
    } catch (err) {
      this.services.onError?.('undercover.stats', err);
    }
  }

  private formatEngineError(code: UndercoverEngineError['code'], prefix: string): string {
    switch (code) {
      case 'ALREADY_JOINED':
        return 'ℹ️ Kamu sudah bergabung di lobi Undercover.';
      case 'ROOM_FULL':
        return '⚠️ Lobi Undercover sudah penuh (maksimal 10 pemain).';
      case 'NOT_ENOUGH_PLAYERS':
        return `⚠️ Minimal *${UC_MIN_PLAYERS} pemain* untuk memulai Undercover. Ajak teman atau ketik \`${prefix}addbot\`.`;
      case 'NOT_YOUR_TURN':
        return '⏳ Bukan giliranmu untuk memberi petunjuk sekarang.';
      case 'CLUE_CONTAINS_SECRET':
        return '🚫 Petunjuk tidak boleh mengandung kata rahasiamu sendiri! Coba pakai deskripsi lain.';
      case 'PLAYER_NOT_ALIVE':
        return '⚠️ Hanya pemain yang masih hidup yang bisa ikut voting.';
      case 'INVALID_VOTE_TARGET':
        return '⚠️ Nomor target voting tidak valid. Cek daftar pemain hidup.';
      case 'CANNOT_VOTE_SELF':
        return '⚠️ Kamu tidak bisa memilih dirimu sendiri.';
      default:
        return '⚠️ Aksi tidak valid pada fase permainan saat ini.';
    }
  }

  async handleMessage(ctx: BotIncomingContext): Promise<boolean> {
    const prefix = this.services.getPrefix();
    const cmd = parseUndercoverCommand(ctx.text, prefix);
    if (!cmd) return false;

    // DM command: .kata to re-check secret word
    if (!ctx.isGroup) {
      if (cmd.type === 'my_word') {
        const match = this.store
          .list()
          .find(
            ([, s]) =>
              s.phase !== 'LOBBY' &&
              s.phase !== 'FINISHED' &&
              s.players.some((p) => p.jid === ctx.senderJid),
          );
        if (!match) {
          await this.services.enqueueText(
            ctx.senderJid,
            'ℹ️ Kamu tidak sedang dalam permainan Undercover yang aktif.',
          );
          return true;
        }
        const [groupJid, session] = match;
        const player = session.players.find((p) => p.jid === ctx.senderJid)!;
        await this.services.enqueueText(
          ctx.senderJid,
          formatUndercoverSecretDm(player, session.groupName || groupJid, prefix),
        );
        return true;
      }

      if (cmd.type === 'create') {
        await this.services.enqueueText(
          ctx.senderJid,
          'ℹ️ Undercover dimainkan di *grup WhatsApp* (minimal 3 pemain). Buka di grup dengan `.undercover`!',
        );
        return true;
      }
      return false;
    }

    const groupJid = ctx.chatJid;
    const groupLabel = ctx.groupName || groupJid;

    if (cmd.type === 'create') {
      if (this.store.has(groupJid)) {
        await this.services.enqueueText(
          groupJid,
          'ℹ️ Sesi Undercover sudah aktif di grup ini.',
        );
        return true;
      }
      const lobby = createUndercoverLobby(
        groupJid,
        ctx.senderJid,
        ctx.senderName,
        cmd.theme,
        this.services.nowFn(),
        this.getSavedRules(groupJid),
      );
      lobby.groupName = ctx.groupName;
      this.store.set(groupJid, lobby);
      this.scheduleLobbyTimeout(groupJid);
      await this.services.enqueueText(
        groupJid,
        formatUndercoverLobby(lobby, prefix),
        [ctx.senderJid],
      );
      return true;
    }

    if (!this.store.has(groupJid)) {
      return false;
    }

    try {
      switch (cmd.type) {
        case 'join': {
          const updated = await this.store.withLock(groupJid, (session) => {
            const next = joinUndercoverLobby(
              session,
              ctx.senderJid,
              ctx.senderName,
              false,
              this.services.nowFn(),
            );
            this.store.set(groupJid, next);
            return next;
          });
          this.scheduleLobbyTimeout(groupJid);
          await this.services.enqueueText(
            groupJid,
            formatUndercoverLobby(updated, prefix),
            [ctx.senderJid],
          );
          return true;
        }

        case 'leave': {
          const res = await this.store.withLock(groupJid, (session) => {
            const left = leaveUndercoverLobby(
              session,
              ctx.senderJid,
              this.services.nowFn(),
            );
            if (left.dissolved) {
              this.store.delete(groupJid);
            } else {
              this.store.set(groupJid, left.session);
            }
            return left;
          });
          await this.services.enqueueText(
            groupJid,
            res.dissolved
              ? 'ℹ️ Semua pemain manusia keluar. Lobi Undercover ditutup.'
              : formatUndercoverLobby(res.session, prefix),
          );
          return true;
        }

        case 'addbot': {
          const current = this.store.get(groupJid);
          if (!current) return false;
          if (current.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
            await this.services.enqueueText(
              groupJid,
              '🚫 Hanya Host meja atau Admin Grup yang dapat menambahkan Bot AI.',
            );
            return true;
          }
          const res = await this.store.withLock(groupJid, (session) => {
            const added = addUndercoverBots(
              session,
              cmd.count,
              this.services.nowFn(),
            );
            this.store.set(groupJid, added.session);
            return added;
          });
          await this.services.enqueueText(
            groupJid,
            res.addedNames.length > 0
              ? `🤖 Ditambahkan: *${res.addedNames.join(', ')}*\n\n${formatUndercoverLobby(res.session, prefix)}`
              : '⚠️ Lobi sudah penuh, tidak bisa menambah bot lagi.',
          );
          return true;
        }

        case 'delbot': {
          const current = this.store.get(groupJid);
          if (!current) return false;
          if (current.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
            await this.services.enqueueText(
              groupJid,
              '🚫 Hanya Host meja atau Admin Grup yang dapat menghapus Bot AI.',
            );
            return true;
          }
          const res = await this.store.withLock(groupJid, (session) => {
            const removed = removeUndercoverBot(session, this.services.nowFn());
            this.store.set(groupJid, removed.session);
            return removed;
          });
          await this.services.enqueueText(
            groupJid,
            res.removedName
              ? `🤖 *${res.removedName}* dihapus dari lobi.\n\n${formatUndercoverLobby(res.session, prefix)}`
              : 'ℹ️ Tidak ada Bot AI di lobi Undercover.',
          );
          return true;
        }

        case 'start': {
          const dealPrep = await this.store.withLock(groupJid, (session) => {
            if (session.phase !== 'LOBBY') {
              return { status: 'not_lobby' as const };
            }
            if (session.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
              return { status: 'forbidden' as const };
            }
            if (session.players.length < UC_MIN_PLAYERS) {
              throw new UndercoverEngineError('NOT_ENOUGH_PLAYERS');
            }
            this.store.clearTimer(groupJid, 'lobby');
            this.store.set(groupJid, {
              ...session,
              phase: 'DEALING',
              updatedAt: this.services.nowFn(),
            });
            return { status: 'ok' as const, theme: session.theme };
          });

          if (dealPrep.status === 'not_lobby') {
            await this.services.enqueueText(
              groupJid,
              'ℹ️ Permainan Undercover sudah berjalan.',
            );
            return true;
          }
          if (dealPrep.status === 'forbidden') {
            await this.services.enqueueText(
              groupJid,
              '⚠️ Hanya host lobi atau admin grup yang bisa memulai Undercover.',
            );
            return true;
          }

          const { pair, source } = await this.fetchWordPair(dealPrep.theme);
          const started = await this.store.withLock(groupJid, (session) => {
            if (session.phase !== 'DEALING') return null;
            const next = startUndercoverGame(
              session,
              pair,
              source,
              this.rng,
              this.services.nowFn(),
            );
            this.store.set(groupJid, {
              ...next,
              phase: 'DEALING',
            });
            return next;
          });

          if (!started) return true;

          const sourceBadge = source === 'ai' ? '✨ AI' : '📚 Lokal';
          await this.services.enqueueText(
            groupJid,
            `🕵️ *UNDERCOVER DIMULAI!* [${sourceBadge}]\nKategori: *${pair.category}*\n📩 Mengirim kata rahasia ke DM masing-masing pemain...`,
          );

          for (const player of started.players) {
            if (!this.store.has(groupJid)) return true;
            if (!player.isBot) {
              await this.services.safeEnqueueDm(
                player.jid,
                player.name,
                formatUndercoverSecretDm(player, groupLabel, prefix),
                groupJid,
              );
            }
          }

          const ready = await this.store.withLock(groupJid, (session) => {
            if (session.phase !== 'DEALING') return false;
            this.store.set(groupJid, {
              ...session,
              phase: 'CLUE_PHASE',
              updatedAt: this.services.nowFn(),
            });
            return true;
          });
          if (!ready) return true;

          await this.promptCurrentClueOrBot(groupJid);
          return true;
        }

        case 'clue': {
          const res = await this.store.withLock(groupJid, (session) => {
            const submitted = submitUndercoverClue(
              session,
              ctx.senderJid,
              cmd.text,
              this.services.nowFn(),
            );
            this.store.clearTimer(groupJid, 'clue');
            this.store.set(groupJid, submitted.session);
            return submitted;
          });

          await this.services.enqueueText(
            groupJid,
            `💬 *${ctx.senderName}:* "${cmd.text}"`,
          );

          if (res.enteredVoting) {
            await this.enterVotingPhase(groupJid);
          } else {
            await this.promptCurrentClueOrBot(groupJid);
          }
          return true;
        }

        case 'vote': {
          const res = await this.store.withLock(groupJid, (session) => {
            const voted = submitUndercoverVote(
              session,
              ctx.senderJid,
              cmd.targetNumber,
              this.services.nowFn(),
            );
            this.store.set(groupJid, voted.session);
            return voted;
          });

          const totalAlive = getAlivePlayers(res.session).length;
          const totalVoted = Object.keys(res.session.votes).length;
          await this.services.enqueueText(
            groupJid,
            `🗳️ *${ctx.senderName}* memilih *${res.target.name}* (${totalVoted}/${totalAlive} suara).`,
          );

          if (res.allAliveVoted) {
            await this.finalizeVoting(groupJid, res.session.round);
          }
          return true;
        }

        case 'mr_white_guess': {
          const current = this.store.get(groupJid);
          if (
            !current ||
            current.phase !== 'MR_WHITE_GUESS' ||
            current.pendingMrWhiteJid !== ctx.senderJid
          ) {
            return false;
          }
          await this.handleMrWhiteGuessAction(groupJid, ctx.senderJid, cmd.guess);
          return true;
        }

        case 'rule': {
          return this.handleRuleCommand(ctx, cmd.args);
        }

        case 'stop': {
          let forbidden = false;
          const removed = await this.store.deleteWithLock(groupJid, (existing) => {
            if (ctx.senderJid !== existing.hostJid && !ctx.isGroupAdmin) {
              forbidden = true;
              return false;
            }
            return true;
          });
          if (forbidden) {
            await this.services.enqueueText(
              groupJid,
              '⚠️ Hanya host atau admin grup yang bisa menghentikan Undercover.',
            );
            return true;
          }
          if (!removed) return false;
          await this.services.enqueueText(
            groupJid,
            '🛑 Permainan *Undercover* dihentikan.',
          );
          return true;
        }

        default:
          return false;
      }
    } catch (err) {
      if (err instanceof UndercoverEngineError) {
        await this.services.enqueueText(
          groupJid,
          this.formatEngineError(err.code, prefix),
        );
        return true;
      }
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('undercover.handleMessage', err);
      }
      return true;
    }
  }

  async handleRuleCommand(
    ctx: BotIncomingContext,
    args: string[],
  ): Promise<boolean> {
    const prefix = this.services.getPrefix();
    const chatJid = ctx.chatJid;
    const session = this.store.get(chatJid);
    const currentRules = session
      ? getEffectiveUndercoverRules(session)
      : this.getSavedRules(chatJid);

    if (args.length === 0) {
      await this.services.enqueueText(
        chatJid,
        formatUndercoverRulesMessage(currentRules, prefix),
      );
      return true;
    }

    if (session) {
      if (session.phase !== 'LOBBY') {
        await this.services.enqueueText(
          chatJid,
          '⚠️ Aturan Undercover hanya bisa diubah sebelum permainan dimulai (saat di lobi).',
        );
        return true;
      }
      if (session.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
        await this.services.enqueueText(
          chatJid,
          '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan Undercover.',
        );
        return true;
      }
    } else if (ctx.isGroup && !ctx.isGroupAdmin) {
      await this.services.enqueueText(
        chatJid,
        '🚫 Hanya Admin Grup yang dapat mengubah aturan default Undercover di grup ini.',
      );
      return true;
    }

    const key = args[0].toLowerCase();
    const val = args[1]?.toLowerCase();
    let nextRules: UndercoverRules | null = null;

    if (key === 'reset' || key === 'default' || key === 'standar') {
      nextRules = { ...DEFAULT_UNDERCOVER_RULES };
    } else if (key === 'mrwhite' || key === 'white' || key === 'mw') {
      if (val === 'auto' || val === 'otomatis') {
        nextRules = updateUndercoverRules(currentRules, { mrWhiteMode: 'auto' });
      } else if (val === 'on' || val === 'aktif' || val === 'ya') {
        nextRules = updateUndercoverRules(currentRules, { mrWhiteMode: 'on' });
      } else if (val === 'off' || val === 'mati' || val === 'tidak') {
        nextRules = updateUndercoverRules(currentRules, { mrWhiteMode: 'off' });
      } else {
        await this.services.enqueueText(
          chatJid,
          `❓ Nilai \`mrwhite\` tidak valid. Pilih: \`auto\`, \`on\`, atau \`off\`. Contoh: \`${prefix}rule mrwhite off\``,
        );
        return true;
      }
    } else if (key === 'undercover' || key === 'uc' || key === 'impostor') {
      if (val === 'auto' || val === 'otomatis') {
        nextRules = updateUndercoverRules(currentRules, { undercoverCount: 'auto' });
      } else if (val === '1' || val === '2') {
        nextRules = updateUndercoverRules(currentRules, {
          undercoverCount: Number(val) as 1 | 2,
        });
      } else {
        await this.services.enqueueText(
          chatJid,
          `❓ Nilai \`undercover\` tidak valid. Pilih: \`auto\`, \`1\`, atau \`2\`. Contoh: \`${prefix}rule undercover 2\``,
        );
        return true;
      }
    } else if (key === 'firstwhite' || key === 'whitefirst') {
      if (val === 'on' || val === 'ya' || val === 'boleh') {
        nextRules = updateUndercoverRules(currentRules, { allowMrWhiteFirst: true });
      } else if (val === 'off' || val === 'tidak') {
        nextRules = updateUndercoverRules(currentRules, { allowMrWhiteFirst: false });
      } else {
        nextRules = updateUndercoverRules(currentRules, {
          allowMrWhiteFirst: !currentRules.allowMrWhiteFirst,
        });
      }
    } else if (key === 'timer' || key === 'waktu') {
      const sec = Number(val);
      if (!Number.isInteger(sec) || sec < 30 || sec > 120) {
        await this.services.enqueueText(
          chatJid,
          `❓ Waktu fase clue & voting harus antara *30 sampai 120 detik*. Contoh: \`${prefix}rule timer 60\``,
        );
        return true;
      }
      nextRules = updateUndercoverRules(currentRules, { phaseTimeoutSec: sec });
    } else {
      await this.services.enqueueText(
        chatJid,
        `❓ Opsi aturan Undercover tidak dikenal: \`${args[0]}\`.\n\n${formatUndercoverRulesMessage(currentRules, prefix)}`,
      );
      return true;
    }

    if (session) {
      let errMsg: string | null = null;
      try {
        await this.store.withLock(chatJid, (s) => {
          if (s.phase !== 'LOBBY') {
            errMsg =
              '⚠️ Aturan Undercover hanya bisa diubah sebelum permainan dimulai (saat di lobi).';
            return;
          }
          if (s.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
            errMsg =
              '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan Undercover.';
            return;
          }
          this.store.set(chatJid, {
            ...s,
            rules: nextRules!,
            updatedAt: this.services.nowFn(),
          });
        });
      } catch (err) {
        if (err instanceof SessionStoreError && err.code === 'SESSION_BUSY') {
          await this.services.enqueueText(
            chatJid,
            '⏳ Tunggu sebentar, aksi sebelumnya sedang diproses.',
          );
          return true;
        }
        throw err;
      }
      if (errMsg) {
        await this.services.enqueueText(chatJid, errMsg);
        return true;
      }
    }
    this.saveRules(chatJid, nextRules);

    await this.services.enqueueText(
      chatJid,
      `✅ Aturan Undercover diperbarui!\n\n${formatUndercoverRulesMessage(nextRules, prefix)}`,
    );
    return true;
  }
}
