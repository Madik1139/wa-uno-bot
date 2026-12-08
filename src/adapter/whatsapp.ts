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
import {
  callUno,
  catchUno,
  createRoom,
  drawCard,
  forfeitPlayer,
  getEffectiveRules,
  joinRoom,
  leaveRoom,
  pickAutoPlayCard,
  playCard,
  playComboCards,
  startGame,
  UnoEngineError,
  updateRoomRules,
} from '../engine/unoEngine.js';
import {
  formatCardLabel,
  formatDmGreetingMessage,
  formatErrorMessage,
  formatGroupMentionMessage,
  formatGroupWelcomeMessage,
  formatHandDmMessage,
  formatHelpMessage,
  formatLeaderboardMessage,
  formatLobbyMessage,
  formatOneCardWarning,
  formatPlayerRankMessage,
  formatRoomRulesMessage,
  formatTurnMessage,
  formatWinnerMessage,
} from '../formatter/messageTemplates.js';
import { getCardStickerBuffer } from '../store/assetCache.js';
import { RoomStore, RoomStoreError, roomStore as defaultRoomStore } from '../store/roomStore.js';
import type { StatsRepository } from '../store/statsRepository.js';
import type { Card, GameRoom, RoomRules } from '../types/game.js';
import { GeminiAiClient, type AiResponder } from './aiClient.js';
import {
  findMatchingCardInHand,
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
}

export interface UnoBotControllerOptions {
  transport: MessageTransport;
  queue?: OutgoingQueue;
  store?: RoomStore;
  rateLimiter?: IncomingRateLimiter;
  aiRateLimiter?: IncomingRateLimiter;
  aiClient?: AiResponder;
  allowStacking?: boolean;
  afkMode?: 'auto_play' | 'auto_draw';
  stats?: StatsRepository;
  onError?: (context: string, err: unknown) => void;
}

const DEFAULT_AI_COOLDOWN_MS = 8000;

/**
 * Coordinates WhatsApp commands, RoomStore locks, OutgoingQueue, and UNO engine transitions.
 */
export class UnoBotController {
  private readonly transport: MessageTransport;
  private readonly queue: OutgoingQueue;
  private readonly store: RoomStore;
  private readonly rateLimiter: IncomingRateLimiter;
  private readonly aiRateLimiter: IncomingRateLimiter;
  private readonly aiClient?: AiResponder;
  private readonly allowStacking: boolean;
  private readonly afkMode: 'auto_play' | 'auto_draw';
  private readonly stats?: StatsRepository;
  private readonly onError?: (context: string, err: unknown) => void;
  private readonly savedGroupRules = new Map<string, Partial<RoomRules>>();

  constructor(options: UnoBotControllerOptions) {
    this.transport = options.transport;
    this.queue = options.queue ?? new OutgoingQueue();
    this.store = options.store ?? defaultRoomStore;
    this.rateLimiter = options.rateLimiter ?? new IncomingRateLimiter();
    this.aiRateLimiter =
      options.aiRateLimiter ??
      new IncomingRateLimiter(
        Number(process.env.AI_COOLDOWN_MS) || DEFAULT_AI_COOLDOWN_MS,
      );
    this.aiClient = options.aiClient;
    this.allowStacking = options.allowStacking ?? process.env.ALLOW_STACKING === 'true';
    this.afkMode =
      options.afkMode ??
      (process.env.AFK_MODE === 'auto_draw' ? 'auto_draw' : 'auto_play');
    this.stats = options.stats;
    this.onError = options.onError;
  }

  private enqueueText(jid: string, text: string, mentions?: string[]): Promise<void> {
    return this.queue.enqueue(() => this.transport.sendText(jid, text, mentions));
  }

  private enqueueSticker(jid: string, buffer: Buffer): Promise<void> {
    return this.queue.enqueue(() => this.transport.sendSticker(jid, buffer));
  }

  private async safeEnqueueDm(
    playerJid: string,
    playerName: string,
    text: string,
    fallbackGroupJid?: string,
  ): Promise<void> {
    try {
      await this.enqueueText(playerJid, text);
    } catch {
      if (fallbackGroupJid) {
        try {
          await this.enqueueText(
            fallbackGroupJid,
            `⚠️ Gagal mengirim DM kartu ke *${playerName}*. Pastikan bot tidak diblokir dan coba ketik *.hand*.`,
          );
        } catch {
          // Ignore secondary fallback failure
        }
      }
    }
  }

  private async handleAiQuestion(
    replyJid: string,
    senderJid: string,
    senderName: string,
    prompt: string,
    mentionSender = false,
  ): Promise<void> {
    if (!this.aiClient) {
      await this.enqueueText(
        replyJid,
        '🤖 Fitur AI belum aktif. Isi `GEMINI_API_KEY` di `.env` terlebih dahulu.',
      );
      return;
    }

    const normalizedPrompt = prompt.trim().toLowerCase();
    if (normalizedPrompt === 'reset' || normalizedPrompt === 'clear') {
      this.aiClient.clearHistory?.(replyJid);
      await this.enqueueText(
        replyJid,
        '🧹 Riwayat percakapan AI untuk chat ini sudah dibersihkan.',
      );
      return;
    }

    if (!this.aiRateLimiter.allow(senderJid)) {
      return;
    }
    try {
      const answer = await this.aiClient.ask(
        prompt.slice(0, MAX_AI_PROMPT_LENGTH),
        senderName,
        replyJid,
      );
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
    const cmd = parseCommand(ctx.text);
    if (!cmd) {
      if (ctx.isGroup) {
        if (
          ctx.isBotMentioned &&
          isGroupAllowed(ctx.chatJid) &&
          this.rateLimiter.allow(ctx.senderJid)
        ) {
          const cleanedPrompt = ctx.text.replace(/@\S+/g, '').trim();
          if (this.aiClient && cleanedPrompt.length >= 4) {
            await this.handleAiQuestion(
              ctx.chatJid,
              ctx.senderJid,
              ctx.senderName,
              cleanedPrompt,
              true,
            );
          } else {
            await this.enqueueText(
              ctx.chatJid,
              formatGroupMentionMessage(ctx.senderName),
              [ctx.senderJid],
            );
          }
        }
      } else if (isDmGreeting(ctx.text) && this.rateLimiter.allow(ctx.senderJid)) {
        await this.enqueueText(ctx.senderJid, formatDmGreetingMessage(ctx.senderName));
      }
      return;
    }

    if (cmd.type !== 'uno!' && !this.rateLimiter.allow(ctx.senderJid)) {
      return;
    }

    if (ctx.isGroup && !isGroupAllowed(ctx.chatJid)) {
      return;
    }

    // DM supports .help, .hand, .rank, .leaderboard, and .ai
    if (!ctx.isGroup) {
      if (cmd.type === 'ai_empty') {
        await this.enqueueText(
          ctx.senderJid,
          '❓ Tulis pertanyaan setelah `.ai`. Contoh: `.ai jelaskan cara main UNO`',
        );
        return;
      }
      if (cmd.type === 'ai') {
        await this.handleAiQuestion(
          ctx.senderJid,
          ctx.senderJid,
          ctx.senderName,
          cmd.prompt,
        );
        return;
      }
      if (cmd.type === 'help') {
        await this.enqueueText(ctx.senderJid, formatHelpMessage());
        return;
      }
      if (cmd.type === 'rank') {
        const rank = this.stats?.getPlayerRank(ctx.senderJid) ?? null;
        await this.enqueueText(
          ctx.senderJid,
          formatPlayerRankMessage(rank, ctx.senderName),
        );
        return;
      }
      if (cmd.type === 'leaderboard') {
        const entries = this.stats?.getLeaderboard(10) ?? [];
        await this.enqueueText(ctx.senderJid, formatLeaderboardMessage(entries));
        return;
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
          return;
        }
        const player = room.players.find((p) => p.jid === ctx.senderJid)!;
        await this.enqueueText(
          ctx.senderJid,
          formatHandDmMessage(room.groupJid, player.hand),
        );
      }
      return;
    }

    const groupJid = ctx.chatJid;
    const groupLabel = ctx.groupName || groupJid;

    try {
      switch (cmd.type) {
        case 'uno': {
          if (this.store.hasRoom(groupJid)) {
            await this.enqueueText(groupJid, 'ℹ️ Meja UNO sudah aktif di grup ini.');
            return;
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
          this.store.setRoom(newRoom);
          this.store.startLobbyTimer(groupJid, (gid) => {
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
          return;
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
          return;
        }

        case 'leave': {
          const outcome = await this.store.withRoomLock(groupJid, (room) => {
            if (room.status === 'LOBBY') {
              const next = leaveRoom(room, ctx.senderJid);
              if (next.players.length === 0) {
                this.store.deleteRoom(groupJid);
              } else {
                this.store.setRoom(next);
              }
              return { mode: 'lobby' as const, room: next };
            }

            if (room.status === 'PLAYING') {
              const res = forfeitPlayer(room, ctx.senderJid);
              this.store.clearTurnTimer(groupJid);
              this.store.setRoom(res.room);
              return { mode: 'forfeit' as const, res };
            }

            throw new UnoEngineError('ROOM_NOT_LOBBY');
          });

          if (outcome.mode === 'lobby') {
            if (outcome.room.players.length === 0) {
              await this.enqueueText(groupJid, '🗑️ Semua pemain keluar. Meja UNO ditutup.');
            } else {
              await this.enqueueText(
                groupJid,
                `👋 *${ctx.senderName}* keluar dari lobi (${outcome.room.players.length} pemain tersisa).`,
              );
            }
            return;
          }

          const { res } = outcome;
          if (res.winner) {
            this.stats?.recordMatch({
              groupJid,
              winner: res.winner,
              players: [res.winner, res.forfeitedPlayer],
            });
            await this.enqueueText(
              groupJid,
              `🏳️ *${ctx.senderName}* menyerah dan keluar dari permainan.\n\n${formatWinnerMessage(res.room, res.winner)}`,
              [res.winner.jid],
            );
            this.store.deleteRoom(groupJid);
            return;
          }

          const topCard = res.room.discardPile[res.room.discardPile.length - 1];
          await this.enqueueText(
            groupJid,
            `🏳️ *${ctx.senderName}* menyerah dan keluar dari permainan.\n\n${formatTurnMessage(res.room, topCard)}`,
            [res.room.players[res.room.turnIndex].jid],
          );
          this.scheduleTurnWatchdog(groupJid, groupLabel);
          return;
        }

        case 'start': {
          const startedRoom = await this.store.withRoomLock(groupJid, (room) => {
            const next = startGame(room);
            this.store.clearLobbyTimer(groupJid);
            this.store.setRoom(next);
            return next;
          });

          for (const player of startedRoom.players) {
            await this.safeEnqueueDm(
              player.jid,
              player.name,
              formatHandDmMessage(groupLabel, player.hand),
              groupJid,
            );
          }

          const topCard = startedRoom.discardPile[startedRoom.discardPile.length - 1];
          await this.enqueueSticker(groupJid, getCardStickerBuffer(topCard));
          await this.enqueueText(
            groupJid,
            formatTurnMessage(startedRoom, topCard),
            [startedRoom.players[startedRoom.turnIndex].jid],
          );
          this.scheduleTurnWatchdog(groupJid, groupLabel);
          return;
        }

        case 'play_invalid': {
          await this.enqueueText(
            groupJid,
            '❓ Format salah. Cukup ketik nomor kartu (misal `.1` atau `.3 biru`) atau `.play merah 7`.',
          );
          return;
        }

        case 'play_combo': {
          const uniqueIndices = Array.from(new Set(cmd.indices));
          if (uniqueIndices.length !== cmd.indices.length) {
            await this.enqueueText(
              groupJid,
              '❌ Nomor urut kartu pada combo tidak boleh kembar.',
            );
            return;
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
            return;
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
            this.stats?.recordMatch({
              groupJid,
              winner: result.winner,
              players: allParticipants,
            });
            await this.enqueueText(
              groupJid,
              `🔥 *COMBO ${result.playedCards.length} KARTU!*\n\n${formatWinnerMessage(result.room, result.winner)}`,
              [result.winner.jid],
            );
            this.store.deleteRoom(groupJid);
            return;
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
            return;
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
            return;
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
          this.scheduleTurnWatchdog(groupJid, groupLabel);
          return;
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
            return;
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
            this.stats?.recordMatch({
              groupJid,
              winner: result.winner,
              players: allParticipants,
            });
            await this.enqueueText(
              groupJid,
              formatWinnerMessage(result.room, result.winner),
              [result.winner.jid],
            );
            this.store.deleteRoom(groupJid);
            return;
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
            return;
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
            this.scheduleTurnWatchdog(groupJid, groupLabel);
            return;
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
          this.scheduleTurnWatchdog(groupJid, groupLabel);
          return;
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
          return;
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
          return;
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
          return;
        }

        case 'hand': {
          const room = this.store.getRoom(groupJid);
          if (!room || room.status !== 'PLAYING') {
            await this.enqueueText(groupJid, formatErrorMessage('ROOM_NOT_PLAYING'));
            return;
          }
          const player = room.players.find((p) => p.jid === ctx.senderJid);
          if (!player) {
            await this.enqueueText(groupJid, formatErrorMessage('PLAYER_NOT_FOUND'));
            return;
          }
          await this.safeEnqueueDm(
            player.jid,
            player.name,
            formatHandDmMessage(groupLabel, player.hand),
            groupJid,
          );
          return;
        }

        case 'stop': {
          const existing = this.store.getRoom(groupJid);
          if (!existing) {
            await this.enqueueText(groupJid, formatErrorMessage('ROOM_NOT_FOUND'));
            return;
          }
          if (existing.hostJid !== ctx.senderJid && ctx.isGroupAdmin !== true) {
            await this.enqueueText(
              groupJid,
              '🚫 Hanya Host meja atau Admin Grup yang dapat menghentikan permainan.',
            );
            return;
          }
          await this.store.withRoomLock(groupJid, () => {
            this.store.deleteRoom(groupJid);
          });
          await this.enqueueText(groupJid, '🛑 Permainan UNO dihentikan dan meja dibersihkan.');
          return;
        }

        case 'rank': {
          const rank = this.stats?.getPlayerRank(ctx.senderJid) ?? null;
          await this.enqueueText(
            groupJid,
            formatPlayerRankMessage(rank, ctx.senderName),
          );
          return;
        }

        case 'leaderboard': {
          const entries = this.stats?.getLeaderboard(10) ?? [];
          await this.enqueueText(groupJid, formatLeaderboardMessage(entries));
          return;
        }

        case 'help': {
          await this.enqueueText(groupJid, formatHelpMessage());
          return;
        }

        case 'rule': {
          const existing = this.store.getRoom(groupJid);
          if (!existing) {
            await this.enqueueText(groupJid, formatErrorMessage('ROOM_NOT_FOUND'));
            return;
          }
          if (!cmd.action) {
            await this.enqueueText(groupJid, formatRoomRulesMessage(existing));
            return;
          }
          if (existing.status !== 'LOBBY') {
            await this.enqueueText(
              groupJid,
              'ℹ️ Aturan meja hanya bisa diubah di lobi sebelum *.start*.',
            );
            return;
          }
          if (existing.hostJid !== ctx.senderJid && ctx.isGroupAdmin !== true) {
            await this.enqueueText(
              groupJid,
              '🚫 Hanya Host meja atau Admin Grup yang dapat mengubah aturan.',
            );
            return;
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
              patch = {
                allowStacking: false,
                allowCombo: false,
                zeroRotate: false,
                sevenSwap: false,
                drawUntilPlayable: false,
                continueAfterWin: false,
                afkMode: 'auto_draw',
                initialHandSize: 7,
              };
              break;
            case 'seru':
            case 'chaos':
              patch = {
                allowStacking: true,
                allowCombo: true,
                zeroRotate: true,
                sevenSwap: true,
                drawUntilPlayable: true,
                continueAfterWin: true,
                afkMode: 'auto_play',
                initialHandSize: 7,
              };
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
            return;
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
          return;
        }

        case 'ai_empty': {
          await this.enqueueText(
            groupJid,
            '❓ Tulis pertanyaan setelah `.ai`. Contoh: `.ai jelaskan cara main UNO`',
          );
          return;
        }

        case 'ai': {
          await this.handleAiQuestion(
            groupJid,
            ctx.senderJid,
            ctx.senderName,
            cmd.prompt,
            true,
          );
          return;
        }
      }
    } catch (err) {
      if (err instanceof UnoEngineError || err instanceof RoomStoreError) {
        await this.enqueueText(groupJid, formatErrorMessage(err.code));
        return;
      }
      throw err;
    }
  }

  private scheduleTurnWatchdog(groupJid: string, groupLabel: string): void {
    this.store.startTurnTimer(groupJid, async (gid, timedOutPlayerJid) => {
      await this.handleTurnTimeout(gid, timedOutPlayerJid, groupLabel);
    });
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
        this.stats?.recordMatch({
          groupJid,
          winner: playRes.winner,
          players: allParticipants,
        });
        await this.enqueueText(
          groupJid,
          `⏰ Waktu habis! Bot otomatis memainkan *${formatCardLabel(playRes.playedCard)}* untuk *@${actorName}*.\n\n${formatWinnerMessage(playRes.room, playRes.winner)}`,
          [timedOutPlayerJid, playRes.winner.jid],
        );
        this.store.deleteRoom(groupJid);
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
        : '';
      await this.enqueueText(
        groupJid,
        `⏰ Waktu habis! Bot otomatis memainkan *${formatCardLabel(playRes.playedCard)}* untuk *@${actorName}*.\n${rotateNotice}\n${formatTurnMessage(finalRoom, topCard)}`,
        [timedOutPlayerJid, finalRoom.players[finalRoom.turnIndex].jid],
      );
      this.scheduleTurnWatchdog(groupJid, groupLabel);
    } catch {
      // Ignore timeout if room was stopped or locked
    }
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

function extractMessageText(msg: WAMessage): string {
  const m = unwrapMessageContent(msg.message);
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ''
  );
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
        const mentionedJids =
          unwrapped?.extendedTextMessage?.contextInfo?.mentionedJid ??
          unwrapped?.imageMessage?.contextInfo?.mentionedJid ??
          [];
        const isBotMentioned =
          mentionedJids.some((m) => {
            const norm = normalizePlayerJid({ remoteJid: m });
            const userPart = norm.split('@')[0];
            return (norm !== '' && botJids.has(norm)) || (userPart !== '' && botUsers.has(userPart));
          }) || Array.from(botUsers).some((u) => text.includes(`@${u}`));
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
          });
        } catch (err) {
          logger.error({ err, chatJid }, 'Error handling incoming WhatsApp command');
        }
      }
    });
  }

  await connect(initialAttempt);
}
