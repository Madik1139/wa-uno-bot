import type { UndercoverCommand } from './types.js';

export function isUndercoverStartCommand(
  rawText: string,
  prefix: string,
): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return false;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return false;
  const firstWord = body.split(/\s+/)[0].toLowerCase();
  return firstWord === 'undercover' || firstWord === 'uc';
}

export function isUndercoverDmWordCommand(
  rawText: string,
  prefix: string,
): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return false;
  const body = trimmed.slice(prefix.length).trim().toLowerCase();
  return body === 'kata' || body === 'word';
}

export function parseUndercoverCommand(
  rawText: string,
  prefix: string,
): UndercoverCommand | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return null;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return null;

  const firstSpace = body.search(/\s+/);
  const cmd = (firstSpace === -1 ? body : body.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? '' : body.slice(firstSpace).trim();

  switch (cmd) {
    case 'undercover':
    case 'uc':
      return { type: 'create', theme: rest ? rest.slice(0, 32) : undefined };
    case 'join':
    case 'j':
      return { type: 'join' };
    case 'leave':
      return { type: 'leave' };
    case 'addbot':
    case 'joinbot':
    case 'bot': {
      const parsed = rest ? Number(rest.split(/\s+/)[0]) : 1;
      const count = Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, 3) : 1;
      return { type: 'addbot', count };
    }
    case 'delbot':
    case 'removebot':
    case 'kickbot':
      return { type: 'delbot' };
    case 'start':
      return { type: 'start' };
    case 'clue':
    case 'petunjuk':
      return rest ? { type: 'clue', text: rest.slice(0, 80) } : null;
    case 'vote':
    case 'v': {
      const num = Number(rest.split(/\s+/)[0]);
      if (!Number.isInteger(num) || num < 1 || num > 10) return null;
      return { type: 'vote', targetNumber: num };
    }
    case 'tebak':
    case 'g':
    case 'guess':
      return rest ? { type: 'mr_white_guess', guess: rest.slice(0, 60) } : null;
    case 'kata':
    case 'word':
      return { type: 'my_word' };
    case 'rule':
    case 'rules':
    case 'aturan':
      return { type: 'rule', args: rest ? rest.split(/\s+/) : [] };
    case 'stop':
      return { type: 'stop' };
    default:
      return null;
  }
}
