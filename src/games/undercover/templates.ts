import { formatMention } from '../../core/botIdentity.js';
import {
  getAlivePlayers,
  getEffectiveUndercoverRules,
  UC_MAX_PLAYERS,
  UC_MIN_PLAYERS,
} from './engine.js';
import type {
  UndercoverFaction,
  UndercoverPlayer,
  UndercoverRole,
  UndercoverRules,
  UndercoverSession,
} from './types.js';

const ROLE_LABEL: Record<UndercoverRole, string> = {
  civilian: '👤 Civilian',
  undercover: '🕵️ Undercover',
  mr_white: '👻 Mr. White',
};

const FACTION_LABEL: Record<UndercoverFaction, string> = {
  civilian: '👥 Tim Civilian',
  undercover: '🕵️ Tim Undercover',
  mr_white: '👻 Mr. White',
};

export function formatUndercoverLobby(
  session: UndercoverSession,
  prefix: string,
): string {
  const playerLines = session.players.map(
    (p, idx) =>
      `${idx + 1}. ${p.name}${p.jid === session.hostJid ? ' (Host)' : ''}${p.isBot ? ' 🤖' : ''}`,
  );
  return [
    '🕵️ *LOBI UNDERCOVER / MR. WHITE*',
    session.theme ? `Tema: *${session.theme}*` : 'Tema: *Bebas*',
    `Pemain (${session.players.length}/${UC_MAX_PLAYERS}, min ${UC_MIN_PLAYERS}):`,
    ...playerLines,
    '',
    `• Gabung: \`${prefix}join\` | Keluar: \`${prefix}leave\``,
    `• Tambah Bot AI: \`${prefix}addbot [1-3]\` | Hapus Bot: \`${prefix}delbot\``,
    `• Mulai: \`${prefix}start\` | Batal: \`${prefix}stop\``,
  ].join('\n');
}

export function formatUndercoverSecretDm(
  player: UndercoverPlayer,
  groupLabel: string,
  prefix: string,
): string {
  if (player.role === 'mr_white') {
    return [
      `🕵️ *UNDERCOVER* (${groupLabel})`,
      '',
      'Peranmu: *👻 MR. WHITE*',
      'Kamu *TIDAK* mendapat kata rahasia!',
      'Dengarkan petunjuk pemain lain, berpura-puralah tahu katamu, dan tebak kata Civilian jika kamu tereliminasi.',
      `Cek ulang kapan saja via DM: \`${prefix}kata\``,
    ].join('\n');
  }

  return [
    `🕵️ *UNDERCOVER* (${groupLabel})`,
    '',
    `Kata rahasiamu: *${player.word}*`,
    '⚠️ Jangan sebut kata ini secara langsung di grup! Berikan petunjuk singkat saat giliranmu.',
    `Cek ulang kapan saja via DM: \`${prefix}kata\``,
  ].join('\n');
}

export function formatUndercoverClueTurn(
  session: UndercoverSession,
  currentPlayer: UndercoverPlayer,
  prefix: string,
): string {
  const header =
    session.clues.length === 0
      ? `🎙️ *RONDE ${session.round} — FASE PETUNJUK*`
      : `🎙️ *Giliran Petunjuk (${session.clues.length + 1}/${session.clueOrder.length})*`;
  const timeoutSec = getEffectiveUndercoverRules(session).phaseTimeoutSec;
  return [
    header,
    `Giliran: ${formatMention(currentPlayer.jid, currentPlayer.name, currentPlayer.isBot)}`,
    `Ketik \`${prefix}clue <petunjuk singkat>\` (${timeoutSec} detik, jangan sebut kata rahasiamu!).`,
  ].join('\n');
}

export function formatUndercoverVotingPrompt(
  session: UndercoverSession,
  prefix: string,
): string {
  const alive = getAlivePlayers(session);
  const clueLines = session.clues.map((c) => `• *${c.playerName}:* "${c.clue}"`);
  const voteLines = alive.map((p, idx) => `${idx + 1}. ${p.name}`);
  const timeoutSec = getEffectiveUndercoverRules(session).phaseTimeoutSec;
  return [
    `🗳️ *RONDE ${session.round} — FASE VOTING*`,
    '',
    '*Ringkasan Petunjuk:*',
    ...clueLines,
    '',
    '*Pilih siapa yang paling mencurigakan:*',
    ...voteLines,
    '',
    `Ketik \`${prefix}vote <nomor>\` (contoh: \`${prefix}vote 1\`, waktu ${timeoutSec} detik).`,
  ].join('\n');
}

export function formatUndercoverTie(nextRound: number): string {
  return `⚖️ *Voting seri!* Tidak ada yang tereliminasi. Lanjut ke *Ronde ${nextRound}*!`;
}

export function formatUndercoverEliminated(
  eliminated: UndercoverPlayer,
  nextRound?: number,
): string {
  const lines = [
    `💥 *${eliminated.name}* tereliminasi!`,
    `Peran aslinya: *${eliminated.role ? ROLE_LABEL[eliminated.role] : '-'}*`,
  ];
  if (nextRound) {
    lines.push('', `🔄 Permainan berlanjut ke *Ronde ${nextRound}*!`);
  }
  return lines.join('\n');
}

export function formatMrWhiteLastChance(
  mrWhite: UndercoverPlayer,
  prefix: string,
): string {
  const targetMention = formatMention(mrWhite.jid, mrWhite.name, mrWhite.isBot);
  return [
    `💥 *${mrWhite.name}* tereliminasi — dan ternyata dia adalah *👻 MR. WHITE*!`,
    `⚡ Kesempatan terakhir! ${targetMention}, ketik \`${prefix}tebak <kata civilian>\` dalam 30 detik untuk mencuri kemenangan!`,
  ].join('\n');
}

export function formatUndercoverGameOver(session: UndercoverSession): string {
  const winnerLabel = session.winningFaction
    ? FACTION_LABEL[session.winningFaction]
    : 'Selesai';
  const roleReveal = session.players.map(
    (p) =>
      `• *${p.name}* — ${p.role ? ROLE_LABEL[p.role] : '-'}${p.word ? ` (_${p.word}_)` : ''}`,
  );
  return [
    `🏆 *UNDERCOVER SELESAI — ${winnerLabel} MENANG!*`,
    '',
    `🔑 Kata Civilian: *${session.wordPair?.civilianWord ?? '-'}*`,
    `🕵️ Kata Undercover: *${session.wordPair?.undercoverWord ?? '-'}*`,
    '',
    '*Daftar Peran:*',
    ...roleReveal,
  ].join('\n');
}

export function formatUndercoverHelp(prefix: string): string {
  return [
    '🕵️ *Panduan Undercover / Mr. White*',
    `• \`${prefix}undercover [tema]\` / \`${prefix}uc\` — Buka lobi di grup (min ${UC_MIN_PLAYERS} pemain)`,
    `• \`${prefix}join\` / \`${prefix}leave\` — Gabung atau keluar lobi`,
    `• \`${prefix}addbot [1-3]\` / \`${prefix}delbot\` — Tambah/hapus Bot AI`,
    `• \`${prefix}start\` — Mulai (bot kirim 1 kata rahasia via DM)`,
    `• \`${prefix}clue <teks>\` — Beri petunjuk saat giliranmu`,
    `• \`${prefix}vote <nomor>\` — Voting pemain yang dicurigai`,
    `• \`${prefix}tebak <kata>\` — Tebakan terakhir khusus Mr. White`,
    `• \`${prefix}kata\` (via DM) — Cek ulang kata rahasiamu`,
    `• \`${prefix}rule\` — Atur aturan Undercover (\`${prefix}rule undercover\` saat di luar lobi)`,
    `• \`${prefix}stop\` — Hentikan permainan`,
  ].join('\n');
}

export function formatUndercoverRulesMessage(
  rules: UndercoverRules,
  prefix = '.',
): string {
  const mrWhiteLabel =
    rules.mrWhiteMode === 'auto'
      ? 'Otomatis (aktif jika ≥ 5 pemain)'
      : rules.mrWhiteMode === 'on'
        ? 'Aktif (mulai 4 pemain)'
        : 'Nonaktif (tanpa Mr. White)';
  const ucLabel =
    rules.undercoverCount === 'auto'
      ? 'Otomatis (1 untuk <8, 2 untuk ≥8)'
      : `${rules.undercoverCount} orang`;
  const firstWhiteLabel = rules.allowMrWhiteFirst ? 'Boleh (ON)' : 'Tidak (OFF)';

  return [
    '⚙️ *ATURAN MEJA UNDERCOVER SAAT INI*',
    `• Peran Mr. White (\`${prefix}rule mrwhite auto|on|off\`): *${mrWhiteLabel}*`,
    `• Jumlah Undercover (\`${prefix}rule undercover auto|1|2\`): *${ucLabel}*`,
    `• Mr. White Bicara Pertama (\`${prefix}rule firstwhite on|off\`): *${firstWhiteLabel}*`,
    `• Waktu Clue & Voting (\`${prefix}rule timer 30-120\`): *${rules.phaseTimeoutSec} detik*`,
    '',
    `💡 Ketik \`${prefix}rule reset\` untuk kembali ke default, atau \`${prefix}rule undercover <opsi> <nilai>\` dari luar lobi.`,
  ].join('\n');
}
