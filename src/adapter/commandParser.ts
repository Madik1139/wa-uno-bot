import type { ActiveColor, Card, CardValue, RoomRules } from '../types/game.js';

export const DEFAULT_INCOMING_COOLDOWN_MS = 1500;
export const MAX_COMMAND_LENGTH = 64;
export const MAX_AI_PROMPT_LENGTH = 300;

export interface BaileysMessageKeyLike {
  remoteJid?: string | null;
  participant?: string | null;
  participantPn?: string | null;
}

export interface PlayCommandArgs {
  isWild: boolean;
  color?: ActiveColor;
  value: CardValue;
  chosenColor?: ActiveColor;
}

export type ParsedCommand =
  | { type: 'uno' }
  | { type: 'join' }
  | { type: 'leave' }
  | { type: 'start' }
  | { type: 'draw' }
  | { type: 'uno!' }
  | { type: 'catch' }
  | { type: 'hand' }
  | { type: 'stop' }
  | { type: 'rank'; target?: string }
  | { type: 'leaderboard'; target?: string }
  | { type: 'help'; target?: string }
  | { type: 'rule'; action?: string; value?: string; args?: string[] }
  | { type: 'addbot'; count: number }
  | { type: 'delbot' }
  | { type: 'hint' }
  | { type: 'ai'; prompt: string }
  | { type: 'ai_empty' }
  | { type: 'play'; args: PlayCommandArgs }
  | { type: 'play_index'; index: number; chosenColor?: ActiveColor }
  | { type: 'play_combo'; indices: number[]; chosenColor?: ActiveColor }
  | { type: 'play_invalid' };

const COLOR_ALIASES: Record<string, ActiveColor> = {
  red: 'red',
  merah: 'red',
  r: 'red',
  m: 'red',
  yellow: 'yellow',
  kuning: 'yellow',
  y: 'yellow',
  k: 'yellow',
  green: 'green',
  hijau: 'green',
  g: 'green',
  h: 'green',
  blue: 'blue',
  biru: 'blue',
  b: 'blue',
};

const VALUE_ALIASES: Record<string, CardValue> = {
  '0': '0',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': '7',
  '8': '8',
  '9': '9',
  skip: 'skip',
  reverse: 'reverse',
  rev: 'reverse',
  draw2: 'draw2',
  '+2': 'draw2',
  '2+': 'draw2',
};

/**
 * Normalizes a WhatsApp sender JID (handling @lid via participantPn and stripping device suffix).
 */
export function normalizePlayerJid(key: BaileysMessageKeyLike): string {
  const raw = key.participantPn || key.participant || key.remoteJid || '';
  if (!raw) return '';
  const atIndex = raw.indexOf('@');
  if (atIndex === -1) return raw;
  const userPart = raw.slice(0, atIndex).split(':')[0];
  const domainPart = raw.slice(atIndex);
  return `${userPart}${domainPart}`;
}

/**
 * Parses incoming chat text into a structured command or returns null if ignored.
 */
export function parseCommand(
  rawText: string,
  prefix = process.env.BOT_PREFIX || '.',
): ParsedCommand | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(prefix)) {
    return null;
  }

  const body = trimmed.slice(prefix.length).trim();
  if (!body) return null;

  const firstSpace = body.search(/\s+/);
  const rawCmd = (firstSpace === -1 ? body : body.slice(0, firstSpace)).toLowerCase();

  if (rawCmd === 'ai' || rawCmd === 'tanya') {
    const prompt = firstSpace === -1 ? '' : body.slice(firstSpace).trim();
    if (!prompt) return { type: 'ai_empty' };
    return { type: 'ai', prompt: prompt.slice(0, MAX_AI_PROMPT_LENGTH) };
  }

  if (trimmed.length > MAX_COMMAND_LENGTH) {
    return null;
  }

  const parts = body.toLowerCase().split(/\s+/);
  const cmd = parts[0];

  switch (cmd) {
    case 'uno':
      return { type: 'uno' };
    case 'join':
    case 'j':
      return { type: 'join' };
    case 'addbot':
    case 'joinbot':
    case 'bot': {
      const parsed = parts[1] ? Number(parts[1]) : 1;
      const count = Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, 3) : 1;
      return { type: 'addbot', count };
    }
    case 'delbot':
    case 'removebot':
    case 'kickbot':
      return { type: 'delbot' };
    case 'leave':
      return { type: 'leave' };
    case 'start':
      return { type: 'start' };
    case 'draw':
    case 'd':
      return { type: 'draw' };
    case 'uno!':
    case 'u':
      return { type: 'uno!' };
    case 'catch':
    case 'c':
      return { type: 'catch' };
    case 'hand':
      return { type: 'hand' };
    case 'h': {
      if (parts[1]) {
        const value = VALUE_ALIASES[parts[1]];
        if (!value) return { type: 'play_invalid' };
        return {
          type: 'play',
          args: { isWild: false, color: 'green', value },
        };
      }
      return { type: 'hand' };
    }
    case 'stop':
      return { type: 'stop' };
    case 'rank':
      return parts[1] ? { type: 'rank', target: parts[1] } : { type: 'rank' };
    case 'leaderboard':
    case 'lb':
    case 'top':
      return parts[1]
        ? { type: 'leaderboard', target: parts[1] }
        : { type: 'leaderboard' };
    case 'help':
    case 'menu':
    case 'bantuan':
    case 'perintah':
      return parts[1] ? { type: 'help', target: parts[1] } : { type: 'help' };
    case 'hint':
    case 'saran':
      return { type: 'hint' };
    case 'rule':
    case 'rules':
    case 'aturan':
      return parts.length > 3
        ? {
            type: 'rule',
            action: parts[1],
            value: parts[2],
            args: parts.slice(1),
          }
        : {
            type: 'rule',
            action: parts[1],
            value: parts[2],
          };
    case 'play':
    case 'p': {
      const arg1 = parts[1];
      const arg2 = parts[2];
      if (!arg1) {
        return { type: 'play_invalid' };
      }

      if (/^\d+$/.test(arg1)) {
        const index = Number(arg1);
        if (index < 1 || index > 108) return { type: 'play_invalid' };
        if (arg2) {
          const chosenColor = COLOR_ALIASES[arg2];
          if (!chosenColor) return { type: 'play_invalid' };
          return { type: 'play_index', index, chosenColor };
        }
        return { type: 'play_index', index };
      }

      if (arg1 === 'wild') {
        const chosenColor = arg2 ? COLOR_ALIASES[arg2] : undefined;
        if (!chosenColor) return { type: 'play_invalid' };
        return {
          type: 'play',
          args: { isWild: true, value: 'wild', chosenColor },
        };
      }

      if (arg1 === 'wild4' || arg1 === 'wild_draw4' || arg1 === '+4' || arg1 === '4+') {
        const chosenColor = arg2 ? COLOR_ALIASES[arg2] : undefined;
        if (!chosenColor) return { type: 'play_invalid' };
        return {
          type: 'play',
          args: { isWild: true, value: 'wild_draw4', chosenColor },
        };
      }

      const color = COLOR_ALIASES[arg1];
      const value = arg2 ? VALUE_ALIASES[arg2] : undefined;
      if (!color || !value) {
        return { type: 'play_invalid' };
      }

      return {
        type: 'play',
        args: { isWild: false, color, value },
      };
    }
    default: {
      if (cmd === 'wild') {
        const chosenColor = parts[1] ? COLOR_ALIASES[parts[1]] : undefined;
        if (!chosenColor) return { type: 'play_invalid' };
        return {
          type: 'play',
          args: { isWild: true, value: 'wild', chosenColor },
        };
      }

      if (cmd === 'wild4' || cmd === 'wild_draw4' || cmd === '+4' || cmd === '4+') {
        const chosenColor = parts[1] ? COLOR_ALIASES[parts[1]] : undefined;
        if (!chosenColor) return { type: 'play_invalid' };
        return {
          type: 'play',
          args: { isWild: true, value: 'wild_draw4', chosenColor },
        };
      }

      const directColor = COLOR_ALIASES[cmd];
      if (directColor) {
        const value = parts[1] ? VALUE_ALIASES[parts[1]] : undefined;
        if (!value) return { type: 'play_invalid' };
        return {
          type: 'play',
          args: { isWild: false, color: directColor, value },
        };
      }

      const comboTokens = body
        .toLowerCase()
        .replace(/,/g, ' ')
        .trim()
        .split(/\s+/)
        .map((t, i) => (i > 0 && t.startsWith(prefix) ? t.slice(prefix.length) : t));

      if (comboTokens.length >= 2 && /^\d+$/.test(comboTokens[0])) {
        const lastToken = comboTokens[comboTokens.length - 1];
        const maybeColor = COLOR_ALIASES[lastToken];
        const indexTokens = maybeColor ? comboTokens.slice(0, -1) : comboTokens;

        if (indexTokens.length >= 2 && indexTokens.every((t) => /^\d+$/.test(t))) {
          const indices = indexTokens.map(Number);
          if (indices.some((n) => n < 1 || n > 108)) {
            return { type: 'play_invalid' };
          }
          return maybeColor
            ? { type: 'play_combo', indices, chosenColor: maybeColor }
            : { type: 'play_combo', indices };
        }
      }

      if (/^\d+$/.test(cmd)) {
        const index = Number(cmd);
        const colorArg = parts[1];
        if (colorArg) {
          const chosenColor = COLOR_ALIASES[colorArg];
          if (!chosenColor || index < 0 || index > 108) {
            return { type: 'play_invalid' };
          }
          return { type: 'play_index', index, chosenColor };
        }
        if (index < 1 || index > 108) return { type: 'play_invalid' };
        return { type: 'play_index', index };
      }

      const directValue = VALUE_ALIASES[cmd];
      if (directValue && parts[1]) {
        const color = COLOR_ALIASES[parts[1]];
        if (!color) return { type: 'play_invalid' };
        return {
          type: 'play',
          args: { isWild: false, color, value: directValue },
        };
      }
      return null;
    }
  }
}

export function findMatchingCardInHand(
  hand: Card[],
  args: PlayCommandArgs,
): Card | undefined {
  if (args.isWild) {
    return hand.find((c) => c.color === 'wild' && c.value === args.value);
  }
  return hand.find((c) => c.color === args.color && c.value === args.value);
}

/**
 * Per-user incoming command rate limiter (silent drop during cooldown).
 */
export class IncomingRateLimiter {
  private readonly lastCommandAt = new Map<string, number>();
  private readonly cooldownMs: number;
  private readonly maxEntries: number;

  constructor(
    cooldownMs = Number(process.env.INCOMING_COOLDOWN_MS) || DEFAULT_INCOMING_COOLDOWN_MS,
    maxEntries = 1000,
  ) {
    this.cooldownMs = cooldownMs;
    this.maxEntries = maxEntries;
  }

  allow(senderJid: string, now = Date.now()): boolean {
    const last = this.lastCommandAt.get(senderJid);
    if (last !== undefined && now - last < this.cooldownMs) {
      return false;
    }
    if (this.lastCommandAt.size >= this.maxEntries) {
      for (const [jid, ts] of this.lastCommandAt.entries()) {
        if (now - ts >= this.cooldownMs) {
          this.lastCommandAt.delete(jid);
        }
      }
    }
    this.lastCommandAt.set(senderJid, now);
    return true;
  }

  get size(): number {
    return this.lastCommandAt.size;
  }

  clear(): void {
    this.lastCommandAt.clear();
  }
}

/**
 * Checks group access policy (public vs allowlist).
 */
export function isGroupAllowed(
  groupJid: string,
  mode = process.env.GROUP_ACCESS_MODE || 'public',
  allowlistRaw = process.env.ALLOWED_GROUP_JIDS || '',
): boolean {
  if (mode.toLowerCase() !== 'allowlist') {
    return true;
  }
  const allowed = allowlistRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return allowed.includes(groupJid);
}

const DM_GREETINGS = new Set([
  'halo',
  'hallo',
  'hai',
  'hi',
  'hello',
  'hey',
  'p',
  'ping',
  'tes',
  'test',
  'assalamualaikum',
  'pagi',
  'siang',
  'sore',
  'malam',
  'bot',
  'uno',
]);

export interface ValidatedLobbyAction {
  preset?: 'standar' | 'seru';
  rules?: Partial<RoomRules>;
  addBot?: number;
  delBot?: number;
}

export type LobbyActionParseResult =
  | { ok: true; action: ValidatedLobbyAction }
  | { ok: false; errorCode?: 'INVALID_RULE_VALUE' };

const BOOLEAN_RULE_KEYS: ReadonlyArray<
  keyof Pick<
    RoomRules,
    | 'allowStacking'
    | 'allowCombo'
    | 'zeroRotate'
    | 'sevenSwap'
    | 'drawUntilPlayable'
    | 'continueAfterWin'
  >
> = [
  'allowStacking',
  'allowCombo',
  'zeroRotate',
  'sevenSwap',
  'drawUntilPlayable',
  'continueAfterWin',
];

/**
 * Checks whether a natural @mention message in LOBBY looks like a rule or bot management instruction.
 */
export function looksLikeLobbyInstruction(text: string): boolean {
  const cleaned = text.trim();
  if (cleaned.length < 4) return false;

  const hasImperative =
    /\b(bikin|buat|ubah|ganti|atur|set|pasang|pakai|pake|aktifkan|aktifin|nyalakan|nyalain|hidupkan|matikan|matiin|nonaktifkan|tambah|tambahkan|nambah|masukin|masuk|add|kurang|kurangi|hapus|buang|keluar|keluarin|kick|del|remove|panggil|ajak)\b/i.test(
      cleaned,
    );
  const startsAsQuestion =
    /^(apa|apakah|bagaimana|gimana|berapa|kenapa|mengapa|siapa|kapan|dimana|jelaskan|ceritakan)\b/i.test(
      cleaned,
    );

  if (startsAsQuestion && !hasImperative) {
    return false;
  }

  if (/\b(addbot|delbot|removebot|kickbot|joinbot)\b/i.test(cleaned)) {
    return true;
  }

  const mentionsBot = /\b(bot|ai)\b/i.test(cleaned);
  const hasBotVerb =
    /\b(tambah|tambahkan|nambah|masukin|masuk|add|kurang|kurangi|hapus|buang|keluar|keluarin|kick|del|remove|panggil|ajak)\b/i.test(
      cleaned,
    );
  if (mentionsBot && hasBotVerb) {
    return true;
  }

  const mentionsRuleTopic =
    /\b(aturan|rule|rules|preset|mode|stack|stacking|tumpuk|combo|zero|seven|afk|kartu\s+awal|initialhandsize|seru|chaos|standar|klasik|draw\s+until|lanjut)\b/i.test(
      cleaned,
    );
  const hasPresetOrSettingIntent =
    hasImperative || /\b(seru|chaos|standar|klasik|on|off|auto_play|auto_draw)\b/i.test(cleaned);

  return mentionsRuleTopic && hasPresetOrSettingIntent;
}

/**
 * Parses and strictly validates structured lobby JSON returned by AI.
 */
export function parseLobbyActionResponse(raw: string): LobbyActionParseResult {
  const stripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) {
    return { ok: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped.slice(start, end + 1));
  } catch {
    return { ok: false };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false };
  }

  const obj = parsed as Record<string, unknown>;
  const action: ValidatedLobbyAction = {};

  if (typeof obj.preset === 'string') {
    const presetLower = obj.preset.trim().toLowerCase();
    if (presetLower === 'standar' || presetLower === 'klasik') {
      action.preset = 'standar';
    } else if (presetLower === 'seru' || presetLower === 'chaos') {
      action.preset = 'seru';
    }
  }

  if (obj.rules && typeof obj.rules === 'object' && !Array.isArray(obj.rules)) {
    const rawRules = obj.rules as Record<string, unknown>;
    const validatedRules: Partial<RoomRules> = {};

    for (const key of BOOLEAN_RULE_KEYS) {
      if (typeof rawRules[key] === 'boolean') {
        validatedRules[key] = rawRules[key];
      }
    }

    if (rawRules.afkMode === 'auto_play' || rawRules.afkMode === 'auto_draw') {
      validatedRules.afkMode = rawRules.afkMode;
    }

    if (rawRules.initialHandSize !== undefined) {
      const size = rawRules.initialHandSize;
      if (typeof size !== 'number' || !Number.isInteger(size) || size < 3 || size > 12) {
        return { ok: false, errorCode: 'INVALID_RULE_VALUE' };
      }
      validatedRules.initialHandSize = size;
    }

    if (Object.keys(validatedRules).length > 0) {
      action.rules = validatedRules;
    }
  }

  if (typeof obj.addBot === 'number' && Number.isInteger(obj.addBot) && obj.addBot >= 1) {
    action.addBot = Math.min(obj.addBot, 3);
  }

  if (obj.delBot === true) {
    action.delBot = 1;
  } else if (typeof obj.delBot === 'number' && Number.isInteger(obj.delBot) && obj.delBot >= 1) {
    action.delBot = Math.min(obj.delBot, 9);
  }

  if (!action.preset && !action.rules && !action.addBot && !action.delBot) {
    return { ok: false };
  }

  return { ok: true, action };
}

/**
 * Checks whether a non-command DM text is a casual greeting.
 */
export function isDmGreeting(
  rawText: string,
  prefix = process.env.BOT_PREFIX || '.',
): boolean {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.startsWith(prefix) || trimmed.length > MAX_COMMAND_LENGTH) {
    return false;
  }
  const normalized = trimmed.toLowerCase().replace(/[!?.]+$/g, '').trim();
  const firstWord = normalized.split(/\s+/)[0];
  return DM_GREETINGS.has(normalized) || DM_GREETINGS.has(firstWord);
}
