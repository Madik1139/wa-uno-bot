import type { UndercoverPlayer, UndercoverSession, UndercoverWordPair } from './types.js';

export const UNDERCOVER_PAIR_SYSTEM_INSTRUCTION = [
  'Kamu adalah pembuat pasangan kata untuk game social deduction "Undercover / Mr. White" dalam Bahasa Indonesia.',
  'Buat 1 pasangan kata yang MIRIP tetapi berbeda (contoh: Kopi & Teh, Gitar & Ukulele, Pantai & Kolam Renang).',
  'Balas HANYA dengan 1 objek JSON valid tanpa teks tambahan atau code fence.',
  'Skema JSON: {"category":"Kategori","civilianWord":"Kata 1","undercoverWord":"Kata 2"}.',
  'Pastikan kedua kata singkat (1-2 kata), populer di Indonesia, dan tidak sama persis.',
].join(' ');

export const UNDERCOVER_CLUE_SYSTEM_INSTRUCTION = [
  'Kamu adalah pemain game Undercover / Mr. White di grup WhatsApp.',
  'Berikan 1 kalimat petunjuk (maksimal 8 kata) dalam Bahasa Indonesia santai tentang katamu.',
  'JANGAN PERNAH menyebut katamu secara langsung atau terlalu eksplisit agar tidak mudah ditebak Mr. White.',
  'Balas HANYA dengan teks petunjuknya saja tanpa tanda kutip.',
].join(' ');

export function buildWordPairPrompt(theme?: string): string {
  if (theme?.trim()) {
    return `Buat 1 pasangan kata Undercover bertema "${theme.trim()}" dalam Bahasa Indonesia.`;
  }
  return 'Buat 1 pasangan kata Undercover yang seru dan kreatif dalam Bahasa Indonesia (tema bebas: makanan, minuman, hewan, benda, tempat, atau teknologi).';
}

export function buildBotCluePrompt(
  player: UndercoverPlayer,
  session: UndercoverSession,
): string {
  const previousClues = session.clues
    .map((c) => `- ${c.playerName}: ${c.clue}`)
    .join('\n');
  if (player.role === 'mr_white') {
    return [
      'Kamu adalah Mr. White (tidak tahu kata rahasia).',
      previousClues
        ? `Petunjuk pemain sebelumnya:\n${previousClues}`
        : 'Belum ada petunjuk sebelumnya.',
      'Buat 1 petunjuk umum yang terdengar meyakinkan agar tidak dicurigai.',
    ].join('\n');
  }
  return [
    `Katamu adalah: "${player.word}" (Kategori: ${session.wordPair?.category ?? 'Umum'}).`,
    previousClues
      ? `Petunjuk pemain sebelumnya:\n${previousClues}`
      : 'Kamu adalah pembicara pertama.',
    'Buat 1 petunjuk singkat tanpa menyebut katamu.',
  ].join('\n');
}

export function parseWordPairJson(raw: string): UndercoverWordPair | null {
  const stripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;

  try {
    const parsed = JSON.parse(stripped.slice(start, end + 1)) as Record<string, unknown>;
    const category =
      typeof parsed.category === 'string' && parsed.category.trim()
        ? parsed.category.trim()
        : 'Umum';
    const civilianWord =
      typeof parsed.civilianWord === 'string' ? parsed.civilianWord.trim() : '';
    const undercoverWord =
      typeof parsed.undercoverWord === 'string' ? parsed.undercoverWord.trim() : '';

    if (
      !civilianWord ||
      !undercoverWord ||
      civilianWord.toLowerCase() === undercoverWord.toLowerCase()
    ) {
      return null;
    }

    return { category, civilianWord, undercoverWord };
  } catch {
    return null;
  }
}
