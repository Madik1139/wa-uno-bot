/**
 * Shared pure utility functions used across game engines, prompt parsers, and adapters.
 */

export function parseNonNegativeInt(
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

export function shuffleArray<T>(
  items: readonly T[],
  rng: () => number = Math.random,
): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function normalizeComparableText(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripMarkdownCodeFence(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export function extractJsonSlice(
  raw: string,
  openChar: '{' | '[',
  closeChar: '}' | ']',
): string | null {
  const stripped = stripMarkdownCodeFence(raw);
  const start = stripped.indexOf(openChar);
  const end = stripped.lastIndexOf(closeChar);
  if (start === -1 || end === -1 || end < start) return null;
  return stripped.slice(start, end + 1);
}

export function parseJsonObject(raw: string): Record<string, unknown> | null {
  const slice = extractJsonSlice(raw, '{', '}');
  if (!slice) return null;
  try {
    const parsed = JSON.parse(slice);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}
