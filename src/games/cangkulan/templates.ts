import { formatMention } from '../../core/botIdentity.js';
import {
  getCurrentTrickLeaderPlay,
  getEffectiveCangkulanRules,
  getLegalCangkulanCards,
} from './engine.js';
import type {
  CangkulanPlayer,
  CangkulanRules,
  CangkulanSession,
  PlayingCard,
  PlayingSuit,
  TrickResolution,
} from './types.js';

const SUIT_EMOJI: Record<PlayingSuit, string> = {
  spades: '♠️',
  hearts: '♥️',
  clubs: '♣️',
  diamonds: '♦️',
};

const SUIT_LABEL: Record<PlayingSuit, string> = {
  spades: 'Sekop',
  hearts: 'Hati',
  clubs: 'Keriting',
  diamonds: 'Wajik',
};

export function formatSuitLabel(suit: PlayingSuit): string {
  return `${SUIT_EMOJI[suit]} ${SUIT_LABEL[suit]}`;
}

export function formatPlayingCard(card: PlayingCard): string {
  return `${card.rank}${SUIT_EMOJI[card.suit]}`;
}

export function formatPlayingCardFull(card: PlayingCard): string {
  return `${card.rank} ${SUIT_EMOJI[card.suit]} (${SUIT_LABEL[card.suit]})`;
}

export function formatCangkulanLobby(
  session: CangkulanSession,
  prefix = '.',
): string {
  const host =
    session.players.find((p) => p.jid === session.hostJid) ?? session.players[0];
  const rules = getEffectiveCangkulanRules(session);
  const playerLines = session.players
    .map((p, idx) => `${idx + 1}. ${p.isBot ? `🤖 ${p.name}` : p.name}`)
    .join('\n');

  return [
    '🃏 *MEJA REMI CANGKULAN DIBUKA!*',
    `Host: ${formatMention(host.jid, host.name, host.isBot)}`,
    `Aturan: *${rules.initialHandSize} lembar*, *${rules.turnTimeoutSec} detik/giliran* (As ${rules.aceMode === 'low' ? 'Terendah' : 'Tertinggi'})`,
    `Pemain (${session.players.length}/6):`,
    playerLines,
    '',
    `• Ketik \`${prefix}join\` untuk ikut (2–6 pemain)`,
    `• Ketik \`${prefix}addbot [1-5]\` untuk tambah Bot AI | \`${prefix}rule\` untuk atur aturan`,
    `• Ketik \`${prefix}start\` untuk mulai, atau \`${prefix}stop\` untuk batal`,
  ].join('\n');
}

export function formatCangkulanHandDm(
  groupLabel: string,
  session: CangkulanSession,
  player: CangkulanPlayer,
  prefix = '.',
): string {
  const legalIds = new Set(
    getLegalCangkulanCards(session, player.hand).map((c) => c.id),
  );
  const lines = player.hand.map((card, idx) => {
    const mark = legalIds.has(card.id) ? ' ✅' : '';
    return `[${prefix}${idx + 1}] ${formatPlayingCardFull(card)}${mark}`;
  });

  const suitHint =
    session.activeSuit === null
      ? 'Bebas pilih kembang apa saja!'
      : `Kembang Putaran Ini: *${formatSuitLabel(session.activeSuit)}*`;

  return [
    '🃏 *KARTU REMI CANGKULAN DI TANGANMU*',
    `Grup: *${groupLabel}*`,
    suitHint,
    `Total: *${player.hand.length} kartu*`,
    '',
    lines.join('\n') || '_(Kosong)_',
    '',
    `💡 Main di grup: \`${prefix}1\`, \`${prefix}as sekop\`, atau \`${prefix}cangkul\` / \`${prefix}d\` jika tidak punya kembang yang diminta.`,
  ].join('\n');
}

export function formatTrickResolution(resolution: TrickResolution): string {
  const playSummary = resolution.plays
    .map((p) => `${p.playerName}: ${formatPlayingCard(p.card)}`)
    .join(' | ');
  return [
    `👑 *Putaran #${resolution.trickNumber} Dimenangkan oleh ${resolution.winnerName}* (${formatPlayingCard(resolution.winningCard)})!`,
    `📋 Kartu turun: ${playSummary}`,
    `🎯 *${resolution.winnerName}* berhak menentukan kembang untuk Putaran #${resolution.trickNumber + 1}!`,
  ].join('\n');
}

export function formatCangkulanTurn(
  session: CangkulanSession,
  prefix = '.',
  headerNote?: string,
): string {
  const current = session.players[session.turnIndex];
  const leaderPlay = getCurrentTrickLeaderPlay(
    session.trickPlays,
    getEffectiveCangkulanRules(session).aceMode,
  );

  const lines: string[] = [];
  if (headerNote) {
    lines.push(headerNote, '');
  }

  lines.push(`🃏 *REMI CANGKULAN — PUTARAN #${session.trickNumber}*`);

  if (session.activeSuit === null) {
    lines.push('🎯 *Kembang Aktif:* Bebas! (Pemenang putaran menentukan kembang)');
  } else {
    lines.push(`🎯 *Kembang Aktif:* *${formatSuitLabel(session.activeSuit)}*`);
  }

  if (session.trickPlays.length > 0) {
    const playedList = session.trickPlays
      .map((tp) => `${tp.playerName}: *${formatPlayingCard(tp.card)}*`)
      .join('  •  ');
    lines.push(`🎴 *Kartu di Meja:* ${playedList}`);
    if (leaderPlay) {
      lines.push(
        `🔥 *Tertinggi Sementara:* ${leaderPlay.playerName} (${formatPlayingCard(leaderPlay.card)})`,
      );
    }
  } else if (session.trickNumber === 1 && session.openingCard) {
    lines.push(
      `🎴 *Kartu Pembuka:* *${formatPlayingCard(session.openingCard)}*`,
    );
  }

  lines.push(`📦 *Tumpukan Cangkulan:* ${session.drawPile.length} kartu`);

  const playerCounts = session.players
    .map((p, idx) => {
      const marker = idx === session.turnIndex ? '👉' : '•';
      return `${marker} ${p.isBot ? `🤖 ${p.name}` : p.name}: ${p.hand.length} kartu`;
    })
    .join('\n');

  const turnSec = getEffectiveCangkulanRules(session).turnTimeoutSec;
  lines.push(
    '',
    '👥 *Sisa Kartu:*',
    playerCounts,
    '',
    `👉 *Giliran:* ${formatMention(current.jid, current.name, current.isBot)}`,
    session.activeSuit === null
      ? `_Bebas buang kartu apa saja! Ketik \`${prefix}1\` atau \`${prefix}as sekop\` — ${turnSec} detik_`
      : `_Keluarkan ${formatSuitLabel(session.activeSuit)} (\`${prefix}1\` / \`${prefix}10 hati\`), atau \`${prefix}cangkul\` (\`${prefix}d\`) jika tidak punya — ${turnSec} detik_`,
  );

  return lines.join('\n');
}

export function formatCangkulanWinner(
  session: CangkulanSession,
  prefix = '.',
): string {
  const res = session.winResult;
  if (!res) return '🏆 Permainan Remi Cangkulan selesai!';

  const winnerTag = `*${res.winnerName}* (${formatMention(res.winnerJid, res.winnerName)})`;
  const subtitle =
    res.reason === 'empty_hand'
      ? `Selamat kepada ${winnerTag} berhasil menghabiskan semua kartunya paling cepat!`
      : `${winnerTag} menang karena lawan mengundurkan diri!`;

  const standingsText = res.standings
    .map((s, idx) => {
      const medal =
        idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
      return `${medal} *${s.name}* — sisa ${s.cardsLeft} kartu`;
    })
    .join('\n');

  return [
    '🏆 *REMI CANGKULAN SELESAI!*',
    subtitle,
    `⭐ Poin pemenang: *+${res.pointsAwarded} poin*`,
    '',
    '📊 *Klasemen Akhir:*',
    standingsText,
    '',
    `Ketik \`${prefix}cangkulan\` untuk membuka ronde baru!`,
  ].join('\n');
}

export function formatCangkulanHelp(prefix = '.'): string {
  return [
    '🃏 *Panduan Remi Cangkulan*',
    '',
    '📌 *Lobi (Di Grup, 2–6 pemain):*',
    `• \`${prefix}cangkulan [5-7]\` (\`${prefix}remi\`) — Buka meja Cangkulan (default 5 kartu awal)`,
    `• \`${prefix}join\` — Gabung ke meja`,
    `• \`${prefix}addbot [1-5]\` / \`${prefix}delbot\` — Tambah / hapus Bot AI`,
    `• \`${prefix}start\` — Bagi kartu ke DM & buka kartu awal`,
    `• \`${prefix}stop\` — Hentikan game (Host / Admin)`,
    `• \`${prefix}rule\` — Atur aturan meja Cangkulan (\`${prefix}rule cangkulan\` saat di luar lobi)`,
    '',
    '🎯 *Aturan & Cara Main:*',
    '• Semua pemain wajib mengeluarkan kartu dengan *kembang yang sama* (♠️/♥️/♣️/♦️).',
    '• Pemilik *kartu tertinggi* (`2` terendah → `A` tertinggi) di akhir putaran menang putaran dan *menentukan kembang putaran berikutnya*.',
    `• \`${prefix}1\`, \`${prefix}2\`, dst. atau \`${prefix}as sekop\` / \`${prefix}10 hati\` — Keluarkan kartu`,
    `• \`${prefix}cangkul\` (\`${prefix}d\` / \`${prefix}draw\` / \`${prefix}pass\`) — Cangkul dari tumpukan sampai dapat kembangnya (atau lewat jika tumpukan habis)`,
    `• \`${prefix}hand\` (\`${prefix}h\`) — Cek ulang kartumu di DM`,
    `• \`${prefix}meja\` — Lihat status putaran saat ini`,
    '',
    '🏆 *Cara Menang:* Pemain yang kartunya habis paling cepat langsung jadi juara!',
  ].join('\n');
}

export function formatCangkulanRulesMessage(
  rules: CangkulanRules,
  prefix = '.',
): string {
  const drawLabel =
    rules.drawMode === 'until_match'
      ? 'Cangkul sampai cocok'
      : rules.drawMode === 'max3'
        ? 'Maksimal cangkul 3 kartu lalu pass'
        : 'Cangkul 1 kartu lalu pass';
  const aceLabel =
    rules.aceMode === 'high' ? 'Tertinggi (A > K)' : 'Terendah (A < 2)';

  return [
    '⚙️ *ATURAN MEJA REMI CANGKULAN SAAT INI*',
    `• Kartu Awal (\`${prefix}rule cards 5-7\`): *${rules.initialHandSize} kartu*`,
    `• Mode Cangkul (\`${prefix}rule draw until_match|max3|one\`): *${drawLabel}*`,
    `• Nilai Kartu As (\`${prefix}rule ace high|low\`): *${aceLabel}*`,
    `• Waktu Giliran (\`${prefix}rule timer 30-120\`): *${rules.turnTimeoutSec} detik*`,
    '',
    `💡 Ketik \`${prefix}rule reset\` untuk kembali ke default, atau \`${prefix}rule cangkulan <opsi> <nilai>\` dari luar lobi.`,
  ].join('\n');
}
