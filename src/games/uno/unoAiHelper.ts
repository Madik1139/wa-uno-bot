import type { AiResponder } from '../../adapter/aiClient.js';
import { IncomingRateLimiter } from '../../adapter/commandParser.js';
import type { BotServices } from '../../core/botServices.js';
import {
  getActiveColor,
  getLegalCards,
  isBotPlayer,
  pickAutoPlayCard,
  pickDominantColor,
} from './engine.js';
import { formatCardLabel } from './templates.js';
import type { ActiveColor, Card, GameRoom, Player } from './types.js';

const LOCAL_FALLBACK_COMMENTS = [
  'Wah, tensi meja makin panas nih! 🔥',
  'Hati-hati, ada yang mulai ngincer kemenangan! 👀',
  'Kartu makin menipis, jangan sampai lupa teriak UNO! 🎴',
  'Plot twist di meja UNO, semua masih bisa terjadi! ⚡',
] as const;

const LOCAL_FALLBACK_WIN_COMMENTS = [
  'GGWP! Kemenangan yang sangat meyakinkan di meja UNO! 🏆',
  'Mantap jiwa! Akhirnya ada yang berhasil menghabiskan semua kartunya! 🎉',
  'Luar biasa! Ronde ini ditutup dengan kemenangan manis! 🔥',
] as const;

export interface UnoAiHelperOptions {
  services: BotServices;
  commentaryRateLimiter: IncomingRateLimiter;
  maxCommentaryPerRound: number;
  enableAiCommentary: boolean;
  enableAiRecap: boolean;
}

/**
 * Encapsulates AI commentary, end-of-round recap, DM strategy hints, and bot AI move selection for UNO.
 */
export class UnoAiHelper {
  private readonly commentaryCounts = new Map<string, number>();

  constructor(private readonly opts: UnoAiHelperOptions) {}

  private get aiClient(): AiResponder | undefined {
    return this.opts.services.aiClient;
  }

  private pickRandomItem<T>(items: readonly T[]): T {
    return items[Math.floor(Math.random() * items.length)];
  }

  resetRound(groupJid: string): void {
    this.commentaryCounts.delete(groupJid);
  }

  clearAll(): void {
    this.commentaryCounts.clear();
  }

  async maybeSendCommentary(
    groupJid: string,
    eventSummary: string,
    force = false,
  ): Promise<void> {
    if (!this.opts.enableAiCommentary || !this.aiClient?.comment) {
      return;
    }
    const now = this.opts.services.nowFn();
    if (!force) {
      const count = this.commentaryCounts.get(groupJid) ?? 0;
      if (count >= this.opts.maxCommentaryPerRound) {
        return;
      }
      if (!this.opts.commentaryRateLimiter.allow(groupJid, now)) {
        return;
      }
      this.commentaryCounts.set(groupJid, count + 1);
    }
    try {
      const comment = await this.aiClient.comment(eventSummary, groupJid);
      if (comment.trim()) {
        await this.opts.services.enqueueText(groupJid, `🎙️ ${comment.trim()}`);
        return;
      }
    } catch (err) {
      this.opts.services.onError?.('ai.comment', err);
    }
    const fallback = force
      ? this.pickRandomItem(LOCAL_FALLBACK_WIN_COMMENTS)
      : this.pickRandomItem(LOCAL_FALLBACK_COMMENTS);
    await this.opts.services.enqueueText(groupJid, `🎙️ ${fallback}`);
  }

  private buildLocalRecapText(winner: Player, topLoser?: Player): string {
    if (!topLoser) {
      return `Selamat untuk *${winner.name}* yang sukses menyapu bersih meja UNO ronde ini! 🏆🔥`;
    }
    const templates = [
      `Selamat *${winner.name}* keluar sebagai juara! 🏆 Sementara *${topLoser.name}* masih menyimpan *${topLoser.hand.length} kartu* di tangan — lagi koleksi buat pajangan ya? 😂`,
      `GG buat *${winner.name}* yang menutup ronde dengan mulus! 🎉 Buat *${topLoser.name}* dengan sisa *${topLoser.hand.length} kartu*, semangat ya ronde depan! 😅`,
      `Juara sejati jatuh ke tangan *${winner.name}*! 🔥 Adapun *${topLoser.name}* harus puas menggendong *${topLoser.hand.length} kartu* paling banyak di akhir ronde! 🃏`,
    ];
    return this.pickRandomItem(templates);
  }

  async sendEndGameRecap(
    groupJid: string,
    room: GameRoom,
    winner: Player,
    closingCard?: Card,
    fallbackWinSummary?: string,
  ): Promise<void> {
    this.commentaryCounts.delete(groupJid);

    if (!this.aiClient) {
      return;
    }

    const losers = room.players
      .filter((p) => p.jid !== winner.jid && p.hand.length > 0)
      .sort((a, b) => b.hand.length - a.hand.length);
    const topLoser = losers[0];

    if (this.opts.enableAiRecap && this.aiClient.recapGame) {
      const loserDetails = losers
        .map((p) => `${p.name} (${p.hand.length} kartu)`)
        .join(', ');
      const prompt = [
        `Pemenang: ${winner.name}${isBotPlayer(winner) ? ' (Bot AI)' : ''}`,
        closingCard ? `Kartu penutup: ${formatCardLabel(closingCard)}` : null,
        topLoser
          ? `Pemain dengan sisa kartu terbanyak: ${topLoser.name} (${topLoser.hand.length} kartu)`
          : 'Semua pemain lain sudah habis kartu atau keluar.',
        loserDetails ? `Daftar sisa kartu: ${loserDetails}` : null,
      ]
        .filter(Boolean)
        .join('\n');

      try {
        const recap = await this.aiClient.recapGame(prompt);
        if (recap.trim()) {
          await this.opts.services.enqueueText(groupJid, `🎙️ ${recap.trim()}`);
          return;
        }
      } catch (err) {
        this.opts.services.onError?.('ai.recapGame', err);
      }

      await this.opts.services.enqueueText(
        groupJid,
        `🎙️ ${this.buildLocalRecapText(winner, topLoser)}`,
      );
      return;
    }

    if (this.opts.enableAiCommentary && this.aiClient.comment) {
      await this.maybeSendCommentary(
        groupJid,
        fallbackWinSummary ??
          `${winner.name} berhasil memenangkan pertandingan UNO!`,
        true,
      );
    }
  }

  async sendDmHint(
    senderJid: string,
    senderName: string,
    room: GameRoom,
    player: Player,
    prefix: string,
  ): Promise<void> {
    const legal = getLegalCards(room, player);
    if (legal.length === 0) {
      await this.opts.services.enqueueText(
        senderJid,
        `💡 *Saran UNO:* Tidak ada kartu legal yang bisa dimainkan sekarang. Ketik \`${prefix}d\` (\`${prefix}draw\`) di grup untuk menarik ${room.pendingDrawStack > 0 ? `*+${room.pendingDrawStack}* kartu hukuman` : 'kartu'}.`,
      );
      return;
    }

    const localPick = pickAutoPlayCard(room, player);
    const buildLocalHint = (): string => {
      if (!localPick) {
        return `Ketik \`${prefix}d\` untuk menarik kartu.`;
      }
      const idx = player.hand.findIndex((c) => c.id === localPick.card.id) + 1;
      const colorMap: Record<ActiveColor, string> = {
        red: 'merah',
        yellow: 'kuning',
        green: 'hijau',
        blue: 'biru',
      };
      const cmdHint = localPick.chosenColor
        ? `${prefix}${idx} ${colorMap[localPick.chosenColor]}`
        : `${prefix}${idx}`;
      const colorSuffix = localPick.chosenColor
        ? ` (pilih warna ${colorMap[localPick.chosenColor]})`
        : '';
      return `Rekomendasi: *[${prefix}${idx}] ${formatCardLabel(localPick.card)}*${colorSuffix} (ketik \`${cmdHint}\`) — opsi paling aman untuk menghemat kartu spesial.`;
    };

    if (!this.aiClient) {
      await this.opts.services.enqueueText(
        senderJid,
        `💡 *Saran UNO:* ${buildLocalHint()}`,
      );
      return;
    }

    const topCard = room.discardPile[room.discardPile.length - 1];
    const currentPlayer = room.players[room.turnIndex];
    const nextIdx =
      (((room.turnIndex + room.direction) % room.players.length) +
        room.players.length) %
      room.players.length;
    const nextPlayer = room.players[nextIdx];
    const legalEntries = legal.map((card) => {
      const handIdx = player.hand.findIndex((c) => c.id === card.id) + 1;
      return `[${prefix}${handIdx}] ${formatCardLabel(card)}`;
    });

    const hintPrompt = [
      `Kartu teratas: ${topCard ? formatCardLabel(topCard) : '-'} (warna aktif: ${topCard ? getActiveColor(topCard) : '-'})`,
      `Status giliranmu: ${currentPlayer?.jid === player.jid ? 'GILIRANMU SEKARANG' : `Belum (giliran ${currentPlayer?.name ?? '-'})`}`,
      `Tumpukan hukuman: +${room.pendingDrawStack}`,
      `Pemain berikutnya: ${nextPlayer?.name ?? '-'} (${nextPlayer?.hand.length ?? 0} kartu)`,
      `Total kartumu: ${player.hand.length}`,
      `Kartu legalmu:\n${legalEntries.join('\n')}`,
    ].join('\n');

    try {
      const suggestion = this.aiClient.suggestUnoMove
        ? await this.aiClient.suggestUnoMove(hintPrompt)
        : await this.aiClient.ask(
            `Berdasarkan kartu legal berikut, rekomendasikan TEPAT 1 kartu terbaik beserta nomor indeksnya dan alasan singkat 1 kalimat:\n${hintPrompt}`,
            senderName,
          );
      if (suggestion.trim()) {
        await this.opts.services.enqueueText(
          senderJid,
          `💡 *Saran UNO:* ${suggestion.trim()}`,
        );
        return;
      }
    } catch (err) {
      this.opts.services.onError?.('ai.hint', err);
    }

    await this.opts.services.enqueueText(
      senderJid,
      `💡 *Saran UNO:* ${buildLocalHint()}`,
    );
  }

  async decideBotMove(
    room: GameRoom,
    bot: Player,
  ): Promise<{ card: Card; chosenColor?: ActiveColor } | null> {
    const legal = getLegalCards(room, bot);
    if (legal.length === 0) {
      return null;
    }

    const hasWild = legal.some((c) => c.color === 'wild');
    const hasOpponentNearWin = room.players.some(
      (p) => p.jid !== bot.jid && p.hand.length <= 2,
    );
    const isStrategicMoment =
      hasWild || hasOpponentNearWin || room.pendingDrawStack > 0;

    if (
      this.aiClient?.chooseUnoMove &&
      (legal.length > 1 || legal[0].color === 'wild') &&
      isStrategicMoment
    ) {
      try {
        const topCard = room.discardPile[room.discardPile.length - 1];
        const nextIdx =
          (((room.turnIndex + room.direction) % room.players.length) +
            room.players.length) %
          room.players.length;
        const nextPlayer = room.players[nextIdx];
        const legalList = legal
          .map((c, idx) => `${idx + 1}. ${formatCardLabel(c)} (${c.color} ${c.value})`)
          .join('\n');
        const prompt = [
          `Kartu teratas: ${topCard ? formatCardLabel(topCard) : '-'} (warna aktif: ${topCard ? getActiveColor(topCard) : '-'})`,
          `Tumpukan hukuman: +${room.pendingDrawStack}`,
          `Pemain berikutnya: ${nextPlayer?.name ?? '-'} (${nextPlayer?.hand.length ?? 0} kartu)`,
          `Total kartumu: ${bot.hand.length}`,
          'Kartu legal yang bisa dimainkan:',
          legalList,
        ].join('\n');

        const rawReply = await this.aiClient.chooseUnoMove(prompt);
        const match = rawReply
          .trim()
          .toLowerCase()
          .match(/(\d+)(?:\s+(red|yellow|green|blue|merah|kuning|hijau|biru))?/);
        if (match) {
          const idx = Number(match[1]);
          if (idx >= 1 && idx <= legal.length) {
            const chosen = legal[idx - 1];
            if (chosen.color === 'wild') {
              const colorMap: Record<string, ActiveColor> = {
                red: 'red',
                merah: 'red',
                yellow: 'yellow',
                kuning: 'yellow',
                green: 'green',
                hijau: 'green',
                blue: 'blue',
                biru: 'blue',
              };
              const chosenColor =
                (match[2] ? colorMap[match[2]] : undefined) ??
                pickDominantColor(bot.hand, chosen.id);
              return { card: chosen, chosenColor };
            }
            return { card: chosen };
          }
        }
      } catch (err) {
        this.opts.services.onError?.('ai.chooseUnoMove', err);
      }
    }

    return pickAutoPlayCard(room, bot);
  }
}
