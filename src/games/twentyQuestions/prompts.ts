import type { SecretTarget, YesNoVerdict } from './types.js';

export const SECRET_PICKER_SYSTEM_INSTRUCTION = [
  'Kamu adalah Game Master untuk permainan "20 Pertanyaan / Tebak Kata" berbahasa Indonesia.',
  'Pilih 1 kata rahasia yang cukup populer dan dikenal orang Indonesia.',
  'Balas HANYA dengan 1 objek JSON valid tanpa teks tambahan atau code fence.',
  'Skema JSON: {"word":"Kata Utama","aliases":["sinonim1","sinonim2"],"category":"Kategori","hints":["petunjuk 1 (umum)","petunjuk 2 (lebih spesifik)","petunjuk 3 (sangat jelas tanpa menyebut kata)"]}.',
  'Pastikan hints TIDAK pernah menyebut kata rahasia atau aliasnya secara langsung.',
].join(' ');

export const YES_NO_JUDGE_SYSTEM_INSTRUCTION = [
  'Kamu adalah Game Master "20 Pertanyaan" yang jujur, akurat, dan tidak pernah membocorkan jawaban.',
  'Jawab pertanyaan pemain tentang kata rahasia HANYA dengan 1 objek JSON valid tanpa teks tambahan atau code fence.',
  'Skema JSON: {"verdict":"YA"|"TIDAK"|"SEBAGIAN"|"TIDAK_RELEVAN","note":"catatan singkat opsional maksimal 8 kata tanpa menyebut kata rahasia"}.',
  'JANGAN PERNAH menyebut kata rahasia atau aliasnya di dalam note.',
].join(' ');

export function buildSecretPickerPrompt(category?: string): string {
  if (category?.trim()) {
    return `Pilih 1 kata rahasia menarik dari kategori "${category.trim()}" untuk permainan 20 Pertanyaan.`;
  }
  return 'Pilih 1 kata rahasia menarik dari kategori bebas (Hewan, Makanan, Benda, Tempat, Tokoh, Anime, atau Game) untuk permainan 20 Pertanyaan.';
}

export function buildYesNoJudgePrompt(
  target: SecretTarget,
  question: string,
): string {
  return [
    `Kata rahasia: "${target.word}" (Kategori: ${target.category})`,
    `Pertanyaan pemain: "${question}"`,
    'Evaluasi apakah pernyataan/pertanyaan tersebut benar untuk kata rahasia di atas.',
  ].join('\n');
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const stripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  try {
    const parsed = JSON.parse(stripped.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function parseSecretTargetJson(raw: string): SecretTarget | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;

  const word = typeof obj.word === 'string' ? obj.word.trim() : '';
  const category =
    typeof obj.category === 'string' && obj.category.trim()
      ? obj.category.trim()
      : 'Umum';
  const aliases = Array.isArray(obj.aliases)
    ? obj.aliases
        .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
        .map((a) => a.trim())
    : [];
  const hints = Array.isArray(obj.hints)
    ? obj.hints
        .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
        .map((h) => h.trim())
    : [];

  if (!word || hints.length < 3) {
    return null;
  }

  return {
    word,
    aliases,
    category,
    hints: [hints[0], hints[1], hints[2]],
  };
}

const VALID_VERDICTS = new Set<YesNoVerdict>([
  'YA',
  'TIDAK',
  'SEBAGIAN',
  'TIDAK_RELEVAN',
]);

export function parseYesNoResponseJson(
  raw: string,
): { verdict: YesNoVerdict; note?: string } | null {
  const obj = extractJsonObject(raw);
  if (!obj || typeof obj.verdict !== 'string') return null;

  const verdict = obj.verdict.trim().toUpperCase() as YesNoVerdict;
  if (!VALID_VERDICTS.has(verdict)) {
    return null;
  }

  const note =
    typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : undefined;
  return { verdict, note };
}
