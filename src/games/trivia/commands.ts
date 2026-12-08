import type { TriviaCommand } from './types.js';

export const DEFAULT_TRIVIA_TOPIC = 'Pengetahuan Umum';
export const DEFAULT_TRIVIA_COUNT = 5;
export const MIN_TRIVIA_COUNT = 3;
export const MAX_TRIVIA_COUNT = 10;

const OPTION_MAP: Record<string, 0 | 1 | 2 | 3> = {
  a: 0,
  b: 1,
  c: 2,
  d: 3,
};

export function isTriviaStartCommand(rawText: string, prefix: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return false;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return false;
  const firstWord = body.split(/\s+/)[0].toLowerCase();
  return firstWord === 'kuis' || firstWord === 'trivia';
}

export function parseTriviaCommand(
  rawText: string,
  prefix: string,
): TriviaCommand | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return null;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return null;

  const parts = body.split(/\s+/);
  const cmd = parts[0].toLowerCase();

  if (cmd === 'kuis' || cmd === 'trivia') {
    const args = parts.slice(1);
    let count = DEFAULT_TRIVIA_COUNT;
    let topicTokens = args;

    if (args.length > 0) {
      const lastToken = args[args.length - 1];
      if (/^\d+$/.test(lastToken)) {
        const parsed = Number(lastToken);
        count = Math.max(MIN_TRIVIA_COUNT, Math.min(MAX_TRIVIA_COUNT, parsed));
        topicTokens = args.slice(0, -1);
      }
    }

    const topic = topicTokens.join(' ').trim().slice(0, 40) || DEFAULT_TRIVIA_TOPIC;
    return { type: 'start', topic, count };
  }

  if (cmd in OPTION_MAP && parts.length === 1) {
    return { type: 'answer', optionIndex: OPTION_MAP[cmd] };
  }

  if ((cmd === 'jawab' || cmd === 'jwb' || cmd === 'answer') && parts[1]) {
    const opt = OPTION_MAP[parts[1].toLowerCase()];
    if (opt !== undefined) {
      return { type: 'answer', optionIndex: opt };
    }
  }

  if (cmd === 'skip' || cmd === 'lewati') {
    return { type: 'skip' };
  }

  if (cmd === 'rule' || cmd === 'rules' || cmd === 'aturan') {
    return { type: 'rule', args: parts.slice(1) };
  }

  if (cmd === 'stop') {
    return { type: 'stop' };
  }

  return null;
}
