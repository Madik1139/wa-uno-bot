import { BOT_JID_PREFIX } from '../../core/botIdentity.js';
import { shuffleArray } from '../../core/utils.js';
import type {
  CangkulanAceMode,
  CangkulanDrawMode,
  CangkulanPlayer,
  CangkulanRules,
  CangkulanSession,
  CangkulanWinResult,
  PlayingCard,
  PlayingRank,
  PlayingSuit,
  TrickPlay,
  TrickResolution,
} from './types.js';

export const CANGKULAN_MIN_PLAYERS = 2;
export const CANGKULAN_MAX_PLAYERS = 6;
export const CANGKULAN_DEFAULT_HAND_SIZE = 5;

export const DEFAULT_CANGKULAN_RULES: Readonly<CangkulanRules> = {
  initialHandSize: CANGKULAN_DEFAULT_HAND_SIZE,
  drawMode: 'until_match',
  aceMode: 'high',
  turnTimeoutSec: 45,
};

export function getEffectiveCangkulanRules(
  source?: Partial<CangkulanRules> | Pick<CangkulanSession, 'rules'> | null,
): CangkulanRules {
  const partial: Partial<CangkulanRules> =
    source && 'rules' in source
      ? (source.rules ?? {})
      : ((source as Partial<CangkulanRules> | null) ?? {});
  const initialHandSize =
    typeof partial.initialHandSize === 'number' &&
    Number.isInteger(partial.initialHandSize) &&
    partial.initialHandSize >= 5 &&
    partial.initialHandSize <= 7
      ? partial.initialHandSize
      : DEFAULT_CANGKULAN_RULES.initialHandSize;
  const drawMode: CangkulanDrawMode =
    partial.drawMode === 'max3' || partial.drawMode === 'one'
      ? partial.drawMode
      : 'until_match';
  const aceMode: CangkulanAceMode =
    partial.aceMode === 'low' ? 'low' : 'high';
  const turnTimeoutSec =
    typeof partial.turnTimeoutSec === 'number' &&
    Number.isInteger(partial.turnTimeoutSec) &&
    partial.turnTimeoutSec >= 30 &&
    partial.turnTimeoutSec <= 120
      ? partial.turnTimeoutSec
      : DEFAULT_CANGKULAN_RULES.turnTimeoutSec;
  return { initialHandSize, drawMode, aceMode, turnTimeoutSec };
}

export function updateCangkulanRules(
  current: CangkulanRules,
  patch: Partial<CangkulanRules>,
): CangkulanRules {
  return getEffectiveCangkulanRules({ ...current, ...patch });
}

export function getCangkulanRankStrength(
  rank: PlayingRank,
  aceMode: CangkulanAceMode = 'high',
): number {
  if (aceMode === 'low' && rank === 'A') return 1;
  return RANK_STRENGTH[rank];
}

export const PLAYING_SUITS: readonly PlayingSuit[] = [
  'spades',
  'hearts',
  'clubs',
  'diamonds',
] as const;

export const PLAYING_RANKS: readonly PlayingRank[] = [
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  'J',
  'Q',
  'K',
  'A',
] as const;

export const RANK_STRENGTH: Record<PlayingRank, number> = {
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
};

const SUIT_ORDER: Record<PlayingSuit, number> = {
  spades: 0,
  hearts: 1,
  clubs: 2,
  diamonds: 3,
};

export type CangkulanErrorCode =
  | 'INVALID_PHASE'
  | 'ALREADY_JOINED'
  | 'ROOM_FULL'
  | 'NOT_ENOUGH_PLAYERS'
  | 'PLAYER_NOT_FOUND'
  | 'NOT_YOUR_TURN'
  | 'CARD_NOT_FOUND'
  | 'MUST_FOLLOW_SUIT'
  | 'HAS_MATCHING_SUIT'
  | 'CANNOT_DRAW_ON_LEAD';

export class CangkulanEngineError extends Error {
  readonly code: CangkulanErrorCode;
  readonly card?: PlayingCard;

  constructor(code: CangkulanErrorCode, message?: string, card?: PlayingCard) {
    super(message ?? code);
    this.name = 'CangkulanEngineError';
    this.code = code;
    this.card = card;
  }
}

const BOT_NAMES = [
  'Bot Sekop',
  'Bot Hati',
  'Bot Keriting',
  'Bot Wajik',
  'Bot As',
  'Bot Raja',
] as const;

export function createStandardDeck(): PlayingCard[] {
  const deck: PlayingCard[] = [];
  for (const suit of PLAYING_SUITS) {
    for (const rank of PLAYING_RANKS) {
      deck.push({ id: `${suit}_${rank}`, suit, rank });
    }
  }
  return deck;
}

export function shuffleCards<T>(
  items: readonly T[],
  rng: () => number = Math.random,
): T[] {
  return shuffleArray(items, rng);
}

export function sortPlayingHand(
  hand: readonly PlayingCard[],
  aceMode: CangkulanAceMode = 'high',
): PlayingCard[] {
  return [...hand].sort((a, b) => {
    const suitDiff = SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit];
    if (suitDiff !== 0) return suitDiff;
    return (
      getCangkulanRankStrength(a.rank, aceMode) -
      getCangkulanRankStrength(b.rank, aceMode)
    );
  });
}

export function getLegalCangkulanCards(
  session: Pick<CangkulanSession, 'activeSuit'>,
  hand: readonly PlayingCard[],
): PlayingCard[] {
  if (session.activeSuit === null) {
    return [...hand];
  }
  return hand.filter((c) => c.suit === session.activeSuit);
}

export function getCurrentTrickLeaderPlay(
  trickPlays: readonly TrickPlay[],
  aceMode: CangkulanAceMode = 'high',
): TrickPlay | undefined {
  if (trickPlays.length === 0) return undefined;
  let best = trickPlays[0];
  for (let i = 1; i < trickPlays.length; i++) {
    if (
      getCangkulanRankStrength(trickPlays[i].card.rank, aceMode) >
      getCangkulanRankStrength(best.card.rank, aceMode)
    ) {
      best = trickPlays[i];
    }
  }
  return best;
}

export function createCangkulanLobby(
  groupJid: string,
  hostJid: string,
  hostName: string,
  initialHandSize?: number,
  now = Date.now(),
  rules?: Partial<CangkulanRules>,
): CangkulanSession {
  const effectiveRules = getEffectiveCangkulanRules(rules);
  const clampedHandSize =
    initialHandSize !== undefined
      ? Math.max(5, Math.min(7, Math.floor(initialHandSize)))
      : effectiveRules.initialHandSize;
  const finalRules: CangkulanRules = {
    ...effectiveRules,
    initialHandSize: clampedHandSize,
  };
  return {
    groupJid,
    hostJid,
    phase: 'LOBBY',
    initialHandSize: clampedHandSize,
    players: [
      {
        jid: hostJid,
        name: hostName,
        isBot: false,
        hand: [],
      },
    ],
    drawPile: [],
    discardPile: [],
    activeSuit: null,
    trickNumber: 1,
    trickPlays: [],
    trickSkippedJids: [],
    turnIndex: 0,
    turnCount: 0,
    rules: finalRules,
    isProcessing: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function joinCangkulanLobby(
  session: CangkulanSession,
  playerJid: string,
  playerName: string,
  isBot = false,
  now = Date.now(),
): CangkulanSession {
  if (session.phase !== 'LOBBY') {
    throw new CangkulanEngineError('INVALID_PHASE');
  }
  if (session.players.some((p) => p.jid === playerJid)) {
    throw new CangkulanEngineError('ALREADY_JOINED');
  }
  if (session.players.length >= CANGKULAN_MAX_PLAYERS) {
    throw new CangkulanEngineError('ROOM_FULL');
  }
  return {
    ...session,
    players: [
      ...session.players,
      { jid: playerJid, name: playerName, isBot, hand: [] },
    ],
    updatedAt: now,
  };
}

export function addCangkulanBots(
  session: CangkulanSession,
  count: number,
  now = Date.now(),
): { session: CangkulanSession; addedNames: string[] } {
  if (session.phase !== 'LOBBY') {
    throw new CangkulanEngineError('INVALID_PHASE');
  }
  let current = session;
  const addedNames: string[] = [];

  for (let i = 0; i < count; i++) {
    if (current.players.length >= CANGKULAN_MAX_PLAYERS) break;
    const existingBotCount = current.players.filter((p) => p.isBot).length;
    const idx = existingBotCount + 1;
    const name = BOT_NAMES[(idx - 1) % BOT_NAMES.length] ?? `Bot Remi ${idx}`;
    const jid = `${BOT_JID_PREFIX}cangkulan_${idx}_${now}@bot`;
    current = joinCangkulanLobby(current, jid, name, true, now);
    addedNames.push(name);
  }

  return { session: current, addedNames };
}

export function removeCangkulanBot(
  session: CangkulanSession,
  now = Date.now(),
): { session: CangkulanSession; removedName: string | null } {
  if (session.phase !== 'LOBBY') {
    throw new CangkulanEngineError('INVALID_PHASE');
  }
  for (let i = session.players.length - 1; i >= 0; i--) {
    if (session.players[i].isBot) {
      const removedName = session.players[i].name;
      const players = session.players.filter((_, idx) => idx !== i);
      return {
        session: { ...session, players, updatedAt: now },
        removedName,
      };
    }
  }
  return { session, removedName: null };
}

export function startCangkulanGame(
  session: CangkulanSession,
  rng: () => number = Math.random,
  now = Date.now(),
): CangkulanSession {
  if (session.phase !== 'LOBBY') {
    throw new CangkulanEngineError('INVALID_PHASE');
  }
  if (session.players.length < CANGKULAN_MIN_PLAYERS) {
    throw new CangkulanEngineError('NOT_ENOUGH_PLAYERS');
  }

  const deck = shuffleCards(createStandardDeck(), rng);
  let cursor = 0;
  const players: CangkulanPlayer[] = session.players.map((p) => {
    const hand = sortPlayingHand(
      deck.slice(cursor, cursor + session.initialHandSize),
    );
    cursor += session.initialHandSize;
    return { ...p, hand };
  });

  const remaining = deck.slice(cursor);
  const openingCard = remaining.pop()!;

  return {
    ...session,
    phase: 'PLAYING',
    players,
    drawPile: remaining,
    discardPile: [openingCard],
    openingCard,
    activeSuit: openingCard.suit,
    trickNumber: 1,
    trickPlays: [],
    trickSkippedJids: [],
    turnIndex: 0,
    turnCount: 0,
    lastTrickResolution: undefined,
    winResult: undefined,
    updatedAt: now,
  };
}

function buildStandings(players: readonly CangkulanPlayer[]) {
  return [...players]
    .map((p) => ({
      jid: p.jid,
      name: p.name,
      cardsLeft: p.hand.length,
    }))
    .sort((a, b) => a.cardsLeft - b.cardsLeft);
}

function resolveTrickIfComplete(
  session: CangkulanSession,
  now: number,
): { session: CangkulanSession; resolvedTrick?: TrickResolution; trickReset?: boolean } {
  const actedCount = session.trickPlays.length + session.trickSkippedJids.length;
  if (actedCount < session.players.length) {
    return { session };
  }

  // Edge case: Round 1 opening suit had 0 plays because drawPile exhausted and everyone skipped
  if (session.trickPlays.length === 0) {
    return {
      session: {
        ...session,
        activeSuit: null,
        trickNumber: session.trickNumber + 1,
        trickPlays: [],
        trickSkippedJids: [],
        turnIndex: 0,
        updatedAt: now,
      },
      trickReset: true,
    };
  }

  const rules = getEffectiveCangkulanRules(session);
  const winningPlay = getCurrentTrickLeaderPlay(session.trickPlays, rules.aceMode)!;
  const winnerIdx = session.players.findIndex((p) => p.jid === winningPlay.playerJid);
  const nextTurnIndex = winnerIdx >= 0 ? winnerIdx : 0;

  const resolution: TrickResolution = {
    trickNumber: session.trickNumber,
    suit: session.activeSuit ?? winningPlay.card.suit,
    winnerJid: winningPlay.playerJid,
    winnerName: winningPlay.playerName,
    winningCard: winningPlay.card,
    plays: [...session.trickPlays],
  };

  return {
    session: {
      ...session,
      discardPile: [
        ...session.discardPile,
        ...session.trickPlays.map((tp) => tp.card),
      ],
      activeSuit: null,
      trickNumber: session.trickNumber + 1,
      trickPlays: [],
      trickSkippedJids: [],
      turnIndex: nextTurnIndex,
      lastTrickResolution: resolution,
      updatedAt: now,
    },
    resolvedTrick: resolution,
  };
}

export interface PlayCangkulanResult {
  session: CangkulanSession;
  playedCard: PlayingCard;
  ledNewSuit: boolean;
  resolvedTrick?: TrickResolution;
  finished: boolean;
}

export function playCangkulanCard(
  session: CangkulanSession,
  playerJid: string,
  selector: { index: number } | { rank: PlayingRank; suit: PlayingSuit },
  now = Date.now(),
): PlayCangkulanResult {
  if (session.phase !== 'PLAYING') {
    throw new CangkulanEngineError('INVALID_PHASE');
  }
  const currentPlayer = session.players[session.turnIndex];
  if (!currentPlayer || currentPlayer.jid !== playerJid) {
    throw new CangkulanEngineError('NOT_YOUR_TURN');
  }

  let cardIdx = -1;
  if ('index' in selector) {
    cardIdx = selector.index - 1;
    if (cardIdx < 0 || cardIdx >= currentPlayer.hand.length) {
      throw new CangkulanEngineError('CARD_NOT_FOUND');
    }
  } else {
    cardIdx = currentPlayer.hand.findIndex(
      (c) => c.rank === selector.rank && c.suit === selector.suit,
    );
    if (cardIdx === -1) {
      throw new CangkulanEngineError('CARD_NOT_FOUND');
    }
  }

  const card = currentPlayer.hand[cardIdx];
  const ledNewSuit = session.activeSuit === null;

  if (session.activeSuit !== null && card.suit !== session.activeSuit) {
    throw new CangkulanEngineError('MUST_FOLLOW_SUIT', undefined, card);
  }

  const nextSuit = session.activeSuit ?? card.suit;
  const nextHand = currentPlayer.hand.filter((_, i) => i !== cardIdx);
  const nextPlayers = session.players.map((p, i) =>
    i === session.turnIndex ? { ...p, hand: nextHand } : p,
  );
  const nextTrickPlays: TrickPlay[] = [
    ...session.trickPlays,
    { playerJid: currentPlayer.jid, playerName: currentPlayer.name, card },
  ];

  // Immediate win when hand reaches 0 cards
  if (nextHand.length === 0) {
    const standings = buildStandings(nextPlayers);
    const opponentCards = standings
      .filter((s) => s.jid !== currentPlayer.jid)
      .reduce((acc, s) => acc + s.cardsLeft, 0);
    const winResult: CangkulanWinResult = {
      reason: 'empty_hand',
      winnerJid: currentPlayer.jid,
      winnerName: currentPlayer.name,
      pointsAwarded: 50 + opponentCards * 10,
      standings,
    };
    return {
      session: {
        ...session,
        phase: 'FINISHED',
        players: nextPlayers,
        activeSuit: nextSuit,
        trickPlays: nextTrickPlays,
        turnCount: session.turnCount + 1,
        winResult,
        updatedAt: now,
      },
      playedCard: card,
      ledNewSuit,
      finished: true,
    };
  }

  const nextTurnIndex = (session.turnIndex + 1) % nextPlayers.length;
  const intermediate: CangkulanSession = {
    ...session,
    players: nextPlayers,
    activeSuit: nextSuit,
    trickPlays: nextTrickPlays,
    turnIndex: nextTurnIndex,
    turnCount: session.turnCount + 1,
    updatedAt: now,
  };

  const resolved = resolveTrickIfComplete(intermediate, now);

  return {
    session: resolved.session,
    playedCard: card,
    ledNewSuit,
    resolvedTrick: resolved.resolvedTrick,
    finished: false,
  };
}

export interface CangkulDrawOrPassResult {
  session: CangkulanSession;
  action: 'drew_matching' | 'passed';
  drawnCards: PlayingCard[];
  matchedCard?: PlayingCard;
  resolvedTrick?: TrickResolution;
  trickReset?: boolean;
}

/**
 * When a player does not hold a card of `activeSuit`:
 * - Draws from `drawPile` until a card of `activeSuit` is drawn or `drawPile` is empty.
 * - If a matching card is drawn, keeps turn on the player so they can play it.
 * - If `drawPile` is empty (or exhausted without a match), skips this player for the current trick.
 */
export function cangkulDrawOrPass(
  session: CangkulanSession,
  playerJid: string,
  now = Date.now(),
): CangkulDrawOrPassResult {
  if (session.phase !== 'PLAYING') {
    throw new CangkulanEngineError('INVALID_PHASE');
  }
  const currentPlayer = session.players[session.turnIndex];
  if (!currentPlayer || currentPlayer.jid !== playerJid) {
    throw new CangkulanEngineError('NOT_YOUR_TURN');
  }
  if (session.activeSuit === null) {
    throw new CangkulanEngineError('CANNOT_DRAW_ON_LEAD');
  }
  if (getLegalCangkulanCards(session, currentPlayer.hand).length > 0) {
    throw new CangkulanEngineError('HAS_MATCHING_SUIT');
  }

  const rules = getEffectiveCangkulanRules(session);
  const maxDraws =
    rules.drawMode === 'one' ? 1 : rules.drawMode === 'max3' ? 3 : Infinity;
  const drawPile = [...session.drawPile];
  const hand = [...currentPlayer.hand];
  const drawnCards: PlayingCard[] = [];
  let matchedCard: PlayingCard | undefined;

  while (drawPile.length > 0 && drawnCards.length < maxDraws) {
    const drawn = drawPile.pop()!;
    drawnCards.push(drawn);
    hand.push(drawn);
    if (drawn.suit === session.activeSuit) {
      matchedCard = drawn;
      break;
    }
  }

  const sortedHand = sortPlayingHand(hand);
  const nextPlayers = session.players.map((p, i) =>
    i === session.turnIndex ? { ...p, hand: sortedHand } : p,
  );

  if (matchedCard) {
    return {
      session: {
        ...session,
        players: nextPlayers,
        drawPile,
        updatedAt: now,
      },
      action: 'drew_matching',
      drawnCards,
      matchedCard,
    };
  }

  const nextSkipped = [...session.trickSkippedJids, currentPlayer.jid];
  const nextTurnIndex = (session.turnIndex + 1) % nextPlayers.length;
  const intermediate: CangkulanSession = {
    ...session,
    players: nextPlayers,
    drawPile,
    trickSkippedJids: nextSkipped,
    turnIndex: nextTurnIndex,
    turnCount: session.turnCount + 1,
    updatedAt: now,
  };

  const resolved = resolveTrickIfComplete(intermediate, now);

  return {
    session: resolved.session,
    action: 'passed',
    drawnCards,
    resolvedTrick: resolved.resolvedTrick,
    trickReset: resolved.trickReset,
  };
}

export function leaveCangkulanSession(
  session: CangkulanSession,
  playerJid: string,
  now = Date.now(),
): {
  session: CangkulanSession;
  dissolved: boolean;
  forfeitWinner?: CangkulanWinResult;
  resolvedTrick?: TrickResolution;
} {
  const idx = session.players.findIndex((p) => p.jid === playerJid);
  if (idx === -1) {
    throw new CangkulanEngineError('PLAYER_NOT_FOUND');
  }

  const remaining = session.players.filter((p) => p.jid !== playerJid);
  const humanRemaining = remaining.filter((p) => !p.isBot);

  if (session.phase === 'LOBBY') {
    if (humanRemaining.length === 0) {
      return {
        session: { ...session, players: remaining, phase: 'FINISHED', updatedAt: now },
        dissolved: true,
      };
    }
    const nextHost =
      session.hostJid === playerJid ? humanRemaining[0].jid : session.hostJid;
    return {
      session: { ...session, players: remaining, hostJid: nextHost, updatedAt: now },
      dissolved: false,
    };
  }

  if (session.phase !== 'PLAYING') {
    throw new CangkulanEngineError('INVALID_PHASE');
  }

  if (humanRemaining.length === 0) {
    return {
      session: { ...session, players: remaining, phase: 'FINISHED', updatedAt: now },
      dissolved: true,
    };
  }

  if (remaining.length === 1) {
    const winner = remaining[0];
    const winResult: CangkulanWinResult = {
      reason: 'forfeit',
      winnerJid: winner.jid,
      winnerName: winner.name,
      pointsAwarded: 50,
      standings: [{ jid: winner.jid, name: winner.name, cardsLeft: winner.hand.length }],
    };
    return {
      session: {
        ...session,
        players: remaining,
        turnIndex: 0,
        phase: 'FINISHED',
        winResult,
        updatedAt: now,
      },
      dissolved: false,
      forfeitWinner: winResult,
    };
  }

  let nextTurnIndex = session.turnIndex;
  if (idx < session.turnIndex) {
    nextTurnIndex = session.turnIndex - 1;
  } else if (nextTurnIndex >= remaining.length) {
    nextTurnIndex = 0;
  }

  const nextHost =
    session.hostJid === playerJid ? humanRemaining[0].jid : session.hostJid;
  const filteredPlays = session.trickPlays.filter((tp) => tp.playerJid !== playerJid);
  const filteredSkipped = session.trickSkippedJids.filter((jid) => jid !== playerJid);

  const intermediate: CangkulanSession = {
    ...session,
    players: remaining,
    hostJid: nextHost,
    trickPlays: filteredPlays,
    trickSkippedJids: filteredSkipped,
    turnIndex: nextTurnIndex,
    updatedAt: now,
  };

  const resolved = resolveTrickIfComplete(intermediate, now);

  return {
    session: resolved.session,
    dissolved: false,
    resolvedTrick: resolved.resolvedTrick,
  };
}

export function pickCangkulanBotCardIndex(
  session: CangkulanSession,
  player: CangkulanPlayer,
): number | null {
  const legal = getLegalCangkulanCards(session, player.hand);
  if (legal.length === 0) return null;

  const aceMode = getEffectiveCangkulanRules(session).aceMode;
  let chosen: PlayingCard;
  if (session.activeSuit === null) {
    // Leading a new trick: pick highest card from the suit we hold most cards in
    const counts = new Map<PlayingSuit, number>();
    for (const c of player.hand) {
      counts.set(c.suit, (counts.get(c.suit) ?? 0) + 1);
    }
    const sorted = [...legal].sort((a, b) => {
      const countDiff = (counts.get(b.suit) ?? 0) - (counts.get(a.suit) ?? 0);
      if (countDiff !== 0) return countDiff;
      return (
        getCangkulanRankStrength(b.rank, aceMode) -
        getCangkulanRankStrength(a.rank, aceMode)
      );
    });
    chosen = sorted[0];
  } else {
    const currentHigh = getCurrentTrickLeaderPlay(session.trickPlays, aceMode);
    const sortedAsc = [...legal].sort(
      (a, b) =>
        getCangkulanRankStrength(a.rank, aceMode) -
        getCangkulanRankStrength(b.rank, aceMode),
    );
    if (!currentHigh) {
      // First to play on Round 1 opening suit: play high card to try to take control
      chosen = sortedAsc[sortedAsc.length - 1];
    } else {
      const beatingCards = sortedAsc.filter(
        (c) =>
          getCangkulanRankStrength(c.rank, aceMode) >
          getCangkulanRankStrength(currentHigh.card.rank, aceMode),
      );
      // Beat with the cheapest winning card if available; otherwise shed lowest card
      chosen = beatingCards.length > 0 ? beatingCards[0] : sortedAsc[0];
    }
  }

  const idx = player.hand.findIndex((c) => c.id === chosen.id);
  return idx >= 0 ? idx + 1 : 1;
}
