import { formatMention } from '../core/botIdentity.js';
import { getActiveColor, getEffectiveRules } from '../engine/unoEngine.js';
import type { PlayerRankInfo } from '../store/statsRepository.js';
import type { Card, CardColor, CardValue, GameRoom, Player } from '../types/game.js';

const COLOR_EMOJI: Record<CardColor, string> = {
  red: '🔴',
  yellow: '🟡',
  green: '🟢',
  blue: '🔵',
  wild: '🌈',
};

const COLOR_LABEL: Record<CardColor, string> = {
  red: 'Merah',
  yellow: 'Kuning',
  green: 'Hijau',
  blue: 'Biru',
  wild: 'Wild',
};

function formatValueLabel(value: CardValue): string {
  switch (value) {
    case 'skip':
      return 'Skip';
    case 'reverse':
      return 'Reverse';
    case 'draw2':
      return '+2';
    case 'wild':
      return 'Wild';
    case 'wild_draw4':
      return 'Wild +4';
    default:
      return value;
  }
}

export function formatCardLabel(card: Card): string {
  if (card.color === 'wild') {
    const base = card.value === 'wild_draw4' ? 'Wild +4' : 'Wild';
    return card.chosenColor ? `${base} (${COLOR_LABEL[card.chosenColor]})` : base;
  }
  return `${COLOR_LABEL[card.color]} ${formatValueLabel(card.value)}`;
}

export function formatLobbyMessage(
  room: GameRoom,
  prefix = process.env.BOT_PREFIX || '.',
): string {
  const host = room.players.find((p) => p.jid === room.hostJid) ?? room.players[0];
  const playerLines = room.players
    .map((p, idx) => `${idx + 1}. ${p.isBot ? `🤖 ${p.name}` : p.name}`)
    .join('\n');
  const rules = getEffectiveRules(room);
  const activeTags = [
    rules.allowStacking ? 'Stack +2/+4' : null,
    rules.allowCombo ? 'Combo' : null,
    rules.zeroRotate ? '0 Tukar Arah' : null,
    rules.sevenSwap ? '7 Tukar Kartu' : null,
    rules.drawUntilPlayable ? 'Draw Until Playable' : null,
    rules.continueAfterWin ? 'Lanjut Setelah Menang' : null,
  ].filter(Boolean);

  return [
    '🎴 *MEJA UNO DIBUKA!*',
    `Host: ${formatMention(host.jid, host.name, host.isBot)}`,
    `Pemain (${room.players.length}/10):`,
    playerLines,
    '',
    `⚙️ *Aturan (${rules.initialHandSize} kartu, AFK ${rules.afkMode === 'auto_play' ? 'Auto-Play' : 'Auto-Draw'}):* ${activeTags.join(', ') || 'Standar'}`,
    `Ketik *${prefix}join* untuk ikut bermain, atau *${prefix}addbot* untuk tambah lawan Bot AI (Min. 2 pemain).`,
    `Ketik *${prefix}rule* untuk atur mode permainan, atau *${prefix}start* untuk mulai!`,
  ].join('\n');
}

export function formatRoomRulesMessage(
  room: GameRoom,
  prefix = process.env.BOT_PREFIX || '.',
): string {
  const r = getEffectiveRules(room);
  const flag = (v: boolean) => (v ? '✅ ON' : '❌ OFF');
  return [
    '⚙️ *ATURAN MEJA UNO SAAT INI*',
    `• Tumpuk +2/+4 (\`${prefix}rule stack\`): ${flag(r.allowStacking)}`,
    `• Combo Angka Sama (\`${prefix}rule combo\`): ${flag(r.allowCombo)}`,
    `• Kartu 0 Tukar Arah (\`${prefix}rule zero\`): ${flag(r.zeroRotate)}`,
    `• Kartu 7 Tukar Kartu (\`${prefix}rule seven\`): ${flag(r.sevenSwap)}`,
    `• Tarik Hingga Cocok (\`${prefix}rule draw\`): ${flag(r.drawUntilPlayable)}`,
    `• Lanjut Setelah Menang (\`${prefix}rule lanjut\`): ${flag(r.continueAfterWin)}`,
    `• Saat Waktu Habis (\`${prefix}rule afk\`): *${r.afkMode === 'auto_play' ? 'Auto-Play' : 'Auto-Draw'}*`,
    `• Jumlah Kartu Awal (\`${prefix}rule cards 7\`): *${r.initialHandSize} kartu*`,
    '',
    `🎛️ *Preset cepat:* \`${prefix}rule standar\` | \`${prefix}rule seru\``,
  ].join('\n');
}

export function formatTurnMessage(
  room: GameRoom,
  topCard: Card,
  prefix = process.env.BOT_PREFIX || '.',
): string {
  const activeColor = getActiveColor(topCard);
  const colorEmoji = COLOR_EMOJI[activeColor];
  const cardLabel = formatCardLabel(topCard);
  const directionText = room.direction === 1 ? 'Searah Jarum Jam ↻' : 'Berlawanan Arah ↺';
  const nextPlayer = room.players[room.turnIndex];
  const turnTimeoutSec = Math.round(
    (Number(process.env.TURN_TIMEOUT_MS) || 45_000) / 1000,
  );

  const lines = [
    `🎯 *Kartu Aktif:* ${colorEmoji} *${cardLabel}*`,
    `🔄 *Arah:* ${directionText}`,
    `👉 *Giliran:* ${formatMention(nextPlayer.jid, nextPlayer.name, nextPlayer.isBot)} (${nextPlayer.hand.length} kartu)`,
  ];

  if (room.pendingDrawStack > 0) {
    const stackOptions = topCard.value === 'wild_draw4' ? '+4' : '+2 / +4';
    lines.push(
      '',
      `⚡ *TUMPUKAN HUKUMAN: +${room.pendingDrawStack} KARTU!*`,
      `_Balas dengan kartu ${stackOptions} untuk menumpuk, atau ketik \`${prefix}d\` untuk menarik ${room.pendingDrawStack} kartu!_`,
    );
  } else {
    lines.push(
      '',
      `_Ketik \`${prefix}1\`, \`${prefix}kuning 8\`, \`${prefix}8 kuning\`, \`${prefix}wild biru\`, atau \`${prefix}d\` (${prefix}draw) — ${turnTimeoutSec} detik_`,
    );
  }

  return lines.join('\n');
}

export function formatOneCardWarning(player: Player): string {
  return `⚠️ ${formatMention(player.jid, player.name, player.isBot)} tinggal memiliki *1 KARTU*!`;
}

export function formatWinnerMessage(
  room: GameRoom,
  winner: Player,
  prefix = process.env.BOT_PREFIX || '.',
): string {
  const finishers = room.finishedPlayers ?? [winner];
  const podiumLines =
    finishers.length > 1
      ? [
          '🏅 *Podium Juara:*',
          ...finishers.map((p, idx) => {
            const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
            return `${medal} *${p.name}*`;
          }),
          '',
        ]
      : [];

  const remainingHandsList = room.players
    .filter((p) => p.jid !== winner.jid && p.hand.length > 0)
    .map((p) => `- ${p.name}: ${p.hand.length} kartu`)
    .join('\n');

  const winnerTag = winner.isBot
    ? `*${winner.name}*`
    : `*${winner.name}* (${formatMention(winner.jid, winner.name, false)})`;

  return [
    '🏆 *PERMAINAN SELESAI!*',
    `Selamat kepada ${winnerTag} sebagai juara #1!`,
    '',
    ...podiumLines,
    '📊 *Sisa Kartu Pemain Lain:*',
    remainingHandsList || '- Tidak ada',
    '',
    `Ketik *${prefix}uno* untuk membuka ronde baru.`,
  ].join('\n');
}

export function formatHandDmMessage(
  groupName: string,
  hand: Card[],
  prefix = process.env.BOT_PREFIX || '.',
): string {
  const formattedCardList = hand
    .map((card, idx) => `[${prefix}${idx + 1}] ${COLOR_EMOJI[card.color]} ${formatCardLabel(card)}`)
    .join('\n');

  return [
    `🃏 *KARTU DI TANGANMU (Grup: ${groupName})*`,
    `Total: *${hand.length} kartu*`,
    '',
    formattedCardList || '_(Kosong)_',
    '',
    `💡 *Cara main cepat di grup:* ketik kode di depan kartu (\`${prefix}1\`) atau langsung warna & nilainya (\`${prefix}kuning 8\`, \`${prefix}8 kuning\`, \`${prefix}wild biru\`).`,
  ].join('\n');
}

export function formatErrorMessage(
  code: string,
  prefix = process.env.BOT_PREFIX || '.',
): string {
  switch (code) {
    case 'INVALID_CARD_MATCH':
      return '❌ Kartu tidak cocok dengan warna atau nilai kartu aktif!';
    case 'INVALID_COMBO_VALUES':
      return '❌ Combo ditolak! Semua kartu yang dibuang bersamaan harus memiliki *angka/simbol yang sama*.';
    case 'COMBO_DISABLED':
      return '🚫 Aturan *Combo* sedang dimatikan di meja ini.';
    case 'INVALID_RULE_VALUE':
      return '❓ Nilai aturan tidak valid. Jumlah kartu awal harus antara *3* sampai *12* (dan total kartu dibagikan maksimal 100).';
    case 'MUST_STACK_OR_DRAW':
      return `⚡ Ada tumpukan hukuman aktif! Balas dengan kartu \`+2\` / \`+4\` yang sah atau ketik \`${prefix}draw\` untuk mengambil kartu.`;
    case 'NOT_YOUR_TURN':
      return '⏳ Sabar, bukan giliranmu sekarang.';
    case 'CARD_NOT_IN_HAND':
      return '❌ Kamu tidak memiliki kartu tersebut di tanganmu.';
    case 'INVALID_CHOSEN_COLOR':
      return '🎨 Pilih warna tujuan untuk kartu Wild: `merah`, `kuning`, `hijau`, atau `biru`.';
    case 'ROOM_NOT_PLAYING':
      return 'ℹ️ Tidak ada permainan UNO yang sedang berlangsung di grup ini.';
    case 'ROOM_NOT_LOBBY':
      return 'ℹ️ Lobi sudah dimulai atau tidak tersedia.';
    case 'NOT_ENOUGH_PLAYERS':
      return '👥 Minimal 2 pemain untuk memulai permainan UNO.';
    case 'ROOM_FULL':
      return '🚫 Meja UNO sudah penuh (maksimal 10 pemain).';
    case 'PLAYER_ALREADY_JOINED':
      return 'ℹ️ Kamu sudah bergabung di meja UNO ini.';
    case 'PLAYER_NOT_FOUND':
      return 'ℹ️ Kamu belum terdaftar di meja UNO ini.';
    case 'CANNOT_CALL_UNO':
      return `ℹ️ Kamu hanya bisa berteriak *${prefix}uno!* saat kartu tersisa tepat 1.`;
    case 'NO_CATCHABLE_PLAYER':
      return `ℹ️ Tidak ada pemain yang lupa teriak *${prefix}uno!* saat ini.`;
    case 'ROOM_BUSY':
      return '⏳ Tunggu sebentar, giliran sebelumnya sedang diproses.';
    case 'ROOM_NOT_FOUND':
      return `ℹ️ Belum ada meja UNO aktif. Ketik *${prefix}uno* untuk membuka meja.`;
    default:
      return `❌ Terjadi kesalahan: ${code}`;
  }
}

export function formatPlayerRankMessage(
  rank: PlayerRankInfo | null,
  fallbackName: string,
  gameLabel = 'GLOBAL (SEMUA GAME)',
): string {
  if (!rank) {
    return `📊 *${fallbackName}* belum pernah menyelesaikan pertandingan ${gameLabel}.`;
  }
  const winRate =
    rank.totalMatches > 0
      ? Math.round((rank.totalWins / rank.totalMatches) * 100)
      : 0;
  return [
    `🏅 *STATISTIK ${gameLabel.toUpperCase()} — ${rank.pushName}*`,
    `• Peringkat Global: *#${rank.rank}*`,
    `• Kemenangan: *${rank.totalWins}/${rank.totalMatches}* (${winRate}%)`,
    `• Total Poin: *${rank.totalPoints}*`,
  ].join('\n');
}

export function formatLeaderboardMessage(
  entries: PlayerRankInfo[],
  gameLabel = 'GLOBAL (SEMUA GAME)',
): string {
  if (entries.length === 0) {
    return `🏆 *LEADERBOARD ${gameLabel.toUpperCase()}*\nBelum ada data pertandingan yang tercatat.`;
  }
  const lines = entries.map((entry) => {
    const medal =
      entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : `${entry.rank}.`;
    return `${medal} *${entry.pushName}* — ${entry.totalWins} menang (${entry.totalPoints} poin)`;
  });
  return [`🏆 *LEADERBOARD ${gameLabel.toUpperCase()} (TOP 10)*`, '', ...lines].join('\n');
}

export function formatUnoHelpMessage(prefix = process.env.BOT_PREFIX || '.'): string {
  return [
    '🎴 *Panduan UNO (Grup, 2–10 Pemain)*',
    '',
    '📌 *Lobi & Aturan*',
    `• *${prefix}uno* — Buka meja UNO`,
    `• *${prefix}join* (${prefix}j) — Gabung meja`,
    `• *${prefix}addbot* [1-3] / *${prefix}delbot* — Tambah/hapus Bot AI`,
    `• *${prefix}rule* — Lihat/atur aturan (contoh: \`${prefix}rule standar\`, \`${prefix}rule seru\`, \`${prefix}rule cards 5\`)`,
    `• *${prefix}start* — Mulai permainan`,
    '',
    '🃏 *Cara Bermain*',
    `• Main kartu: *${prefix}1*, *${prefix}2 4* (combo angka sama), *${prefix}kuning 8*, *${prefix}wild biru*`,
    `• *${prefix}draw* (${prefix}d) — Tarik kartu`,
    `• *${prefix}uno!* (${prefix}u) — Teriak UNO saat sisa 1 kartu`,
    `• *${prefix}catch* (${prefix}c) — Tangkap pemain yang lupa teriak UNO!`,
    `• *${prefix}hand* (${prefix}h) — Kirim ulang kartu ke DM`,
    `• *${prefix}hint* (${prefix}saran) — Saran langkah (kirim lewat DM)`,
    `• *${prefix}leave* / *${prefix}stop* — Keluar atau hentikan game`,
  ].join('\n');
}

export function formatHelpMessage(prefix = process.env.BOT_PREFIX || '.'): string {
  return [
    '🎮 *PANDUAN PERINTAH WA GAME BOT*',
    '',
    '🕹️ *Daftar Game (6 Permainan)*',
    `1. *${prefix}uno* — UNO (Grup, 2–10 pemain)`,
    `2. *${prefix}domino* / *${prefix}gaple* — Domino Gaple (Grup, 2–4)`,
    `3. *${prefix}cangkulan* / *${prefix}remi* — Remi Cangkulan (Grup, 2–6)`,
    `4. *${prefix}kuis* [topik] — Kuis Trivia AI (Grup & DM)`,
    `5. *${prefix}tebakkata* / *${prefix}tk* — 20 Pertanyaan AI (Grup & DM)`,
    `6. *${prefix}undercover* / *${prefix}uc* — Undercover / Mr. White (Grup, min 3)`,
    `_Detail tiap game: *${prefix}help <nama_game>* (contoh: *${prefix}help uno*, *${prefix}help domino*)_`,
    '',
    '📌 *Perintah Lobi & Game*',
    `• *${prefix}join* (${prefix}j) — Gabung meja / lobi`,
    `• *${prefix}addbot* [jumlah] / *${prefix}delbot* — Tambah atau hapus Bot AI`,
    `• *${prefix}rule* [game] — Atur aturan permainan`,
    `• *${prefix}start* — Mulai permainan`,
    `• *${prefix}leave* — Keluar lobi / menyerah`,
    `• *${prefix}stop* — Hentikan game (Host / Admin)`,
    '',
    '📊 *Info, Statistik & AI*',
    `• *${prefix}hand* (${prefix}h) — Kirim ulang kartu/batu ke DM`,
    `• *${prefix}hint* (${prefix}saran) — Saran langkah (UNO DM / Tebak Kata)`,
    `• *${prefix}rank* [game] — Peringkat global (default) atau per game`,
    `• *${prefix}leaderboard* (${prefix}lb) [game] — Top 10 global (default) atau per game`,
    `• *${prefix}ai* <tanya> — Tanya AI, atau *reply langsung* chat bot`,
    `  _(ketik ${prefix}ai reset untuk reset memori)_`,
    `• *${prefix}help* [game] / *${prefix}menu* — Panduan utama atau per game`,
  ].join('\n');
}

export function formatDmGreetingMessage(
  senderName: string,
  prefix = process.env.BOT_PREFIX || '.',
): string {
  return [
    `👋 Halo *${senderName}*! Saya *WA Game Bot*.`,
    '',
    'Saya adalah bot multi-game & asisten AI di WhatsApp (UNO, Domino, Remi Cangkulan, Kuis Trivia, Tebak Kata, dan Undercover). Kartu atau peran rahasiamu saat main di grup akan dikirim lewat DM ini.',
    '',
    `• Ketik *${prefix}help* untuk melihat semua permainan & perintah`,
    `• Ketik *${prefix}kuis* atau *${prefix}tebakkata* untuk main solo, atau *reply chat bot* untuk ngobrol dengan AI`,
  ].join('\n');
}

export function formatGroupMentionMessage(
  senderName: string,
  prefix = process.env.BOT_PREFIX || '.',
): string {
  return [
    `🎮 Halo *${senderName}*! *WA Game Bot* siap menemani grup ini.`,
    '',
    `• Mulai main: *${prefix}uno*, *${prefix}domino*, *${prefix}cangkulan*, *${prefix}undercover*, *${prefix}kuis*, atau *${prefix}tebakkata*`,
    `• Ketik *${prefix}help* untuk panduan lengkap, atau *${prefix}ai <tanya>* / *reply chat bot* untuk tanya AI`,
  ].join('\n');
}

export function formatGroupWelcomeMessage(
  prefix = process.env.BOT_PREFIX || '.',
): string {
  return [
    '🎮 *Halo semuanya! WA Game Bot telah bergabung!*',
    '',
    'Siap seru-seruan bareng di grup ini? Tersedia 6 game (*UNO*, *Domino*, *Remi Cangkulan*, *Kuis Trivia*, *Tebak Kata*, *Undercover*) plus asisten AI!',
    '',
    `• Mulai cepat: *${prefix}uno*, *${prefix}domino*, *${prefix}cangkulan*, *${prefix}kuis*, *${prefix}tebakkata*, atau *${prefix}undercover*`,
    `• Ketik *${prefix}help* untuk panduan lengkap semua perintah`,
  ].join('\n');
}
