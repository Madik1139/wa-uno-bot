import { GameRulesCache } from '../../core/rulesCache.js';
import type { BotIncomingContext, BotServices } from '../../core/botServices.js';
import type { GameModule } from '../../core/gameModule.js';
import { SessionStore, SessionStoreError } from '../../core/sessionStore.js';
import {
  isDominoHandCommand,
  isDominoStartCommand,
  parseDominoCommand,
} from './commands.js';
import {
  addDominoBots,
  createDominoLobby,
  DEFAULT_DOMINO_RULES,
  DOMINO_MIN_PLAYERS,
  DominoEngineError,
  drawOrPassDomino,
  getEffectiveDominoRules,
  joinDominoLobby,
  leaveDominoSession,
  pickDominoBotMove,
  playDominoTile,
  removeDominoBot,
  startDominoGame,
  updateDominoRules,
} from './engine.js';
import {
  formatDominoHandDm,
  formatDominoHelp,
  formatDominoLobby,
  formatDominoPlayedAction,
  formatDominoRulesMessage,
  formatDominoTurn,
  formatDominoWinner,
  formatTile,
} from './templates.js';
import type { DominoRules, DominoSession, DominoSide } from './types.js';

export interface DominoControllerOptions {
  lobbyTimeoutMs?: number;
  turnTimeoutMs?: number;
  rng?: () => number;
}

const DEFAULT_LOBBY_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Isolated GameModule controller for Domino (Gaple).
 */
export class DominoController implements GameModule {
  readonly id = 'domino';
  readonly displayName = 'Domino';
  readonly aliases = ['domino', 'gaple', 'dom'] as const;

  private readonly services: BotServices;
  private readonly store = new SessionStore<DominoSession>();
  private readonly rulesCache: GameRulesCache<DominoRules>;
  private readonly lobbyTimeoutMs: number;
  private readonly turnTimeoutMsOverride?: number;
  private readonly rng: () => number;

  constructor(services: BotServices, options: DominoControllerOptions = {}) {
    this.services = services;
    this.lobbyTimeoutMs = options.lobbyTimeoutMs ?? DEFAULT_LOBBY_TIMEOUT_MS;
    this.turnTimeoutMsOverride = options.turnTimeoutMs;
    this.rng = options.rng ?? Math.random;
    this.rulesCache = new GameRulesCache(
      this.id,
      DEFAULT_DOMINO_RULES,
      (base, patch) => getEffectiveDominoRules({ rules: { ...base, ...patch } }),
      () => this.services.stats,
    );
  }

  private getSavedRules(chatJid: string): DominoRules {
    return this.rulesCache.get(chatJid);
  }

  private saveRules(chatJid: string, rules: DominoRules): void {
    this.rulesCache.save(chatJid, rules);
  }

  hasActiveSession(chatJid: string): boolean {
    return this.store.has(chatJid);
  }

  isStartCommand(rawText: string, prefix: string): boolean {
    return isDominoStartCommand(rawText, prefix);
  }

  private findPlayingSessionForPlayer(
    playerJid: string,
  ): [string, DominoSession] | undefined {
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
      isDominoHandCommand(ctx.text, prefix) &&
      Boolean(this.findPlayingSessionForPlayer(ctx.senderJid))
    );
  }

  getHelpText(prefix: string): string {
    return formatDominoHelp(prefix);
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
    const endsText =
      session.board.length > 0
        ? `Ujung kiri: ${session.leftEnd} | Ujung kanan: ${session.rightEnd}`
        : 'Meja masih kosong';

    return [
      '[KONTEKS GAME AKTIF: DOMINO (GAPLE)]',
      `Fase: ${session.phase} | Pemain: ${session.players.length}/4 | Giliran: ${current?.name ?? '-'}`,
      `Papan: ${session.board.length} batu (${endsText}) | Sisa tumpukan: ${session.boneyard.length}`,
      'DILARANG keras membocorkan isi batu domino pemain lain.',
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
          '⌛ Lobi Domino ditutup otomatis karena tidak dimulai dalam 5 menit.',
        );
      } catch (err) {
        if (!(err instanceof SessionStoreError)) {
          this.services.onError?.('domino.lobbyTimeout', err);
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
      getEffectiveDominoRules(session).turnTimeoutSec * 1000;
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
  ): Promise<void> {
    const session = this.store.get(groupJid);
    if (!session || session.phase !== 'PLAYING') return;
    const expectedTurnCount = session.turnCount;
    const expectedEpoch = this.store.getEpoch(groupJid);

    const current = session.players[session.turnIndex];
    const prefix = this.services.getPrefix();
    await this.services.enqueueText(
      groupJid,
      formatDominoTurn(session, prefix, headerNote),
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
    session: DominoSession,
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
      this.services.onError?.('domino.stats', err);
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
        let move = pickDominoBotMove(working, bot);

        if (!move) {
          const drawRes = drawOrPassDomino(working, botJid, this.services.nowFn());
          working = drawRes.session;
          drawnCount = drawRes.drawnTiles.length;
          if (drawRes.finished) {
            this.store.delete(groupJid);
            return {
              type: 'passed_finished' as const,
              session: working,
              botName: bot.name,
              drawnCount,
            };
          }
          if (drawRes.action === 'passed') {
            this.store.set(groupJid, working);
            return {
              type: 'passed' as const,
              session: working,
              botName: bot.name,
              drawnCount,
            };
          }
          const updatedBot = working.players[working.turnIndex];
          move = pickDominoBotMove(working, updatedBot);
        }

        if (!move) {
          this.store.set(groupJid, working);
          return {
            type: 'passed' as const,
            session: working,
            botName: bot.name,
            drawnCount,
          };
        }

        const wasEmpty = working.board.length === 0;
        const playRes = playDominoTile(
          working,
          botJid,
          { index: move.index },
          move.side,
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
          playedTile: playRes.playedTile,
          placedSide: playRes.placedSide,
          wasEmpty,
          drawnCount,
          finished: playRes.finished,
        };
      });

      if (!outcome) return;
      const prefix = this.services.getPrefix();

      if (outcome.type === 'all_bots') {
        await this.services.enqueueText(
          groupJid,
          '🛑 Tidak ada pemain manusia tersisa. Meja Domino ditutup.',
        );
        return;
      }

      if (outcome.type === 'passed_finished') {
        this.recordStats(outcome.session);
        const drawNote =
          outcome.drawnCount > 0
            ? `🤖 *${outcome.botName}* mengambil ${outcome.drawnCount} batu lalu lewat.`
            : `🤖 *${outcome.botName}* tidak punya batu cocok dan lewat.`;
        await this.services.enqueueText(groupJid, drawNote);
        await this.services.enqueueText(
          groupJid,
          formatDominoWinner(outcome.session, prefix),
          outcome.session.winResult ? [outcome.session.winResult.winnerJid] : undefined,
        );
        return;
      }

      if (outcome.type === 'passed') {
        const note =
          outcome.drawnCount > 0
            ? `🤖 *${outcome.botName}* mengambil *${outcome.drawnCount} batu* tapi belum cocok, giliran lewat.`
            : `🤖 *${outcome.botName}* tidak punya batu cocok dan lewat.`;
        await this.announceTurnAndSchedule(groupJid, groupLabel, note);
        return;
      }

      const prefixNote =
        outcome.drawnCount > 0
          ? `🤖 *${outcome.botName}* mengambil *${outcome.drawnCount} batu* lalu meletakkan ${formatTile(outcome.playedTile)}.`
          : formatDominoPlayedAction(
              `🤖 ${outcome.botName}`,
              outcome.playedTile,
              outcome.placedSide,
              outcome.wasEmpty,
            );

      if (outcome.finished) {
        this.recordStats(outcome.session);
        await this.services.enqueueText(groupJid, prefixNote);
        await this.services.enqueueText(
          groupJid,
          formatDominoWinner(outcome.session, prefix),
          outcome.session.winResult ? [outcome.session.winResult.winnerJid] : undefined,
        );
        return;
      }

      await this.announceTurnAndSchedule(groupJid, groupLabel, prefixNote);
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('domino.botTurn', err);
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
        let move = pickDominoBotMove(working, player);

        if (!move) {
          const drawRes = drawOrPassDomino(
            working,
            player.jid,
            this.services.nowFn(),
          );
          working = drawRes.session;
          drawnCount = drawRes.drawnTiles.length;
          if (drawRes.finished) {
            this.store.delete(groupJid);
            return {
              type: 'passed_finished' as const,
              session: working,
              playerName: player.name,
              playerJid: player.jid,
              drawnCount,
            };
          }
          if (drawRes.action === 'passed') {
            this.store.set(groupJid, working);
            return {
              type: 'passed' as const,
              session: working,
              playerName: player.name,
              playerJid: player.jid,
              drawnCount,
            };
          }
          const updatedPlayer = working.players[working.turnIndex];
          move = pickDominoBotMove(working, updatedPlayer);
        }

        if (!move) {
          this.store.set(groupJid, working);
          return {
            type: 'passed' as const,
            session: working,
            playerName: player.name,
            playerJid: player.jid,
            drawnCount,
          };
        }

        const wasEmpty = working.board.length === 0;
        const playRes = playDominoTile(
          working,
          player.jid,
          { index: move.index },
          move.side,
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
          playedTile: playRes.playedTile,
          placedSide: playRes.placedSide,
          wasEmpty,
          drawnCount,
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
          formatDominoHandDm(groupLabel, outcome.session, updatedPlayer, prefix),
        );
      }

      if (outcome.type === 'passed_finished') {
        this.recordStats(outcome.session);
        await this.services.enqueueText(
          groupJid,
          `⌛ Waktu *${outcome.playerName}* habis! Otomatis lewat.`,
        );
        await this.services.enqueueText(
          groupJid,
          formatDominoWinner(outcome.session, prefix),
          outcome.session.winResult ? [outcome.session.winResult.winnerJid] : undefined,
        );
        return;
      }

      if (outcome.type === 'passed') {
        const note =
          outcome.drawnCount > 0
            ? `⌛ Waktu *${outcome.playerName}* habis! Otomatis ambil ${outcome.drawnCount} batu lalu lewat.`
            : `⌛ Waktu *${outcome.playerName}* habis! Otomatis lewat.`;
        await this.announceTurnAndSchedule(groupJid, groupLabel, note);
        return;
      }

      const note = `⌛ Waktu *${outcome.playerName}* habis! Otomatis meletakkan ${formatTile(outcome.playedTile)}.`;
      if (outcome.finished) {
        this.recordStats(outcome.session);
        await this.services.enqueueText(groupJid, note);
        await this.services.enqueueText(
          groupJid,
          formatDominoWinner(outcome.session, prefix),
          outcome.session.winResult ? [outcome.session.winResult.winnerJid] : undefined,
        );
        return;
      }

      await this.announceTurnAndSchedule(groupJid, groupLabel, note);
    } catch (err) {
      if (!(err instanceof SessionStoreError)) {
        this.services.onError?.('domino.turnTimeout', err);
      }
    }
  }

  private formatEngineError(
    err: DominoEngineError,
    session: DominoSession | undefined,
    prefix: string,
  ): string {
    switch (err.code) {
      case 'ALREADY_JOINED':
        return 'ℹ️ Kamu sudah bergabung di meja Domino ini.';
      case 'ROOM_FULL':
        return '🚫 Meja Domino sudah penuh (maksimal 4 pemain).';
      case 'NOT_ENOUGH_PLAYERS':
        return `👥 Minimal *${DOMINO_MIN_PLAYERS} pemain* untuk memulai Domino. Ajak teman atau ketik \`${prefix}addbot\`.`;
      case 'PLAYER_NOT_FOUND':
        return 'ℹ️ Kamu belum terdaftar di meja Domino ini.';
      case 'NOT_YOUR_TURN':
        return '⏳ Sabar, bukan giliranmu sekarang.';
      case 'TILE_NOT_FOUND':
        return `❌ Batu tersebut tidak ditemukan di tanganmu. Cek ulang dengan \`${prefix}hand\`.`;
      case 'TILE_NOT_PLAYABLE':
        return `❌ Batu ${err.tile ? formatTile(err.tile) : 'tersebut'} tidak cocok dengan ujung *${session?.leftEnd}* atau *${session?.rightEnd}*.`;
      case 'INVALID_SIDE':
        return `❌ Batu ${err.tile ? formatTile(err.tile) : 'tersebut'} tidak cocok di sisi yang kamu pilih.`;
      case 'NEED_SIDE_CHOICE':
        return `🔀 Batu ${err.tile ? formatTile(err.tile) : 'tersebut'} cocok di kedua ujung (kiri *${session?.leftEnd}* & kanan *${session?.rightEnd}*). Tambahkan \`kiri\` atau \`kanan\`, contoh: \`${prefix}1 kiri\`.`;
      case 'HAS_PLAYABLE_TILE':
        return '⚠️ Kamu masih punya batu yang cocok! Mainkan batumu, tidak bisa lewat/ambil.';
      default:
        return '⚠️ Aksi tidak valid pada fase permainan saat ini.';
    }
  }

  async handleMessage(ctx: BotIncomingContext): Promise<boolean> {
    const prefix = this.services.getPrefix();
    const cmd = parseDominoCommand(ctx.text, prefix);
    if (!cmd) return false;

    if (!ctx.isGroup) {
      if (cmd.type === 'hand') {
        const match = this.findPlayingSessionForPlayer(ctx.senderJid);
        if (!match) return false;
        const [groupJid, session] = match;
        const player = session.players.find((p) => p.jid === ctx.senderJid)!;
        await this.services.enqueueText(
          ctx.senderJid,
          formatDominoHandDm(session.groupName || groupJid, session, player, prefix),
        );
        return true;
      }
      if (cmd.type === 'create') {
        await this.services.enqueueText(
          ctx.senderJid,
          `ℹ️ Domino (Gaple) dimainkan di *grup WhatsApp* (2–4 pemain). Buka di grup dengan \`${prefix}domino\`!`,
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
          'ℹ️ Meja Domino sudah aktif di grup ini.',
        );
        return true;
      }
      const lobby = createDominoLobby(
        groupJid,
        ctx.senderJid,
        ctx.senderName,
        this.services.nowFn(),
        this.getSavedRules(groupJid),
      );
      lobby.groupName = ctx.groupName;
      this.store.set(groupJid, lobby);
      this.scheduleLobbyTimeout(groupJid);
      await this.services.enqueueText(
        groupJid,
        formatDominoLobby(lobby, prefix),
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
            const next = joinDominoLobby(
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
            formatDominoLobby(updated, prefix),
            [updated.hostJid],
          );
          return true;
        }

        case 'leave': {
          const res = await this.store.withLock(groupJid, (session) => {
            const wasLobby = session.phase === 'LOBBY';
            const left = leaveDominoSession(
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
              'ℹ️ Semua pemain manusia keluar. Meja Domino ditutup.',
            );
            return true;
          }
          if (res.forfeitWinner) {
            this.recordStats(res.session, { jid: ctx.senderJid, name: ctx.senderName });
            await this.services.enqueueText(
              groupJid,
              formatDominoWinner(res.session, prefix),
              [res.forfeitWinner.winnerJid],
            );
            return true;
          }
          if (res.wasLobby) {
            await this.services.enqueueText(
              groupJid,
              formatDominoLobby(res.session, prefix),
              [res.session.hostJid],
            );
          } else {
            this.store.clearTimer(groupJid, 'turn');
            this.store.clearTimer(groupJid, 'botTurn');
            await this.announceTurnAndSchedule(
              groupJid,
              groupLabel,
              `🚪 *${ctx.senderName}* keluar dari meja Domino.`,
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
            const added = addDominoBots(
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
              ? `🤖 Ditambahkan: *${res.addedNames.join(', ')}*\n\n${formatDominoLobby(res.session, prefix)}`
              : '⚠️ Meja Domino sudah penuh (maksimal 4 pemain).',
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
            const removed = removeDominoBot(session, this.services.nowFn());
            this.store.set(groupJid, removed.session);
            return removed;
          });
          await this.services.enqueueText(
            groupJid,
            res.removedName
              ? `🤖 *${res.removedName}* dihapus dari lobi.\n\n${formatDominoLobby(res.session, prefix)}`
              : 'ℹ️ Tidak ada Bot AI di lobi Domino.',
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
            const next = startDominoGame(session, this.rng, this.services.nowFn());
            this.store.clearTimer(groupJid, 'lobby');
            this.store.set(groupJid, { ...next, phase: 'DEALING' });
            return { status: 'ok' as const, session: next };
          });

          if (started.status === 'not_lobby') {
            await this.services.enqueueText(
              groupJid,
              'ℹ️ Permainan Domino sudah berjalan.',
            );
            return true;
          }
          if (started.status === 'forbidden') {
            await this.services.enqueueText(
              groupJid,
              '⚠️ Hanya host lobi atau admin grup yang bisa memulai Domino.',
            );
            return true;
          }

          await this.services.enqueueText(
            groupJid,
            `🁣 *DOMINO (GAPLE) DIMULAI!*\n📩 Membagikan ${getEffectiveDominoRules(started.session).initialHandSize} batu ke DM masing-masing pemain...`,
          );

          for (const player of started.session.players) {
            if (!this.store.has(groupJid)) return true;
            if (!player.isBot) {
              await this.services.safeEnqueueDm(
                player.jid,
                player.name,
                formatDominoHandDm(groupLabel, started.session, player, prefix),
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
              'ℹ️ Permainan Domino belum dimulai.',
            );
            return true;
          }
          const player = session.players.find((p) => p.jid === ctx.senderJid);
          if (!player) {
            await this.services.enqueueText(
              groupJid,
              'ℹ️ Kamu tidak terdaftar di meja Domino ini.',
            );
            return true;
          }
          await this.services.safeEnqueueDm(
            player.jid,
            player.name,
            formatDominoHandDm(groupLabel, session, player, prefix),
            groupJid,
          );
          return true;
        }

        case 'board': {
          const session = this.store.get(groupJid);
          if (!session) {
            await this.services.enqueueText(
              groupJid,
              `ℹ️ Belum ada meja Domino aktif. Ketik \`${prefix}domino\` untuk membuka meja.`,
            );
            return true;
          }
          if (session.phase !== 'PLAYING') {
            await this.services.enqueueText(
              groupJid,
              formatDominoLobby(session, prefix),
              [session.hostJid],
            );
            return true;
          }
          const currentBoardPlayer = session.players[session.turnIndex];
          await this.services.enqueueText(
            groupJid,
            formatDominoTurn(session, prefix),
            currentBoardPlayer && !currentBoardPlayer.isBot
              ? [currentBoardPlayer.jid]
              : undefined,
          );
          return true;
        }

        case 'play_index':
        case 'play_tile': {
          const selector =
            cmd.type === 'play_index'
              ? { index: cmd.index }
              : { left: cmd.left, right: cmd.right };
          const requestedSide: DominoSide | undefined = cmd.side;

          const res = await this.store.withLock(groupJid, (session) => {
            const wasEmpty = session.board.length === 0;
            const played = playDominoTile(
              session,
              ctx.senderJid,
              selector,
              requestedSide,
              this.services.nowFn(),
            );
            this.store.clearTimer(groupJid, 'turn');
            if (played.finished) {
              this.store.delete(groupJid);
            } else {
              this.store.set(groupJid, played.session);
            }
            return { ...played, wasEmpty };
          });

          const actionText = formatDominoPlayedAction(
            ctx.senderName,
            res.playedTile,
            res.placedSide,
            res.wasEmpty,
          );

          if (res.finished) {
            this.recordStats(res.session);
            await this.services.enqueueText(groupJid, actionText);
            await this.services.enqueueText(
              groupJid,
              formatDominoWinner(res.session, prefix),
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
              formatDominoHandDm(groupLabel, res.session, updatedPlayer, prefix),
              groupJid,
            );
          }

          await this.announceTurnAndSchedule(groupJid, groupLabel, actionText);
          return true;
        }

        case 'pass_or_draw': {
          const res = await this.store.withLock(groupJid, (session) => {
            const out = drawOrPassDomino(
              session,
              ctx.senderJid,
              this.services.nowFn(),
            );
            this.store.clearTimer(groupJid, 'turn');
            if (out.finished) {
              this.store.delete(groupJid);
            } else {
              this.store.set(groupJid, out.session);
            }
            return out;
          });

          const updatedPlayer = res.session.players.find(
            (p) => p.jid === ctx.senderJid,
          );
          if (
            res.drawnTiles.length > 0 &&
            updatedPlayer &&
            !updatedPlayer.isBot &&
            !res.finished
          ) {
            await this.services.safeEnqueueDm(
              updatedPlayer.jid,
              updatedPlayer.name,
              formatDominoHandDm(groupLabel, res.session, updatedPlayer, prefix),
              groupJid,
            );
          }

          if (res.action === 'drew_playable') {
            await this.services.enqueueText(
              groupJid,
              `📦 *${ctx.senderName}* mengambil *${res.drawnTiles.length} batu* dari tumpukan dan mendapat batu yang cocok! Silakan langsung mainkan batumu (cek DM).`,
            );
            this.scheduleTurnOrBot(groupJid, groupLabel);
            return true;
          }

          const passNote =
            res.drawnTiles.length > 0
              ? `📦 *${ctx.senderName}* mengambil *${res.drawnTiles.length} batu* sampai tumpukan habis tapi belum cocok — giliran lewat.`
              : `⏭️ *${ctx.senderName}* tidak punya batu cocok dan lewat.`;

          if (res.finished) {
            this.recordStats(res.session);
            await this.services.enqueueText(groupJid, passNote);
            await this.services.enqueueText(
              groupJid,
              formatDominoWinner(res.session, prefix),
              res.session.winResult ? [res.session.winResult.winnerJid] : undefined,
            );
            return true;
          }

          await this.announceTurnAndSchedule(groupJid, groupLabel, passNote);
          return true;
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
              '⚠️ Hanya host atau admin grup yang dapat menghentikan Domino.',
            );
            return true;
          }
          if (!removed) return false;
          await this.services.enqueueText(
            groupJid,
            '🛑 *Domino Dihentikan.* Meja telah ditutup.',
          );
          return true;
        }
      }
    } catch (err) {
      if (err instanceof DominoEngineError) {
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
      this.services.onError?.('domino.handleMessage', err);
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
      ? getEffectiveDominoRules(session)
      : this.getSavedRules(chatJid);

    if (args.length === 0) {
      await this.services.enqueueText(
        chatJid,
        formatDominoRulesMessage(currentRules, prefix),
      );
      return true;
    }

    if (session) {
      if (session.phase !== 'LOBBY') {
        await this.services.enqueueText(
          chatJid,
          '⚠️ Aturan Domino hanya bisa diubah sebelum permainan dimulai (saat di lobi).',
        );
        return true;
      }
      if (session.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
        await this.services.enqueueText(
          chatJid,
          '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan Domino.',
        );
        return true;
      }
    } else if (ctx.isGroup && !ctx.isGroupAdmin) {
      await this.services.enqueueText(
        chatJid,
        '🚫 Hanya Admin Grup yang dapat mengubah aturan default Domino di grup ini.',
      );
      return true;
    }

    const key = args[0].toLowerCase();
    const val = args[1]?.toLowerCase();
    let nextRules: DominoRules | null = null;

    if (key === 'reset' || key === 'default' || key === 'standar') {
      nextRules = { ...DEFAULT_DOMINO_RULES };
    } else if (key === 'draw' || key === 'buntu' || key === 'boneyard') {
      if (val === 'until_match' || val === 'sampai' || val === 'cocok') {
        nextRules = updateDominoRules(currentRules, { drawMode: 'until_match' });
      } else if (val === 'one' || val === '1' || val === 'satu') {
        nextRules = updateDominoRules(currentRules, { drawMode: 'one' });
      } else if (val === 'pass' || val === 'blok' || val === 'lewat' || val === 'off') {
        nextRules = updateDominoRules(currentRules, { drawMode: 'pass' });
      } else {
        await this.services.enqueueText(
          chatJid,
          `❓ Nilai \`draw\` tidak valid. Pilih: \`until_match\`, \`one\`, atau \`pass\`. Contoh: \`${prefix}rule draw pass\``,
        );
        return true;
      }
    } else if (key === 'cards' || key === 'batu' || key === 'kartu') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 5 || n > 7) {
        await this.services.enqueueText(
          chatJid,
          `❓ Jumlah batu awal harus antara *5 sampai 7*. Contoh: \`${prefix}rule cards 6\``,
        );
        return true;
      }
      nextRules = updateDominoRules(currentRules, { initialHandSize: n });
    } else if (key === 'first' || key === 'mulai') {
      if (val === 'double' || val === 'balak') {
        nextRules = updateDominoRules(currentRules, { firstTurn: 'double' });
      } else if (val === 'random' || val === 'acak') {
        nextRules = updateDominoRules(currentRules, { firstTurn: 'random' });
      } else {
        await this.services.enqueueText(
          chatJid,
          `❓ Nilai \`first\` tidak valid. Pilih: \`double\` atau \`random\`. Contoh: \`${prefix}rule first random\``,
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
      nextRules = updateDominoRules(currentRules, { turnTimeoutSec: sec });
    } else {
      await this.services.enqueueText(
        chatJid,
        `❓ Opsi aturan Domino tidak dikenal: \`${args[0]}\`.\n\n${formatDominoRulesMessage(currentRules, prefix)}`,
      );
      return true;
    }

    if (session) {
      let errMsg: string | null = null;
      try {
        await this.store.withLock(chatJid, (s) => {
          if (s.phase !== 'LOBBY') {
            errMsg =
              '⚠️ Aturan Domino hanya bisa diubah sebelum permainan dimulai (saat di lobi).';
            return;
          }
          if (s.hostJid !== ctx.senderJid && !ctx.isGroupAdmin) {
            errMsg =
              '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan Domino.';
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
      `✅ Aturan Domino diperbarui!\n\n${formatDominoRulesMessage(nextRules, prefix)}`,
    );
    return true;
  }
}
