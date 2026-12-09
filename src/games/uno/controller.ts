import {
  BOT_JID_PREFIX,
  callUno,
  catchUno,
  createRoom,
  drawCard,
  forfeitPlayer,
  getActiveColor,
  getEffectiveRules,
  getLegalCards,
  isBotPlayer,
  joinRoom,
  leaveRoom,
  pickAutoPlayCard,
  playCard,
  playComboCards,
  startGame,
  UnoEngineError,
  updateRoomRules,
} from './engine.js';
import {
  formatCardLabel,
  formatErrorMessage,
  formatHandDmMessage,
  formatLobbyMessage,
  formatOneCardWarning,
  formatRoomRulesMessage,
  formatTurnMessage,
  formatUnoHelpMessage,
  formatWinnerMessage,
} from './templates.js';
import type { ActiveColor, Card, GameRoom, Player, RoomRules } from './types.js';
import type { BotIncomingContext, BotServices } from '../../core/botServices.js';
import type { GameModule } from '../../core/gameModule.js';
import { parseNonNegativeInt } from '../../core/utils.js';
import { UnoAiHelper } from './unoAiHelper.js';
import { getCardStickerBuffer } from '../../store/assetCache.js';
import {
  RoomStore,
  RoomStoreError,
  roomStore as defaultRoomStore,
} from '../../store/roomStore.js';
import {
  findMatchingCardInHand,
  IncomingRateLimiter,
  looksLikeLobbyInstruction,
  parseCommand,
  parseLobbyActionResponse,
} from '../../adapter/commandParser.js';

export interface UnoGameControllerOptions {
  store?: RoomStore;
  enableAiCommentary?: boolean;
  enableAiRecap?: boolean;
  commentaryCooldownMs?: number;
  maxCommentaryPerRound?: number;
  allowStacking?: boolean;
  afkMode?: 'auto_play' | 'auto_draw';
}

const DEFAULT_COMMENTARY_COOLDOWN_MS = 30000;
const DEFAULT_MAX_COMMENTARY_PER_ROUND = 3;

const RULE_PRESETS: Record<'standar' | 'seru', RoomRules> = {
  standar: {
    allowStacking: false,
    allowCombo: false,
    zeroRotate: false,
    sevenSwap: false,
    drawUntilPlayable: false,
    continueAfterWin: false,
    afkMode: 'auto_draw',
    initialHandSize: 7,
  },
  seru: {
    allowStacking: true,
    allowCombo: true,
    zeroRotate: true,
    sevenSwap: true,
    drawUntilPlayable: true,
    continueAfterWin: true,
    afkMode: 'auto_play',
    initialHandSize: 7,
  },
};

/**
 * Isolated GameModule controller for UNO.
 * Owns all UNO lobby, gameplay, sticker, commentary, recap, bot AI, and AFK timeout logic.
 */
export class UnoGameController implements GameModule {
  readonly id = 'uno';
  readonly displayName = 'UNO';
  readonly aliases = ['uno'] as const;

  private readonly services: BotServices;
  private readonly store: RoomStore;
  private readonly aiHelper: UnoAiHelper;
  private readonly allowStacking: boolean;
  private readonly afkMode: 'auto_play' | 'auto_draw';
  private readonly savedGroupRules = new Map<string, Partial<RoomRules>>();
  private readonly botTimers = new Map<string, NodeJS.Timeout>();

  constructor(services: BotServices, options: UnoGameControllerOptions = {}) {
    this.services = services;
    this.store = options.store ?? defaultRoomStore;
    const commentaryRateLimiter = new IncomingRateLimiter(
      options.commentaryCooldownMs ??
        parseNonNegativeInt(
          process.env.AI_COMMENTARY_COOLDOWN_MS,
          DEFAULT_COMMENTARY_COOLDOWN_MS,
        ),
    );
    this.aiHelper = new UnoAiHelper({
      services,
      commentaryRateLimiter,
      maxCommentaryPerRound:
        options.maxCommentaryPerRound ?? DEFAULT_MAX_COMMENTARY_PER_ROUND,
      enableAiCommentary:
        options.enableAiCommentary ?? process.env.AI_COMMENTARY !== 'false',
      enableAiRecap:
        options.enableAiRecap ?? process.env.AI_RECAP !== 'false',
    });
    this.allowStacking =
      options.allowStacking ?? process.env.ALLOW_STACKING === 'true';
    this.afkMode =
      options.afkMode ??
      (process.env.AFK_MODE === 'auto_draw' ? 'auto_draw' : 'auto_play');
  }

  private recordUnoMatch(
    groupJid: string,
    winner: Player,
    players: Player[],
  ): void {
    const humanCount = players.filter((p) => !isBotPlayer(p)).length;
    // Prevent solo vs Bot farming from polluting leaderboard
    if (humanCount < 2) return;
    this.stats?.recordMatch({
      groupJid,
      winner,
      players,
    });
  }

  private get aiClient() {
    return this.services.aiClient;
  }

  private get stats() {
    return this.services.stats;
  }

  private get botTurnDelayMs() {
    return this.services.botTurnDelayMs;
  }

  private nowFn(): number {
    return this.services.nowFn();
  }

  private onError(context: string, err: unknown): void {
    this.services.onError?.(context, err);
  }

  private enqueueText(jid: string, text: string, mentions?: string[]): Promise<void> {
    return this.services.enqueueText(jid, text, mentions);
  }

  private enqueueSticker(jid: string, buffer: Buffer): Promise<void> {
    if (this.services.enqueueSticker) {
      return this.services.enqueueSticker(jid, buffer);
    }
    return Promise.resolve();
  }

  private safeEnqueueDm(
    playerJid: string,
    playerName: string,
    text: string,
    fallbackGroupJid?: string,
  ): Promise<boolean> {
    return this.services.safeEnqueueDm(playerJid, playerName, text, fallbackGroupJid);
  }

  private clearBotTurnTimer(groupJid: string): void {
    const existing = this.botTimers.get(groupJid);
    if (existing) {
      clearTimeout(existing);
      this.botTimers.delete(groupJid);
    }
  }

  hasActiveSession(chatJid: string): boolean {
    return this.store.hasRoom(chatJid);
  }

  hasActiveRoomForPlayer(playerJid: string): boolean {
    return this.store
      .listRooms()
      .some((r) => r.players.some((p) => p.jid === playerJid));
  }

  isStartCommand(rawText: string, prefix: string): boolean {
    const cmd = parseCommand(rawText, prefix);
    return cmd?.type === 'uno';
  }

  canHandleDmCommand(ctx: BotIncomingContext, prefix: string): boolean {
    if (ctx.isGroup) return false;
    const cmd = parseCommand(ctx.text, prefix);
    if (cmd?.type === 'hint') return true;
    if (cmd?.type === 'hand') {
      return this.store
        .listRooms()
        .some(
          (r) =>
            r.status === 'PLAYING' &&
            r.players.some((p) => p.jid === ctx.senderJid),
        );
    }
    return false;
  }

  getHelpText(prefix: string): string {
    return formatUnoHelpMessage(prefix);
  }

  getAiContextSummary(
    chatJid: string,
    isGroup: boolean,
    senderJid?: string,
  ): string | null {
    const room = isGroup
      ? this.store.getRoom(chatJid)
      : senderJid
        ? this.store.listRooms().find((r) => r.players.some((pl) => pl.jid === senderJid))
        : undefined;
    if (!room) return null;

    const lines: string[] = [
      '[KONTEKS GAME UNO SAAT INI]',
      `Lokasi chat: ${isGroup ? 'GRUP' : 'DM PRIBADI'}`,
    ];
    const senderName =
      room.players.find((p) => p.jid === senderJid)?.name ?? '';

    {
      const rules = getEffectiveRules(room);
      const activeRules = [
        rules.allowStacking ? 'Stack +2/+4' : null,
        rules.allowCombo ? 'Combo angka sama' : null,
        rules.zeroRotate ? 'Kartu 0 tukar arah tangan' : null,
        rules.sevenSwap ? 'Kartu 7 tukar tangan' : null,
        rules.drawUntilPlayable ? 'Tarik hingga cocok' : null,
        rules.continueAfterWin ? 'Lanjut setelah juara #1' : null,
      ].filter(Boolean);

      lines.push(`Status meja: ${room.status}`);
      lines.push(
        `Aturan aktif: ${activeRules.join(', ') || 'Standar'} (Kartu awal: ${rules.initialHandSize}, AFK: ${rules.afkMode})`,
      );

      if (room.status === 'LOBBY') {
        const names = room.players
          .map((p) => `${p.name}${isBotPlayer(p) ? ' [Bot AI]' : ''}`)
          .join(', ');
        lines.push(`Pemain di lobi (${room.players.length}/10): ${names}`);
      } else if (room.status === 'PLAYING') {
        const topCard = room.discardPile[room.discardPile.length - 1];
        const current = room.players[room.turnIndex];
        const playerSummary = room.players
          .map((p, idx) => {
            const tags = [
              isBotPlayer(p) ? 'Bot AI' : null,
              idx === room.turnIndex ? 'GILIRAN SEKARANG' : null,
              p.hand.length === 1 && p.calledUno ? 'UNO!' : null,
            ].filter(Boolean);
            return `${p.name} (${p.hand.length} kartu${tags.length ? `, ${tags.join(', ')}` : ''})`;
          })
          .join('; ');

        if (topCard) {
          lines.push(
            `Kartu teratas: ${formatCardLabel(topCard)} (Warna aktif: ${getActiveColor(topCard)})`,
          );
        }
        lines.push(
          `Arah putaran: ${room.direction === 1 ? 'Searah jarum jam' : 'Berlawanan arah'}`,
        );
        if (current) {
          lines.push(`Giliran sekarang: ${current.name}`);
        }
        if (room.pendingDrawStack > 0) {
          lines.push(`Tumpukan hukuman aktif: +${room.pendingDrawStack} kartu`);
        }
        lines.push(`Daftar pemain: ${playerSummary}`);

        if (!isGroup) {
          const me = room.players.find((p) => p.jid === senderJid);
          if (me) {
            const handDesc = me.hand
              .map((c, idx) => `[.${idx + 1}] ${formatCardLabel(c)}`)
              .join(', ');
            const legal = getLegalCards(room, me);
            const legalDesc = legal.map((c) => formatCardLabel(c)).join(', ');
            lines.push(
              `Kartu rahasia milik ${senderName} (HANYA terlihat di DM ini): ${handDesc || 'kosong'}`,
            );
            lines.push(
              `Kartu yang legal dimainkan ${senderName} saat ini: ${legalDesc || 'tidak ada (harus .draw)'}`,
            );
            lines.push(
              `Apakah sekarang giliran ${senderName}? ${current?.jid === senderJid ? 'YA' : 'BELUM'}`,
            );
          }
        }
      }
    }

    if (this.stats && senderJid) {
      const myRank = this.stats.getPlayerRank(senderJid);
      if (myRank) {
        lines.push(
          `Statistik ${senderName || myRank.pushName}: Peringkat #${myRank.rank}, ${myRank.totalWins}/${myRank.totalMatches} menang, ${myRank.totalPoints} poin.`,
        );
      }
      const top = this.stats.getLeaderboard(5);
      if (top.length > 0) {
        const lbText = top
          .map((e) => `#${e.rank} ${e.pushName} (${e.totalWins} menang, ${e.totalPoints} poin)`)
          .join('; ');
        lines.push(`Leaderboard Top 5: ${lbText}`);
      }
    }

    return lines.join('\n');
  }

  clearAll(): void {
    for (const timer of this.botTimers.values()) {
      clearTimeout(timer);
    }
    this.botTimers.clear();
    this.aiHelper.clearAll();
    this.store.clearAllRooms();
  }

  async tryHandleNaturalLobbyMention(
    ctx: BotIncomingContext,
    cleanedPrompt: string,
  ): Promise<boolean> {
    const activeRoom = this.store.getRoom(ctx.chatJid);
    if (activeRoom?.status === 'LOBBY' && looksLikeLobbyInstruction(cleanedPrompt)) {
      if (this.aiClient && !this.aiClient.parseLobbyCommand) {
        return false;
      }
      await this.handleNaturalLobbyMention(ctx, activeRoom, cleanedPrompt);
      return true;
    }
    return false;
  }

  private maybeSendAiCommentary(
    groupJid: string,
    eventSummary: string,
    force = false,
  ): Promise<void> {
    return this.aiHelper.maybeSendCommentary(groupJid, eventSummary, force);
  }

  private sendEndGameRecap(
    groupJid: string,
    room: GameRoom,
    winner: Player,
    closingCard?: Card,
    fallbackWinSummary?: string,
  ): Promise<void> {
    return this.aiHelper.sendEndGameRecap(
      groupJid,
      room,
      winner,
      closingCard,
      fallbackWinSummary,
    );
  }

  private async handleDmHint(ctx: BotIncomingContext): Promise<void> {
    const prefix = this.services.getPrefix();
    const room = this.store
      .listRooms()
      .find(
        (r) =>
          r.status === 'PLAYING' &&
          r.players.some((p) => p.jid === ctx.senderJid),
      );
    if (!room) {
      await this.enqueueText(
        ctx.senderJid,
        `ℹ️ Kamu tidak sedang dalam permainan UNO yang aktif. Gunakan \`${prefix}hint\` saat permainan sudah dimulai!`,
      );
      return;
    }

    const player = room.players.find((p) => p.jid === ctx.senderJid)!;
    await this.aiHelper.sendDmHint(
      ctx.senderJid,
      ctx.senderName,
      room,
      player,
      prefix,
    );
  }

  private addBotsToRoom(
    room: GameRoom,
    count: number,
  ): { room: GameRoom; addedNames: string[] } {
    if (room.status !== 'LOBBY') {
      throw new UnoEngineError('ROOM_NOT_LOBBY');
    }
    let current = room;
    const addedNames: string[] = [];
    for (let i = 0; i < count; i++) {
      if (current.players.length >= 10) break;
      let num = 1;
      while (
        current.players.some((p) => p.jid === `${BOT_JID_PREFIX}${num}@bot.uno`)
      ) {
        num++;
      }
      const botJid = `${BOT_JID_PREFIX}${num}@bot.uno`;
      const botName = `Bot UNO ${num}`;
      current = joinRoom(current, botJid, botName, true);
      addedNames.push(botName);
    }
    return { room: current, addedNames };
  }

  private removeBotsFromRoom(
    room: GameRoom,
    count: number,
  ): { room: GameRoom; removedNames: string[] } {
    if (room.status !== 'LOBBY') {
      throw new UnoEngineError('ROOM_NOT_LOBBY');
    }
    let current = room;
    const removedNames: string[] = [];
    for (let i = 0; i < count; i++) {
      const lastBot = [...current.players].reverse().find((p) => isBotPlayer(p));
      if (!lastBot) break;
      current = leaveRoom(current, lastBot.jid);
      removedNames.push(lastBot.name);
    }
    return { room: current, removedNames };
  }

  private async handleNaturalLobbyMention(
    ctx: BotIncomingContext,
    room: GameRoom,
    cleanedPrompt: string,
  ): Promise<void> {
    const groupJid = ctx.chatJid;
    if (room.hostJid !== ctx.senderJid && ctx.isGroupAdmin !== true) {
      await this.enqueueText(
        groupJid,
        '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan atau mengelola Bot AI di lobi.',
        [ctx.senderJid],
      );
      return;
    }

    if (!this.aiClient) {
      await this.enqueueText(
        groupJid,
        '🤖 Fitur AI belum aktif. Gunakan perintah langsung seperti *.rule seru* atau *.addbot 2*.',
      );
      return;
    }

    if (!this.aiClient.parseLobbyCommand) {
      return;
    }

    const botCount = room.players.filter(isBotPlayer).length;
    const curRules = getEffectiveRules(room);
    const lobbyContext = [
      `Status meja: LOBBY (${room.players.length}/10 pemain, ${botCount} Bot AI)`,
      `Aturan saat ini: ${JSON.stringify(curRules)}`,
    ].join('\n');

    let rawResponse: string;
    try {
      rawResponse = await this.aiClient.parseLobbyCommand(cleanedPrompt, lobbyContext);
    } catch (err) {
      this.onError?.('ai.parseLobbyCommand', err);
      await this.enqueueText(
        groupJid,
        '⚠️ Maaf, AI sedang sibuk untuk menerjemahkan perintah lobi. Gunakan perintah langsung seperti *.rule seru* atau *.addbot 2*.',
      );
      return;
    }

    const parsed = parseLobbyActionResponse(rawResponse);
    if (!parsed.ok) {
      if (parsed.errorCode === 'INVALID_RULE_VALUE') {
        await this.enqueueText(groupJid, formatErrorMessage('INVALID_RULE_VALUE'));
        return;
      }
      await this.enqueueText(
        groupJid,
        '❓ Maaf, instruksi lobi belum terbaca jelas. Contoh: `@bot bikin aturan seru terus tambah 2 bot` atau ketik *.rule* / *.addbot*.',
      );
      return;
    }

    const { action } = parsed;
    try {
      const outcome = await this.store.withRoomLock(groupJid, (lockedRoom) => {
        if (lockedRoom.status !== 'LOBBY') {
          throw new UnoEngineError('ROOM_NOT_LOBBY');
        }
        if (lockedRoom.hostJid !== ctx.senderJid && ctx.isGroupAdmin !== true) {
          return { forbidden: true as const };
        }

        let current = lockedRoom;
        let rulesUpdated = false;
        const rulePatch: Partial<RoomRules> = {
          ...(action.preset ? RULE_PRESETS[action.preset] : {}),
          ...(action.rules ?? {}),
        };
        if (Object.keys(rulePatch).length > 0) {
          current = updateRoomRules(current, rulePatch);
          rulesUpdated = true;
        }

        let removedNames: string[] = [];
        if (action.delBot) {
          const delRes = this.removeBotsFromRoom(current, action.delBot);
          current = delRes.room;
          removedNames = delRes.removedNames;
        }

        let addedNames: string[] = [];
        let roomFullForAddBot = false;
        if (action.addBot) {
          const addRes = this.addBotsToRoom(current, action.addBot);
          current = addRes.room;
          addedNames = addRes.addedNames;
          if (addedNames.length === 0) {
            roomFullForAddBot = true;
          }
        }

        if (roomFullForAddBot && !rulesUpdated && removedNames.length === 0) {
          throw new UnoEngineError('ROOM_FULL');
        }

        this.store.setRoom(current);
        return {
          forbidden: false as const,
          room: current,
          rulesUpdated,
          addedNames,
          removedNames,
          roomFullForAddBot,
        };
      });

      if (outcome.forbidden) {
        await this.enqueueText(
          groupJid,
          '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan atau mengelola Bot AI di lobi.',
          [ctx.senderJid],
        );
        return;
      }

      if (outcome.rulesUpdated) {
        const savedRules = getEffectiveRules(outcome.room);
        this.savedGroupRules.set(groupJid, savedRules);
        this.stats?.saveGroupRules(groupJid, savedRules);
      }

      const summaryParts: string[] = [];
      if (outcome.addedNames.length > 0) {
        summaryParts.push(
          `🤖 *${outcome.addedNames.join(', ')}* (AI) bergabung ke meja! (${outcome.room.players.length}/10 pemain)`,
        );
      } else if (outcome.roomFullForAddBot) {
        summaryParts.push(formatErrorMessage('ROOM_FULL'));
      }
      if (outcome.removedNames.length > 0) {
        summaryParts.push(
          `🤖 *${outcome.removedNames.join(', ')}* dikeluarkan dari lobi (${outcome.room.players.length}/10 pemain).`,
        );
      } else if (action.delBot && outcome.removedNames.length === 0) {
        summaryParts.push('ℹ️ Tidak ada Bot AI di lobi saat ini.');
      }
      if (outcome.rulesUpdated) {
        summaryParts.push(formatRoomRulesMessage(outcome.room));
      }

      if (summaryParts.length > 0) {
        await this.enqueueText(groupJid, summaryParts.join('\n\n'));
      }
    } catch (err) {
      if (err instanceof UnoEngineError || err instanceof RoomStoreError) {
        await this.enqueueText(groupJid, formatErrorMessage(err.code));
        return;
      }
      throw err;
    }
  }

  async handleMessage(ctx: BotIncomingContext): Promise<boolean> {
    const prefix = this.services.getPrefix();
    const cmd = parseCommand(ctx.text, prefix);
    if (!cmd) return false;

    if (
      cmd.type === 'help' ||
      cmd.type === 'rank' ||
      cmd.type === 'leaderboard' ||
      cmd.type === 'ai' ||
      cmd.type === 'ai_empty'
    ) {
      return false;
    }

    if (!ctx.isGroup) {
      if (cmd.type === 'hint') {
        await this.handleDmHint(ctx);
        return true;
      }
      if (cmd.type === 'hand') {
        const room = this.store
          .listRooms()
          .find(
            (r) =>
              r.status === 'PLAYING' &&
              r.players.some((p) => p.jid === ctx.senderJid),
          );
        if (!room) {
          await this.enqueueText(ctx.senderJid, formatErrorMessage('ROOM_NOT_PLAYING'));
          return true;
        }
        const player = room.players.find((p) => p.jid === ctx.senderJid)!;
        await this.enqueueText(
          ctx.senderJid,
          formatHandDmMessage(room.groupName || room.groupJid, player.hand),
        );
        return true;
      }
      return false;
    }

    const groupJid = ctx.chatJid;
    const groupLabel = ctx.groupName || groupJid;

    try {
      switch (cmd.type) {
        case 'uno': {
          if (this.store.hasRoom(groupJid)) {
            await this.enqueueText(groupJid, 'ℹ️ Meja UNO sudah aktif di grup ini.');
            return true;
          }
          const persistedRules =
            this.savedGroupRules.get(groupJid) ??
            this.stats?.getGroupRules(groupJid) ??
            undefined;
          const newRoom = createRoom(
            groupJid,
            ctx.senderJid,
            ctx.senderName,
            this.allowStacking,
            { afkMode: this.afkMode, ...persistedRules },
          );
          newRoom.groupName = ctx.groupName;
          this.store.setRoom(newRoom);
          this.aiHelper.resetRound(groupJid);
          this.store.startLobbyTimer(groupJid, (gid) => {
            this.aiHelper.resetRound(gid);
            this.store.deleteRoom(gid);
            void this.enqueueText(
              gid,
              '⌛ Meja UNO ditutup otomatis karena tidak dimulai dalam 5 menit.',
            );
          });
          await this.enqueueText(
            groupJid,
            formatLobbyMessage(newRoom),
            [ctx.senderJid],
          );
          return true;
        }

        case 'join': {
          const updated = await this.store.withRoomLock(groupJid, (room) => {
            const next = joinRoom(room, ctx.senderJid, ctx.senderName);
            this.store.setRoom(next);
            return next;
          });
          await this.enqueueText(
            groupJid,
            `✅ *${ctx.senderName}* bergabung! (${updated.players.length}/10 pemain)`,
          );
          return true;
        }

        case 'addbot': {
          const existing = this.store.getRoom(groupJid);
          if (!existing) {
            await this.enqueueText(groupJid, formatErrorMessage('ROOM_NOT_FOUND'));
            return true;
          }
          if (existing.hostJid !== ctx.senderJid && ctx.isGroupAdmin !== true) {
            await this.enqueueText(
              groupJid,
              '🚫 Hanya Host meja atau Admin Grup yang dapat menambahkan Bot AI.',
            );
            return true;
          }

          const outcome = await this.store.withRoomLock(groupJid, (room) => {
            const { room: current, addedNames } = this.addBotsToRoom(room, cmd.count);
            if (addedNames.length === 0) {
              throw new UnoEngineError('ROOM_FULL');
            }
            this.store.setRoom(current);
            return { room: current, addedNames };
          });

          await this.enqueueText(
            groupJid,
            `🤖 *${outcome.addedNames.join(', ')}* (AI) bergabung ke meja! (${outcome.room.players.length}/10 pemain)\nKetik *.start* untuk mulai bermain.`,
          );
          return true;
        }

        case 'delbot': {
          const existing = this.store.getRoom(groupJid);
          if (!existing) {
            await this.enqueueText(groupJid, formatErrorMessage('ROOM_NOT_FOUND'));
            return true;
          }
          if (existing.hostJid !== ctx.senderJid && ctx.isGroupAdmin !== true) {
            await this.enqueueText(
              groupJid,
              '🚫 Hanya Host meja atau Admin Grup yang dapat mengeluarkan Bot AI.',
            );
            return true;
          }

          const outcome = await this.store.withRoomLock(groupJid, (room) => {
            const { room: next, removedNames } = this.removeBotsFromRoom(room, 1);
            if (removedNames.length === 0) {
              return null;
            }
            this.store.setRoom(next);
            return { removedName: removedNames[0], room: next };
          });

          if (!outcome) {
            await this.enqueueText(groupJid, 'ℹ️ Tidak ada Bot AI di lobi saat ini.');
            return true;
          }
          await this.enqueueText(
            groupJid,
            `🤖 *${outcome.removedName}* dikeluarkan dari lobi (${outcome.room.players.length}/10 pemain).`,
          );
          return true;
        }

        case 'leave': {
          const outcome = await this.store.withRoomLock(groupJid, (room) => {
            if (room.status === 'LOBBY') {
              const next = leaveRoom(room, ctx.senderJid);
              const onlyBotsLeft = next.players.length > 0 && next.players.every(isBotPlayer);
              if (next.players.length === 0 || onlyBotsLeft) {
                this.clearBotTurnTimer(groupJid);
                this.aiHelper.resetRound(groupJid);
                this.store.deleteRoom(groupJid);
              } else {
                this.store.setRoom(next);
              }
              return { mode: 'lobby' as const, room: next, onlyBotsLeft };
            }

            if (room.status === 'PLAYING') {
              const res = forfeitPlayer(room, ctx.senderJid);
              this.store.clearTurnTimer(groupJid);
              this.clearBotTurnTimer(groupJid);
              const onlyBotsLeft =
                !res.winner &&
                res.room.players.length > 0 &&
                res.room.players.every(isBotPlayer);
              if (onlyBotsLeft) {
                this.aiHelper.resetRound(groupJid);
                this.store.deleteRoom(groupJid);
              } else {
                this.store.setRoom(res.room);
              }
              return { mode: 'forfeit' as const, res, onlyBotsLeft };
            }

            throw new UnoEngineError('ROOM_NOT_LOBBY');
          });

          if (outcome.mode === 'lobby') {
            if (outcome.room.players.length === 0 || outcome.onlyBotsLeft) {
              await this.enqueueText(
                groupJid,
                '🗑️ Semua pemain manusia keluar. Meja UNO ditutup.',
              );
            } else {
              await this.enqueueText(
                groupJid,
                `👋 *${ctx.senderName}* keluar dari lobi (${outcome.room.players.length} pemain tersisa).`,
              );
            }
            return true;
          }

          if (outcome.onlyBotsLeft) {
            await this.enqueueText(
              groupJid,
              `🏳️ *${ctx.senderName}* menyerah. Karena hanya tersisa Bot AI, meja UNO ditutup.`,
            );
            return true;
          }

          const { res } = outcome;
          if (res.winner) {
            this.recordUnoMatch(groupJid, res.winner, [res.winner, res.forfeitedPlayer]);
            await this.enqueueText(
              groupJid,
              `🏳️ *${ctx.senderName}* menyerah dan keluar dari permainan.\n\n${formatWinnerMessage(res.room, res.winner)}`,
              [res.winner.jid],
            );
            this.store.deleteRoom(groupJid);
            await this.sendEndGameRecap(
              groupJid,
              res.room,
              res.winner,
              undefined,
              `${res.winner.name} memenangkan ronde UNO setelah ${ctx.senderName} menyerah!`,
            );
            return true;
          }

          const topCard = res.room.discardPile[res.room.discardPile.length - 1];
          await this.enqueueText(
            groupJid,
            `🏳️ *${ctx.senderName}* menyerah dan keluar dari permainan.\n\n${formatTurnMessage(res.room, topCard)}`,
            [res.room.players[res.room.turnIndex].jid],
          );
          this.scheduleTurnWatchdog(groupJid, groupLabel);
          return true;
        }

        case 'start': {
          const existing = this.store.getRoom(groupJid);
          if (!existing) {
            await this.enqueueText(groupJid, formatErrorMessage('ROOM_NOT_FOUND'));
            return true;
          }
          if (existing.hostJid !== ctx.senderJid && ctx.isGroupAdmin !== true) {
            await this.enqueueText(
              groupJid,
              '🚫 Hanya Host meja atau Admin Grup yang dapat memulai permainan UNO.',
            );
            return true;
          }

          const startedRoom = await this.store.withRoomLock(groupJid, (room) => {
            const next = startGame(room);
            this.store.clearLobbyTimer(groupJid);
            this.store.setRoom({ ...next, status: 'DEALING' });
            return next;
          });
          this.aiHelper.resetRound(groupJid);

          for (const player of startedRoom.players) {
            if (!this.store.hasRoom(groupJid)) return true;
            await this.safeEnqueueDm(
              player.jid,
              player.name,
              formatHandDmMessage(groupLabel, player.hand),
              groupJid,
            );
          }

          const readyRoom = await this.store.withRoomLock(groupJid, (room) => {
            if (room.status !== 'DEALING') return null;
            const playingRoom: GameRoom = { ...room, status: 'PLAYING' };
            this.store.setRoom(playingRoom);
            return playingRoom;
          });
          if (!readyRoom) return true;
          this.aiHelper.resetRound(groupJid);

          const topCard = readyRoom.discardPile[readyRoom.discardPile.length - 1];
          await this.enqueueSticker(groupJid, getCardStickerBuffer(topCard));
          await this.enqueueText(
            groupJid,
            formatTurnMessage(readyRoom, topCard),
            [readyRoom.players[readyRoom.turnIndex].jid],
          );
          this.scheduleTurnWatchdog(groupJid, groupLabel);
          return true;
        }

        case 'play_invalid': {
          await this.enqueueText(
            groupJid,
            '❓ Format salah. Cukup ketik nomor kartu (misal `.1` atau `.3 biru`) atau `.play merah 7`.',
          );
          return true;
        }

        case 'play_combo': {
          const uniqueIndices = Array.from(new Set(cmd.indices));
          if (uniqueIndices.length !== cmd.indices.length) {
            await this.enqueueText(
              groupJid,
              '❌ Nomor urut kartu pada combo tidak boleh kembar.',
            );
            return true;
          }

          const outcome = await this.store.withRoomLock(groupJid, (room) => {
            const player = room.players[room.turnIndex];
            if (!player || player.jid !== ctx.senderJid) {
              throw new UnoEngineError('NOT_YOUR_TURN');
            }
            const badIndex = uniqueIndices.find((idx) => idx < 1 || idx > player.hand.length);
            if (badIndex !== undefined) {
              return {
                kind: 'index_out_of_range' as const,
                requestedIndex: badIndex,
                handLength: player.hand.length,
              };
            }
            const cardIds = uniqueIndices.map((idx) => player.hand[idx - 1].id);
            const comboRes = playComboCards(
              room,
              ctx.senderJid,
              cardIds,
              cmd.chosenColor,
            );
            this.store.clearTurnTimer(groupJid);

            let autoStackDraw: ReturnType<typeof drawCard> | undefined;
            if (comboRes.room.status === 'PLAYING' && comboRes.room.pendingDrawStack > 0) {
              const victim = comboRes.room.players[comboRes.room.turnIndex];
              const topAfterPlay =
                comboRes.room.discardPile[comboRes.room.discardPile.length - 1];
              const canVictimStack = victim.hand.some(
                (c) =>
                  c.value === 'wild_draw4' ||
                  (c.value === 'draw2' && topAfterPlay?.value === 'draw2'),
              );
              if (!canVictimStack) {
                autoStackDraw = drawCard(comboRes.room, victim.jid);
                this.store.setRoom(autoStackDraw.room);
                return { kind: 'played' as const, comboRes, autoStackDraw };
              }
            }

            this.store.setRoom(comboRes.room);
            return { kind: 'played' as const, comboRes, autoStackDraw };
          });

          if (outcome.kind === 'index_out_of_range') {
            await this.enqueueText(
              groupJid,
              `❌ Nomor urut *.${outcome.requestedIndex}* tidak ada! Kamu punya *${outcome.handLength} kartu* — ketik nomor urut di depan kartu pada DM (*.1* s/d *.${outcome.handLength}*).`,
            );
            return true;
          }

          const { comboRes: result, autoStackDraw } = outcome;
          const lastPlayed = result.playedCards[result.playedCards.length - 1];
          await this.enqueueSticker(groupJid, getCardStickerBuffer(lastPlayed));

          if (result.winner) {
            const allParticipants = Array.from(
              new Map(
                [...(result.room.finishedPlayers ?? []), ...result.room.players].map((p) => [
                  p.jid,
                  p,
                ]),
              ).values(),
            );
            this.recordUnoMatch(groupJid, result.winner, allParticipants);
            await this.enqueueText(
              groupJid,
              `🔥 *COMBO ${result.playedCards.length} KARTU!*\n\n${formatWinnerMessage(result.room, result.winner)}`,
              [result.winner.jid],
            );
            this.clearBotTurnTimer(groupJid);
            this.store.deleteRoom(groupJid);
            await this.sendEndGameRecap(
              groupJid,
              result.room,
              result.winner,
              lastPlayed,
              `${result.winner.name} baru saja menang UNO lewat combo ${result.playedCards.length} kartu!`,
            );
            return true;
          }

          if (result.finishedPlayer) {
            const rank = result.room.finishedPlayers?.length ?? 1;
            const topCard = result.room.discardPile[result.room.discardPile.length - 1];
            await this.enqueueText(
              groupJid,
              `🎉 *JUARA #${rank}!* *@${result.finishedPlayer.name}* menghabiskan kartunya lewat combo!\nPermainan lanjut untuk *${result.room.players.length} pemain* tersisa.\n\n${formatTurnMessage(result.room, topCard)}`,
              [result.finishedPlayer.jid, result.room.players[result.room.turnIndex].jid],
            );
            this.scheduleTurnWatchdog(groupJid, groupLabel);
            return true;
          }

          const finalRoom = autoStackDraw ? autoStackDraw.room : result.room;
          if (result.handsRotated) {
            for (const p of finalRoom.players) {
              await this.safeEnqueueDm(
                p.jid,
                p.name,
                formatHandDmMessage(groupLabel, p.hand),
                groupJid,
              );
              if (p.hand.length === 1) {
                await this.enqueueText(groupJid, formatOneCardWarning(p), [p.jid]);
              }
            }
          } else {
            const actor = finalRoom.players.find((p) => p.jid === ctx.senderJid);
            if (actor) {
              await this.safeEnqueueDm(
                actor.jid,
                actor.name,
                formatHandDmMessage(groupLabel, actor.hand),
                groupJid,
              );
              if (actor.hand.length === 1) {
                await this.enqueueText(groupJid, formatOneCardWarning(actor), [actor.jid]);
              }
            }

            if (result.swappedWith) {
              const target = finalRoom.players.find((p) => p.jid === result.swappedWith!.jid);
              if (target) {
                await this.safeEnqueueDm(
                  target.jid,
                  target.name,
                  formatHandDmMessage(groupLabel, target.hand),
                  groupJid,
                );
              }
            }

            if (result.penalizedPlayer) {
              await this.safeEnqueueDm(
                result.penalizedPlayer.jid,
                result.penalizedPlayer.name,
                formatHandDmMessage(groupLabel, result.penalizedPlayer.hand),
                groupJid,
              );
            }
          }

          if (autoStackDraw) {
            await this.safeEnqueueDm(
              autoStackDraw.player.jid,
              autoStackDraw.player.name,
              formatHandDmMessage(groupLabel, autoStackDraw.player.hand),
              groupJid,
            );
            const topCard = finalRoom.discardPile[finalRoom.discardPile.length - 1];
            await this.enqueueText(
              groupJid,
              `🔥 *@${ctx.senderName}* combo *${result.playedCards.length} kartu*!\n💥 *@${autoStackDraw.player.name}* tidak memiliki kartu penumpuk dan otomatis menarik *+${autoStackDraw.drawnCards.length} kartu*!\n\n${formatTurnMessage(finalRoom, topCard)}`,
              [autoStackDraw.player.jid, finalRoom.players[finalRoom.turnIndex].jid],
            );
            this.scheduleTurnWatchdog(groupJid, groupLabel);
            return true;
          }

          const topCard = finalRoom.discardPile[finalRoom.discardPile.length - 1];
          const rotateNotice = result.handsRotated
            ? '🔄 *KARTU 0!* Semua pemain bertukar kartu sesuai arah permainan! Cek DM untuk kartu barumu.\n\n'
            : result.swappedWith
              ? `🔀 *KARTU 7!* *@${ctx.senderName}* bertukar kartu dengan *@${result.swappedWith.name}*! Cek DM untuk kartu barumu.\n\n`
              : '';
          const mentions = result.swappedWith
            ? [ctx.senderJid, result.swappedWith.jid, finalRoom.players[finalRoom.turnIndex].jid]
            : [ctx.senderJid, finalRoom.players[finalRoom.turnIndex].jid];
          await this.enqueueText(
            groupJid,
            `🔥 *@${ctx.senderName}* combo *${result.playedCards.length} kartu*!\n${rotateNotice}${formatTurnMessage(finalRoom, topCard)}`,
            mentions,
          );
          await this.maybeSendAiCommentary(
            groupJid,
            `${ctx.senderName} melakukan combo ${result.playedCards.length} kartu sekaligus (${formatCardLabel(lastPlayed)})!`,
          );
          this.scheduleTurnWatchdog(groupJid, groupLabel);
          return true;
        }

        case 'play_index':
        case 'play': {
          const outcome = await this.store.withRoomLock(groupJid, (room) => {
            const player = room.players[room.turnIndex];
            if (!player || player.jid !== ctx.senderJid) {
              throw new UnoEngineError('NOT_YOUR_TURN');
            }

            let card = undefined;
            let chosenColor = undefined;

            if (cmd.type === 'play_index') {
              if (cmd.chosenColor) {
                const slotCard = cmd.index >= 1 ? player.hand[cmd.index - 1] : undefined;
                if (slotCard?.color === 'wild') {
                  card = slotCard;
                  chosenColor = cmd.chosenColor;
                } else if (cmd.index >= 0 && cmd.index <= 9) {
                  card = findMatchingCardInHand(player.hand, {
                    isWild: false,
                    color: cmd.chosenColor,
                    value: String(cmd.index) as Card['value'],
                  });
                  if (!card) {
                    throw new UnoEngineError('CARD_NOT_IN_HAND');
                  }
                } else {
                  return {
                    kind: 'index_out_of_range' as const,
                    requestedIndex: cmd.index,
                    handLength: player.hand.length,
                  };
                }
              } else {
                if (cmd.index > player.hand.length) {
                  return {
                    kind: 'index_out_of_range' as const,
                    requestedIndex: cmd.index,
                    handLength: player.hand.length,
                  };
                }
                card = player.hand[cmd.index - 1];
              }
            } else {
              card = findMatchingCardInHand(player.hand, cmd.args);
              chosenColor = cmd.args.chosenColor;
            }

            if (!card) {
              throw new UnoEngineError('CARD_NOT_IN_HAND');
            }
            const playRes = playCard(room, ctx.senderJid, card.id, chosenColor);
            this.store.clearTurnTimer(groupJid);

            // If stacking is active and the next player has no card to stack, auto-draw immediately
            let autoStackDraw: ReturnType<typeof drawCard> | undefined;
            if (playRes.room.status === 'PLAYING' && playRes.room.pendingDrawStack > 0) {
              const victim = playRes.room.players[playRes.room.turnIndex];
              const topAfterPlay =
                playRes.room.discardPile[playRes.room.discardPile.length - 1];
              const canVictimStack = victim.hand.some(
                (c) =>
                  c.value === 'wild_draw4' ||
                  (c.value === 'draw2' && topAfterPlay?.value === 'draw2'),
              );
              if (!canVictimStack) {
                autoStackDraw = drawCard(playRes.room, victim.jid);
                this.store.setRoom(autoStackDraw.room);
                return { kind: 'played' as const, playRes, autoStackDraw };
              }
            }

            this.store.setRoom(playRes.room);
            return { kind: 'played' as const, playRes, autoStackDraw };
          });

          if (outcome.kind === 'index_out_of_range') {
            await this.enqueueText(
              groupJid,
              `❌ Nomor urut *.${outcome.requestedIndex}* tidak ada! Kamu punya *${outcome.handLength} kartu* — ketik kode di depan kartu pada DM (*.1* s/d *.${outcome.handLength}*), bukan angka kartunya.`,
            );
            return true;
          }

          const { playRes: result, autoStackDraw } = outcome;
          await this.enqueueSticker(groupJid, getCardStickerBuffer(result.playedCard));

          if (result.winner) {
            const allParticipants = Array.from(
              new Map(
                [...(result.room.finishedPlayers ?? []), ...result.room.players].map((p) => [
                  p.jid,
                  p,
                ]),
              ).values(),
            );
            this.recordUnoMatch(groupJid, result.winner, allParticipants);
            await this.enqueueText(
              groupJid,
              formatWinnerMessage(result.room, result.winner),
              [result.winner.jid],
            );
            this.clearBotTurnTimer(groupJid);
            this.store.deleteRoom(groupJid);
            await this.sendEndGameRecap(
              groupJid,
              result.room,
              result.winner,
              result.playedCard,
              `${result.winner.name} berhasil memenangkan pertandingan UNO dengan kartu terakhir ${formatCardLabel(result.playedCard)}!`,
            );
            return true;
          }

          if (result.finishedPlayer) {
            const rank = result.room.finishedPlayers?.length ?? 1;
            const topCard = result.room.discardPile[result.room.discardPile.length - 1];
            await this.enqueueText(
              groupJid,
              `🎉 *JUARA #${rank}!* *@${result.finishedPlayer.name}* telah menghabiskan kartunya!\nPermainan lanjut untuk *${result.room.players.length} pemain* tersisa.\n\n${formatTurnMessage(result.room, topCard)}`,
              [result.finishedPlayer.jid, result.room.players[result.room.turnIndex].jid],
            );
            this.scheduleTurnWatchdog(groupJid, groupLabel);
            return true;
          }

          const finalRoom = autoStackDraw ? autoStackDraw.room : result.room;
          if (result.handsRotated) {
            for (const p of finalRoom.players) {
              await this.safeEnqueueDm(
                p.jid,
                p.name,
                formatHandDmMessage(groupLabel, p.hand),
                groupJid,
              );
              if (p.hand.length === 1) {
                await this.enqueueText(groupJid, formatOneCardWarning(p), [p.jid]);
              }
            }
          } else {
            const actor = finalRoom.players.find((p) => p.jid === ctx.senderJid);
            if (actor) {
              await this.safeEnqueueDm(
                actor.jid,
                actor.name,
                formatHandDmMessage(groupLabel, actor.hand),
                groupJid,
              );
              if (actor.hand.length === 1) {
                await this.enqueueText(groupJid, formatOneCardWarning(actor), [actor.jid]);
              }
            }

            if (result.swappedWith) {
              const target = finalRoom.players.find((p) => p.jid === result.swappedWith!.jid);
              if (target) {
                await this.safeEnqueueDm(
                  target.jid,
                  target.name,
                  formatHandDmMessage(groupLabel, target.hand),
                  groupJid,
                );
              }
            }

            if (result.penalizedPlayer) {
              await this.safeEnqueueDm(
                result.penalizedPlayer.jid,
                result.penalizedPlayer.name,
                formatHandDmMessage(groupLabel, result.penalizedPlayer.hand),
                groupJid,
              );
            }
          }

          if (autoStackDraw) {
            await this.safeEnqueueDm(
              autoStackDraw.player.jid,
              autoStackDraw.player.name,
              formatHandDmMessage(groupLabel, autoStackDraw.player.hand),
              groupJid,
            );
            const topCard = finalRoom.discardPile[finalRoom.discardPile.length - 1];
            await this.enqueueText(
              groupJid,
              `💥 *@${autoStackDraw.player.name}* tidak memiliki kartu penumpuk dan otomatis menarik *+${autoStackDraw.drawnCards.length} kartu*!\n\n${formatTurnMessage(finalRoom, topCard)}`,
              [autoStackDraw.player.jid, finalRoom.players[finalRoom.turnIndex].jid],
            );
            if (autoStackDraw.drawnCards.length >= 4) {
              await this.maybeSendAiCommentary(
                groupJid,
                `${autoStackDraw.player.name} kena tumpukan hukuman dan terpaksa menarik +${autoStackDraw.drawnCards.length} kartu dari ${ctx.senderName}!`,
              );
            }
            this.scheduleTurnWatchdog(groupJid, groupLabel);
            return true;
          }

          const topCard =
            finalRoom.discardPile[finalRoom.discardPile.length - 1];
          const rotateNotice = result.handsRotated
            ? '🔄 *KARTU 0!* Semua pemain bertukar kartu sesuai arah permainan! Cek DM untuk kartu barumu.\n\n'
            : result.swappedWith
              ? `🔀 *KARTU 7!* *@${ctx.senderName}* bertukar kartu dengan *@${result.swappedWith.name}*! Cek DM untuk kartu barumu.\n\n`
              : '';
          const mentions = result.swappedWith
            ? [ctx.senderJid, result.swappedWith.jid, finalRoom.players[finalRoom.turnIndex].jid]
            : [finalRoom.players[finalRoom.turnIndex].jid];
          await this.enqueueText(
            groupJid,
            `${rotateNotice}${formatTurnMessage(finalRoom, topCard)}`,
            mentions,
          );
          if (result.playedCard.value === 'wild_draw4') {
            await this.maybeSendAiCommentary(
              groupJid,
              `${ctx.senderName} menjatuhkan kartu Wild +4 (${formatCardLabel(result.playedCard)})!`,
            );
          } else if (result.handsRotated) {
            await this.maybeSendAiCommentary(
              groupJid,
              `${ctx.senderName} memainkan Kartu 0! Semua pemain bertukar kartu di tangan!`,
            );
          } else if (result.swappedWith) {
            await this.maybeSendAiCommentary(
              groupJid,
              `${ctx.senderName} memainkan Kartu 7 dan menukar seluruh kartunya dengan ${result.swappedWith.name}!`,
            );
          }
          this.scheduleTurnWatchdog(groupJid, groupLabel);
          return true;
        }

        case 'draw': {
          const result = await this.store.withRoomLock(groupJid, (room) => {
            const drawRes = drawCard(room, ctx.senderJid);
            this.store.clearTurnTimer(groupJid);
            this.store.setRoom(drawRes.room);
            return drawRes;
          });

          await this.safeEnqueueDm(
            result.player.jid,
            result.player.name,
            formatHandDmMessage(groupLabel, result.player.hand),
            groupJid,
          );
          const topCard =
            result.room.discardPile[result.room.discardPile.length - 1];
          await this.enqueueText(
            groupJid,
            `🃏 *${result.player.name}* menarik ${result.drawnCards.length} kartu.\n\n${formatTurnMessage(result.room, topCard)}`,
            [result.room.players[result.room.turnIndex].jid],
          );
          this.scheduleTurnWatchdog(groupJid, groupLabel);
          return true;
        }

        case 'uno!': {
          await this.store.withRoomLock(groupJid, (room) => {
            const next = callUno(room, ctx.senderJid);
            this.store.setRoom(next);
          });
          await this.enqueueText(
            groupJid,
            `📣 *@${ctx.senderName}* berteriak *UNO!*`,
            [ctx.senderJid],
          );
          await this.maybeSendAiCommentary(
            groupJid,
            `${ctx.senderName} baru saja teriak UNO dengan sisa 1 kartu!`,
          );
          return true;
        }

        case 'catch': {
          const result = await this.store.withRoomLock(groupJid, (room) => {
            const catchRes = catchUno(room, ctx.senderJid);
            this.store.setRoom(catchRes.room);
            return catchRes;
          });

          await this.safeEnqueueDm(
            result.caughtPlayer.jid,
            result.caughtPlayer.name,
            formatHandDmMessage(groupLabel, result.caughtPlayer.hand),
            groupJid,
          );
          await this.enqueueText(
            groupJid,
            `🚨 *@${ctx.senderName}* menangkap *@${result.caughtPlayer.name}* yang lupa teriak UNO! (+2 kartu penalti)`,
            [ctx.senderJid, result.caughtPlayer.jid],
          );
          await this.maybeSendAiCommentary(
            groupJid,
            `${ctx.senderName} berhasil menangkap ${result.caughtPlayer.name} yang lupa teriak UNO sehingga kena penalti +2 kartu!`,
          );
          return true;
        }

        case 'hand': {
          const room = this.store.getRoom(groupJid);
          if (!room || room.status !== 'PLAYING') {
            await this.enqueueText(groupJid, formatErrorMessage('ROOM_NOT_PLAYING'));
            return true;
          }
          const player = room.players.find((p) => p.jid === ctx.senderJid);
          if (!player) {
            await this.enqueueText(groupJid, formatErrorMessage('PLAYER_NOT_FOUND'));
            return true;
          }
          await this.safeEnqueueDm(
            player.jid,
            player.name,
            formatHandDmMessage(groupLabel, player.hand),
            groupJid,
          );
          return true;
        }

        case 'stop': {
          const existing = this.store.getRoom(groupJid);
          if (!existing) {
            await this.enqueueText(groupJid, formatErrorMessage('ROOM_NOT_FOUND'));
            return true;
          }
          if (existing.hostJid !== ctx.senderJid && ctx.isGroupAdmin !== true) {
            await this.enqueueText(
              groupJid,
              '🚫 Hanya Host meja atau Admin Grup yang dapat menghentikan permainan.',
            );
            return true;
          }
          await this.store.withRoomLock(groupJid, () => {
            this.clearBotTurnTimer(groupJid);
            this.aiHelper.resetRound(groupJid);
            this.store.deleteRoom(groupJid);
          });
          await this.enqueueText(groupJid, '🛑 Permainan UNO dihentikan dan meja dibersihkan.');
          return true;
        }

        case 'hint': {
          await this.enqueueText(
            groupJid,
            '🔒 Gunakan `.hint` atau `.saran` lewat *DM pribadi* ke bot agar kartu tanganmu tidak bocor ke grup!',
          );
          return true;
        }

        case 'rule': {
          const existing = this.store.getRoom(groupJid);
          if (!existing) {
            await this.enqueueText(groupJid, formatErrorMessage('ROOM_NOT_FOUND'));
            return true;
          }
          if (!cmd.action) {
            await this.enqueueText(groupJid, formatRoomRulesMessage(existing));
            return true;
          }
          if (existing.status !== 'LOBBY') {
            await this.enqueueText(
              groupJid,
              'ℹ️ Aturan meja hanya bisa diubah di lobi sebelum *.start*.',
            );
            return true;
          }
          if (existing.hostJid !== ctx.senderJid && ctx.isGroupAdmin !== true) {
            await this.enqueueText(
              groupJid,
              '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan.',
            );
            return true;
          }

          const cur = getEffectiveRules(existing);
          const parseBool = (raw: string | undefined, fallback: boolean): boolean => {
            if (raw === 'on' || raw === 'true' || raw === '1' || raw === 'aktif') return true;
            if (raw === 'off' || raw === 'false' || raw === '0' || raw === 'mati') return false;
            return !fallback;
          };

          let patch: Partial<typeof cur> | null = null;
          switch (cmd.action) {
            case 'standar':
            case 'klasik':
              patch = RULE_PRESETS.standar;
              break;
            case 'seru':
            case 'chaos':
              patch = RULE_PRESETS.seru;
              break;
            case 'stack':
              patch = { allowStacking: parseBool(cmd.value, cur.allowStacking) };
              break;
            case 'combo':
              patch = { allowCombo: parseBool(cmd.value, cur.allowCombo) };
              break;
            case 'zero':
            case '0':
              patch = { zeroRotate: parseBool(cmd.value, cur.zeroRotate) };
              break;
            case 'seven':
            case '7':
              patch = { sevenSwap: parseBool(cmd.value, cur.sevenSwap) };
              break;
            case 'draw':
            case 'tarik':
              patch = { drawUntilPlayable: parseBool(cmd.value, cur.drawUntilPlayable) };
              break;
            case 'lanjut':
            case 'continue':
              patch = { continueAfterWin: parseBool(cmd.value, cur.continueAfterWin) };
              break;
            case 'afk':
              if (cmd.value === 'play' || cmd.value === 'auto_play') {
                patch = { afkMode: 'auto_play' };
              } else if (cmd.value === 'draw' || cmd.value === 'auto_draw') {
                patch = { afkMode: 'auto_draw' };
              } else {
                patch = {
                  afkMode: cur.afkMode === 'auto_play' ? 'auto_draw' : 'auto_play',
                };
              }
              break;
            case 'cards':
            case 'kartu': {
              const count = Number(cmd.value);
              if (!Number.isInteger(count)) {
                throw new UnoEngineError('INVALID_RULE_VALUE');
              }
              patch = { initialHandSize: count };
              break;
            }
          }

          if (!patch) {
            await this.enqueueText(groupJid, formatRoomRulesMessage(existing));
            return true;
          }

          const updated = await this.store.withRoomLock(groupJid, (room) => {
            const next = updateRoomRules(room, patch!);
            this.store.setRoom(next);
            return next;
          });
          const savedRules = getEffectiveRules(updated);
          this.savedGroupRules.set(groupJid, savedRules);
          this.stats?.saveGroupRules(groupJid, savedRules);
          await this.enqueueText(groupJid, formatRoomRulesMessage(updated));
          return true;
        }

        default:
          return false;
      }
    } catch (err) {
      if (err instanceof UnoEngineError || err instanceof RoomStoreError) {
        await this.enqueueText(groupJid, formatErrorMessage(err.code));
        return true;
      }
      throw err;
    }
    return true;
  }

  private scheduleTurnWatchdog(groupJid: string, groupLabel: string): void {
    this.clearBotTurnTimer(groupJid);
    const room = this.store.getRoom(groupJid);
    if (room && room.status === 'PLAYING') {
      const current = room.players[room.turnIndex];
      if (current && isBotPlayer(current)) {
        this.store.clearTurnTimer(groupJid);
        this.scheduleBotTurn(groupJid, current.jid, groupLabel);
        return;
      }
    }
    this.store.startTurnTimer(groupJid, async (gid, timedOutPlayerJid) => {
      await this.handleTurnTimeout(gid, timedOutPlayerJid, groupLabel);
    });
  }

  private scheduleBotTurn(groupJid: string, botJid: string, groupLabel: string): void {
    this.clearBotTurnTimer(groupJid);
    const timer = setTimeout(() => {
      this.botTimers.delete(groupJid);
      void this.executeBotTurn(groupJid, botJid, groupLabel);
    }, this.botTurnDelayMs);
    this.botTimers.set(groupJid, timer);
  }

  private decideBotMove(
    room: GameRoom,
    bot: Player,
  ): Promise<{ card: Card; chosenColor?: ActiveColor } | null> {
    return this.aiHelper.decideBotMove(room, bot);
  }

  async executeBotTurn(
    groupJid: string,
    botJid: string,
    groupLabel = groupJid,
  ): Promise<void> {
    try {
      const snapshot = this.store.getRoom(groupJid);
      if (!snapshot || snapshot.status !== 'PLAYING') {
        return;
      }
      if (snapshot.players.every(isBotPlayer)) {
        this.clearBotTurnTimer(groupJid);
        this.store.deleteRoom(groupJid);
        await this.enqueueText(
          groupJid,
          '🛑 Tidak ada pemain manusia tersisa. Meja UNO ditutup.',
        );
        return;
      }
      const snapshotBot = snapshot.players[snapshot.turnIndex];
      if (!snapshotBot || snapshotBot.jid !== botJid || !isBotPlayer(snapshotBot)) {
        return;
      }

      const plannedMove = await this.decideBotMove(snapshot, snapshotBot);

      const outcome = await this.store.withRoomLock(groupJid, (room: GameRoom) => {
        if (room.status !== 'PLAYING') {
          return null;
        }
        const current = room.players[room.turnIndex];
        if (!current || current.jid !== botJid || !isBotPlayer(current)) {
          return null;
        }

        const move =
          plannedMove && current.hand.some((c) => c.id === plannedMove.card.id)
            ? plannedMove
            : pickAutoPlayCard(room, current);

        if (!move) {
          const drawRes = drawCard(room, botJid);
          this.store.setRoom(drawRes.room);
          return { mode: 'draw' as const, botName: current.name, drawRes };
        }

        const playRes = playCard(room, botJid, move.card.id, move.chosenColor);
        let autoStackDraw: ReturnType<typeof drawCard> | undefined;
        if (playRes.room.status === 'PLAYING' && playRes.room.pendingDrawStack > 0) {
          const victim = playRes.room.players[playRes.room.turnIndex];
          const topAfterPlay =
            playRes.room.discardPile[playRes.room.discardPile.length - 1];
          const canVictimStack = victim.hand.some(
            (c) =>
              c.value === 'wild_draw4' ||
              (c.value === 'draw2' && topAfterPlay?.value === 'draw2'),
          );
          if (!canVictimStack) {
            autoStackDraw = drawCard(playRes.room, victim.jid);
          }
        }

        let finalRoom = autoStackDraw ? autoStackDraw.room : playRes.room;
        let botCalledUno = false;
        if (finalRoom.status === 'PLAYING') {
          const botAfter = finalRoom.players.find((p) => p.jid === botJid);
          if (botAfter && botAfter.hand.length === 1 && !botAfter.calledUno) {
            finalRoom = callUno(finalRoom, botJid);
            botCalledUno = true;
          }
        }

        this.store.setRoom(finalRoom);
        return {
          mode: 'play' as const,
          botName: current.name,
          playRes,
          autoStackDraw,
          finalRoom,
          botCalledUno,
        };
      });

      if (!outcome) return;

      if (outcome.mode === 'draw') {
        const result = outcome.drawRes;
        const topCard = result.room.discardPile[result.room.discardPile.length - 1];
        await this.enqueueText(
          groupJid,
          `🤖 *${outcome.botName}* menarik ${result.drawnCards.length} kartu.\n\n${formatTurnMessage(result.room, topCard)}`,
          [result.room.players[result.room.turnIndex].jid],
        );
        this.scheduleTurnWatchdog(groupJid, groupLabel);
        return;
      }

      const { playRes, autoStackDraw, finalRoom, botName, botCalledUno } = outcome;
      await this.enqueueSticker(groupJid, getCardStickerBuffer(playRes.playedCard));

      if (playRes.winner) {
        const allParticipants = Array.from(
          new Map(
            [...(playRes.room.finishedPlayers ?? []), ...playRes.room.players].map((p) => [
              p.jid,
              p,
            ]),
          ).values(),
        );
        this.recordUnoMatch(groupJid, playRes.winner, allParticipants);
        await this.enqueueText(
          groupJid,
          `🤖 *${botName}* memainkan *${formatCardLabel(playRes.playedCard)}*!\n\n${formatWinnerMessage(playRes.room, playRes.winner)}`,
          [playRes.winner.jid],
        );
        this.clearBotTurnTimer(groupJid);
        this.store.deleteRoom(groupJid);
        await this.sendEndGameRecap(
          groupJid,
          playRes.room,
          playRes.winner,
          playRes.playedCard,
          `${botName} (Bot AI) berhasil mengalahkan semua pemain dan menang UNO!`,
        );
        return;
      }

      if (playRes.finishedPlayer) {
        const rank = playRes.room.finishedPlayers?.length ?? 1;
        const topCard = playRes.room.discardPile[playRes.room.discardPile.length - 1];
        await this.enqueueText(
          groupJid,
          `🤖 *${botName}* memainkan *${formatCardLabel(playRes.playedCard)}*!\n🎉 *JUARA #${rank}!* *${playRes.finishedPlayer.name}* menghabiskan kartunya!\n\n${formatTurnMessage(playRes.room, topCard)}`,
          [playRes.room.players[playRes.room.turnIndex].jid],
        );
        this.scheduleTurnWatchdog(groupJid, groupLabel);
        return;
      }

      if (playRes.handsRotated) {
        for (const p of finalRoom.players) {
          await this.safeEnqueueDm(
            p.jid,
            p.name,
            formatHandDmMessage(groupLabel, p.hand),
            groupJid,
          );
          if (p.hand.length === 1 && !isBotPlayer(p)) {
            await this.enqueueText(groupJid, formatOneCardWarning(p), [p.jid]);
          }
        }
      } else {
        if (playRes.swappedWith) {
          const target = finalRoom.players.find((p) => p.jid === playRes.swappedWith!.jid);
          if (target) {
            await this.safeEnqueueDm(
              target.jid,
              target.name,
              formatHandDmMessage(groupLabel, target.hand),
              groupJid,
            );
          }
        }
        if (playRes.penalizedPlayer) {
          await this.safeEnqueueDm(
            playRes.penalizedPlayer.jid,
            playRes.penalizedPlayer.name,
            formatHandDmMessage(groupLabel, playRes.penalizedPlayer.hand),
            groupJid,
          );
        }
      }

      const unoNotice = botCalledUno ? `📣 *${botName}* berteriak *UNO!*\n` : '';

      if (autoStackDraw) {
        await this.safeEnqueueDm(
          autoStackDraw.player.jid,
          autoStackDraw.player.name,
          formatHandDmMessage(groupLabel, autoStackDraw.player.hand),
          groupJid,
        );
        const topCard = finalRoom.discardPile[finalRoom.discardPile.length - 1];
        await this.enqueueText(
          groupJid,
          `🤖 *${botName}* memainkan *${formatCardLabel(playRes.playedCard)}*!\n${unoNotice}💥 *@${autoStackDraw.player.name}* tidak memiliki kartu penumpuk dan otomatis menarik *+${autoStackDraw.drawnCards.length} kartu*!\n\n${formatTurnMessage(finalRoom, topCard)}`,
          [autoStackDraw.player.jid, finalRoom.players[finalRoom.turnIndex].jid],
        );
        if (autoStackDraw.drawnCards.length >= 4) {
          await this.maybeSendAiCommentary(
            groupJid,
            `${botName} (Bot AI) membuat ${autoStackDraw.player.name} menarik +${autoStackDraw.drawnCards.length} kartu!`,
          );
        }
        this.scheduleTurnWatchdog(groupJid, groupLabel);
        return;
      }

      const topCard = finalRoom.discardPile[finalRoom.discardPile.length - 1];
      const rotateNotice = playRes.handsRotated
        ? '🔄 *KARTU 0!* Semua pemain bertukar kartu sesuai arah permainan! Cek DM untuk kartu barumu.\n'
        : playRes.swappedWith
          ? `🔀 *KARTU 7!* *${botName}* bertukar kartu dengan *@${playRes.swappedWith.name}*! Cek DM untuk kartu barumu.\n`
          : '';
      const mentions = playRes.swappedWith
        ? [playRes.swappedWith.jid, finalRoom.players[finalRoom.turnIndex].jid]
        : [finalRoom.players[finalRoom.turnIndex].jid];

      await this.enqueueText(
        groupJid,
        `🤖 *${botName}* memainkan *${formatCardLabel(playRes.playedCard)}*!\n${unoNotice}${rotateNotice}\n${formatTurnMessage(finalRoom, topCard)}`,
        mentions,
      );
      if (playRes.playedCard.value === 'wild_draw4' || botCalledUno) {
        await this.maybeSendAiCommentary(
          groupJid,
          botCalledUno
            ? `${botName} (Bot AI) tinggal 1 kartu dan berteriak UNO!`
            : `${botName} (Bot AI) mengeluarkan Wild +4 (${formatCardLabel(playRes.playedCard)})!`,
        );
      }
      this.scheduleTurnWatchdog(groupJid, groupLabel);
    } catch (err) {
      if (err instanceof RoomStoreError && err.code === 'ROOM_BUSY') {
        this.scheduleTurnWatchdog(groupJid, groupLabel);
        return;
      }
      this.onError?.('bot.turn', err);
    }
  }

  async handleTurnTimeout(
    groupJid: string,
    timedOutPlayerJid: string,
    groupLabel = groupJid,
  ): Promise<void> {
    try {
      const outcome = await this.store.withRoomLock(groupJid, (room: GameRoom) => {
        if (room.status !== 'PLAYING') {
          return null;
        }
        const current = room.players[room.turnIndex];
        if (!current || current.jid !== timedOutPlayerJid) {
          return null;
        }

        if (getEffectiveRules(room).afkMode === 'auto_play') {
          const picked = pickAutoPlayCard(room, current);
          if (picked) {
            const playRes = playCard(
              room,
              timedOutPlayerJid,
              picked.card.id,
              picked.chosenColor,
            );
            let autoStackDraw: ReturnType<typeof drawCard> | undefined;
            if (playRes.room.status === 'PLAYING' && playRes.room.pendingDrawStack > 0) {
              const victim = playRes.room.players[playRes.room.turnIndex];
              const topAfterPlay =
                playRes.room.discardPile[playRes.room.discardPile.length - 1];
              const canVictimStack = victim.hand.some(
                (c) =>
                  c.value === 'wild_draw4' ||
                  (c.value === 'draw2' && topAfterPlay?.value === 'draw2'),
              );
              if (!canVictimStack) {
                autoStackDraw = drawCard(playRes.room, victim.jid);
                this.store.setRoom(autoStackDraw.room);
                return {
                  mode: 'auto_play' as const,
                  actorName: current.name,
                  playRes,
                  autoStackDraw,
                };
              }
            }
            this.store.setRoom(playRes.room);
            return {
              mode: 'auto_play' as const,
              actorName: current.name,
              playRes,
              autoStackDraw,
            };
          }
        }

        const drawRes = drawCard(room, timedOutPlayerJid);
        this.store.setRoom(drawRes.room);
        return { mode: 'auto_draw' as const, drawRes };
      });

      if (!outcome) return;

      if (outcome.mode === 'auto_draw') {
        const result = outcome.drawRes;
        await this.safeEnqueueDm(
          result.player.jid,
          result.player.name,
          formatHandDmMessage(groupLabel, result.player.hand),
          groupJid,
        );

        const topCard =
          result.room.discardPile[result.room.discardPile.length - 1];
        await this.enqueueText(
          groupJid,
          `⏰ Waktu habis! *@${result.player.name}* otomatis menarik ${result.drawnCards.length} kartu.\n\n${formatTurnMessage(result.room, topCard)}`,
          [result.player.jid, result.room.players[result.room.turnIndex].jid],
        );
        this.scheduleTurnWatchdog(groupJid, groupLabel);
        return;
      }

      const { playRes, autoStackDraw, actorName } = outcome;
      await this.enqueueSticker(groupJid, getCardStickerBuffer(playRes.playedCard));

      if (playRes.winner) {
        const allParticipants = Array.from(
          new Map(
            [...(playRes.room.finishedPlayers ?? []), ...playRes.room.players].map((p) => [
              p.jid,
              p,
            ]),
          ).values(),
        );
        this.recordUnoMatch(groupJid, playRes.winner, allParticipants);
        await this.enqueueText(
          groupJid,
          `⏰ Waktu habis! Bot otomatis memainkan *${formatCardLabel(playRes.playedCard)}* untuk *@${actorName}*.\n\n${formatWinnerMessage(playRes.room, playRes.winner)}`,
          [timedOutPlayerJid, playRes.winner.jid],
        );
        this.store.deleteRoom(groupJid);
        await this.sendEndGameRecap(
          groupJid,
          playRes.room,
          playRes.winner,
          playRes.playedCard,
          `${playRes.winner.name} memenangkan pertandingan UNO lewat kartu otomatis ${formatCardLabel(playRes.playedCard)}!`,
        );
        return;
      }

      if (playRes.finishedPlayer) {
        const rank = playRes.room.finishedPlayers?.length ?? 1;
        const topCard = playRes.room.discardPile[playRes.room.discardPile.length - 1];
        await this.enqueueText(
          groupJid,
          `⏰ Waktu habis! Bot otomatis memainkan *${formatCardLabel(playRes.playedCard)}* untuk *@${actorName}*.\n🎉 *JUARA #${rank}!* *@${playRes.finishedPlayer.name}* menghabiskan kartunya! Permainan lanjut untuk *${playRes.room.players.length} pemain* tersisa.\n\n${formatTurnMessage(playRes.room, topCard)}`,
          [playRes.finishedPlayer.jid, playRes.room.players[playRes.room.turnIndex].jid],
        );
        this.scheduleTurnWatchdog(groupJid, groupLabel);
        return;
      }

      const finalRoom = autoStackDraw ? autoStackDraw.room : playRes.room;
      if (playRes.handsRotated) {
        for (const p of finalRoom.players) {
          await this.safeEnqueueDm(
            p.jid,
            p.name,
            formatHandDmMessage(groupLabel, p.hand),
            groupJid,
          );
          if (p.hand.length === 1) {
            await this.enqueueText(groupJid, formatOneCardWarning(p), [p.jid]);
          }
        }
      } else {
        const actor = finalRoom.players.find((p) => p.jid === timedOutPlayerJid);
        if (actor) {
          await this.safeEnqueueDm(
            actor.jid,
            actor.name,
            formatHandDmMessage(groupLabel, actor.hand),
            groupJid,
          );
          if (actor.hand.length === 1) {
            await this.enqueueText(groupJid, formatOneCardWarning(actor), [actor.jid]);
          }
        }

        if (playRes.swappedWith) {
          const target = finalRoom.players.find((p) => p.jid === playRes.swappedWith!.jid);
          if (target) {
            await this.safeEnqueueDm(
              target.jid,
              target.name,
              formatHandDmMessage(groupLabel, target.hand),
              groupJid,
            );
          }
        }

        if (playRes.penalizedPlayer) {
          await this.safeEnqueueDm(
            playRes.penalizedPlayer.jid,
            playRes.penalizedPlayer.name,
            formatHandDmMessage(groupLabel, playRes.penalizedPlayer.hand),
            groupJid,
          );
        }
      }

      if (autoStackDraw) {
        await this.safeEnqueueDm(
          autoStackDraw.player.jid,
          autoStackDraw.player.name,
          formatHandDmMessage(groupLabel, autoStackDraw.player.hand),
          groupJid,
        );
        const topCard = finalRoom.discardPile[finalRoom.discardPile.length - 1];
        await this.enqueueText(
          groupJid,
          `⏰ Waktu habis! Bot otomatis memainkan *${formatCardLabel(playRes.playedCard)}* untuk *@${actorName}*.\n💥 *@${autoStackDraw.player.name}* tidak memiliki kartu penumpuk dan otomatis menarik *+${autoStackDraw.drawnCards.length} kartu*!\n\n${formatTurnMessage(finalRoom, topCard)}`,
          [timedOutPlayerJid, autoStackDraw.player.jid, finalRoom.players[finalRoom.turnIndex].jid],
        );
        this.scheduleTurnWatchdog(groupJid, groupLabel);
        return;
      }

      const topCard = finalRoom.discardPile[finalRoom.discardPile.length - 1];
      const rotateNotice = playRes.handsRotated
        ? '🔄 *KARTU 0!* Semua pemain bertukar kartu sesuai arah permainan! Cek DM untuk kartu barumu.\n'
        : playRes.swappedWith
          ? `🔀 *KARTU 7!* *@${actorName}* bertukar kartu dengan *@${playRes.swappedWith.name}*! Cek DM untuk kartu barumu.\n`
          : '';
      const timeoutMentions = playRes.swappedWith
        ? [timedOutPlayerJid, playRes.swappedWith.jid, finalRoom.players[finalRoom.turnIndex].jid]
        : [timedOutPlayerJid, finalRoom.players[finalRoom.turnIndex].jid];
      await this.enqueueText(
        groupJid,
        `⏰ Waktu habis! Bot otomatis memainkan *${formatCardLabel(playRes.playedCard)}* untuk *@${actorName}*.\n${rotateNotice}\n${formatTurnMessage(finalRoom, topCard)}`,
        timeoutMentions,
      );
      this.scheduleTurnWatchdog(groupJid, groupLabel);
    } catch (err) {
      if (err instanceof RoomStoreError && err.code === 'ROOM_BUSY') {
        this.scheduleTurnWatchdog(groupJid, groupLabel);
      }
    }
  }
}
