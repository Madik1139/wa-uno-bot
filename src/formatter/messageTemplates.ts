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

export function formatLobbyMessage(room: GameRoom): string {
  const host = room.players.find((p) => p.jid === room.hostJid) ?? room.players[0];
  const playerLines = room.players.map((p, idx) => `${idx + 1}. ${p.name}`).join('\n');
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
    `Host: @${host.name}`,
    `Pemain (${room.players.length}/10):`,
    playerLines,
    '',
    `⚙️ *Aturan (${rules.initialHandSize} kartu, AFK ${rules.afkMode === 'auto_play' ? 'Auto-Play' : 'Auto-Draw'}):* ${activeTags.join(', ') || 'Standar'}`,
    'Ketik *.join* untuk ikut bermain (Min. 2 pemain).',
    'Ketik *.rule* untuk atur mode permainan, atau *.start* untuk mulai!',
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

export function formatTurnMessage(room: GameRoom, topCard: Card): string {
  const activeColor = getActiveColor(topCard);
  const colorEmoji = COLOR_EMOJI[activeColor];
  const cardLabel = formatCardLabel(topCard);
  const directionText = room.direction === 1 ? 'Searah Jarum Jam ↻' : 'Berlawanan Arah ↺';
  const nextPlayer = room.players[room.turnIndex];

  const lines = [
    `🎯 *Kartu Aktif:* ${colorEmoji} *${cardLabel}*`,
    `🔄 *Arah:* ${directionText}`,
    `👉 *Giliran:* @${nextPlayer.name} (${nextPlayer.hand.length} kartu)`,
  ];

  if (room.pendingDrawStack > 0) {
    const stackOptions = topCard.value === 'wild_draw4' ? '+4' : '+2 / +4';
    lines.push(
      '',
      `⚡ *TUMPUKAN HUKUMAN: +${room.pendingDrawStack} KARTU!*`,
      `_Balas dengan kartu ${stackOptions} untuk menumpuk, atau ketik \`.d\` untuk menarik ${room.pendingDrawStack} kartu!_`,
    );
  } else {
    lines.push(
      '',
      '_Ketik `.1`, `.kuning 8`, `.8 kuning`, `.wild biru`, atau `.d` (.draw) — 45 detik_',
    );
  }

  return lines.join('\n');
}

export function formatOneCardWarning(player: Player): string {
  return `⚠️ @${player.name} tinggal memiliki *1 KARTU*!`;
}

export function formatWinnerMessage(room: GameRoom, winner: Player): string {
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

  return [
    '🏆 *PERMAINAN SELESAI!*',
    `Selamat kepada *@${winner.name}* sebagai juara #1!`,
    '',
    ...podiumLines,
    '📊 *Sisa Kartu Pemain Lain:*',
    remainingHandsList || '- Tidak ada',
    '',
    'Ketik *.uno* untuk membuka ronde baru.',
  ].join('\n');
}

export function formatHandDmMessage(groupName: string, hand: Card[]): string {
  const formattedCardList = hand
    .map((card, idx) => `[.${idx + 1}] ${COLOR_EMOJI[card.color]} ${formatCardLabel(card)}`)
    .join('\n');

  return [
    `🃏 *KARTU DI TANGANMU (Grup: ${groupName})*`,
    `Total: *${hand.length} kartu*`,
    '',
    formattedCardList || '_(Kosong)_',
    '',
    '💡 *Cara main cepat di grup:* ketik kode di depan kartu (`.1`) atau langsung warna & nilainya (`.kuning 8`, `.8 kuning`, `.wild biru`).',
  ].join('\n');
}

export function formatErrorMessage(code: string): string {
  switch (code) {
    case 'INVALID_CARD_MATCH':
      return '❌ Kartu tidak cocok dengan warna atau nilai kartu aktif!';
    case 'INVALID_COMBO_VALUES':
      return '❌ Combo ditolak! Semua kartu yang dibuang bersamaan harus memiliki *angka/simbol yang sama*.';
    case 'COMBO_DISABLED':
      return '🚫 Aturan *Combo* sedang dimatikan di meja ini.';
    case 'INVALID_RULE_VALUE':
      return '❓ Nilai aturan tidak valid. Jumlah kartu awal harus antara *3* sampai *12*.';
    case 'MUST_STACK_OR_DRAW':
      return '⚡ Ada tumpukan hukuman aktif! Balas dengan kartu `+2` / `+4` yang sah atau ketik `.draw` untuk mengambil kartu.';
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
      return 'ℹ️ Kamu hanya bisa berteriak *.uno!* saat kartu tersisa tepat 1.';
    case 'NO_CATCHABLE_PLAYER':
      return 'ℹ️ Tidak ada pemain yang lupa teriak *.uno!* saat ini.';
    case 'ROOM_BUSY':
      return '⏳ Tunggu sebentar, giliran sebelumnya sedang diproses.';
    case 'ROOM_NOT_FOUND':
      return 'ℹ️ Belum ada meja UNO aktif. Ketik *.uno* untuk membuka meja.';
    default:
      return `❌ Terjadi kesalahan: ${code}`;
  }
}

export function formatPlayerRankMessage(rank: PlayerRankInfo | null, fallbackName: string): string {
  if (!rank) {
    return `📊 *${fallbackName}* belum pernah menyelesaikan pertandingan UNO.`;
  }
  const winRate =
    rank.totalMatches > 0
      ? Math.round((rank.totalWins / rank.totalMatches) * 100)
      : 0;
  return [
    `🏅 *STATISTIK UNO — ${rank.pushName}*`,
    `• Peringkat Global: *#${rank.rank}*`,
    `• Kemenangan: *${rank.totalWins}/${rank.totalMatches}* (${winRate}%)`,
    `• Total Poin: *${rank.totalPoints}*`,
  ].join('\n');
}

export function formatLeaderboardMessage(entries: PlayerRankInfo[]): string {
  if (entries.length === 0) {
    return '🏆 *LEADERBOARD UNO*\nBelum ada data pertandingan yang tercatat.';
  }
  const lines = entries.map((entry) => {
    const medal =
      entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : `${entry.rank}.`;
    return `${medal} *${entry.pushName}* — ${entry.totalWins} menang (${entry.totalPoints} poin)`;
  });
  return ['🏆 *LEADERBOARD UNO (TOP 10)*', '', ...lines].join('\n');
}

export function formatHelpMessage(prefix = process.env.BOT_PREFIX || '.'): string {
  return [
    '🎴 *PANDUAN PERINTAH WA-UNO BOT*',
    '',
    '📌 *Lobi & Meja (Di Grup):*',
    `• \`${prefix}uno\` — Buka meja permainan baru`,
    `• \`${prefix}join\` (\`${prefix}j\`) — Gabung ke meja (2–10 pemain)`,
    `• \`${prefix}leave\` — Keluar lobi / menyerah saat main`,
    `• \`${prefix}start\` — Mulai permainan & bagi kartu ke DM`,
    `• \`${prefix}rule\` — Lihat / ubah aturan meja di lobi`,
    `• \`${prefix}stop\` — Hentikan game (Host / Admin Grup)`,
    '',
    '🃏 *Bermain Cepat Saat Giliran (Di Grup):*',
    `• \`${prefix}1\`, \`${prefix}2\`, dst. — Mainkan kartu sesuai nomor urut di DM`,
    `• \`${prefix}2 4\` — Combo! Buang 2+ kartu bernilai sama sekaligus`,
    `• \`${prefix}kuning 8\` / \`${prefix}8 kuning\` — Mainkan langsung berdasarkan warna & nilai`,
    `• \`${prefix}wild biru\` / \`${prefix}+4 merah\` — Mainkan Wild / Wild +4 & pilih warna`,
    `• _Aturan Kartu 0:_ Semua pemain bertukar kartu sesuai arah permainan`,
    `• \`${prefix}draw\` (\`${prefix}d\`) — Tarik kartu dari dek`,
    `• \`${prefix}uno!\` (\`${prefix}u\`) — Teriak UNO saat kartu tersisa 1`,
    `• \`${prefix}catch\` (\`${prefix}c\`) — Tangkap lawan yang lupa teriak UNO (+2 kartu)`,
    '',
    '📊 *Info & Statistik (Grup / DM):*',
    `• \`${prefix}hand\` (\`${prefix}h\`) — Kirim ulang daftar kartumu ke DM`,
    `• \`${prefix}rank\` — Cek peringkat & poin pribadimu`,
    `• \`${prefix}leaderboard\` — Lihat Top 10 pemain`,
    `• \`${prefix}ai <pertanyaan>\` (\`${prefix}tanya\`) — Tanya asisten AI`,
    `• \`${prefix}help\` / \`${prefix}menu\` — Tampilkan daftar perintah ini`,
  ].join('\n');
}

export function formatDmGreetingMessage(
  senderName: string,
  prefix = process.env.BOT_PREFIX || '.',
): string {
  return [
    `👋 Halo *${senderName}*! Saya *WA-UNO Bot*.`,
    '',
    'Saya bertugas sebagai wasit game kartu UNO di grup WhatsApp dan mengirimkan kartu rahasiamu lewat DM ini.',
    '',
    `• Ketik \`${prefix}help\` untuk melihat semua perintah`,
    `• Ketik \`${prefix}uno\` di grup untuk membuka meja permainan`,
  ].join('\n');
}

export function formatGroupMentionMessage(
  senderName: string,
  prefix = process.env.BOT_PREFIX || '.',
): string {
  return [
    `🎴 Halo *${senderName}*! *WA-UNO Bot* siap membantu.`,
    '',
    `• Ketik \`${prefix}uno\` untuk membuka meja permainan`,
    `• Ketik \`${prefix}help\` untuk melihat semua perintah`,
  ].join('\n');
}

export function formatGroupWelcomeMessage(
  prefix = process.env.BOT_PREFIX || '.',
): string {
  return [
    '🎴 *Halo semuanya! WA-UNO Bot telah bergabung!*',
    '',
    'Siap main kartu UNO bareng di grup ini? Kartu rahasia akan dikirim lewat DM masing-masing.',
    '',
    `• Ketik \`${prefix}uno\` untuk membuka meja permainan (2–10 pemain)`,
    `• Ketik \`${prefix}help\` untuk panduan lengkap perintah`,
  ].join('\n');
}
