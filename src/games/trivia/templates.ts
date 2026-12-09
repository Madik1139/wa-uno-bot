import { getTriviaStandings, TRIVIA_CORRECT_POINTS } from './engine.js';
import type { TriviaQuestion, TriviaRules, TriviaSession } from './types.js';

const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;

export function formatTriviaQuestionMessage(
  session: TriviaSession,
  question: TriviaQuestion,
  prefix: string,
  timeoutSeconds: number,
): string {
  const num = session.currentIndex + 1;
  const total = session.questions.length;
  const sourceBadge = session.source === 'ai' ? '✨ AI' : '📚 Lokal';
  const lines = [
    `🧠 *KUIS TRIVIA (${num}/${total})* — _${session.topic}_ [${sourceBadge}]`,
    '',
    `*${question.question}*`,
    '',
    `A. ${question.options[0]}`,
    `B. ${question.options[1]}`,
    `C. ${question.options[2]}`,
    `D. ${question.options[3]}`,
    '',
    `⏱️ Waktu: ${timeoutSeconds} detik | Jawab: \`${prefix}a\` / \`${prefix}b\` / \`${prefix}c\` / \`${prefix}d\` (1 kesempatan/soal)`,
  ];
  return lines.join('\n');
}

export function formatTriviaCorrectMessage(
  winnerName: string,
  question: TriviaQuestion,
  pointsAwarded: number,
  hasNext: boolean,
): string {
  const letter = OPTION_LETTERS[question.correctIndex];
  const answerText = question.options[question.correctIndex];
  const lines = [
    `✅ *BENAR!* Selamat *${winnerName}* (+${pointsAwarded} poin)!`,
    `Jawaban: *${letter}. ${answerText}*`,
    `💡 ${question.explanation}`,
  ];
  if (hasNext) {
    lines.push('', '⏳ Lanjut ke soal berikutnya...');
  }
  return lines.join('\n');
}

export function formatTriviaTimeoutMessage(
  question: TriviaQuestion,
  reason: 'timeout' | 'skip',
  hasNext: boolean,
  correctNames: readonly string[] = [],
): string {
  const letter = OPTION_LETTERS[question.correctIndex];
  const answerText = question.options[question.correctIndex];
  const header =
    reason === 'skip'
      ? '⏭️ *Soal dilewati!*'
      : correctNames.length > 0
        ? `⌛ *Waktu habis!* Penjawab benar: *${correctNames.join(', ')}* (+${TRIVIA_CORRECT_POINTS} poin)`
        : '⌛ *Waktu habis!* Belum ada yang menjawab benar.';
  const lines = [
    header,
    `Jawaban benar: *${letter}. ${answerText}*`,
    `💡 ${question.explanation}`,
  ];
  if (hasNext) {
    lines.push('', '⏳ Lanjut ke soal berikutnya...');
  }
  return lines.join('\n');
}

export function formatTriviaSummaryMessage(
  session: TriviaSession,
  stoppedEarly = false,
): string {
  const standings = getTriviaStandings(session);
  const title = stoppedEarly
    ? `🛑 *Kuis Trivia Dihentikan* — _${session.topic}_`
    : `🏆 *Kuis Trivia Selesai!* — _${session.topic}_`;

  if (standings.length === 0) {
    return `${title}\n\nBelum ada peserta yang menjawab soal pada sesi ini.`;
  }

  const medals = ['🥇', '🥈', '🥉'];
  const rows = standings.map((entry, idx) => {
    const badge = medals[idx] ?? `${idx + 1}.`;
    return `${badge} *${entry.name}* — ${entry.points} poin (${entry.correctCount} benar)`;
  });

  return [title, '', ...rows].join('\n');
}

export function formatTriviaHelp(prefix: string): string {
  return [
    '🧠 *Panduan Kuis Trivia (AI Host)*',
    `• \`${prefix}kuis [topik] [jumlah]\` — Mulai kuis (contoh: \`${prefix}kuis anime 5\`, bisa di Grup & DM)`,
    `• \`${prefix}a\` / \`${prefix}b\` / \`${prefix}c\` / \`${prefix}d\` — Jawab soal (atau \`${prefix}jawab a\`)`,
    `• \`${prefix}skip\` — Lewati soal saat ini (Host/Admin)`,
    `• \`${prefix}rule kuis\` — Lihat/atur aturan Kuis Trivia`,
    `• \`${prefix}stop\` — Hentikan sesi kuis`,
  ].join('\n');
}

export function formatTriviaRulesMessage(
  rules: TriviaRules,
  prefix = '.',
): string {
  const modeLabel =
    rules.answerMode === 'first'
      ? 'Rebutan (siapa cepat benar langsung lanjut)'
      : 'Semua menjawab (tunggu waktu habis)';
  const penaltyLabel = rules.wrongPenalty
    ? 'Aktif (-25 poin jika salah)'
    : 'Nonaktif (OFF)';

  return [
    '⚙️ *ATURAN KUIS TRIVIA SAAT INI*',
    `• Jumlah Soal Default (\`${prefix}rule kuis count 3-10\`): *${rules.defaultCount} soal*`,
    `• Waktu per Soal (\`${prefix}rule kuis timer 15-60\`): *${rules.questionTimeoutSec} detik*`,
    `• Mode Jawab (\`${prefix}rule kuis mode first|all\`): *${modeLabel}*`,
    `• Penalti Salah (\`${prefix}rule kuis penalty on|off\`): *${penaltyLabel}*`,
    '',
    `💡 Ketik \`${prefix}rule kuis reset\` untuk kembali ke default.`,
  ].join('\n');
}
