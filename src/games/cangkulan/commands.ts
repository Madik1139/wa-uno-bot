import type { PlayingRank, PlayingSuit } from './types.js';

export type CangkulanCommand =
  | { type: 'create'; initialHandSize?: number; keyword: 'cangkulan' | 'cangkul' | 'remi' }
  | { type: 'join' }
  | { type: 'leave' }
  | { type: 'addbot'; count: number }
  | { type: 'delbot' }
  | { type: 'start' }
  | { type: 'stop' }
  | { type: 'hand' }
  | { type: 'table' }
  | { type: 'cangkul_or_pass' }
  | { type: 'rule'; args: string[] }
  | { type: 'play_index'; index: number }
  | { type: 'play_card'; rank: PlayingRank; suit: PlayingSuit };

const SUIT_ALIASES: Record<string, PlayingSuit> = {
  spade: 'spades',
  spades: 'spades',
  sekop: 'spades',
  scop: 'spades',
  waru: 'spades',
  '♠': 'spades',
  '♠️': 'spades',
  heart: 'hearts',
  hearts: 'hearts',
  hati: 'hearts',
  love: 'hearts',
  '♥': 'hearts',
  '♥️': 'hearts',
  club: 'clubs',
  clubs: 'clubs',
  keriting: 'clubs',
  kriting: 'clubs',
  cengkeh: 'clubs',
  '♣': 'clubs',
  '♣️': 'clubs',
  diamond: 'diamonds',
  diamonds: 'diamonds',
  wajik: 'diamonds',
  tempe: 'diamonds',
  berlian: 'diamonds',
  '♦': 'diamonds',
  '♦️': 'diamonds',
};

const RANK_ALIASES: Record<string, PlayingRank> = {
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': '7',
  '8': '8',
  '9': '9',
  '10': '10',
  j: 'J',
  jack: 'J',
  q: 'Q',
  queen: 'Q',
  k: 'K',
  king: 'K',
  a: 'A',
  as: 'A',
  ace: 'A',
};

function parseSuit(token?: string): PlayingSuit | undefined {
  if (!token) return undefined;
  return SUIT_ALIASES[token.toLowerCase()];
}

function parseRank(token?: string): PlayingRank | undefined {
  if (!token) return undefined;
  return RANK_ALIASES[token.toLowerCase()];
}

export function isCangkulanStartCommand(rawText: string, prefix = '.'): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return false;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return false;
  const first = body.split(/\s+/)[0].toLowerCase();
  return first === 'cangkulan' || first === 'cangkul' || first === 'remi';
}

export function isCangkulanHandCommand(rawText: string, prefix = '.'): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return false;
  const body = trimmed.slice(prefix.length).trim().toLowerCase();
  return body === 'hand' || body === 'h' || body === 'kartu';
}

export function parseCangkulanCommand(
  rawText: string,
  prefix = '.',
): CangkulanCommand | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return null;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return null;

  const tokens = body.split(/\s+/);
  const first = tokens[0].toLowerCase();

  if (first === 'cangkulan' || first === 'cangkul' || first === 'remi') {
    const rawHandSize = tokens[1] ? Number(tokens[1]) : undefined;
    const initialHandSize =
      rawHandSize !== undefined && Number.isInteger(rawHandSize)
        ? Math.max(5, Math.min(7, rawHandSize))
        : undefined;
    return { type: 'create', initialHandSize, keyword: first };
  }
  if (first === 'join' || first === 'j') {
    return { type: 'join' };
  }
  if (first === 'leave' || first === 'keluar') {
    return { type: 'leave' };
  }
  if (first === 'addbot' || first === 'joinbot' || first === 'bot') {
    const rawCount = tokens[1] ? Number(tokens[1]) : 1;
    const count = Number.isInteger(rawCount)
      ? Math.max(1, Math.min(5, rawCount))
      : 1;
    return { type: 'addbot', count };
  }
  if (first === 'delbot' || first === 'removebot') {
    return { type: 'delbot' };
  }
  if (first === 'start' || first === 'mulai') {
    return { type: 'start' };
  }
  if (first === 'stop' || first === 'berhenti' || first === 'end') {
    return { type: 'stop' };
  }
  if (first === 'hand' || first === 'h' || first === 'kartu') {
    return { type: 'hand' };
  }
  if (first === 'meja' || first === 'table' || first === 'status') {
    return { type: 'table' };
  }
  if (first === 'rule' || first === 'rules' || first === 'aturan') {
    return { type: 'rule', args: tokens.slice(1) };
  }
  if (
    first === 'draw' ||
    first === 'd' ||
    first === 'ambil' ||
    first === 'tarik' ||
    first === 'pass' ||
    first === 'lewat'
  ) {
    return { type: 'cangkul_or_pass' };
  }

  // .play <idx | rank suit | suit rank>
  if (first === 'play' || first === 'p' || first === 'buang') {
    const arg1 = tokens[1];
    if (!arg1) return null;

    if (tokens.length === 2 && /^\d+$/.test(arg1)) {
      const idx = Number(arg1);
      if (idx >= 1 && idx <= 52) {
        return { type: 'play_index', index: idx };
      }
      return null;
    }

    const r1 = parseRank(arg1);
    const s2 = parseSuit(tokens[2]);
    if (r1 && s2) {
      return { type: 'play_card', rank: r1, suit: s2 };
    }

    const s1 = parseSuit(arg1);
    const r2 = parseRank(tokens[2]);
    if (s1 && r2) {
      return { type: 'play_card', rank: r2, suit: s1 };
    }
    return null;
  }

  // Shorthand index: .1, .2, ... (must be single token so .10 hati parses as card)
  if (tokens.length === 1 && /^\d+$/.test(first)) {
    const idx = Number(first);
    if (idx >= 1 && idx <= 52) {
      return { type: 'play_index', index: idx };
    }
    return null;
  }

  // Direct rank + suit or suit + rank: .as sekop, .10 hati, .sekop a
  if (tokens.length === 2) {
    const r1 = parseRank(first);
    const s2 = parseSuit(tokens[1]);
    if (r1 && s2) {
      return { type: 'play_card', rank: r1, suit: s2 };
    }
    const s1 = parseSuit(first);
    const r2 = parseRank(tokens[1]);
    if (s1 && r2) {
      return { type: 'play_card', rank: r2, suit: s1 };
    }
  }

  return null;
}
