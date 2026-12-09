import type {
  ActiveColor,
  Card,
  CardColor,
  CardValue,
  GameRoom,
  Player,
  RoomRules,
} from '../types/game.js';

export type UnoErrorCode =
  | 'INVALID_CARD_MATCH'
  | 'INVALID_COMBO_VALUES'
  | 'COMBO_DISABLED'
  | 'INVALID_RULE_VALUE'
  | 'MUST_STACK_OR_DRAW'
  | 'NOT_YOUR_TURN'
  | 'CARD_NOT_IN_HAND'
  | 'INVALID_CHOSEN_COLOR'
  | 'ROOM_NOT_PLAYING'
  | 'ROOM_NOT_LOBBY'
  | 'NOT_ENOUGH_PLAYERS'
  | 'ROOM_FULL'
  | 'PLAYER_ALREADY_JOINED'
  | 'PLAYER_NOT_FOUND'
  | 'CANNOT_CALL_UNO'
  | 'NO_CATCHABLE_PLAYER';

export class UnoEngineError extends Error {
  readonly code: UnoErrorCode;

  constructor(code: UnoErrorCode) {
    super(code);
    this.name = 'UnoEngineError';
    this.code = code;
  }
}

export interface DrawPileResult {
  room: GameRoom;
  drawn: Card[];
  recycled: boolean;
}

export interface PlayCardResult {
  room: GameRoom;
  playedCard: Card;
  winner?: Player;
  finishedPlayer?: Player;
  penalizedPlayer?: Player;
  penaltyCards: Card[];
  recycled: boolean;
  handsRotated: boolean;
  swappedWith?: Player;
}

export interface PlayComboResult {
  room: GameRoom;
  playedCards: Card[];
  winner?: Player;
  finishedPlayer?: Player;
  penalizedPlayer?: Player;
  penaltyCards: Card[];
  recycled: boolean;
  handsRotated: boolean;
  swappedWith?: Player;
}

export interface DrawCardResult {
  room: GameRoom;
  player: Player;
  drawnCards: Card[];
  recycled: boolean;
}

export interface CatchUnoResult {
  room: GameRoom;
  caughtPlayer: Player;
  penaltyCards: Card[];
  recycled: boolean;
}

export interface ForfeitResult {
  room: GameRoom;
  forfeitedPlayer: Player;
  winner?: Player;
}

const MAIN_COLORS: readonly ActiveColor[] = ['red', 'yellow', 'green', 'blue'];
const NUMBER_VALUES_PAIR: readonly CardValue[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const ACTION_VALUES_PAIR: readonly CardValue[] = ['skip', 'reverse', 'draw2'];
const COLOR_ORDER: Record<CardColor, number> = {
  red: 0,
  yellow: 1,
  green: 2,
  blue: 3,
  wild: 4,
};
const VALUE_ORDER: Record<CardValue, number> = {
  '0': 0,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  skip: 10,
  reverse: 11,
  draw2: 12,
  wild: 13,
  wild_draw4: 14,
};
const MAX_PLAYERS = 10;
const MIN_PLAYERS = 2;
const INITIAL_HAND_SIZE = 7;

function cloneCard(card: Card): Card {
  return card.chosenColor !== undefined
    ? { id: card.id, color: card.color, value: card.value, chosenColor: card.chosenColor }
    : { id: card.id, color: card.color, value: card.value };
}

function clonePlayer(player: Player): Player {
  return {
    jid: player.jid,
    name: player.name,
    hand: player.hand.map(cloneCard),
    calledUno: player.calledUno,
    ...(player.isBot ? { isBot: true } : {}),
  };
}

function cloneRoom(room: GameRoom): GameRoom {
  return {
    ...room,
    rules: room.rules ? { ...room.rules } : undefined,
    players: room.players.map(clonePlayer),
    finishedPlayers: room.finishedPlayers?.map(clonePlayer),
    drawPile: room.drawPile.map(cloneCard),
    discardPile: room.discardPile.map(cloneCard),
  };
}

export function getEffectiveRules(room: GameRoom): RoomRules {
  return {
    allowStacking: room.rules?.allowStacking ?? room.allowStacking,
    allowCombo: room.rules?.allowCombo ?? true,
    zeroRotate: room.rules?.zeroRotate ?? true,
    sevenSwap: room.rules?.sevenSwap ?? false,
    drawUntilPlayable: room.rules?.drawUntilPlayable ?? false,
    continueAfterWin: room.rules?.continueAfterWin ?? false,
    afkMode: room.rules?.afkMode ?? 'auto_play',
    initialHandSize: room.rules?.initialHandSize ?? INITIAL_HAND_SIZE,
  };
}

export function updateRoomRules(
  room: GameRoom,
  patch: Partial<RoomRules>,
): GameRoom {
  if (room.status !== 'LOBBY') {
    throw new UnoEngineError('ROOM_NOT_LOBBY');
  }
  const current = getEffectiveRules(room);
  const nextRules: RoomRules = {
    ...current,
    ...patch,
  };
  if (
    !Number.isInteger(nextRules.initialHandSize) ||
    nextRules.initialHandSize < 3 ||
    nextRules.initialHandSize > 12
  ) {
    throw new UnoEngineError('INVALID_RULE_VALUE');
  }
  const nextRoom = cloneRoom(room);
  nextRoom.rules = nextRules;
  nextRoom.allowStacking = nextRules.allowStacking;
  nextRoom.updatedAt = Date.now();
  return nextRoom;
}

function isValidActiveColor(color: unknown): color is ActiveColor {
  return color === 'red' || color === 'yellow' || color === 'green' || color === 'blue';
}

/**
 * Returns a new array of cards sorted by color (red -> yellow -> green -> blue -> wild)
 * and then by value (0..9 -> skip -> reverse -> draw2 -> wild -> wild_draw4).
 */
export function sortHand(cards: Card[]): Card[] {
  return [...cards].sort((a, b) => {
    const colorDiff = COLOR_ORDER[a.color] - COLOR_ORDER[b.color];
    if (colorDiff !== 0) return colorDiff;
    const valueDiff = VALUE_ORDER[a.value] - VALUE_ORDER[b.value];
    if (valueDiff !== 0) return valueDiff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Generates a standard 108-card UNO deck.
 */
export function createDeck(): Card[] {
  const deck: Card[] = [];

  for (const color of MAIN_COLORS) {
    deck.push({ id: `${color}_0`, color, value: '0' });

    for (const value of NUMBER_VALUES_PAIR) {
      deck.push({ id: `${color}_${value}_a`, color, value });
      deck.push({ id: `${color}_${value}_b`, color, value });
    }

    for (const value of ACTION_VALUES_PAIR) {
      deck.push({ id: `${color}_${value}_a`, color, value });
      deck.push({ id: `${color}_${value}_b`, color, value });
    }
  }

  for (let i = 1; i <= 4; i++) {
    deck.push({ id: `wild_${i}`, color: 'wild', value: 'wild' });
    deck.push({ id: `wild_draw4_${i}`, color: 'wild', value: 'wild_draw4' });
  }

  return deck;
}

/**
 * Returns a shuffled copy of `cards` using Fisher-Yates.
 */
export function shuffleDeck(cards: Card[], rng: () => number = Math.random): Card[] {
  const result = cards.map(cloneCard);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const temp = result[i];
    result[i] = result[j];
    result[j] = temp;
  }
  return result;
}

/**
 * Returns the active color of the top discard card (honoring chosenColor on wilds).
 */
export function getActiveColor(topCard: Card): CardColor {
  return topCard.chosenColor ?? topCard.color;
}

/**
 * Checks whether `card` can legally be played on top of `topCard`.
 */
export function canPlayCard(card: Card, topCard: Card): boolean {
  if (card.color === 'wild') {
    return true;
  }
  const activeColor = getActiveColor(topCard);
  if (activeColor === 'wild') {
    return true;
  }
  return card.color === activeColor || card.value === topCard.value;
}

import { BOT_JID_PREFIX } from '../core/botIdentity.js';
export { BOT_JID_PREFIX };

/**
 * Checks whether a player is an AI bot player.
 */
export function isBotPlayer(player: Pick<Player, 'jid' | 'isBot'>): boolean {
  return Boolean(player.isBot || player.jid.startsWith(BOT_JID_PREFIX));
}

/**
 * Returns all cards in `player.hand` that can legally be played given the current room state.
 */
export function getLegalCards(room: GameRoom, player: Player): Card[] {
  const topCard = room.discardPile[room.discardPile.length - 1];
  return player.hand.filter((card) => {
    if (room.pendingDrawStack > 0) {
      return (
        card.value === 'wild_draw4' ||
        (card.value === 'draw2' && topCard?.value === 'draw2')
      );
    }
    return topCard ? canPlayCard(card, topCard) : true;
  });
}

/**
 * Picks the most frequent non-wild color in a player's hand.
 */
export function pickDominantColor(hand: Card[], excludeCardId?: string): ActiveColor {
  const counts: Record<ActiveColor, number> = { red: 0, yellow: 0, green: 0, blue: 0 };
  for (const c of hand) {
    if (c.id !== excludeCardId && c.color !== 'wild') {
      counts[c.color]++;
    }
  }
  let bestColor: ActiveColor = 'red';
  let bestCount = -1;
  for (const color of MAIN_COLORS) {
    if (counts[color] > bestCount) {
      bestCount = counts[color];
      bestColor = color;
    }
  }
  return bestColor;
}

/**
 * Picks the best legal card for an AFK auto-play turn, preferring normal cards -> action cards -> wilds.
 * Returns null if the player has no playable card.
 */
export function pickAutoPlayCard(
  room: GameRoom,
  player: Player,
): { card: Card; chosenColor?: ActiveColor } | null {
  const candidates = getLegalCards(room, player);

  if (candidates.length === 0) {
    return null;
  }

  const priority = (card: Card): number => {
    if (card.color !== 'wild') {
      if (card.value === 'skip' || card.value === 'reverse' || card.value === 'draw2') {
        return 1;
      }
      return 0;
    }
    return card.value === 'wild' ? 2 : 3;
  };

  const chosen = [...candidates].sort((a, b) => priority(a) - priority(b))[0];
  if (chosen.color !== 'wild') {
    return { card: chosen };
  }

  return { card: chosen, chosenColor: pickDominantColor(player.hand, chosen.id) };
}

/**
 * Computes the next player index with safe positive modulo wrap-around.
 */
export function getNextTurnIndex(
  currentIndex: number,
  direction: 1 | -1,
  playerCount: number,
  steps = 1,
): number {
  return (((currentIndex + direction * steps) % playerCount) + playerCount) % playerCount;
}

function rotateHands(players: Player[], direction: 1 | -1, steps = 1): void {
  if (players.length < 2) return;
  const snapshot = players.map((p) => p.hand.map(cloneCard));
  for (let i = 0; i < players.length; i++) {
    const targetIdx = getNextTurnIndex(i, direction, players.length, steps);
    players[targetIdx].hand = snapshot[i];
    players[targetIdx].calledUno = false;
  }
}

function swapWithFewestCardsOpponent(
  room: GameRoom,
  actorIndex: number,
): Player | undefined {
  if (room.players.length < 2) return undefined;
  let targetIdx = -1;
  let minCards = Infinity;
  for (let step = 1; step < room.players.length; step++) {
    const idx = getNextTurnIndex(actorIndex, room.direction, room.players.length, step);
    if (room.players[idx].hand.length < minCards) {
      minCards = room.players[idx].hand.length;
      targetIdx = idx;
    }
  }
  if (targetIdx === -1) return undefined;
  const actor = room.players[actorIndex];
  const target = room.players[targetIdx];
  const actorHand = actor.hand.map(cloneCard);
  actor.hand = target.hand.map(cloneCard);
  target.hand = actorHand;
  actor.calledUno = false;
  target.calledUno = false;
  return clonePlayer(target);
}

/**
 * Draws `count` cards from `room.drawPile` without mutating `room`.
 * If `drawPile` runs out, recycles `discardPile` (except the top card) into a new shuffled `drawPile`.
 */
export function drawCardsFromPile(
  room: GameRoom,
  count: number,
  rng: () => number = Math.random,
): DrawPileResult {
  const nextRoom = cloneRoom(room);
  const drawn: Card[] = [];
  let recycled = false;

  for (let i = 0; i < count; i++) {
    if (nextRoom.drawPile.length === 0) {
      if (nextRoom.discardPile.length <= 1) {
        break;
      }
      const topCard = nextRoom.discardPile[nextRoom.discardPile.length - 1];
      const recyclable = nextRoom.discardPile.slice(0, -1).map((c) => ({
        id: c.id,
        color: c.color,
        value: c.value,
      }));
      nextRoom.drawPile = shuffleDeck(recyclable, rng);
      nextRoom.discardPile = [topCard];
      recycled = true;
    }

    const card = nextRoom.drawPile.pop();
    if (!card) {
      break;
    }
    drawn.push(card);
  }

  return {
    room: nextRoom,
    drawn,
    recycled,
  };
}

/**
 * Creates a new GameRoom in LOBBY state with the host as the first player.
 */
export function createRoom(
  groupJid: string,
  hostJid: string,
  hostName: string,
  allowStacking = false,
  rules?: Partial<RoomRules>,
): GameRoom {
  const effectiveRules: RoomRules = {
    allowStacking: rules?.allowStacking ?? allowStacking,
    allowCombo: rules?.allowCombo ?? true,
    zeroRotate: rules?.zeroRotate ?? true,
    sevenSwap: rules?.sevenSwap ?? false,
    drawUntilPlayable: rules?.drawUntilPlayable ?? false,
    continueAfterWin: rules?.continueAfterWin ?? false,
    afkMode: rules?.afkMode ?? 'auto_play',
    initialHandSize: rules?.initialHandSize ?? INITIAL_HAND_SIZE,
  };
  return {
    groupJid,
    status: 'LOBBY',
    hostJid,
    players: [
      {
        jid: hostJid,
        name: hostName,
        hand: [],
        calledUno: false,
      },
    ],
    turnIndex: 0,
    direction: 1,
    drawPile: [],
    discardPile: [],
    allowStacking: effectiveRules.allowStacking,
    rules: effectiveRules,
    pendingDrawStack: 0,
    isProcessing: false,
    updatedAt: Date.now(),
  };
}

/**
 * Adds a player to a LOBBY room.
 */
export function joinRoom(
  room: GameRoom,
  playerJid: string,
  playerName: string,
  isBot = false,
): GameRoom {
  if (room.status !== 'LOBBY') {
    throw new UnoEngineError('ROOM_NOT_LOBBY');
  }
  if (room.players.some((p) => p.jid === playerJid)) {
    throw new UnoEngineError('PLAYER_ALREADY_JOINED');
  }
  if (room.players.length >= MAX_PLAYERS) {
    throw new UnoEngineError('ROOM_FULL');
  }

  const nextRoom = cloneRoom(room);
  nextRoom.players.push({
    jid: playerJid,
    name: playerName,
    hand: [],
    calledUno: false,
    ...(isBot ? { isBot: true } : {}),
  });
  nextRoom.updatedAt = Date.now();
  return nextRoom;
}

/**
 * Removes a player from a LOBBY room.
 */
export function leaveRoom(room: GameRoom, playerJid: string): GameRoom {
  if (room.status !== 'LOBBY') {
    throw new UnoEngineError('ROOM_NOT_LOBBY');
  }
  const idx = room.players.findIndex((p) => p.jid === playerJid);
  if (idx === -1) {
    throw new UnoEngineError('PLAYER_NOT_FOUND');
  }

  const nextRoom = cloneRoom(room);
  nextRoom.players.splice(idx, 1);
  if (nextRoom.hostJid === playerJid && nextRoom.players.length > 0) {
    const nextHost = nextRoom.players.find((p) => !isBotPlayer(p)) ?? nextRoom.players[0];
    nextRoom.hostJid = nextHost.jid;
  }
  nextRoom.updatedAt = Date.now();
  return nextRoom;
}

/**
 * Starts the game: shuffles 108 cards, deals 7 cards per player, opens 1 non-wild_draw4 card,
 * and applies any opening special card effect per docs/05-GAME-RULES-SPEC.md.
 */
export function startGame(room: GameRoom, rng: () => number = Math.random): GameRoom {
  if (room.status !== 'LOBBY') {
    throw new UnoEngineError('ROOM_NOT_LOBBY');
  }
  if (room.players.length < MIN_PLAYERS) {
    throw new UnoEngineError('NOT_ENOUGH_PLAYERS');
  }

  const nextRoom = cloneRoom(room);
  const rules = getEffectiveRules(nextRoom);
  if (nextRoom.players.length * rules.initialHandSize > 100) {
    throw new UnoEngineError('INVALID_RULE_VALUE');
  }
  let deck = shuffleDeck(createDeck(), rng);

  for (const player of nextRoom.players) {
    player.hand = [];
    player.calledUno = false;
    for (let i = 0; i < rules.initialHandSize; i++) {
      const card = deck.pop();
      if (card) {
        player.hand.push(card);
      }
    }
    player.hand = sortHand(player.hand);
  }

  // Draw opening card; wild_draw4 must be returned and reshuffled
  let firstCard = deck.pop()!;
  while (firstCard.value === 'wild_draw4') {
    deck.unshift(firstCard);
    deck = shuffleDeck(deck, rng);
    firstCard = deck.pop()!;
  }

  nextRoom.drawPile = deck;
  nextRoom.discardPile = [firstCard];
  nextRoom.status = 'PLAYING';
  nextRoom.direction = 1;
  nextRoom.turnIndex = 0;
  nextRoom.pendingDrawStack = 0;
  nextRoom.winnerJid = undefined;

  const playerCount = nextRoom.players.length;
  if (firstCard.value === 'skip') {
    nextRoom.turnIndex = getNextTurnIndex(0, nextRoom.direction, playerCount, 1);
  } else if (firstCard.value === 'reverse') {
    nextRoom.direction = -1;
    nextRoom.turnIndex = getNextTurnIndex(0, nextRoom.direction, playerCount, 1);
  } else if (firstCard.value === 'draw2') {
    const drawResult = drawCardsFromPile(nextRoom, 2, rng);
    drawResult.room.players[0].hand = sortHand([
      ...drawResult.room.players[0].hand,
      ...drawResult.drawn,
    ]);
    drawResult.room.turnIndex = getNextTurnIndex(0, drawResult.room.direction, playerCount, 1);
    drawResult.room.updatedAt = Date.now();
    return drawResult.room;
  }

  nextRoom.updatedAt = Date.now();
  return nextRoom;
}

/**
 * Plays a card from the current player's hand, validates rules, and advances turn/effects.
 */
export function playCard(
  room: GameRoom,
  playerJid: string,
  cardId: string,
  chosenColor?: ActiveColor,
  rng: () => number = Math.random,
): PlayCardResult {
  if (room.status !== 'PLAYING') {
    throw new UnoEngineError('ROOM_NOT_PLAYING');
  }

  const currentPlayer = room.players[room.turnIndex];
  if (!currentPlayer || currentPlayer.jid !== playerJid) {
    throw new UnoEngineError('NOT_YOUR_TURN');
  }

  const cardIndex = currentPlayer.hand.findIndex((c) => c.id === cardId);
  if (cardIndex === -1) {
    throw new UnoEngineError('CARD_NOT_IN_HAND');
  }

  const card = currentPlayer.hand[cardIndex];
  const topCard = room.discardPile[room.discardPile.length - 1];

  if (room.pendingDrawStack > 0) {
    const canStack =
      card.value === 'wild_draw4' ||
      (card.value === 'draw2' && topCard?.value === 'draw2');
    if (!canStack) {
      throw new UnoEngineError('MUST_STACK_OR_DRAW');
    }
  } else if (topCard && !canPlayCard(card, topCard)) {
    throw new UnoEngineError('INVALID_CARD_MATCH');
  }

  if (card.color === 'wild' && !isValidActiveColor(chosenColor)) {
    throw new UnoEngineError('INVALID_CHOSEN_COLOR');
  }

  let nextRoom = cloneRoom(room);
  const player = nextRoom.players[nextRoom.turnIndex];
  const [removedCard] = player.hand.splice(cardIndex, 1);

  const playedCard: Card =
    removedCard.color === 'wild'
      ? { ...removedCard, chosenColor }
      : { id: removedCard.id, color: removedCard.color, value: removedCard.value };

  nextRoom.discardPile.push(playedCard);
  player.calledUno = false;

  const rules = getEffectiveRules(nextRoom);

  // Check win condition
  if (player.hand.length === 0) {
    const finished = clonePlayer(player);
    nextRoom.finishedPlayers = [...(nextRoom.finishedPlayers ?? []), finished];
    nextRoom.winnerJid = nextRoom.winnerJid ?? player.jid;

    if (rules.continueAfterWin && nextRoom.players.length > 2) {
      const removedIndex = nextRoom.turnIndex;
      nextRoom.players.splice(removedIndex, 1);
      if (nextRoom.hostJid === player.jid) {
        const nextHost = nextRoom.players.find((p) => !isBotPlayer(p)) ?? nextRoom.players[0];
        nextRoom.hostJid = nextHost.jid;
      }
      if (playedCard.value === 'reverse') {
        nextRoom.direction = nextRoom.direction === 1 ? -1 : 1;
      }
      const remaining = nextRoom.players.length;
      if (nextRoom.direction === 1) {
        nextRoom.turnIndex = removedIndex % remaining;
      } else {
        nextRoom.turnIndex = (((removedIndex - 1) % remaining) + remaining) % remaining;
      }
      nextRoom.updatedAt = Date.now();
      return {
        room: nextRoom,
        playedCard,
        finishedPlayer: finished,
        penaltyCards: [],
        recycled: false,
        handsRotated: false,
      };
    }

    nextRoom.status = 'FINISHED';
    nextRoom.updatedAt = Date.now();
    return {
      room: nextRoom,
      playedCard,
      winner: nextRoom.finishedPlayers[0],
      penaltyCards: [],
      recycled: false,
      handsRotated: false,
    };
  }
  let handsRotated = false;
  let swappedWith: Player | undefined;
  if (playedCard.value === '0' && rules.zeroRotate) {
    rotateHands(nextRoom.players, nextRoom.direction, 1);
    handsRotated = true;
  } else if (playedCard.value === '7' && rules.sevenSwap) {
    swappedWith = swapWithFewestCardsOpponent(nextRoom, nextRoom.turnIndex);
  }

  const playerCount = nextRoom.players.length;
  let penaltyCards: Card[] = [];
  let penalizedPlayer: Player | undefined;
  let recycled = false;

  if (playedCard.value === 'reverse') {
    if (playerCount === 2) {
      // With 2 players, reverse acts like skip (same player goes again)
      nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 2);
    } else {
      nextRoom.direction = nextRoom.direction === 1 ? -1 : 1;
      nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 1);
    }
  } else if (playedCard.value === 'skip') {
    nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 2);
  } else if (playedCard.value === 'draw2' || playedCard.value === 'wild_draw4') {
    const drawAmount = playedCard.value === 'draw2' ? 2 : 4;
    if (nextRoom.allowStacking) {
      nextRoom.pendingDrawStack += drawAmount;
      nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 1);
    } else {
      const targetIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 1);
      const drawResult = drawCardsFromPile(nextRoom, drawAmount, rng);
      nextRoom = drawResult.room;
      recycled = drawResult.recycled;
      penaltyCards = drawResult.drawn;
      nextRoom.players[targetIndex].hand = sortHand([
        ...nextRoom.players[targetIndex].hand,
        ...penaltyCards.map(cloneCard),
      ]);
      nextRoom.players[targetIndex].calledUno = false;
      penalizedPlayer = clonePlayer(nextRoom.players[targetIndex]);
      nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 2);
    }
  } else {
    nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 1);
  }

  nextRoom.updatedAt = Date.now();
  return {
    room: nextRoom,
    playedCard,
    penalizedPlayer,
    penaltyCards,
    recycled,
    handsRotated,
    swappedWith,
  };
}

/**
 * Plays 2 or more cards with the same value in a single turn (combo).
 * The first card must match the top discard card; the last card determines the active color.
 */
export function playComboCards(
  room: GameRoom,
  playerJid: string,
  cardIds: string[],
  chosenColor?: ActiveColor,
  rng: () => number = Math.random,
): PlayComboResult {
  if (room.status !== 'PLAYING') {
    throw new UnoEngineError('ROOM_NOT_PLAYING');
  }
  if (!getEffectiveRules(room).allowCombo) {
    throw new UnoEngineError('COMBO_DISABLED');
  }

  const currentPlayer = room.players[room.turnIndex];
  if (!currentPlayer || currentPlayer.jid !== playerJid) {
    throw new UnoEngineError('NOT_YOUR_TURN');
  }

  const uniqueIds = Array.from(new Set(cardIds));
  if (uniqueIds.length < 2 || uniqueIds.length !== cardIds.length) {
    throw new UnoEngineError('CARD_NOT_IN_HAND');
  }

  const cardsToPlay: Card[] = [];
  for (const id of uniqueIds) {
    const found = currentPlayer.hand.find((c) => c.id === id);
    if (!found) {
      throw new UnoEngineError('CARD_NOT_IN_HAND');
    }
    cardsToPlay.push(found);
  }

  const sharedValue = cardsToPlay[0].value;
  if (!cardsToPlay.every((c) => c.value === sharedValue)) {
    throw new UnoEngineError('INVALID_COMBO_VALUES');
  }

  const firstCard = cardsToPlay[0];
  const topCard = room.discardPile[room.discardPile.length - 1];

  if (room.pendingDrawStack > 0) {
    const canStack =
      firstCard.value === 'wild_draw4' ||
      (firstCard.value === 'draw2' && topCard?.value === 'draw2');
    if (!canStack) {
      throw new UnoEngineError('MUST_STACK_OR_DRAW');
    }
  } else if (topCard && !canPlayCard(firstCard, topCard)) {
    throw new UnoEngineError('INVALID_CARD_MATCH');
  }

  if (firstCard.color === 'wild' && !isValidActiveColor(chosenColor)) {
    throw new UnoEngineError('INVALID_CHOSEN_COLOR');
  }

  let nextRoom = cloneRoom(room);
  const player = nextRoom.players[nextRoom.turnIndex];

  const playedCards: Card[] = [];
  for (const id of uniqueIds) {
    const idx = player.hand.findIndex((c) => c.id === id);
    const [removed] = player.hand.splice(idx, 1);
    const played: Card =
      removed.color === 'wild'
        ? { ...removed, chosenColor }
        : { id: removed.id, color: removed.color, value: removed.value };
    nextRoom.discardPile.push(played);
    playedCards.push(played);
  }
  player.calledUno = false;

  const rules = getEffectiveRules(nextRoom);

  if (player.hand.length === 0) {
    const finished = clonePlayer(player);
    nextRoom.finishedPlayers = [...(nextRoom.finishedPlayers ?? []), finished];
    nextRoom.winnerJid = nextRoom.winnerJid ?? player.jid;

    if (rules.continueAfterWin && nextRoom.players.length > 2) {
      const removedIndex = nextRoom.turnIndex;
      nextRoom.players.splice(removedIndex, 1);
      if (nextRoom.hostJid === player.jid) {
        const nextHost = nextRoom.players.find((p) => !isBotPlayer(p)) ?? nextRoom.players[0];
        nextRoom.hostJid = nextHost.jid;
      }
      if (sharedValue === 'reverse' && playedCards.length % 2 === 1) {
        nextRoom.direction = nextRoom.direction === 1 ? -1 : 1;
      }
      const remaining = nextRoom.players.length;
      if (nextRoom.direction === 1) {
        nextRoom.turnIndex = removedIndex % remaining;
      } else {
        nextRoom.turnIndex = (((removedIndex - 1) % remaining) + remaining) % remaining;
      }
      nextRoom.updatedAt = Date.now();
      return {
        room: nextRoom,
        playedCards,
        finishedPlayer: finished,
        penaltyCards: [],
        recycled: false,
        handsRotated: false,
      };
    }

    nextRoom.status = 'FINISHED';
    nextRoom.updatedAt = Date.now();
    return {
      room: nextRoom,
      playedCards,
      winner: nextRoom.finishedPlayers[0],
      penaltyCards: [],
      recycled: false,
      handsRotated: false,
    };
  }
  let handsRotated = false;
  let swappedWith: Player | undefined;
  if (sharedValue === '0' && rules.zeroRotate) {
    rotateHands(nextRoom.players, nextRoom.direction, playedCards.length);
    handsRotated = true;
  } else if (sharedValue === '7' && rules.sevenSwap && playedCards.length % 2 === 1) {
    swappedWith = swapWithFewestCardsOpponent(nextRoom, nextRoom.turnIndex);
  }

  const count = playedCards.length;
  const playerCount = nextRoom.players.length;
  let penaltyCards: Card[] = [];
  let penalizedPlayer: Player | undefined;
  let recycled = false;

  if (sharedValue === 'reverse') {
    if (playerCount === 2) {
      const steps = count % 2 === 1 ? 2 : 1;
      nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, steps);
    } else {
      if (count % 2 === 1) {
        nextRoom.direction = nextRoom.direction === 1 ? -1 : 1;
      }
      nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 1);
    }
  } else if (sharedValue === 'skip') {
    nextRoom.turnIndex = getNextTurnIndex(
      nextRoom.turnIndex,
      nextRoom.direction,
      playerCount,
      count + 1,
    );
  } else if (sharedValue === 'draw2' || sharedValue === 'wild_draw4') {
    const drawAmount = (sharedValue === 'draw2' ? 2 : 4) * count;
    if (nextRoom.allowStacking) {
      nextRoom.pendingDrawStack += drawAmount;
      nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 1);
    } else {
      const targetIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 1);
      const drawResult = drawCardsFromPile(nextRoom, drawAmount, rng);
      nextRoom = drawResult.room;
      recycled = drawResult.recycled;
      penaltyCards = drawResult.drawn;
      nextRoom.players[targetIndex].hand = sortHand([
        ...nextRoom.players[targetIndex].hand,
        ...penaltyCards.map(cloneCard),
      ]);
      nextRoom.players[targetIndex].calledUno = false;
      penalizedPlayer = clonePlayer(nextRoom.players[targetIndex]);
      nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 2);
    }
  } else {
    nextRoom.turnIndex = getNextTurnIndex(nextRoom.turnIndex, nextRoom.direction, playerCount, 1);
  }

  nextRoom.updatedAt = Date.now();
  return {
    room: nextRoom,
    playedCards,
    penalizedPlayer,
    penaltyCards,
    recycled,
    handsRotated,
    swappedWith,
  };
}

/**
 * Draws card(s) for the current player and advances the turn.
 */
export function drawCard(
  room: GameRoom,
  playerJid: string,
  rng: () => number = Math.random,
): DrawCardResult {
  if (room.status !== 'PLAYING') {
    throw new UnoEngineError('ROOM_NOT_PLAYING');
  }

  const currentPlayer = room.players[room.turnIndex];
  if (!currentPlayer || currentPlayer.jid !== playerJid) {
    throw new UnoEngineError('NOT_YOUR_TURN');
  }

  const rules = getEffectiveRules(room);
  const topCard = room.discardPile[room.discardPile.length - 1];
  let nextRoom = cloneRoom(room);
  const drawnCards: Card[] = [];
  let recycled = false;

  if (room.pendingDrawStack === 0 && rules.drawUntilPlayable) {
    const MAX_DRAW_UNTIL_PLAYABLE = 10;
    for (let i = 0; i < MAX_DRAW_UNTIL_PLAYABLE; i++) {
      const step = drawCardsFromPile(nextRoom, 1, rng);
      nextRoom = step.room;
      if (step.recycled) recycled = true;
      if (step.drawn.length === 0) break;
      const card = step.drawn[0];
      drawnCards.push(card);
      if (!topCard || canPlayCard(card, topCard)) {
        break;
      }
    }
  } else {
    const count = room.pendingDrawStack > 0 ? room.pendingDrawStack : 1;
    const drawResult = drawCardsFromPile(room, count, rng);
    nextRoom = drawResult.room;
    drawnCards.push(...drawResult.drawn);
    recycled = drawResult.recycled;
  }

  const player = nextRoom.players[nextRoom.turnIndex];
  player.hand = sortHand([
    ...player.hand,
    ...drawnCards.map(cloneCard),
  ]);
  player.calledUno = false;
  nextRoom.pendingDrawStack = 0;
  nextRoom.turnIndex = getNextTurnIndex(
    nextRoom.turnIndex,
    nextRoom.direction,
    nextRoom.players.length,
    1,
  );
  nextRoom.updatedAt = Date.now();

  return {
    room: nextRoom,
    player: clonePlayer(player),
    drawnCards,
    recycled,
  };
}

/**
 * Declares UNO for a player who has exactly 1 card left.
 */
export function callUno(room: GameRoom, playerJid: string): GameRoom {
  if (room.status !== 'PLAYING') {
    throw new UnoEngineError('ROOM_NOT_PLAYING');
  }

  const idx = room.players.findIndex((p) => p.jid === playerJid);
  if (idx === -1) {
    throw new UnoEngineError('PLAYER_NOT_FOUND');
  }

  if (room.players[idx].hand.length !== 1) {
    throw new UnoEngineError('CANNOT_CALL_UNO');
  }

  const nextRoom = cloneRoom(room);
  nextRoom.players[idx].calledUno = true;
  nextRoom.updatedAt = Date.now();
  return nextRoom;
}

/**
 * Catches a player who has 1 card left without calling UNO and penalizes them with +2 cards.
 */
export function catchUno(
  room: GameRoom,
  catcherJid: string,
  targetJid?: string,
  rng: () => number = Math.random,
): CatchUnoResult {
  if (room.status !== 'PLAYING') {
    throw new UnoEngineError('ROOM_NOT_PLAYING');
  }

  const targetIndex = room.players.findIndex((p) => {
    if (targetJid !== undefined) {
      return p.jid === targetJid && p.hand.length === 1 && !p.calledUno;
    }
    return p.jid !== catcherJid && p.hand.length === 1 && !p.calledUno;
  });

  if (targetIndex === -1) {
    throw new UnoEngineError('NO_CATCHABLE_PLAYER');
  }

  const drawResult = drawCardsFromPile(room, 2, rng);
  const nextRoom = drawResult.room;
  const target = nextRoom.players[targetIndex];
  target.hand = sortHand([
    ...target.hand,
    ...drawResult.drawn.map(cloneCard),
  ]);
  target.calledUno = false;
  nextRoom.updatedAt = Date.now();

  return {
    room: nextRoom,
    caughtPlayer: clonePlayer(target),
    penaltyCards: drawResult.drawn,
    recycled: drawResult.recycled,
  };
}

/**
 * Removes an active player who forfeits during a PLAYING game, returning their cards to drawPile.
 */
export function forfeitPlayer(room: GameRoom, playerJid: string): ForfeitResult {
  if (room.status !== 'PLAYING') {
    throw new UnoEngineError('ROOM_NOT_PLAYING');
  }

  const idx = room.players.findIndex((p) => p.jid === playerJid);
  if (idx === -1) {
    throw new UnoEngineError('PLAYER_NOT_FOUND');
  }

  const nextRoom = cloneRoom(room);
  const [removed] = nextRoom.players.splice(idx, 1);

  // Return forfeited player's cards to the bottom of drawPile without stale chosenColor
  for (const card of removed.hand) {
    nextRoom.drawPile.unshift({ id: card.id, color: card.color, value: card.value });
  }

  if (nextRoom.hostJid === playerJid && nextRoom.players.length > 0) {
    const nextHost = nextRoom.players.find((p) => !isBotPlayer(p)) ?? nextRoom.players[0];
    nextRoom.hostJid = nextHost.jid;
  }

  if (nextRoom.players.length === 1) {
    const lastStanding = nextRoom.players[0];
    const overallWinner = nextRoom.finishedPlayers?.[0] ?? lastStanding;
    nextRoom.status = 'FINISHED';
    nextRoom.winnerJid = overallWinner.jid;
    nextRoom.turnIndex = 0;
    nextRoom.pendingDrawStack = 0;
    nextRoom.updatedAt = Date.now();
    return {
      room: nextRoom,
      forfeitedPlayer: removed,
      winner: clonePlayer(overallWinner),
    };
  }

  const remainingCount = nextRoom.players.length;
  if (idx < nextRoom.turnIndex) {
    nextRoom.turnIndex = nextRoom.turnIndex - 1;
  } else if (idx === nextRoom.turnIndex) {
    nextRoom.pendingDrawStack = 0;
    if (nextRoom.direction === 1) {
      nextRoom.turnIndex = nextRoom.turnIndex % remainingCount;
    } else {
      nextRoom.turnIndex =
        (((idx - 1) % remainingCount) + remainingCount) % remainingCount;
    }
  }

  nextRoom.updatedAt = Date.now();
  return {
    room: nextRoom,
    forfeitedPlayer: removed,
  };
}
