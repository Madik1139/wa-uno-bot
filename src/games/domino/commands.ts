import type { DominoSide } from './types.js';

export type DominoCommand =
  | { type: 'create' }
  | { type: 'join' }
  | { type: 'leave' }
  | { type: 'addbot'; count: number }
  | { type: 'delbot' }
  | { type: 'start' }
  | { type: 'stop' }
  | { type: 'hand' }
  | { type: 'board' }
  | { type: 'pass_or_draw' }
  | { type: 'rule'; args: string[] }
  | { type: 'play_index'; index: number; side?: DominoSide }
  | { type: 'play_tile'; left: number; right: number; side?: DominoSide };

function parseSide(token?: string): DominoSide | undefined {
  if (!token) return undefined;
  const lower = token.toLowerCase();
  if (lower === 'kiri' || lower === 'left' || lower === 'l') return 'left';
  if (lower === 'kanan' || lower === 'right' || lower === 'r') return 'right';
  return undefined;
}

export function isDominoStartCommand(rawText: string, prefix = '.'): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return false;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return false;
  const first = body.split(/\s+/)[0].toLowerCase();
  return first === 'domino' || first === 'gaple' || first === 'dom';
}

export function isDominoHandCommand(rawText: string, prefix = '.'): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return false;
  const body = trimmed.slice(prefix.length).trim().toLowerCase();
  return body === 'hand' || body === 'h' || body === 'batu' || body === 'kartu';
}

export function parseDominoCommand(
  rawText: string,
  prefix = '.',
): DominoCommand | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return null;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return null;

  const tokens = body.split(/\s+/);
  const first = tokens[0].toLowerCase();

  if (first === 'domino' || first === 'gaple' || first === 'dom') {
    return { type: 'create' };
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
      ? Math.max(1, Math.min(3, rawCount))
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
  if (first === 'hand' || first === 'h' || first === 'batu' || first === 'kartu') {
    return { type: 'hand' };
  }
  if (first === 'board' || first === 'meja' || first === 'status') {
    return { type: 'board' };
  }
  if (first === 'rule' || first === 'rules' || first === 'aturan') {
    return { type: 'rule', args: tokens.slice(1) };
  }
  if (
    first === 'pass' ||
    first === 'lewat' ||
    first === 'draw' ||
    first === 'd' ||
    first === 'ambil'
  ) {
    return { type: 'pass_or_draw' };
  }

  // Tile notation directly: .3-5 [kiri|kanan] or .3|5 [kiri|kanan]
  const tileMatch = /^([0-6])[-|/:]([0-6])$/.exec(first);
  if (tileMatch) {
    const side = parseSide(tokens[1]);
    if (tokens[1] && !side) return null;
    return {
      type: 'play_tile',
      left: Number(tileMatch[1]),
      right: Number(tileMatch[2]),
      side,
    };
  }

  // Play by command: .play <idx|a-b> [kiri|kanan] or .p <idx|a-b> [kiri|kanan]
  if (first === 'play' || first === 'p' || first === 'buang') {
    const arg1 = tokens[1];
    if (!arg1) return null;

    const argTileMatch = /^([0-6])[-|/:]([0-6])$/.exec(arg1);
    if (argTileMatch) {
      const side = parseSide(tokens[2]);
      if (tokens[2] && !side) return null;
      return {
        type: 'play_tile',
        left: Number(argTileMatch[1]),
        right: Number(argTileMatch[2]),
        side,
      };
    }

    // Two separate numbers: .play 3 5 [kiri|kanan]
    if (
      /^[0-6]$/.test(arg1) &&
      tokens[2] &&
      /^[0-6]$/.test(tokens[2])
    ) {
      const side = parseSide(tokens[3]);
      if (tokens[3] && !side) return null;
      return {
        type: 'play_tile',
        left: Number(arg1),
        right: Number(tokens[2]),
        side,
      };
    }

    if (/^\d+$/.test(arg1)) {
      const idx = Number(arg1);
      if (idx >= 1 && idx <= 28) {
        const side = parseSide(tokens[2]);
        if (tokens[2] && !side) return null;
        return { type: 'play_index', index: idx, side };
      }
    }
    return null;
  }

  // Shorthand index: .1, .2 kiri, .3 kanan
  if (/^\d+$/.test(first)) {
    const idx = Number(first);
    if (idx >= 1 && idx <= 28) {
      const side = parseSide(tokens[1]);
      if (tokens[1] && !side) return null;
      return { type: 'play_index', index: idx, side };
    }
  }

  return null;
}
