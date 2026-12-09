import type {
  UndercoverCountMode,
  UndercoverFaction,
  UndercoverMrWhiteMode,
  UndercoverPlayer,
  UndercoverRole,
  UndercoverRules,
  UndercoverSession,
  UndercoverWordPair,
} from './types.js';

import { UC_BOT_PREFIX } from '../../core/botIdentity.js';
import { normalizeComparableText, shuffleArray } from '../../core/utils.js';
export { UC_BOT_PREFIX };
export const MAX_CONSECUTIVE_TIES = 3;
export const UC_MIN_PLAYERS = 3;
export const UC_MAX_PLAYERS = 10;

export const DEFAULT_UNDERCOVER_RULES: Readonly<UndercoverRules> = {
  mrWhiteMode: 'auto',
  undercoverCount: 'auto',
  allowMrWhiteFirst: false,
  phaseTimeoutSec: 45,
};

export function getEffectiveUndercoverRules(
  source?: Partial<UndercoverRules> | Pick<UndercoverSession, 'rules'> | null,
): UndercoverRules {
  const partial: Partial<UndercoverRules> =
    source && 'rules' in source
      ? (source.rules ?? {})
      : ((source as Partial<UndercoverRules> | null) ?? {});
  const mrWhiteMode: UndercoverMrWhiteMode =
    partial.mrWhiteMode === 'on' || partial.mrWhiteMode === 'off'
      ? partial.mrWhiteMode
      : 'auto';
  const undercoverCount: UndercoverCountMode =
    partial.undercoverCount === 1 || partial.undercoverCount === 2
      ? partial.undercoverCount
      : 'auto';
  const allowMrWhiteFirst = Boolean(partial.allowMrWhiteFirst);
  const phaseTimeoutSec =
    typeof partial.phaseTimeoutSec === 'number' &&
    Number.isInteger(partial.phaseTimeoutSec) &&
    partial.phaseTimeoutSec >= 30 &&
    partial.phaseTimeoutSec <= 120
      ? partial.phaseTimeoutSec
      : DEFAULT_UNDERCOVER_RULES.phaseTimeoutSec;
  return { mrWhiteMode, undercoverCount, allowMrWhiteFirst, phaseTimeoutSec };
}

export function updateUndercoverRules(
  current: UndercoverRules,
  patch: Partial<UndercoverRules>,
): UndercoverRules {
  return getEffectiveUndercoverRules({ ...current, ...patch });
}

export type UndercoverEngineErrorCode =
  | 'NOT_IN_LOBBY'
  | 'ALREADY_JOINED'
  | 'ROOM_FULL'
  | 'NOT_ENOUGH_PLAYERS'
  | 'NOT_HOST'
  | 'NOT_IN_CLUE_PHASE'
  | 'NOT_YOUR_TURN'
  | 'CLUE_EMPTY'
  | 'CLUE_CONTAINS_SECRET'
  | 'NOT_IN_VOTING_PHASE'
  | 'PLAYER_NOT_ALIVE'
  | 'INVALID_VOTE_TARGET'
  | 'CANNOT_VOTE_SELF'
  | 'NOT_MR_WHITE_TURN';

export class UndercoverEngineError extends Error {
  readonly code: UndercoverEngineErrorCode;

  constructor(code: UndercoverEngineErrorCode) {
    super(code);
    this.name = 'UndercoverEngineError';
    this.code = code;
  }
}

export const FALLBACK_WORD_PAIRS: readonly UndercoverWordPair[] = [
  { category: 'Minuman', civilianWord: 'Kopi', undercoverWord: 'Teh' },
  { category: 'Minuman', civilianWord: 'Susu', undercoverWord: 'Yogurt' },
  { category: 'Minuman', civilianWord: 'Es Jeruk', undercoverWord: 'Es Lemon' },
  { category: 'Makanan', civilianWord: 'Bakso', undercoverWord: 'Mie Ayam' },
  { category: 'Makanan', civilianWord: 'Nasi Goreng', undercoverWord: 'Mie Goreng' },
  { category: 'Makanan', civilianWord: 'Pizza', undercoverWord: 'Burger' },
  { category: 'Makanan', civilianWord: 'Sate Ayam', undercoverWord: 'Ayam Bakar' },
  { category: 'Makanan', civilianWord: 'Donat', undercoverWord: 'Martabak' },
  { category: 'Makanan', civilianWord: 'Rendang', undercoverWord: 'Semur' },
  { category: 'Buah', civilianWord: 'Apel', undercoverWord: 'Pir' },
  { category: 'Buah', civilianWord: 'Mangga', undercoverWord: 'Pepaya' },
  { category: 'Buah', civilianWord: 'Semangka', undercoverWord: 'Melon' },
  { category: 'Hewan', civilianWord: 'Kucing', undercoverWord: 'Harimau' },
  { category: 'Hewan', civilianWord: 'Anjing', undercoverWord: 'Serigala' },
  { category: 'Hewan', civilianWord: 'Elang', undercoverWord: 'Burung Hantu' },
  { category: 'Hewan', civilianWord: 'Lumba-lumba', undercoverWord: 'Paus' },
  { category: 'Hewan', civilianWord: 'Kupu-kupu', undercoverWord: 'Capung' },
  { category: 'Musik', civilianWord: 'Gitar', undercoverWord: 'Ukulele' },
  { category: 'Musik', civilianWord: 'Piano', undercoverWord: 'Keyboard' },
  { category: 'Musik', civilianWord: 'Drum', undercoverWord: 'Kendang' },
  { category: 'Tempat', civilianWord: 'Pantai', undercoverWord: 'Kolam Renang' },
  { category: 'Tempat', civilianWord: 'Gunung', undercoverWord: 'Bukit' },
  { category: 'Tempat', civilianWord: 'Perpustakaan', undercoverWord: 'Toko Buku' },
  { category: 'Tempat', civilianWord: 'Bioskop', undercoverWord: 'Teater' },
  { category: 'Tempat', civilianWord: 'Kafe', undercoverWord: 'Restoran' },
  { category: 'Transportasi', civilianWord: 'Kereta Api', undercoverWord: 'Bus' },
  { category: 'Transportasi', civilianWord: 'Pesawat', undercoverWord: 'Helikopter' },
  { category: 'Transportasi', civilianWord: 'Sepeda', undercoverWord: 'Skuter' },
  { category: 'Teknologi', civilianWord: 'Laptop', undercoverWord: 'Tablet' },
  { category: 'Teknologi', civilianWord: 'WhatsApp', undercoverWord: 'Telegram' },
  { category: 'Teknologi', civilianWord: 'YouTube', undercoverWord: 'TikTok' },
  { category: 'Benda', civilianWord: 'Bantal', undercoverWord: 'Guling' },
  { category: 'Benda', civilianWord: 'Payung', undercoverWord: 'Jas Hujan' },
  { category: 'Benda', civilianWord: 'Kacamata', undercoverWord: 'Lensa Kontak' },
  { category: 'Olahraga', civilianWord: 'Sepak Bola', undercoverWord: 'Futsal' },
];

function normalizeText(raw: string): string {
  return normalizeComparableText(raw);
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  return shuffleArray(items, rng);
}

export function pickFallbackWordPair(
  theme?: string,
  rng: () => number = Math.random,
): UndercoverWordPair {
  const norm = theme?.trim().toLowerCase();
  const matching = norm
    ? FALLBACK_WORD_PAIRS.filter(
        (p) =>
          p.category.toLowerCase().includes(norm) ||
          norm.includes(p.category.toLowerCase()),
      )
    : [];
  const pool = matching.length > 0 ? matching : FALLBACK_WORD_PAIRS;
  const idx = Math.floor(rng() * pool.length);
  return pool[Math.min(idx, pool.length - 1)];
}

export function createUndercoverLobby(
  groupJid: string,
  hostJid: string,
  hostName: string,
  theme?: string,
  now = Date.now(),
  rules?: Partial<UndercoverRules>,
): UndercoverSession {
  return {
    groupJid,
    hostJid,
    theme,
    phase: 'LOBBY',
    round: 0,
    players: [{ jid: hostJid, name: hostName, isBot: false, alive: true }],
    clueOrder: [],
    clueTurnIndex: 0,
    clues: [],
    votes: {},
    rules: getEffectiveUndercoverRules(rules),
    isProcessing: false,
    updatedAt: now,
  };
}

export function joinUndercoverLobby(
  session: UndercoverSession,
  jid: string,
  name: string,
  isBot = false,
  now = Date.now(),
): UndercoverSession {
  if (session.phase !== 'LOBBY') {
    throw new UndercoverEngineError('NOT_IN_LOBBY');
  }
  if (session.players.some((p) => p.jid === jid)) {
    throw new UndercoverEngineError('ALREADY_JOINED');
  }
  if (session.players.length >= UC_MAX_PLAYERS) {
    throw new UndercoverEngineError('ROOM_FULL');
  }
  return {
    ...session,
    players: [...session.players, { jid, name, isBot, alive: true }],
    updatedAt: now,
  };
}

export function leaveUndercoverLobby(
  session: UndercoverSession,
  jid: string,
  now = Date.now(),
): { session: UndercoverSession; dissolved: boolean } {
  if (session.phase !== 'LOBBY') {
    throw new UndercoverEngineError('NOT_IN_LOBBY');
  }
  const remaining = session.players.filter((p) => p.jid !== jid);
  const humanRemaining = remaining.filter((p) => !p.isBot);
  if (humanRemaining.length === 0) {
    return { session: { ...session, players: remaining, updatedAt: now }, dissolved: true };
  }
  const nextHost =
    session.hostJid === jid ? humanRemaining[0].jid : session.hostJid;
  return {
    dissolved: false,
    session: {
      ...session,
      hostJid: nextHost,
      players: remaining,
      updatedAt: now,
    },
  };
}

export function addUndercoverBots(
  session: UndercoverSession,
  count: number,
  now = Date.now(),
): { session: UndercoverSession; addedNames: string[] } {
  if (session.phase !== 'LOBBY') {
    throw new UndercoverEngineError('NOT_IN_LOBBY');
  }
  let current = session;
  const addedNames: string[] = [];
  for (let i = 0; i < count; i++) {
    if (current.players.length >= UC_MAX_PLAYERS) break;
    let num = 1;
    while (current.players.some((p) => p.jid === `${UC_BOT_PREFIX}${num}`)) {
      num++;
    }
    const name = `Bot Detektif ${num}`;
    current = joinUndercoverLobby(current, `${UC_BOT_PREFIX}${num}`, name, true, now);
    addedNames.push(name);
  }
  return { session: current, addedNames };
}

export function removeUndercoverBot(
  session: UndercoverSession,
  now = Date.now(),
): { session: UndercoverSession; removedName: string | null } {
  if (session.phase !== 'LOBBY') {
    throw new UndercoverEngineError('NOT_IN_LOBBY');
  }
  const lastBotIdx = [...session.players].reverse().findIndex((p) => p.isBot);
  if (lastBotIdx === -1) {
    return { session, removedName: null };
  }
  const realIdx = session.players.length - 1 - lastBotIdx;
  const removed = session.players[realIdx];
  return {
    removedName: removed.name,
    session: {
      ...session,
      players: session.players.filter((_, idx) => idx !== realIdx),
      updatedAt: now,
    },
  };
}

export function computeRoleDistribution(
  playerCount: number,
  rules?: Partial<UndercoverRules>,
): UndercoverRole[] {
  const effective = getEffectiveUndercoverRules(rules);
  let undercoverCount =
    effective.undercoverCount === 'auto'
      ? playerCount >= 8
        ? 2
        : 1
      : effective.undercoverCount;
  if (undercoverCount === 2 && playerCount < 5) {
    undercoverCount = 1;
  }

  let mrWhiteCount = 0;
  // Ensure civilians strictly outnumber undercovers at game start (civilianCount > undercoverCount)
  const canFitMrWhite = playerCount - 2 * undercoverCount >= 2;
  if (effective.mrWhiteMode === 'on') {
    mrWhiteCount = canFitMrWhite && playerCount - undercoverCount >= 3 ? 1 : 0;
  } else if (effective.mrWhiteMode === 'auto') {
    mrWhiteCount =
      playerCount >= 5 && canFitMrWhite && playerCount - undercoverCount >= 3
        ? 1
        : 0;
  }

  const civilianCount = playerCount - undercoverCount - mrWhiteCount;
  return [
    ...Array<UndercoverRole>(civilianCount).fill('civilian'),
    ...Array<UndercoverRole>(undercoverCount).fill('undercover'),
    ...Array<UndercoverRole>(mrWhiteCount).fill('mr_white'),
  ];
}

function buildClueOrder(
  players: UndercoverPlayer[],
  rng: () => number,
  allowMrWhiteFirst = false,
): string[] {
  const alive = players.filter((p) => p.alive);
  const shuffled = shuffle(alive, rng);
  // Classic Undercover courtesy: avoid Mr. White speaking first if possible
  if (!allowMrWhiteFirst && shuffled.length > 1 && shuffled[0].role === 'mr_white') {
    const nonWhiteIdx = shuffled.findIndex((p) => p.role !== 'mr_white');
    if (nonWhiteIdx > 0) {
      [shuffled[0], shuffled[nonWhiteIdx]] = [shuffled[nonWhiteIdx], shuffled[0]];
    }
  }
  return shuffled.map((p) => p.jid);
}

export function startUndercoverGame(
  session: UndercoverSession,
  wordPair: UndercoverWordPair,
  source: 'ai' | 'local',
  rng: () => number = Math.random,
  now = Date.now(),
): UndercoverSession {
  if (session.phase !== 'LOBBY' && session.phase !== 'DEALING') {
    throw new UndercoverEngineError('NOT_IN_LOBBY');
  }
  if (session.players.length < UC_MIN_PLAYERS) {
    throw new UndercoverEngineError('NOT_ENOUGH_PLAYERS');
  }

  const rules = getEffectiveUndercoverRules(session);
  const roles = shuffle(computeRoleDistribution(session.players.length, rules), rng);
  const assignedPlayers: UndercoverPlayer[] = session.players.map((p, idx) => {
    const role = roles[idx];
    const word =
      role === 'civilian'
        ? wordPair.civilianWord
        : role === 'undercover'
          ? wordPair.undercoverWord
          : undefined;
    return { ...p, alive: true, role, word };
  });

  return {
    ...session,
    source,
    phase: 'CLUE_PHASE',
    round: 1,
    wordPair,
    players: assignedPlayers,
    clueOrder: buildClueOrder(assignedPlayers, rng, rules.allowMrWhiteFirst),
    clueTurnIndex: 0,
    clues: [],
    votes: {},
    pendingMrWhiteJid: undefined,
    winningFaction: undefined,
    updatedAt: now,
  };
}

export function getAlivePlayers(session: UndercoverSession): UndercoverPlayer[] {
  return session.players.filter((p) => p.alive);
}

export function getCurrentCluePlayer(
  session: UndercoverSession,
): UndercoverPlayer | undefined {
  if (session.phase !== 'CLUE_PHASE') return undefined;
  const jid = session.clueOrder[session.clueTurnIndex];
  return session.players.find((p) => p.jid === jid);
}

export function submitUndercoverClue(
  session: UndercoverSession,
  playerJid: string,
  rawClue: string,
  now = Date.now(),
): { session: UndercoverSession; enteredVoting: boolean } {
  if (session.phase !== 'CLUE_PHASE') {
    throw new UndercoverEngineError('NOT_IN_CLUE_PHASE');
  }
  const current = getCurrentCluePlayer(session);
  if (!current || current.jid !== playerJid) {
    throw new UndercoverEngineError('NOT_YOUR_TURN');
  }

  const clue = rawClue.trim();
  if (!clue) {
    throw new UndercoverEngineError('CLUE_EMPTY');
  }

  if (current.word) {
    const normClue = normalizeText(clue);
    const normWord = normalizeText(current.word);
    const compactClue = normClue.replace(/\s+/g, '');
    const compactWord = normWord.replace(/\s+/g, '');
    if (
      (normWord && normClue.includes(normWord)) ||
      (compactWord.length >= 3 && compactClue.includes(compactWord))
    ) {
      throw new UndercoverEngineError('CLUE_CONTAINS_SECRET');
    }
  }

  const nextClues = [
    ...session.clues,
    { playerJid: current.jid, playerName: current.name, clue },
  ];
  const nextTurnIndex = session.clueTurnIndex + 1;
  const enteredVoting = nextTurnIndex >= session.clueOrder.length;

  return {
    enteredVoting,
    session: {
      ...session,
      clues: nextClues,
      clueTurnIndex: nextTurnIndex,
      phase: enteredVoting ? 'VOTING_PHASE' : 'CLUE_PHASE',
      votes: enteredVoting ? {} : session.votes,
      updatedAt: now,
    },
  };
}

export function skipCurrentUndercoverClue(
  session: UndercoverSession,
  now = Date.now(),
): { session: UndercoverSession; skippedPlayer: UndercoverPlayer | undefined; enteredVoting: boolean } {
  if (session.phase !== 'CLUE_PHASE') {
    throw new UndercoverEngineError('NOT_IN_CLUE_PHASE');
  }
  const skippedPlayer = getCurrentCluePlayer(session);
  const nextClues = skippedPlayer
    ? [
        ...session.clues,
        { playerJid: skippedPlayer.jid, playerName: skippedPlayer.name, clue: '(Melewatkan giliran)' },
      ]
    : session.clues;
  const nextTurnIndex = session.clueTurnIndex + 1;
  const enteredVoting = nextTurnIndex >= session.clueOrder.length;

  return {
    skippedPlayer,
    enteredVoting,
    session: {
      ...session,
      clues: nextClues,
      clueTurnIndex: nextTurnIndex,
      phase: enteredVoting ? 'VOTING_PHASE' : 'CLUE_PHASE',
      votes: enteredVoting ? {} : session.votes,
      updatedAt: now,
    },
  };
}

export function submitUndercoverVote(
  session: UndercoverSession,
  voterJid: string,
  targetNumber: number,
  now = Date.now(),
): { session: UndercoverSession; target: UndercoverPlayer; allAliveVoted: boolean } {
  if (session.phase !== 'VOTING_PHASE') {
    throw new UndercoverEngineError('NOT_IN_VOTING_PHASE');
  }
  const alive = getAlivePlayers(session);
  const voter = alive.find((p) => p.jid === voterJid);
  if (!voter) {
    throw new UndercoverEngineError('PLAYER_NOT_ALIVE');
  }

  const target = alive[targetNumber - 1];
  if (!target) {
    throw new UndercoverEngineError('INVALID_VOTE_TARGET');
  }
  if (target.jid === voterJid) {
    throw new UndercoverEngineError('CANNOT_VOTE_SELF');
  }

  const nextVotes = { ...session.votes, [voterJid]: target.jid };
  const allAliveVoted = alive.every((p) => Boolean(nextVotes[p.jid]));

  return {
    target,
    allAliveVoted,
    session: {
      ...session,
      votes: nextVotes,
      updatedAt: now,
    },
  };
}

export function checkUndercoverWinCondition(
  players: UndercoverPlayer[],
): UndercoverFaction | undefined {
  const alive = players.filter((p) => p.alive);
  const aliveCivilians = alive.filter((p) => p.role === 'civilian').length;
  const aliveUndercovers = alive.filter((p) => p.role === 'undercover').length;
  const aliveMrWhite = alive.filter((p) => p.role === 'mr_white').length;

  if (aliveUndercovers === 0 && aliveMrWhite === 0) {
    return 'civilian';
  }
  if (aliveUndercovers > 0 && aliveMrWhite === 0 && aliveUndercovers >= aliveCivilians) {
    return 'undercover';
  }
  if (alive.length <= 2 && aliveUndercovers > 0) {
    return 'undercover';
  }
  if (alive.length <= 2 && aliveMrWhite > 0 && aliveUndercovers === 0) {
    return 'mr_white';
  }
  return undefined;
}

export type ResolveVotingResult =
  | { outcome: 'tie'; session: UndercoverSession }
  | { outcome: 'draw_timeout'; session: UndercoverSession }
  | {
      outcome: 'mr_white_chance';
      eliminated: UndercoverPlayer;
      session: UndercoverSession;
    }
  | {
      outcome: 'eliminated_continue';
      eliminated: UndercoverPlayer;
      session: UndercoverSession;
    }
  | {
      outcome: 'finished';
      eliminated: UndercoverPlayer;
      winningFaction: UndercoverFaction;
      session: UndercoverSession;
    };

export function resolveUndercoverVoting(
  session: UndercoverSession,
  rng: () => number = Math.random,
  now = Date.now(),
): ResolveVotingResult {
  if (session.phase !== 'VOTING_PHASE') {
    throw new UndercoverEngineError('NOT_IN_VOTING_PHASE');
  }

  const counts = new Map<string, number>();
  for (const targetJid of Object.values(session.votes)) {
    counts.set(targetJid, (counts.get(targetJid) ?? 0) + 1);
  }

  let maxVotes = 0;
  let topCandidates: string[] = [];
  for (const [jid, count] of counts.entries()) {
    if (count > maxVotes) {
      maxVotes = count;
      topCandidates = [jid];
    } else if (count === maxVotes) {
      topCandidates.push(jid);
    }
  }

  if (maxVotes === 0 || topCandidates.length !== 1) {
    const nextTies = (session.consecutiveTies ?? 0) + 1;
    if (nextTies >= MAX_CONSECUTIVE_TIES) {
      return {
        outcome: 'draw_timeout',
        session: {
          ...session,
          phase: 'FINISHED',
          consecutiveTies: nextTies,
          votes: {},
          updatedAt: now,
        },
      };
    }
    const nextRoundSession: UndercoverSession = {
      ...session,
      phase: 'CLUE_PHASE',
      round: session.round + 1,
      consecutiveTies: nextTies,
      clueOrder: buildClueOrder(
        session.players,
        rng,
        getEffectiveUndercoverRules(session).allowMrWhiteFirst,
      ),
      clueTurnIndex: 0,
      clues: [],
      votes: {},
      updatedAt: now,
    };
    return { outcome: 'tie', session: nextRoundSession };
  }

  const eliminatedJid = topCandidates[0];
  const updatedPlayers = session.players.map((p) =>
    p.jid === eliminatedJid ? { ...p, alive: false } : p,
  );
  const eliminated = updatedPlayers.find((p) => p.jid === eliminatedJid)!;

  if (eliminated.role === 'mr_white') {
    return {
      outcome: 'mr_white_chance',
      eliminated,
      session: {
        ...session,
        players: updatedPlayers,
        phase: 'MR_WHITE_GUESS',
        consecutiveTies: 0,
        pendingMrWhiteJid: eliminated.jid,
        votes: {},
        updatedAt: now,
      },
    };
  }

  const winner = checkUndercoverWinCondition(updatedPlayers);
  if (winner) {
    return {
      outcome: 'finished',
      eliminated,
      winningFaction: winner,
      session: {
        ...session,
        players: updatedPlayers,
        phase: 'FINISHED',
        winningFaction: winner,
        votes: {},
        updatedAt: now,
      },
    };
  }

  return {
    outcome: 'eliminated_continue',
    eliminated,
    session: {
      ...session,
      players: updatedPlayers,
      phase: 'CLUE_PHASE',
      round: session.round + 1,
      clueOrder: buildClueOrder(
        updatedPlayers,
        rng,
        getEffectiveUndercoverRules(session).allowMrWhiteFirst,
      ),
      clueTurnIndex: 0,
      clues: [],
      votes: {},
      updatedAt: now,
    },
  };
}

export function submitMrWhiteGuess(
  session: UndercoverSession,
  playerJid: string,
  rawGuess: string,
  rng: () => number = Math.random,
  now = Date.now(),
): {
  correct: boolean;
  winningFaction?: UndercoverFaction;
  session: UndercoverSession;
} {
  if (
    session.phase !== 'MR_WHITE_GUESS' ||
    session.pendingMrWhiteJid !== playerJid
  ) {
    throw new UndercoverEngineError('NOT_MR_WHITE_TURN');
  }

  const civilianWord = session.wordPair?.civilianWord ?? '';
  const correct =
    Boolean(civilianWord) &&
    normalizeText(rawGuess) === normalizeText(civilianWord);

  if (correct) {
    return {
      correct: true,
      winningFaction: 'mr_white',
      session: {
        ...session,
        phase: 'FINISHED',
        pendingMrWhiteJid: undefined,
        winningFaction: 'mr_white',
        updatedAt: now,
      },
    };
  }

  const winner = checkUndercoverWinCondition(session.players);
  if (winner) {
    return {
      correct: false,
      winningFaction: winner,
      session: {
        ...session,
        phase: 'FINISHED',
        pendingMrWhiteJid: undefined,
        winningFaction: winner,
        updatedAt: now,
      },
    };
  }

  return {
    correct: false,
    session: {
      ...session,
      phase: 'CLUE_PHASE',
      round: session.round + 1,
      clueOrder: buildClueOrder(
        session.players,
        rng,
        getEffectiveUndercoverRules(session).allowMrWhiteFirst,
      ),
      clueTurnIndex: 0,
      clues: [],
      votes: {},
      pendingMrWhiteJid: undefined,
      updatedAt: now,
    },
  };
}

const LOCAL_NEUTRAL_CLUES = [
  'Cukup sering kita temui di kehidupan sehari-hari.',
  'Biasanya mudah dikenali oleh banyak orang.',
  'Cukup populer dan sering dibicarakan orang.',
  'Hampir semua orang pernah mendengar atau melihatnya.',
] as const;

export function buildLocalBotClue(
  player: UndercoverPlayer,
  session: UndercoverSession,
): string {
  const category = session.wordPair?.category ?? '';
  const idx = (session.round + session.clues.length) % LOCAL_NEUTRAL_CLUES.length;
  const safeCategory =
    category &&
    (!player.word ||
      !normalizeText(category).includes(normalizeText(player.word)))
      ? category.toLowerCase()
      : '';
  if (player.role === 'mr_white' || !safeCategory || idx % 2 === 0) {
    return LOCAL_NEUTRAL_CLUES[idx];
  }
  return `Termasuk dalam kategori ${safeCategory} yang cukup dikenal.`;
}

export function pickLocalBotVoteNumber(
  botPlayer: UndercoverPlayer,
  session: UndercoverSession,
  rng: () => number = Math.random,
): number {
  const alive = getAlivePlayers(session);
  const candidates = alive
    .map((p, idx) => ({ p, num: idx + 1 }))
    .filter((entry) => entry.p.jid !== botPlayer.jid);
  if (candidates.length === 0) return 1;
  const idx = Math.floor(rng() * candidates.length);
  return candidates[Math.min(idx, candidates.length - 1)].num;
}
