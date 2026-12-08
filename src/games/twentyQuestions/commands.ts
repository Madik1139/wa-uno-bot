import type { TwentyQuestionsCommand } from './types.js';

export function isTwentyQuestionsStartCommand(
  rawText: string,
  prefix: string,
): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return false;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return false;
  const firstWord = body.split(/\s+/)[0].toLowerCase();
  return firstWord === 'tebakkata' || firstWord === 'tk' || firstWord === '20q';
}

export function parseTwentyQuestionsCommand(
  rawText: string,
  prefix: string,
): TwentyQuestionsCommand | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) return null;
  const body = trimmed.slice(prefix.length).trim();
  if (!body) return null;

  const firstSpace = body.search(/\s+/);
  const cmd = (firstSpace === -1 ? body : body.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? '' : body.slice(firstSpace).trim();

  if (cmd === 'tebakkata' || cmd === 'tk' || cmd === '20q') {
    const category = rest ? rest.slice(0, 32) : undefined;
    return { type: 'start', category };
  }

  if (cmd === 'tanya' || cmd === 'q') {
    if (!rest) return null;
    return { type: 'ask', question: rest.slice(0, 140) };
  }

  if (cmd === 'tebak' || cmd === 'g' || cmd === 'guess') {
    if (!rest) return null;
    return { type: 'guess', guess: rest.slice(0, 60) };
  }

  if (cmd === 'hint' || cmd === 'petunjuk') {
    return { type: 'hint' };
  }

  if (cmd === 'rule' || cmd === 'rules' || cmd === 'aturan') {
    return { type: 'rule', args: rest ? rest.split(/\s+/) : [] };
  }

  if (cmd === 'nyerah' || cmd === 'menyerah' || cmd === 'stop') {
    return { type: 'give_up' };
  }

  return null;
}
