import { MAX_HINTS } from './engine.js';
import type {
  TwentyQuestionsRules,
  TwentyQuestionsSession,
  YesNoVerdict,
} from './types.js';

const VERDICT_DISPLAY: Record<YesNoVerdict, string> = {
  YA: '✅ *YA!*',
  TIDAK: '❌ *TIDAK.*',
  SEBAGIAN: '🟡 *SEBAGIAN / TERGANTUNG.*',
  TIDAK_RELEVAN: '❓ *TIDAK RELEVAN.*',
};

export function formatTwentyQuestionsStart(
  session: TwentyQuestionsSession,
  prefix: string,
): string {
  const sourceBadge = session.source === 'ai' ? '✨ AI Game Master' : '📚 Mode Lokal';
  const maxHints = session.maxHints ?? MAX_HINTS;
  const hintLine =
    maxHints > 0
      ? `• Minta petunjuk: \`${prefix}hint\` (maks ${maxHints}x)`
      : `• Petunjuk: _(nonaktif pada sesi ini)_`;
  return [
    `🔮 *TEBAK KATA (20 PERTANYAAN)* [${sourceBadge}]`,
    `Kategori: *${session.target.category}*`,
    `Aku sudah memikirkan 1 kata rahasia! Kalian punya *${session.maxQuestions} pertanyaan* untuk menebaknya.`,
    '',
    `• Tanya Ya/Tidak: \`${prefix}tanya apakah ini hewan?\` (atau \`${prefix}q ...\`)`,
    `• Tebak langsung: \`${prefix}tebak kucing\` (atau \`${prefix}g ...\`)`,
    hintLine,
    `• Menyerah: \`${prefix}nyerah\` / \`${prefix}stop\``,
  ].join('\n');
}

export function formatYesNoAnswer(
  verdict: YesNoVerdict,
  note: string | undefined,
  usedCount: number,
  maxCount: number,
): string {
  const remaining = Math.max(0, maxCount - usedCount);
  const lines = [
    `${VERDICT_DISPLAY[verdict]}${note ? ` ${note}` : ''}`,
    `📊 Pertanyaan ke-*${usedCount}/${maxCount}* (sisa ${remaining})`,
  ];
  return lines.join('\n');
}

export function formatTwentyQuestionsWin(
  winnerName: string,
  word: string,
  points: number,
  questionsUsed: number,
): string {
  return [
    `🎉 *TEBAKAN TEPAT!*`,
    `Selamat *${winnerName}* berhasil menebak kata rahasianya: *${word}*!`,
    `🏆 Skor: *+${points} poin* (${questionsUsed} pertanyaan digunakan)`,
  ].join('\n');
}

export function formatTwentyQuestionsWrongGuess(
  guesserName: string,
  guess: string,
): string {
  return `❌ Tebakan *${guesserName}* ("${guess}") belum tepat. Coba lagi!`;
}

export function formatTwentyQuestionsReveal(
  word: string,
  reason: 'exhausted' | 'give_up' | 'timeout',
  maxQuestions = 20,
): string {
  const header =
    reason === 'exhausted'
      ? `⌛ *Kuota ${maxQuestions} pertanyaan habis!*`
      : reason === 'timeout'
        ? '⌛ *Sesi Tebak Kata ditutup karena tidak ada aktivitas.*'
        : '🏳️ *Permainan Tebak Kata diakhiri!*';
  return `${header}\nKata rahasianya adalah: *${word}*`;
}

export function formatTwentyQuestionsHelp(prefix: string): string {
  return [
    '🔮 *Panduan Tebak Kata / 20 Pertanyaan (AI Game Master)*',
    `• \`${prefix}tebakkata [kategori]\` / \`${prefix}tk\` — Mulai ronde baru (bisa di Grup & DM)`,
    `• \`${prefix}tanya <pertanyaan>\` / \`${prefix}q\` — Ajukan pertanyaan Ya/Tidak`,
    `• \`${prefix}tebak <kata>\` / \`${prefix}g\` — Tebak kata rahasia`,
    `• \`${prefix}hint\` — Buka petunjuk tambahan (maks ${MAX_HINTS}x)`,
    `• \`${prefix}rule tebakkata\` — Lihat/atur aturan Tebak Kata`,
    `• \`${prefix}nyerah\` / \`${prefix}stop\` — Buka jawaban & akhiri ronde`,
  ].join('\n');
}

export function formatTwentyQuestionsRulesMessage(
  rules: TwentyQuestionsRules,
  prefix = '.',
): string {
  return [
    '⚙️ *ATURAN TEBAK KATA (20Q) SAAT INI*',
    `• Batas Pertanyaan (\`${prefix}rule tebakkata questions 10-30\`): *${rules.maxQuestions} pertanyaan*`,
    `• Batas Petunjuk/Hint (\`${prefix}rule tebakkata hints 0-3\`): *${rules.maxHints}x*`,
    `• Waktu Idle (\`${prefix}rule tebakkata timeout 2-10\`): *${rules.idleTimeoutMin} menit*`,
    '',
    `💡 Ketik \`${prefix}rule tebakkata reset\` untuk kembali ke default.`,
  ].join('\n');
}
