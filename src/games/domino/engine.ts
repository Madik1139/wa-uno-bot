import { BOT_JID_PREFIX } from '../../core/botIdentity.js';
import { shuffleArray } from '../../core/utils.js';
import type {
  DominoDrawMode,
  DominoFirstTurnMode,
  DominoPlayer,
  DominoRules,
  DominoSession,
  DominoSide,
  DominoTile,
  DominoWinResult,
} from './types.js';

export const DOMINO_MIN_PLAYERS = 2;
export const DOMINO_MAX_PLAYERS = 4;
export const DOMINO_TILES_PER_PLAYER = 7;

export const DEFAULT_DOMINO_RULES: Readonly<DominoRules> = {
  drawMode: 'until_match',
  initialHandSize: DOMINO_TILES_PER_PLAYER,
  firstTurn: 'double',
  turnTimeoutSec: 45,
};

export function getEffectiveDominoRules(
  source?: Partial<DominoRules> | Pick<DominoSession, 'rules'> | null,
): DominoRules {
  const partial: Partial<DominoRules> =
    source && 'rules' in source ? (source.rules ?? {}) : ((source as Partial<DominoRules> | null) ?? {});
  const drawMode: DominoDrawMode =
    partial.drawMode === 'one' || partial.drawMode === 'pass'
      ? partial.drawMode
      : 'until_match';
  const initialHandSize =
    typeof partial.initialHandSize === 'number' &&
    Number.isInteger(partial.initialHandSize) &&
    partial.initialHandSize >= 5 &&
    partial.initialHandSize <= 7
      ? partial.initialHandSize
      : DEFAULT_DOMINO_RULES.initialHandSize;
  const firstTurn: DominoFirstTurnMode =
    partial.firstTurn === 'random' ? 'random' : 'double';
  const turnTimeoutSec =
    typeof partial.turnTimeoutSec === 'number' &&
    Number.isInteger(partial.turnTimeoutSec) &&
    partial.turnTimeoutSec >= 30 &&
    partial.turnTimeoutSec <= 120
      ? partial.turnTimeoutSec
      : DEFAULT_DOMINO_RULES.turnTimeoutSec;
  return { drawMode, initialHandSize, firstTurn, turnTimeoutSec };
}

export function updateDominoRules(
  current: DominoRules,
  patch: Partial<DominoRules>,
): DominoRules {
  return getEffectiveDominoRules({ ...current, ...patch });
}

export type DominoErrorCode =
  | 'INVALID_PHASE'
  | 'ALREADY_JOINED'
  | 'ROOM_FULL'
  | 'NOT_ENOUGH_PLAYERS'
  | 'PLAYER_NOT_FOUND'
  | 'NOT_YOUR_TURN'
  | 'TILE_NOT_FOUND'
  | 'TILE_NOT_PLAYABLE'
  | 'INVALID_SIDE'
  | 'NEED_SIDE_CHOICE'
  | 'HAS_PLAYABLE_TILE';

export class DominoEngineError extends Error {
  readonly code: DominoErrorCode;
  readonly tile?: DominoTile;

  constructor(code: DominoErrorCode, message?: string, tile?: DominoTile) {
    super(message ?? code);
    this.name = 'DominoEngineError';
    this.code = code;
    this.tile = tile;
  }
}

const BOT_NAMES = ['Bot Gaple', 'Bot Balak', 'Bot Pips', 'Bot Meja'] as const;

export function createDominoDeck(): DominoTile[] {
  const tiles: DominoTile[] = [];
  for (let left = 0; left <= 6; left++) {
    for (let right = left; right <= 6; right++) {
      tiles.push({ id: `${left}-${right}`, left, right });
    }
  }
  return tiles;
}

export function shuffleTiles<T>(items: readonly T[], rng: () => number = Math.random): T[] {
  return shuffleArray(items, rng);
}

export function tilePipSum(tile: DominoTile): number {
  return tile.left + tile.right;
}

export function handPipSum(hand: readonly DominoTile[]): number {
  return hand.reduce((acc, t) => acc + t.left + t.right, 0);
}

export function sortDominoHand(hand: readonly DominoTile[]): DominoTile[] {
  return [...hand].sort((a, b) => {
    const aIsDouble = a.left === a.right ? 1 : 0;
    const bIsDouble = b.left === b.right ? 1 : 0;
    if (aIsDouble !== bIsDouble) return bIsDouble - aIsDouble;
    const sumDiff = tilePipSum(b) - tilePipSum(a);
    if (sumDiff !== 0) return sumDiff;
    return b.right - a.right || b.left - a.left;
  });
}

export function getMatchingSides(
  session: Pick<DominoSession, 'board' | 'leftEnd' | 'rightEnd'>,
  tile: DominoTile,
): DominoSide[] {
  if (session.board.length === 0 || session.leftEnd === null || session.rightEnd === null) {
    return ['left'];
  }
  const sides: DominoSide[] = [];
  if (tile.left === session.leftEnd || tile.right === session.leftEnd) {
    sides.push('left');
  }
  if (tile.left === session.rightEnd || tile.right === session.rightEnd) {
    sides.push('right');
  }
  return sides;
}

export function getPlayableTiles(
  session: Pick<DominoSession, 'board' | 'leftEnd' | 'rightEnd'>,
  hand: readonly DominoTile[],
): DominoTile[] {
  return hand.filter((t) => getMatchingSides(session, t).length > 0);
}

export function createDominoLobby(
  groupJid: string,
  hostJid: string,
  hostName: string,
  now = Date.now(),
  rules?: Partial<DominoRules>,
): DominoSession {
  return {
    groupJid,
    hostJid,
    phase: 'LOBBY',
    players: [
      {
        jid: hostJid,
        name: hostName,
        isBot: false,
        hand: [],
      },
    ],
    boneyard: [],
    board: [],
    leftEnd: null,
    rightEnd: null,
    turnIndex: 0,
    turnCount: 0,
    consecutivePasses: 0,
    rules: getEffectiveDominoRules(rules),
    isProcessing: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function joinDominoLobby(
  session: DominoSession,
  playerJid: string,
  playerName: string,
  isBot = false,
  now = Date.now(),
): DominoSession {
  if (session.phase !== 'LOBBY') {
    throw new DominoEngineError('INVALID_PHASE');
  }
  if (session.players.some((p) => p.jid === playerJid)) {
    throw new DominoEngineError('ALREADY_JOINED');
  }
  if (session.players.length >= DOMINO_MAX_PLAYERS) {
    throw new DominoEngineError('ROOM_FULL');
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

export function addDominoBots(
  session: DominoSession,
  count: number,
  now = Date.now(),
): { session: DominoSession; addedNames: string[] } {
  if (session.phase !== 'LOBBY') {
    throw new DominoEngineError('INVALID_PHASE');
  }
  let current = session;
  const addedNames: string[] = [];

  for (let i = 0; i < count; i++) {
    if (current.players.length >= DOMINO_MAX_PLAYERS) break;
    const existingBotCount = current.players.filter((p) => p.isBot).length;
    const idx = existingBotCount + 1;
    const name = BOT_NAMES[(idx - 1) % BOT_NAMES.length] ?? `Bot Domino ${idx}`;
    const jid = `${BOT_JID_PREFIX}domino_${idx}_${now}@bot`;
    current = joinDominoLobby(current, jid, name, true, now);
    addedNames.push(name);
  }

  return { session: current, addedNames };
}

export function removeDominoBot(
  session: DominoSession,
  now = Date.now(),
): { session: DominoSession; removedName: string | null } {
  if (session.phase !== 'LOBBY') {
    throw new DominoEngineError('INVALID_PHASE');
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

export function leaveDominoSession(
  session: DominoSession,
  playerJid: string,
  now = Date.now(),
): {
  session: DominoSession;
  dissolved: boolean;
  forfeitWinner?: DominoWinResult;
} {
  const idx = session.players.findIndex((p) => p.jid === playerJid);
  if (idx === -1) {
    throw new DominoEngineError('PLAYER_NOT_FOUND');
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
    throw new DominoEngineError('INVALID_PHASE');
  }

  if (humanRemaining.length === 0) {
    return {
      session: { ...session, players: remaining, phase: 'FINISHED', updatedAt: now },
      dissolved: true,
    };
  }

  if (remaining.length === 1) {
    const winner = remaining[0];
    const winResult: DominoWinResult = {
      reason: 'forfeit',
      winnerJid: winner.jid,
      winnerName: winner.name,
      pointsAwarded: 50,
      standings: [
        {
          jid: winner.jid,
          name: winner.name,
          tilesLeft: winner.hand.length,
          pipsLeft: handPipSum(winner.hand),
        },
      ],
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

  return {
    session: {
      ...session,
      players: remaining,
      hostJid: nextHost,
      turnIndex: nextTurnIndex,
      consecutivePasses: 0,
      updatedAt: now,
    },
    dissolved: false,
  };
}

function pickStartingPlayerIndex(players: readonly DominoPlayer[]): number {
  // Highest double (6-6 down to 0-0), otherwise highest pip sum tile
  let bestIdx = 0;
  let bestDouble = -1;
  for (let i = 0; i < players.length; i++) {
    for (const tile of players[i].hand) {
      if (tile.left === tile.right && tile.left > bestDouble) {
        bestDouble = tile.left;
        bestIdx = i;
      }
    }
  }
  if (bestDouble >= 0) return bestIdx;

  let bestSum = -1;
  for (let i = 0; i < players.length; i++) {
    for (const tile of players[i].hand) {
      const sum = tilePipSum(tile);
      if (sum > bestSum) {
        bestSum = sum;
        bestIdx = i;
      }
    }
  }
  return bestIdx;
}

export function startDominoGame(
  session: DominoSession,
  rng: () => number = Math.random,
  now = Date.now(),
): DominoSession {
  if (session.phase !== 'LOBBY') {
    throw new DominoEngineError('INVALID_PHASE');
  }
  if (session.players.length < DOMINO_MIN_PLAYERS) {
    throw new DominoEngineError('NOT_ENOUGH_PLAYERS');
  }

  const rules = getEffectiveDominoRules(session);
  const shuffled = shuffleTiles(createDominoDeck(), rng);
  let cursor = 0;
  const players: DominoPlayer[] = session.players.map((p) => {
    const hand = sortDominoHand(shuffled.slice(cursor, cursor + rules.initialHandSize));
    cursor += rules.initialHandSize;
    return { ...p, hand };
  });

  const boneyard = shuffled.slice(cursor);
  const turnIndex =
    rules.firstTurn === 'random'
      ? Math.min(players.length - 1, Math.floor(rng() * players.length))
      : pickStartingPlayerIndex(players);

  return {
    ...session,
    phase: 'PLAYING',
    players,
    boneyard,
    board: [],
    leftEnd: null,
    rightEnd: null,
    turnIndex,
    turnCount: 0,
    consecutivePasses: 0,
    winResult: undefined,
    lastActionText: undefined,
    updatedAt: now,
  };
}

function buildStandings(players: readonly DominoPlayer[]) {
  return [...players]
    .map((p) => ({
      jid: p.jid,
      name: p.name,
      tilesLeft: p.hand.length,
      pipsLeft: handPipSum(p.hand),
    }))
    .sort((a, b) => a.pipsLeft - b.pipsLeft || a.tilesLeft - b.tilesLeft);
}

function isBoardDeadlocked(session: DominoSession): boolean {
  const rules = getEffectiveDominoRules(session);
  if (rules.drawMode !== 'pass' && session.boneyard.length > 0) return false;
  if (session.board.length === 0) return false;
  return session.players.every((p) => getPlayableTiles(session, p.hand).length === 0);
}

function resolveDeadlock(session: DominoSession, now: number): DominoSession {
  const standings = buildStandings(session.players);
  const winner = standings[0];
  const opponentPips = standings
    .slice(1)
    .reduce((acc, s) => acc + s.pipsLeft, 0);
  const winResult: DominoWinResult = {
    reason: 'deadlock',
    winnerJid: winner.jid,
    winnerName: winner.name,
    pointsAwarded: 50 + Math.max(0, opponentPips - winner.pipsLeft),
    standings,
  };
  return {
    ...session,
    phase: 'FINISHED',
    winResult,
    updatedAt: now,
  };
}

export interface PlayDominoResult {
  session: DominoSession;
  playedTile: DominoTile;
  placedSide: DominoSide;
  finished: boolean;
}

export function playDominoTile(
  session: DominoSession,
  playerJid: string,
  selector: { index: number } | { left: number; right: number },
  requestedSide?: DominoSide,
  now = Date.now(),
): PlayDominoResult {
  if (session.phase !== 'PLAYING') {
    throw new DominoEngineError('INVALID_PHASE');
  }
  const currentPlayer = session.players[session.turnIndex];
  if (!currentPlayer || currentPlayer.jid !== playerJid) {
    throw new DominoEngineError('NOT_YOUR_TURN');
  }

  let tileIdx = -1;
  if ('index' in selector) {
    tileIdx = selector.index - 1;
    if (tileIdx < 0 || tileIdx >= currentPlayer.hand.length) {
      throw new DominoEngineError('TILE_NOT_FOUND');
    }
  } else {
    const a = Math.min(selector.left, selector.right);
    const b = Math.max(selector.left, selector.right);
    tileIdx = currentPlayer.hand.findIndex(
      (t) => Math.min(t.left, t.right) === a && Math.max(t.left, t.right) === b,
    );
    if (tileIdx === -1) {
      throw new DominoEngineError('TILE_NOT_FOUND');
    }
  }

  const tile = currentPlayer.hand[tileIdx];
  const matchingSides = getMatchingSides(session, tile);
  if (matchingSides.length === 0) {
    throw new DominoEngineError('TILE_NOT_PLAYABLE', undefined, tile);
  }

  let chosenSide: DominoSide;
  if (session.board.length === 0) {
    chosenSide = 'left';
  } else if (matchingSides.length === 1) {
    if (requestedSide && requestedSide !== matchingSides[0]) {
      throw new DominoEngineError('INVALID_SIDE', undefined, tile);
    }
    chosenSide = matchingSides[0];
  } else {
    // Matches both ends
    if (session.leftEnd === session.rightEnd) {
      chosenSide = requestedSide ?? 'right';
    } else if (!requestedSide) {
      throw new DominoEngineError('NEED_SIDE_CHOICE', undefined, tile);
    } else {
      chosenSide = requestedSide;
    }
  }

  let nextBoard: DominoTile[];
  let nextLeftEnd: number;
  let nextRightEnd: number;

  if (session.board.length === 0) {
    const placed: DominoTile = { id: tile.id, left: tile.left, right: tile.right };
    nextBoard = [placed];
    nextLeftEnd = placed.left;
    nextRightEnd = placed.right;
  } else if (chosenSide === 'left') {
    const target = session.leftEnd!;
    const oriented: DominoTile =
      tile.right === target
        ? { id: tile.id, left: tile.left, right: tile.right }
        : { id: tile.id, left: tile.right, right: tile.left };
    nextBoard = [oriented, ...session.board];
    nextLeftEnd = oriented.left;
    nextRightEnd = session.rightEnd!;
  } else {
    const target = session.rightEnd!;
    const oriented: DominoTile =
      tile.left === target
        ? { id: tile.id, left: tile.left, right: tile.right }
        : { id: tile.id, left: tile.right, right: tile.left };
    nextBoard = [...session.board, oriented];
    nextLeftEnd = session.leftEnd!;
    nextRightEnd = oriented.right;
  }

  const nextHand = currentPlayer.hand.filter((_, i) => i !== tileIdx);
  const nextPlayers = session.players.map((p, i) =>
    i === session.turnIndex ? { ...p, hand: nextHand } : p,
  );

  // Check Domino win (hand emptied)
  if (nextHand.length === 0) {
    const standings = buildStandings(nextPlayers);
    const opponentPips = standings
      .filter((s) => s.jid !== currentPlayer.jid)
      .reduce((acc, s) => acc + s.pipsLeft, 0);
    const winResult: DominoWinResult = {
      reason: 'domino',
      winnerJid: currentPlayer.jid,
      winnerName: currentPlayer.name,
      pointsAwarded: 50 + opponentPips,
      standings,
    };
    const finishedSession: DominoSession = {
      ...session,
      phase: 'FINISHED',
      players: nextPlayers,
      board: nextBoard,
      leftEnd: nextLeftEnd,
      rightEnd: nextRightEnd,
      turnCount: session.turnCount + 1,
      consecutivePasses: 0,
      winResult,
      updatedAt: now,
    };
    return {
      session: finishedSession,
      playedTile: tile,
      placedSide: chosenSide,
      finished: true,
    };
  }

  const nextTurnIndex = (session.turnIndex + 1) % nextPlayers.length;
  let nextSession: DominoSession = {
    ...session,
    players: nextPlayers,
    board: nextBoard,
    leftEnd: nextLeftEnd,
    rightEnd: nextRightEnd,
    turnIndex: nextTurnIndex,
    turnCount: session.turnCount + 1,
    consecutivePasses: 0,
    updatedAt: now,
  };

  if (isBoardDeadlocked(nextSession)) {
    nextSession = resolveDeadlock(nextSession, now);
    return {
      session: nextSession,
      playedTile: tile,
      placedSide: chosenSide,
      finished: true,
    };
  }

  return {
    session: nextSession,
    playedTile: tile,
    placedSide: chosenSide,
    finished: false,
  };
}

export interface DrawOrPassDominoResult {
  session: DominoSession;
  action: 'drew_playable' | 'passed';
  drawnTiles: DominoTile[];
  finished: boolean;
}

/**
 * When a player has no playable tile:
 * - If boneyard has tiles, draws until a playable tile is found or boneyard empties.
 * - If a playable tile is drawn, the player keeps their turn to play it.
 * - If boneyard is empty (or exhausted without a match), the player passes turn.
 */
export function drawOrPassDomino(
  session: DominoSession,
  playerJid: string,
  now = Date.now(),
): DrawOrPassDominoResult {
  if (session.phase !== 'PLAYING') {
    throw new DominoEngineError('INVALID_PHASE');
  }
  const currentPlayer = session.players[session.turnIndex];
  if (!currentPlayer || currentPlayer.jid !== playerJid) {
    throw new DominoEngineError('NOT_YOUR_TURN');
  }
  if (getPlayableTiles(session, currentPlayer.hand).length > 0) {
    throw new DominoEngineError('HAS_PLAYABLE_TILE');
  }

  const rules = getEffectiveDominoRules(session);
  const boneyard = [...session.boneyard];
  const hand = [...currentPlayer.hand];
  const drawnTiles: DominoTile[] = [];
  let foundPlayable = false;

  if (rules.drawMode === 'until_match') {
    while (boneyard.length > 0) {
      const drawn = boneyard.pop()!;
      drawnTiles.push(drawn);
      hand.push(drawn);
      if (getMatchingSides(session, drawn).length > 0) {
        foundPlayable = true;
        break;
      }
    }
  } else if (rules.drawMode === 'one' && boneyard.length > 0) {
    const drawn = boneyard.pop()!;
    drawnTiles.push(drawn);
    hand.push(drawn);
    if (getMatchingSides(session, drawn).length > 0) {
      foundPlayable = true;
    }
  }

  const sortedHand = sortDominoHand(hand);
  const nextPlayers = session.players.map((p, i) =>
    i === session.turnIndex ? { ...p, hand: sortedHand } : p,
  );

  if (foundPlayable) {
    return {
      session: {
        ...session,
        players: nextPlayers,
        boneyard,
        updatedAt: now,
      },
      action: 'drew_playable',
      drawnTiles,
      finished: false,
    };
  }

  const nextConsecutivePasses = session.consecutivePasses + 1;
  const nextTurnIndex = (session.turnIndex + 1) % nextPlayers.length;
  let nextSession: DominoSession = {
    ...session,
    players: nextPlayers,
    boneyard,
    turnIndex: nextTurnIndex,
    turnCount: session.turnCount + 1,
    consecutivePasses: nextConsecutivePasses,
    updatedAt: now,
  };

  const canDeadlockByPasses =
    rules.drawMode === 'pass' || nextSession.boneyard.length === 0;
  if (
    (canDeadlockByPasses && nextConsecutivePasses >= nextPlayers.length) ||
    isBoardDeadlocked(nextSession)
  ) {
    nextSession = resolveDeadlock(nextSession, now);
    return {
      session: nextSession,
      action: 'passed',
      drawnTiles,
      finished: true,
    };
  }

  return {
    session: nextSession,
    action: 'passed',
    drawnTiles,
    finished: false,
  };
}

export function pickDominoBotMove(
  session: DominoSession,
  player: DominoPlayer,
): { index: number; side: DominoSide } | null {
  const candidates: Array<{
    index: number;
    tile: DominoTile;
    side: DominoSide;
    score: number;
  }> = [];

  for (let i = 0; i < player.hand.length; i++) {
    const tile = player.hand[i];
    const sides = getMatchingSides(session, tile);
    for (const side of sides) {
      const isDouble = tile.left === tile.right ? 1 : 0;
      const pips = tilePipSum(tile);
      // Prefer shedding heavy tiles & doubles early, and leaving an end matching another tile in hand
      let resultingEnd = tile.right;
      if (session.board.length > 0) {
        if (side === 'left') {
          resultingEnd = tile.right === session.leftEnd ? tile.left : tile.right;
        } else {
          resultingEnd = tile.left === session.rightEnd ? tile.right : tile.left;
        }
      }
      const followUpCount = player.hand.filter(
        (other, j) =>
          j !== i && (other.left === resultingEnd || other.right === resultingEnd),
      ).length;
      const score = pips * 10 + isDouble * 25 + followUpCount * 6;
      candidates.push({ index: i + 1, tile, side, score });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return { index: candidates[0].index, side: candidates[0].side };
}
