import type { TriviaQuestion } from './types.js';

export const TRIVIA_SYSTEM_INSTRUCTION = [
  'Kamu adalah pembuat soal kuis trivia berbahasa Indonesia yang akurat, seru, dan jelas.',
  'Balas HANYA dengan 1 array JSON valid tanpa teks tambahan atau code fence.',
  'Setiap elemen array wajib memiliki struktur: {"question":"...","options":["opsi A","opsi B","opsi C","opsi D"],"correctIndex":0|1|2|3,"explanation":"penjelasan singkat maksimal 1 kalimat"}.',
  'Pastikan hanya ada 1 jawaban yang paling benar, opsi ringkas, dan tidak ambigu.',
].join(' ');

export function buildTriviaGenerationPrompt(topic: string, count: number): string {
  return `Buatkan tepat ${count} soal kuis pilihan ganda dalam Bahasa Indonesia tentang topik: "${topic}". Tingkat kesulitan bervariasi dari mudah hingga menengah.`;
}

/**
 * Parses and strictly validates a JSON array of trivia questions returned by AI.
 */
export function parseTriviaQuestionsJson(raw: string): TriviaQuestion[] | null {
  const stripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = stripped.indexOf('[');
  const end = stripped.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped.slice(start, end + 1));
  } catch {
    return null;
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    return null;
  }

  const valid: TriviaQuestion[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const question = typeof obj.question === 'string' ? obj.question.trim() : '';
    const explanation =
      typeof obj.explanation === 'string' && obj.explanation.trim()
        ? obj.explanation.trim()
        : 'Jawaban tepat!';
    const correctIndex = obj.correctIndex;
    const options = obj.options;

    if (
      !question ||
      !Array.isArray(options) ||
      options.length !== 4 ||
      !options.every((o) => typeof o === 'string' && o.trim().length > 0) ||
      typeof correctIndex !== 'number' ||
      !Number.isInteger(correctIndex) ||
      correctIndex < 0 ||
      correctIndex > 3
    ) {
      continue;
    }

    valid.push({
      question,
      options: [
        options[0].trim(),
        options[1].trim(),
        options[2].trim(),
        options[3].trim(),
      ],
      correctIndex: correctIndex as 0 | 1 | 2 | 3,
      explanation,
    });
  }

  return valid.length > 0 ? valid : null;
}
