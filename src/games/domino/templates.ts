import { formatMention } from '../../core/botIdentity.js';
import {
  getEffectiveDominoRules,
  getMatchingSides,
  handPipSum,
} from './engine.js';
import type {
  DominoPlayer,
  DominoRules,
  DominoSession,
  DominoSide,
  DominoTile,
} from './types.js';

export function formatTile(tile: Pick<DominoTile, 'left' | 'right'>): string {
  return `[${tile.left}|${tile.right}]`;
}

export function formatDominoBoardChain(board: readonly DominoTile[]): string {
  if (board.length === 0) return '_(Meja masih kosong)_';
  if (board.length <= 8) {
    return board.map(formatTile).join('─');
  }
  const head = board.slice(0, 3).map(formatTile).join('─');
  const tail = board.slice(-3).map(formatTile).join('─');
  return `${head}─...(${board.length - 6} batu)...─${tail}`;
}

export function formatDominoLobby(
  session: DominoSession,
  prefix = '.',
): string {
  const host = session.players.find((p) => p.jid === session.hostJid) ?? session.players[0];
  const rules = getEffectiveDominoRules(session);
  const playerLines = session.players
    .map((p, idx) => `${idx + 1}. ${p.isBot ? `🤖 ${p.name}` : p.name}`)
    .join('\n');

  return [
    '🁣 *MEJA DOMINO (GAPLE) DIBUKA!*',
    `Host: ${formatMention(host.jid, host.name, host.isBot)}`,
    `Aturan: *${rules.initialHandSize} batu*, *${rules.turnTimeoutSec} detik/giliran*`,
    `Pemain (${session.players.length}/4):`,
    playerLines,
    '',
    `• Ketik \`${prefix}join\` untuk ikut (2–4 pemain)`,
    `• Ketik \`${prefix}addbot [1-3]\` untuk tambah Bot AI | \`${prefix}rule\` untuk atur aturan`,
    `• Ketik \`${prefix}start\` untuk mulai, atau \`${prefix}stop\` untuk batal`,
  ].join('\n');
}

export function formatDominoHandDm(
  groupLabel: string,
  session: DominoSession,
  player: DominoPlayer,
  prefix = '.',
): string {
  const lines = player.hand.map((tile, idx) => {
    const sides = getMatchingSides(session, tile);
    const mark = sides.length > 0 ? ' ✅' : '';
    return `[${prefix}${idx + 1}] ${formatTile(tile)}${mark}`;
  });

  const boardHint =
    session.board.length === 0
      ? 'Meja kosong (bebas buang batu mana saja)'
      : `Ujung Kiri: *${session.leftEnd}* | Ujung Kanan: *${session.rightEnd}*`;

  return [
    `🁣 *BATU DOMINO DI TANGANMU*`,
    `Grup: *${groupLabel}*`,
    `Meja: ${boardHint}`,
    `Total: *${player.hand.length} batu* (${handPipSum(player.hand)} titik)`,
    '',
    lines.join('\n') || '_(Kosong)_',
    '',
    `💡 Main di grup: \`${prefix}1\`, \`${prefix}1 kiri\`, \`${prefix}1 kanan\`, atau \`${prefix}pass\` jika tidak ada yang cocok.`,
  ].join('\n');
}

export function formatDominoTurn(
  session: DominoSession,
  prefix = '.',
  headerNote?: string,
): string {
  const current = session.players[session.turnIndex];
  const playerCounts = session.players
    .map((p, idx) => {
      const marker = idx === session.turnIndex ? '👉' : '•';
      return `${marker} ${p.isBot ? `🤖 ${p.name}` : p.name}: ${p.hand.length} batu`;
    })
    .join('\n');

  const lines: string[] = [];
  if (headerNote) {
    lines.push(headerNote, '');
  }

  lines.push(
    '🁣 *MEJA DOMINO*',
    formatDominoBoardChain(session.board),
  );

  if (session.board.length > 0) {
    lines.push(
      `🎯 *Ujung Aktif:* Kiri *${session.leftEnd}*  |  Kanan *${session.rightEnd}*`,
    );
  } else {
    lines.push('🎯 *Ujung Aktif:* Meja kosong (bebas buang batu pertama!)');
  }

  if (session.boneyard.length > 0) {
    lines.push(`📦 *Sisa Tumpukan:* ${session.boneyard.length} batu`);
  }

  const turnSec = getEffectiveDominoRules(session).turnTimeoutSec;
  lines.push(
    '',
    '👥 *Sisa Batu:*',
    playerCounts,
    '',
    `👉 *Giliran:* ${formatMention(current.jid, current.name, current.isBot)}`,
    `_Ketik \`${prefix}1\` / \`${prefix}1 kiri\` / \`${prefix}1 kanan\` / \`${prefix}3-5\`, atau \`${prefix}pass\` — ${turnSec} detik_`,
  );

  return lines.join('\n');
}

export function formatDominoPlayedAction(
  playerName: string,
  tile: DominoTile,
  side: DominoSide,
  isFirstTile: boolean,
): string {
  if (isFirstTile) {
    return `🁣 *${playerName}* membuka meja dengan ${formatTile(tile)}!`;
  }
  const sideLabel = side === 'left' ? 'ujung kiri' : 'ujung kanan';
  return `🁣 *${playerName}* meletakkan ${formatTile(tile)} di *${sideLabel}*.`;
}

export function formatDominoWinner(
  session: DominoSession,
  prefix = '.',
): string {
  const res = session.winResult;
  if (!res) return '🏆 Permainan Domino selesai!';

  const title =
    res.reason === 'domino'
      ? '🏆 *DOMINO! BATU HABIS!*'
      : res.reason === 'deadlock'
        ? '🔒 *MEJA BUNTU (GAPLE)!*'
        : '🏆 *PERMAINAN DOMINO SELESAI!*';

  const winnerTag = `*${res.winnerName}* (${formatMention(res.winnerJid, res.winnerName)})`;
  const subtitle =
    res.reason === 'domino'
      ? `Selamat kepada ${winnerTag} berhasil menghabiskan semua batunya!`
      : res.reason === 'deadlock'
        ? `Tidak ada lagi batu yang bisa jalan. ${winnerTag} menang dengan jumlah titik terkecil!`
        : `${winnerTag} menang karena lawan mengundurkan diri!`;

  const standingsText = res.standings
    .map((s, idx) => {
      const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
      return `${medal} *${s.name}* — ${s.tilesLeft} batu (${s.pipsLeft} titik)`;
    })
    .join('\n');

  return [
    title,
    subtitle,
    `⭐ Poin pemenang: *+${res.pointsAwarded} poin*`,
    '',
    '🁣 *Papan Akhir:*',
    formatDominoBoardChain(session.board),
    '',
    '📊 *Klasemen Akhir:*',
    standingsText,
    '',
    `Ketik \`${prefix}domino\` untuk membuka ronde baru!`,
  ].join('\n');
}

export function formatDominoHelp(prefix = '.'): string {
  return [
    '🁣 *Panduan Domino (Gaple)*',
    '',
    '📌 *Lobi (Di Grup, 2–4 pemain):*',
    `• \`${prefix}domino\` (\`${prefix}gaple\`) — Buka meja Domino baru`,
    `• \`${prefix}join\` — Gabung ke meja`,
    `• \`${prefix}addbot [1-3]\` / \`${prefix}delbot\` — Tambah / hapus Bot AI`,
    `• \`${prefix}start\` — Bagi 7 batu ke DM & mulai`,
    `• \`${prefix}stop\` — Hentikan game (Host / Admin)`,
    `• \`${prefix}rule\` — Atur aturan meja Domino (\`${prefix}rule domino\` saat di luar lobi)`,
    '',
    '🎯 *Saat Bermain:*',
    `• \`${prefix}1\`, \`${prefix}2\`, dst. — Mainkan batu sesuai nomor di DM`,
    `• \`${prefix}1 kiri\` / \`${prefix}1 kanan\` — Pilih ujung saat batu cocok di kedua sisi`,
    `• \`${prefix}3-5\` / \`${prefix}play 3-5 kanan\` — Mainkan langsung berdasarkan angkanya`,
    `• \`${prefix}pass\` (\`${prefix}draw\` / \`${prefix}lewat\`) — Ambil dari tumpukan (2–3 pemain) atau lewat jika kosong`,
    `• \`${prefix}hand\` (\`${prefix}h\`) — Cek ulang daftar batumu di DM`,
    `• \`${prefix}meja\` — Lihat papan domino saat ini`,
    '',
    '🏆 *Cara Menang:* Habiskan semua batu duluan, atau miliki total titik (*pips*) terkecil saat meja buntu!',
  ].join('\n');
}

export function formatDominoRulesMessage(
  rules: DominoRules,
  prefix = '.',
): string {
  const drawLabel =
    rules.drawMode === 'until_match'
      ? 'Tarik sampai cocok'
      : rules.drawMode === 'one'
        ? 'Tarik maks 1 batu'
        : 'Pass langsung (Gaple blok)';
  const firstLabel =
    rules.firstTurn === 'double' ? 'Balak tertinggi' : 'Acak';

  return [
    '⚙️ *ATURAN MEJA DOMINO SAAT INI*',
    `• Mode Buntu (\`${prefix}rule draw until_match|one|pass\`): *${drawLabel}*`,
    `• Batu Awal (\`${prefix}rule cards 5-7\`): *${rules.initialHandSize} batu*`,
    `• Jalan Pertama (\`${prefix}rule first double|random\`): *${firstLabel}*`,
    `• Waktu Giliran (\`${prefix}rule timer 30-120\`): *${rules.turnTimeoutSec} detik*`,
    '',
    `💡 Ketik \`${prefix}rule reset\` untuk kembali ke default, atau \`${prefix}rule domino <opsi> <nilai>\` dari luar lobi.`,
  ].join('\n');
}
