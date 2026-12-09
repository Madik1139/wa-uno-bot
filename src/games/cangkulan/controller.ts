import { GameRulesCache } from '../../core/rulesCache.js';
import type { BotIncomingContext, BotServices } from '../../core/botServices.js';
import type { GameModule } from '../../core/gameModule.js';
import { SessionStore, SessionStoreError } from '../../core/sessionStore.js';
import {
  isCangkulanHandCommand,
  isCangkulanStartCommand,
  parseCangkulanCommand,
} from './commands.js';
import {
  addCangkulanBots,
  CANGKULAN_MIN_PLAYERS,
  cangkulDrawOrPass,
  CangkulanEngineError,
  createCangkulanLobby,
  DEFAULT_CANGKULAN_RULES,
  getEffectiveCangkulanRules,
  joinCangkulanLobby,
  leaveCangkulanSession,
  pickCangkulanBotCardIndex,
  playCangkulanCard,
  removeCangkulanBot,
  startCangkulanGame,
  updateCangkulanRules,
} from './engine.js';
import {
  formatCangkulanHandDm,
  formatCangkulanHelp,
  formatCangkulanLobby,
  formatCangkulanRulesMessage,
  formatCangkulanTurn,
  formatCangkulanWinner,
  formatPlayingCard,
  formatSuitLabel,
  formatTrickResolution,
} from './templates.js';
import type { CangkulanRules, CangkulanSession, TrickResolution } from './types.js';

export interface CangkulanControllerOptions {
  lobbyTimeoutMs?: number;
  turnTimeoutMs?: number;
  rng?: () => number;
}

const DEFAULT_LOBBY_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Isolated GameModule controller for Remi Cangkulan.
 */
export class CangkulanController implements GameModule {
  readonly id = 'cangkulan';
  readonly displayName = 'Remi Cangkulan';
  readonly aliases = ['cangkulan', 'cangkul', 'remi'] as const;

  private readonly services: BotServices;
  private readonly store = new SessionStore<CangkulanSession>();
  private readonly rulesCache: GameRulesCache<CangkulanRules>;
  private readonly lobbyTimeoutMs: number;
  private readonly turnTimeoutMsOverride?: number;
  private readonly rng: () => number;

  constructor(services: BotServices, options: CangkulanControllerOptions = {}) {
    this.services = services;
    this.lobbyTimeoutMs = options.lobbyTimeoutMs ?? DEFAULT_LOBBY_TIMEOUT_MS;
    this.turnTimeoutMsOverride = options.turnTimeoutMs;
    this.rng = options.rng ?? Math.random;
    this.rulesCache = new GameRulesCache(
      this.id,
      DEFAULT_CANGKULAN_RULES,
      (base, patch) => getEffectiveCangkulanRules({ rules: { ...base, ...patch } }),
      () => this.services.stats,
    );
  }

  private getSavedRules(chatJid: string): CangkulanRules {
    return this.rulesCache.get(chatJid);
  }

  private saveRules(chatJid: string, rules: CangkulanRules): void {
    this.rulesCache.save(chatJid, rules);
  }

  hasActiveSession(chatJid: string): boolean {
    return this.store.has(chatJid);
  }

  isStartCommand(rawText: string, prefix: string): boolean {
    return isCangkulanStartCommand(rawText, prefix);
  }

  private findPlayingSessionForPlayer(
    playerJid: string,
  ): [string, CangkulanSession] | undefined {
    return this.store
      .list()
      .find(
        ([, s]) =>
          s.phase === 'PLAYING' && s.players.some((p) => p.jid === playerJid),
      );
  }

  canHandleDmCommand(ctx: BotIncomingContext, prefix: string): boolean {
    if (ctx.isGroup) return false;
    return (
      isCangkulanHandCommand(ctx.text, prefix) &&
      Boolean(this.findPlayingSessionForPlayer(ctx.senderJid))
    );
  }

  getHelpText(prefix: string): string {
    return formatCangkulanHelp(prefix);
  }

  getAiContextSummary(
    chatJid: string,
    isGroup: boolean,
    senderJid?: string,
  ): string | null {
    const session = isGroup
      ? this.store.get(chatJid)
      : senderJid
        ? this.findPlayingSessionForPlayer(senderJid)?.[1]
        : undefined;
    if (!session) return null;

    const current = session.players[session.turnIndex];
    const suitText = session.activeSuit
      ? formatSuitLabel(session.activeSuit)
      : 'Bebas (pemenang putaran menentukan kembang)';

    return [
      '[KONTEKS GAME AKTIF: REMI CANGKULAN]',
      `Fase: ${session.phase} | Putaran #${session.trickNumber} | Pemain: ${session.players.length}/6 | Giliran: ${current?.name ?? '-'}`,
      `Kembang aktif: ${suitText} | Tumpukan cangkulan: ${session.drawPile.length} kartu`,
      'DILARANG keras membocorkan kartu remi milik pemain lain.',
    ].join('\n');
  }

  clearAll(): void {
    this.rulesCache.clear();
    this.store.clearAll();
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
          '⌛ Lobi Remi Cangkulan ditutup otomatis karena tidak dimulai dalam 5 menit.',
        );
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('cangkulan.lobbyTimeout', err);
        }
      }
    });
  }

  private scheduleTurnOrBot(groupJid: string, groupLabel: string): void {
    const session = this.store.get(groupJid);
    if (!session || session.phase !== 'PLAYING') return;
    const current = session.players[session.turnIndex];
    if (!current) return;

    if (current.isBot) {
      this.store.setTimer(
        groupJid,
        'botTurn',
        this.services.botTurnDelayMs,
        async () => {
          await this.executeBotTurn(groupJid, current.jid, groupLabel);
        },
      );
      return;
    }

    const expectedTurnCount = session.turnCount;
    const expectedPlayerJid = current.jid;
    const turnMs =
      this.turnTimeoutMsOverride ??
      getEffectiveCangkulanRules(session).turnTimeoutSec * 1000;
    this.store.setTimer(groupJid, 'turn', turnMs, async () => {
      await this.handleTurnTimeout(
        groupJid,
        expectedPlayerJid,
        expectedTurnCount,
        groupLabel,
      );
    });
  }

  private async announceTurnAndSchedule(
    groupJid: string,
    groupLabel: string,
    headerNote?: string,
    resolvedTrick?: TrickResolution,
  ): Promise<void> {
    const session = this.store.get(groupJid);
    if (!session || session.phase !== 'PLAYING') return;
    const expectedTurnCount = session.turnCount;
    const expectedEpoch = this.store.getEpoch(groupJid);

    const current = session.players[session.turnIndex];
    const prefix = this.services.getPrefix();
    const parts: string[] = [];
    if (headerNote) parts.push(headerNote);
    if (resolvedTrick) parts.push(formatTrickResolution(resolvedTrick));

    await this.services.enqueueText(
      groupJid,
      formatCangkulanTurn(
        session,
        prefix,
        parts.length > 0 ? parts.join('\n\n') : undefined,
      ),
      current && !current.isBot ? [current.jid] : undefined,
    );
    const latest = this.store.get(groupJid);
    if (
      !latest ||
      latest.phase !== 'PLAYING' ||
      latest.turnCount !== expectedTurnCount ||
      this.store.getEpoch(groupJid) !== expectedEpoch
    ) {
      return;
    }
    this.scheduleTurnOrBot(groupJid, groupLabel);
  }

  private recordStats(
    session: CangkulanSession,
    extraLoser?: { jid: string; name: string },
  ): void {
    if (!this.services.stats || !session.winResult) return;
    const humanPlayers = session.players.filter((p) => !p.isBot);
    const allHumans = [
      ...humanPlayers.map((p) => ({ jid: p.jid, name: p.name })),
      ...(extraLoser && !humanPlayers.some((p) => p.jid === extraLoser.jid)
        ? [extraLoser]
        : []),
    ];
    // Prevent solo vs Bot farming from polluting leaderboard
    if (allHumans.length < 2) return;

    try {
      this.services.stats.recordMinigameResult({
        gameType: this.id,
        participants: allHumans.map((p) => {
          const isWinner = p.jid === session.winResult!.winnerJid;
          return {
            jid: p.jid,
            name: p.name,
            isWinner,
            points: isWinner ? session.winResult!.pointsAwarded : 15,
          };
        }),
        endedAt: this.services.nowFn(),
      });
    } catch (err) {
      this.services.onError?.('cangkulan.stats', err);
    }
  }

  private async executeBotTurn(
    groupJid: string,
    botJid: string,
    groupLabel: string,
  ): Promise<void> {
    try {
      const outcome = await this.store.withLock(groupJid, (session) => {
        if (session.phase !== 'PLAYING') return null;
        if (session.players.every((p) => p.isBot)) {
          this.store.delete(groupJid);
          return { type: 'all_bots' as const };
        }
        const bot = session.players[session.turnIndex];
        if (!bot || bot.jid !== botJid || !bot.isBot) return null;

        let working = session;
        let drawnCount = 0;
        let cardIdx = pickCangkulanBotCardIndex(working, bot);

        if (cardIdx === null) {
          const drawRes = cangkulDrawOrPass(working, botJid, this.services.nowFn());
          working = drawRes.session;
          drawnCount = drawRes.drawnCards.length;
          if (drawRes.action === 'passed') {
            this.store.set(groupJid, working);
            return {
              type: 'passed' as const,
              session: working,
              botName: bot.name,
              drawnCount,
              resolvedTrick: drawRes.resolvedTrick,
            };
          }
          const updatedBot = working.players[working.turnIndex];
          cardIdx = pickCangkulanBotCardIndex(working, updatedBot);
        }

        if (cardIdx === null) {
          this.store.set(groupJid, working);
          return {
            type: 'passed' as const,
            session: working,
            botName: bot.name,
            drawnCount,
            resolvedTrick: undefined,
          };
        }

        const playRes = playCangkulanCard(
          working,
          botJid,
          { index: cardIdx },
          this.services.nowFn(),
        );
        if (playRes.finished) {
          this.store.delete(groupJid);
        } else {
          this.store.set(groupJid, playRes.session);
        }

        return {
          type: 'played' as const,
          session: playRes.session,
          botName: bot.name,
          playedCard: playRes.playedCard,
          ledNewSuit: playRes.ledNewSuit,
          drawnCount,
          resolvedTrick: playRes.resolvedTrick,
          finished: playRes.finished,
        };
      });

      if (!outcome) return;
      const prefix = this.services.getPrefix();

      if (outcome.type === 'all_bots') {
        await this.services.enqueueText(
          groupJid,
          '🛑 Tidak ada pemain manusia tersisa. Meja Remi Cangkulan ditutup.',
        );
        return;
      }

      if (outcome.type === 'passed') {
        const note =
          outcome.drawnCount > 0
            ? `🤖 *${outcome.botName}* mencangkul *${outcome.drawnCount} kartu* hingga tumpukan habis dan lewat di putaran ini.`
            : `🤖 *${outcome.botName}* tidak punya kembang cocok (tumpukan habis) dan lewat.`;
        await this.announceTurnAndSchedule(
          groupJid,
          groupLabel,
          note,
          outcome.resolvedTrick,
        );
        return;
      }

      const suitLeadNote = outcome.ledNewSuit
        ? ` (menentukan kembang *${formatSuitLabel(outcome.playedCard.suit)}*!)`
        : '';
      const actionNote =
        outcome.drawnCount > 0
          ? `🤖 *${outcome.botName}* mencangkul *${outcome.drawnCount} kartu* lalu mengeluarkan *${formatPlayingCard(outcome.playedCard)}*.`
          : `🤖 *${outcome.botName}* mengeluarkan *${formatPlayingCard(outcome.playedCard)}*${suitLeadNote}.`;

      if (outcome.finished) {
        this.recordStats(outcome.session);
        await this.services.enqueueText(groupJid, actionNote);
        await this.services.enqueueText(
          groupJid,
          formatCangkulanWinner(outcome.session, prefix),
          outcome.session.winResult ? [outcome.session.winResult.winnerJid] : undefined,
        );
        return;
      }

      await this.announceTurnAndSchedule(
        groupJid,
        groupLabel,
        actionNote,
        outcome.resolvedTrick,
      );
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('cangkulan.botTurn', err);
      }
    }
  }

  private async handleTurnTimeout(
    groupJid: string,
    expectedPlayerJid: string,
    expectedTurnCount: number,
    groupLabel: string,
  ): Promise<void> {
    try {
      const outcome = await this.store.withLock(groupJid, (session) => {
        if (
          session.phase !== 'PLAYING' ||
          session.turnCount !== expectedTurnCount
        ) {
          return null;
        }
        const player = session.players[session.turnIndex];
        if (!player || player.jid !== expectedPlayerJid) return null;

        let working = session;
        let drawnCount = 0;
        let cardIdx = pickCangkulanBotCardIndex(working, player);

        if (cardIdx === null) {
          const drawRes = cangkulDrawOrPass(
            working,
            player.jid,
            this.services.nowFn(),
          );
          working = drawRes.session;
          drawnCount = drawRes.drawnCards.length;
          if (drawRes.action === 'passed') {
            this.store.set(groupJid, working);
            return {
              type: 'passed' as const,
              session: working,
              playerName: player.name,
              playerJid: player.jid,
              drawnCount,
              resolvedTrick: drawRes.resolvedTrick,
            };
          }
          const updatedPlayer = working.players[working.turnIndex];
          cardIdx = pickCangkulanBotCardIndex(working, updatedPlayer);
        }

        if (cardIdx === null) {
          this.store.set(groupJid, working);
          return {
            type: 'passed' as const,
            session: working,
            playerName: player.name,
            playerJid: player.jid,
            drawnCount,
            resolvedTrick: undefined,
          };
        }

        const playRes = playCangkulanCard(
          working,
          player.jid,
          { index: cardIdx },
          this.services.nowFn(),
        );
        if (playRes.finished) {
          this.store.delete(groupJid);
        } else {
          this.store.set(groupJid, playRes.session);
        }

        return {
          type: 'played' as const,
          session: playRes.session,
          playerName: player.name,
          playerJid: player.jid,
          playedCard: playRes.playedCard,
          drawnCount,
          resolvedTrick: playRes.resolvedTrick,
          finished: playRes.finished,
        };
      });

      if (!outcome) return;
      const prefix = this.services.getPrefix();

      const updatedPlayer = outcome.session.players.find(
        (p) => p.jid === outcome.playerJid,
      );
      if (updatedPlayer && !updatedPlayer.isBot && outcome.session.phase === 'PLAYING') {
        await this.services.safeEnqueueDm(
          updatedPlayer.jid,
          updatedPlayer.name,
          formatCangkulanHandDm(groupLabel, outcome.session, updatedPlayer, prefix),
        );
      }

      if (outcome.type === 'passed') {
        const note =
          outcome.drawnCount > 0
            ? `⌛ Waktu *${outcome.playerName}* habis! Otomatis mencangkul ${outcome.drawnCount} kartu lalu lewat.`
            : `⌛ Waktu *${outcome.playerName}* habis! Otomatis lewat.`;
        await this.announceTurnAndSchedule(
          groupJid,
          groupLabel,
          note,
          outcome.resolvedTrick,
        );
        return;
      }

      const note = `⌛ Waktu *${outcome.playerName}* habis! Otomatis mengeluarkan *${formatPlayingCard(outcome.playedCard)}*.`;
      if (outcome.finished) {
        this.recordStats(outcome.session);
        await this.services.enqueueText(groupJid, note);
        await this.services.enqueueText(
          groupJid,
          formatCangkulanWinner(outcome.session, prefix),
          outcome.session.winResult ? [outcome.session.winResult.winnerJid] : undefined,
        );
        return;
      }

      await this.announceTurnAndSchedule(
        groupJid,
        groupLabel,
        note,
        outcome.resolvedTrick,
      );
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('cangkulan.turnTimeout', err);
      }
    }
  }

  private async handleCangkulAction(
    groupJid: string,
    groupLabel: string,
    ctx: BotIncomingContext,
    prefix: string,
  ): Promise<boolean> {
    const res = await this.store.withLock(groupJid, (session) => {
      const out = cangkulDrawOrPass(
        session,
        ctx.senderJid,
        this.services.nowFn(),
      );
      this.store.clearTimer(groupJid, 'turn');
      this.store.set(groupJid, out.session);
      return out;
    });

    const updatedPlayer = res.session.players.find((p) => p.jid === ctx.senderJid);
    if (res.drawnCards.length > 0 && updatedPlayer && !updatedPlayer.isBot) {
      await this.services.safeEnqueueDm(
        updatedPlayer.jid,
        updatedPlayer.name,
        formatCangkulanHandDm(groupLabel, res.session, updatedPlayer, prefix),
      );
    }

    if (res.action === 'drew_matching' && res.matchedCard) {
      await this.services.enqueueText(
        groupJid,
        `⛏️ *${ctx.senderName}* mencangkul *${res.drawnCards.length} kartu* dan akhirnya dapat kembang *${formatSuitLabel(res.matchedCard.suit)}*! Silakan keluarkan kartumu (cek DM).`,
        [ctx.senderJid],
      );
      this.scheduleTurnOrBot(groupJid, groupLabel);
      return true;
    }

    const passNote =
      res.drawnCards.length > 0
        ? `⛏️ *${ctx.senderName}* mencangkul *${res.drawnCards.length} kartu* sampai tumpukan habis tapi tidak dapat kembangnya — giliran lewat.`
        : `⏭️ *${ctx.senderName}* tidak punya kembang cocok (tumpukan habis) dan lewat.`;

    await this.announceTurnAndSchedule(
      groupJid,
      groupLabel,
      passNote,
      res.resolvedTrick,
    );
    return true;
  }

  private formatEngineError(
    err: CangkulanEngineError,
    session: CangkulanSession | undefined,
    prefix: string,
  ): string {
    switch (err.code) {
      case 'ALREADY_JOINED':
        return 'ℹ️ Kamu sudah bergabung di meja Remi Cangkulan ini.';
      case 'ROOM_FULL':
        return '🚫 Meja Remi Cangkulan sudah penuh (maksimal 6 pemain).';
      case 'NOT_ENOUGH_PLAYERS':
        return `👥 Minimal *${CANGKULAN_MIN_PLAYERS} pemain* untuk memulai Remi Cangkulan. Ajak teman atau ketik \`${prefix}addbot\`.`;
      case 'PLAYER_NOT_FOUND':
        return 'ℹ️ Kamu belum terdaftar di meja Remi Cangkulan ini.';
      case 'NOT_YOUR_TURN':
        return '⏳ Sabar, bukan giliranmu sekarang.';
      case 'CARD_NOT_FOUND':
        return `❌ Kartu tersebut tidak ditemukan di tanganmu. Cek ulang dengan \`${prefix}hand\`.`;
      case 'MUST_FOLLOW_SUIT':
        return `❌ Wajib mengikuti kembang *${session?.activeSuit ? formatSuitLabel(session.activeSuit) : ''}*! Jika tidak punya, ketik \`${prefix}cangkul\`.`;
      case 'HAS_MATCHING_SUIT':
        return `⚠️ Kamu masih punya kartu kembang *${session?.activeSuit ? formatSuitLabel(session.activeSuit) : ''}*! Keluarkan kartumu, tidak perlu mencangkul.`;
      case 'CANNOT_DRAW_ON_LEAD':
        return 'ℹ️ Kamu adalah penentu kembang putaran ini — bebas keluarkan kartu apa saja di tanganmu!';
      default:
        return '⚠️ Aksi tidak valid pada fase permainan saat ini.';
    }
  }

  async handleMessage(ctx: BotIncomingContext): Promise<boolean> {
    const prefix = this.services.getPrefix();
    const cmd = parseCangkulanCommand(ctx.text, prefix);
    if (!cmd) return false;

    if (!ctx.isGroup) {
      if (cmd.type === 'hand') {
        const match = this.findPlayingSessionForPlayer(ctx.senderJid);
        if (!match) return false;
        const [groupJid, session] = match;
        const player = session.players.find((p) => p.jid === ctx.senderJid)!;
        await this.services.enqueueText(
          ctx.senderJid,
          formatCangkulanHandDm(session.groupName || groupJid, session, player, prefix),
        );
        return true;
      }
      if (cmd.type === 'create') {
        await this.services.enqueueText(
          ctx.senderJid,
          `ℹ️ Remi Cangkulan dimainkan di *grup WhatsApp* (2–6 pemain). Buka di grup dengan \`${prefix}cangkulan\`!`,
        );
        return true;
      }
      return false;
    }

    const groupJid = ctx.chatJid;
    const groupLabel = ctx.groupName || groupJid;

    if (cmd.type === 'create') {
      const existing = this.store.get(groupJid);
      if (existing) {
        // When already playing, typing `.cangkul` performs the draw/cangkul action!
        if (existing.phase === 'PLAYING' && cmd.keyword === 'cangkul') {
          try {
            return await this.handleCangkulAction(groupJid, groupLabel, ctx, prefix);
          } catch (err) {
            if (err instanceof CangkulanEngineError) {
              await this.services.enqueueText(
                groupJid,
                this.formatEngineError(err, this.store.get(groupJid), prefix),
              );
              return true;
            }
            if (err instanceof SessionStoreError && err.code === 'SESSION_BUSY') {
              await this.services.enqueueText(
                groupJid,
                '⏳ Tunggu sebentar, aksi sebelumnya sedang diproses.',
              );
              return true;
            }
            this.services.onError?.('cangkulan.cangkul', err);
            return true;
          }
        }
        await this.services.enqueueText(
          groupJid,
          'ℹ️ Meja Remi Cangkulan sudah aktif di grup ini.',
        );
        return true;
      }

      const lobby = createCangkulanLobby(
        groupJid,
        ctx.senderJid,
        ctx.senderName,
        cmd.initialHandSize,
        this.services.nowFn(),
        this.getSavedRules(groupJid),
      );
      lobby.groupName = ctx.groupName;
      this.store.set(groupJid, lobby);
      this.scheduleLobbyTimeout(groupJid);
      await this.services.enqueueText(
        groupJid,
        formatCangkulanLobby(lobby, prefix),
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
            const next = joinCangkulanLobby(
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
            formatCangkulanLobby(updated, prefix),
            [updated.hostJid],
          );
          return true;
        }

        case 'leave': {
          const res = await this.store.withLock(groupJid, (session) => {
            const wasLobby = session.phase === 'LOBBY';
            const left = leaveCangkulanSession(
              session,
              ctx.senderJid,
              this.services.nowFn(),
            );
            if (left.dissolved || left.forfeitWinner) {
              this.store.delete(groupJid);
            } else {
              this.store.set(groupJid, left.session);
            }
            return { ...left, wasLobby };
          });

          if (res.dissolved) {
            await this.services.enqueueText(
              groupJid,
              'ℹ️ Semua pemain manusia keluar. Meja Remi Cangkulan ditutup.',
            );
            return true;
          }
          if (res.forfeitWinner) {
            this.recordStats(res.session, { jid: ctx.senderJid, name: ctx.senderName });
            await this.services.enqueueText(
              groupJid,
              formatCangkulanWinner(res.session, prefix),
              [res.forfeitWinner.winnerJid],
            );
            return true;
          }
          if (res.wasLobby) {
            await this.services.enqueueText(
              groupJid,
              formatCangkulanLobby(res.session, prefix),
              [res.session.hostJid],
            );
          } else {
            this.store.clearTimer(groupJid, 'turn');
            this.store.clearTimer(groupJid, 'botTurn');
            await this.announceTurnAndSchedule(
              groupJid,
              groupLabel,
              `🚪 *${ctx.senderName}* keluar dari meja Remi Cangkulan.`,
              res.resolvedTrick,
            );
          }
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
            const added = addCangkulanBots(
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
              ? `🤖 Ditambahkan: *${res.addedNames.join(', ')}*\n\n${formatCangkulanLobby(res.session, prefix)}`
              : '⚠️ Meja Remi Cangkulan sudah penuh (maksimal 6 pemain).',
            res.addedNames.length > 0 ? [res.session.hostJid] : undefined,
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
            const removed = removeCangkulanBot(session, this.services.nowFn());
            this.store.set(groupJid, removed.session);
            return removed;
          });
          await this.services.enqueueText(
            groupJid,
            res.removedName
              ? `🤖 *${res.removedName}* dihapus dari lobi.\n\n${formatCangkulanLobby(res.session, prefix)}`
              : 'ℹ️ Tidak ada Bot AI di lobi Remi Cangkulan.',
            res.removedName ? [res.session.hostJid] : undefined,
          );
          return true;
        }

        case 'start': {
          const started = await this.store.withLock(groupJid, (session) => {
            if (session.phase !== 'LOBBY') {
              return { status: 'not_lobby' as const };
            }
            if (session.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
              return { status: 'forbidden' as const };
            }
            const next = startCangkulanGame(
              session,
              this.rng,
              this.services.nowFn(),
            );
            this.store.clearTimer(groupJid, 'lobby');
            this.store.set(groupJid, { ...next, phase: 'DEALING' });
            return { status: 'ok' as const, session: next };
          });

          if (started.status === 'not_lobby') {
            await this.services.enqueueText(
              groupJid,
              'ℹ️ Permainan Remi Cangkulan sudah berjalan.',
            );
            return true;
          }
          if (started.status === 'forbidden') {
            await this.services.enqueueText(
              groupJid,
              '⚠️ Hanya host lobi atau admin grup yang bisa memulai Remi Cangkulan.',
            );
            return true;
          }

          await this.services.enqueueText(
            groupJid,
            `🃏 *REMI CANGKULAN DIMULAI!*\n📩 Membagikan ${started.session.initialHandSize} kartu ke DM masing-masing pemain...`,
          );

          for (const player of started.session.players) {
            if (!this.store.has(groupJid)) return true;
            if (!player.isBot) {
              await this.services.safeEnqueueDm(
                player.jid,
                player.name,
                formatCangkulanHandDm(groupLabel, started.session, player, prefix),
                groupJid,
              );
            }
          }

          const ready = await this.store.withLock(groupJid, (session) => {
            if (session.phase !== 'DEALING') return false;
            this.store.set(groupJid, {
              ...session,
              phase: 'PLAYING',
              updatedAt: this.services.nowFn(),
            });
            return true;
          });
          if (!ready) return true;

          await this.announceTurnAndSchedule(groupJid, groupLabel);
          return true;
        }

        case 'hand': {
          const session = this.store.get(groupJid);
          if (!session || session.phase !== 'PLAYING') {
            await this.services.enqueueText(
              groupJid,
              'ℹ️ Permainan Remi Cangkulan belum dimulai.',
            );
            return true;
          }
          const player = session.players.find((p) => p.jid === ctx.senderJid);
          if (!player) {
            await this.services.enqueueText(
              groupJid,
              'ℹ️ Kamu tidak terdaftar di meja Remi Cangkulan ini.',
            );
            return true;
          }
          await this.services.safeEnqueueDm(
            player.jid,
            player.name,
            formatCangkulanHandDm(groupLabel, session, player, prefix),
            groupJid,
          );
          return true;
        }

        case 'table': {
          const session = this.store.get(groupJid);
          if (!session) {
            await this.services.enqueueText(
              groupJid,
              `ℹ️ Belum ada meja Remi Cangkulan aktif. Ketik \`${prefix}cangkulan\` untuk membuka meja.`,
            );
            return true;
          }
          if (session.phase !== 'PLAYING') {
            await this.services.enqueueText(
              groupJid,
              formatCangkulanLobby(session, prefix),
              [session.hostJid],
            );
            return true;
          }
          const currentTablePlayer = session.players[session.turnIndex];
          await this.services.enqueueText(
            groupJid,
            formatCangkulanTurn(session, prefix),
            currentTablePlayer && !currentTablePlayer.isBot
              ? [currentTablePlayer.jid]
              : undefined,
          );
          return true;
        }

        case 'play_index':
        case 'play_card': {
          const selector =
            cmd.type === 'play_index'
              ? { index: cmd.index }
              : { rank: cmd.rank, suit: cmd.suit };

          const res = await this.store.withLock(groupJid, (session) => {
            const played = playCangkulanCard(
              session,
              ctx.senderJid,
              selector,
              this.services.nowFn(),
            );
            this.store.clearTimer(groupJid, 'turn');
            if (played.finished) {
              this.store.delete(groupJid);
            } else {
              this.store.set(groupJid, played.session);
            }
            return played;
          });

          const leadNote = res.ledNewSuit
            ? ` (menentukan kembang *${formatSuitLabel(res.playedCard.suit)}*!)`
            : '';
          const actionText = `🃏 *${ctx.senderName}* mengeluarkan *${formatPlayingCard(res.playedCard)}*${leadNote}.`;

          if (res.finished) {
            this.recordStats(res.session);
            await this.services.enqueueText(groupJid, actionText);
            await this.services.enqueueText(
              groupJid,
              formatCangkulanWinner(res.session, prefix),
              res.session.winResult ? [res.session.winResult.winnerJid] : undefined,
            );
            return true;
          }

          const updatedPlayer = res.session.players.find(
            (p) => p.jid === ctx.senderJid,
          );
          if (updatedPlayer && !updatedPlayer.isBot) {
            await this.services.safeEnqueueDm(
              updatedPlayer.jid,
              updatedPlayer.name,
              formatCangkulanHandDm(groupLabel, res.session, updatedPlayer, prefix),
              groupJid,
            );
          }

          await this.announceTurnAndSchedule(
            groupJid,
            groupLabel,
            actionText,
            res.resolvedTrick,
          );
          return true;
        }

        case 'cangkul_or_pass': {
          return await this.handleCangkulAction(groupJid, groupLabel, ctx, prefix);
        }

        case 'rule': {
          return this.handleRuleCommand(ctx, cmd.args);
        }

        case 'stop': {
          let forbidden = false;
          const removed = await this.store.deleteWithLock(groupJid, (current) => {
            if (current.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
              forbidden = true;
              return false;
            }
            return true;
          });
          if (forbidden) {
            await this.services.enqueueText(
              groupJid,
              '⚠️ Hanya host atau admin grup yang dapat menghentikan Remi Cangkulan.',
            );
            return true;
          }
          if (!removed) return false;
          await this.services.enqueueText(
            groupJid,
            '🛑 *Remi Cangkulan Dihentikan.* Meja telah ditutup.',
          );
          return true;
        }
      }
    } catch (err) {
      if (err instanceof CangkulanEngineError) {
        await this.services.enqueueText(
          groupJid,
          this.formatEngineError(err, this.store.get(groupJid), prefix),
        );
        return true;
      }
      if (err instanceof SessionStoreError && err.code === 'SESSION_BUSY') {
        await this.services.enqueueText(
          groupJid,
          '⏳ Tunggu sebentar, aksi sebelumnya sedang diproses.',
        );
        return true;
      }
      this.services.onError?.('cangkulan.handleMessage', err);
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
      ? getEffectiveCangkulanRules(session)
      : this.getSavedRules(chatJid);

    if (args.length === 0) {
      await this.services.enqueueText(
        chatJid,
        formatCangkulanRulesMessage(currentRules, prefix),
      );
      return true;
    }

    if (session) {
      if (session.phase !== 'LOBBY') {
        await this.services.enqueueText(
          chatJid,
          '⚠️ Aturan Remi Cangkulan hanya bisa diubah sebelum permainan dimulai (saat di lobi).',
        );
        return true;
      }
      if (session.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
        await this.services.enqueueText(
          chatJid,
          '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan Remi Cangkulan.',
        );
        return true;
      }
    } else if (ctx.isGroup && !ctx.isGroupAdmin) {
      await this.services.enqueueText(
        chatJid,
        '🚫 Hanya Admin Grup yang dapat mengubah aturan default Remi Cangkulan di grup ini.',
      );
      return true;
    }

    const key = args[0].toLowerCase();
    const val = args[1]?.toLowerCase();
    let nextRules: CangkulanRules | null = null;

    if (key === 'reset' || key === 'default' || key === 'standar') {
      nextRules = { ...DEFAULT_CANGKULAN_RULES };
    } else if (key === 'cards' || key === 'kartu') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 5 || n > 7) {
        await this.services.enqueueText(
          chatJid,
          `❓ Jumlah kartu awal harus antara *5 sampai 7*. Contoh: \`${prefix}rule cards 6\``,
        );
        return true;
      }
      nextRules = updateCangkulanRules(currentRules, { initialHandSize: n });
    } else if (key === 'draw' || key === 'cangkul') {
      if (val === 'until_match' || val === 'sampai' || val === 'cocok') {
        nextRules = updateCangkulanRules(currentRules, { drawMode: 'until_match' });
      } else if (val === 'max3' || val === '3' || val === 'tiga') {
        nextRules = updateCangkulanRules(currentRules, { drawMode: 'max3' });
      } else if (val === 'one' || val === '1' || val === 'satu') {
        nextRules = updateCangkulanRules(currentRules, { drawMode: 'one' });
      } else {
        await this.services.enqueueText(
          chatJid,
          `❓ Nilai \`draw\` tidak valid. Pilih: \`until_match\`, \`max3\`, atau \`one\`. Contoh: \`${prefix}rule draw max3\``,
        );
        return true;
      }
    } else if (key === 'ace' || key === 'as') {
      if (val === 'high' || val === 'tinggi') {
        nextRules = updateCangkulanRules(currentRules, { aceMode: 'high' });
      } else if (val === 'low' || val === 'rendah') {
        nextRules = updateCangkulanRules(currentRules, { aceMode: 'low' });
      } else {
        await this.services.enqueueText(
          chatJid,
          `❓ Nilai \`ace\` tidak valid. Pilih: \`high\` atau \`low\`. Contoh: \`${prefix}rule ace low\``,
        );
        return true;
      }
    } else if (key === 'timer' || key === 'waktu') {
      const sec = Number(val);
      if (!Number.isInteger(sec) || sec < 30 || sec > 120) {
        await this.services.enqueueText(
          chatJid,
          `❓ Waktu giliran harus antara *30 sampai 120 detik*. Contoh: \`${prefix}rule timer 60\``,
        );
        return true;
      }
      nextRules = updateCangkulanRules(currentRules, { turnTimeoutSec: sec });
    } else {
      await this.services.enqueueText(
        chatJid,
        `❓ Opsi aturan Cangkulan tidak dikenal: \`${args[0]}\`.\n\n${formatCangkulanRulesMessage(currentRules, prefix)}`,
      );
      return true;
    }

    if (session) {
      let errMsg: string | null = null;
      try {
        await this.store.withLock(chatJid, (s) => {
          if (s.phase !== 'LOBBY') {
            errMsg =
              '⚠️ Aturan Remi Cangkulan hanya bisa diubah sebelum permainan dimulai (saat di lobi).';
            return;
          }
          if (s.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
            errMsg =
              '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan Remi Cangkulan.';
            return;
          }
          this.store.set(chatJid, {
            ...s,
            initialHandSize: nextRules!.initialHandSize,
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
      `✅ Aturan Remi Cangkulan diperbarui!\n\n${formatCangkulanRulesMessage(nextRules, prefix)}`,
    );
    return true;
  }
}
