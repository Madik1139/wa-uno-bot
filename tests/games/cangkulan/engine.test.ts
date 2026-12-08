import { describe, expect, it } from 'vitest';
import {
  isCangkulanHandCommand,
  isCangkulanStartCommand,
  parseCangkulanCommand,
} from '../../../src/games/cangkulan/commands.js';
import {
  addCangkulanBots,
  cangkulDrawOrPass,
  CangkulanEngineError,
  createCangkulanLobby,
  createStandardDeck,
  joinCangkulanLobby,
  leaveCangkulanSession,
  pickCangkulanBotCardIndex,
  playCangkulanCard,
  startCangkulanGame,
} from '../../../src/games/cangkulan/engine.js';
import type { CangkulanSession } from '../../../src/games/cangkulan/types.js';

describe('Cangkulan Command Parser', () => {
  it('parses start commands, indices, rank+suit aliases, and cangkul/draw commands', () => {
    expect(isCangkulanStartCommand('.cangkulan')).toBe(true);
    expect(isCangkulanStartCommand('.cangkul')).toBe(true);
    expect(isCangkulanStartCommand('.remi 7')).toBe(true);
    expect(isCangkulanStartCommand('.domino')).toBe(false);
    expect(isCangkulanHandCommand('.hand')).toBe(true);

    expect(parseCangkulanCommand('.remi 7')).toEqual({
      type: 'create',
      initialHandSize: 7,
      keyword: 'remi',
    });
    expect(parseCangkulanCommand('.3')).toEqual({ type: 'play_index', index: 3 });
    expect(parseCangkulanCommand('.as sekop')).toEqual({
      type: 'play_card',
      rank: 'A',
      suit: 'spades',
    });
    expect(parseCangkulanCommand('.10 hati')).toEqual({
      type: 'play_card',
      rank: '10',
      suit: 'hearts',
    });
    expect(parseCangkulanCommand('.play wajik k')).toEqual({
      type: 'play_card',
      rank: 'K',
      suit: 'diamonds',
    });
    expect(parseCangkulanCommand('.d')).toEqual({ type: 'cangkul_or_pass' });
    expect(parseCangkulanCommand('.help cangkulan')).toBeNull();
  });
});

describe('Cangkulan Engine', () => {
  it('creates a 52-card standard deck and deals initial cards plus 1 opening card', () => {
    const deck = createStandardDeck();
    expect(deck).toHaveLength(52);
    expect(new Set(deck.map((c) => c.id)).size).toBe(52);

    let lobby = createCangkulanLobby('g1@g.us', 'u1', 'Andi', 5, 100);
    lobby = joinCangkulanLobby(lobby, 'u2', 'Budi', false, 101);
    const withBot = addCangkulanBots(lobby, 1, 102).session;

    const started = startCangkulanGame(withBot, () => 0.4, 200);
    expect(started.phase).toBe('PLAYING');
    expect(started.players.every((p) => p.hand.length === 5)).toBe(true);
    expect(started.openingCard).toBeDefined();
    expect(started.activeSuit).toBe(started.openingCard!.suit);
    // 52 - (3 * 5) - 1 opening card = 36 cards in drawPile
    expect(started.drawPile).toHaveLength(36);
  });

  it('enforces follow-suit and lets the highest card winner determine the next suit', () => {
    const session: CangkulanSession = {
      groupJid: 'g1@g.us',
      hostJid: 'u1',
      phase: 'PLAYING',
      initialHandSize: 5,
      players: [
        {
          jid: 'u1',
          name: 'Andi',
          isBot: false,
          hand: [
            { id: 'hearts_7', suit: 'hearts', rank: '7' },
            { id: 'spades_3', suit: 'spades', rank: '3' },
          ],
        },
        {
          jid: 'u2',
          name: 'Budi',
          isBot: false,
          hand: [
            { id: 'hearts_A', suit: 'hearts', rank: 'A' },
            { id: 'clubs_K', suit: 'clubs', rank: 'K' },
          ],
        },
        {
          jid: 'u3',
          name: 'Citra',
          isBot: false,
          hand: [
            { id: 'hearts_10', suit: 'hearts', rank: '10' },
            { id: 'diamonds_9', suit: 'diamonds', rank: '9' },
          ],
        },
      ],
      drawPile: [],
      discardPile: [],
      activeSuit: 'hearts',
      trickNumber: 1,
      trickPlays: [],
      trickSkippedJids: [],
      turnIndex: 0,
      turnCount: 0,
      isProcessing: false,
      createdAt: 100,
      updatedAt: 100,
    };

    // Wrong suit rejected
    expect(() =>
      playCangkulanCard(session, 'u1', { rank: '3', suit: 'spades' }),
    ).toThrowError(CangkulanEngineError);

    // u1 plays 7♥️, u2 plays A♥️, u3 plays 10♥️
    const p1 = playCangkulanCard(session, 'u1', { index: 1 }, 201);
    expect(p1.resolvedTrick).toBeUndefined();
    const p2 = playCangkulanCard(p1.session, 'u2', { index: 1 }, 202);
    expect(p2.resolvedTrick).toBeUndefined();
    const p3 = playCangkulanCard(p2.session, 'u3', { index: 1 }, 203);

    // Trick resolves: u2 won with A♥️ -> u2 leads next trick with activeSuit = null!
    expect(p3.resolvedTrick).toBeDefined();
    expect(p3.resolvedTrick?.winnerJid).toBe('u2');
    expect(p3.resolvedTrick?.winningCard.rank).toBe('A');
    expect(p3.session.trickNumber).toBe(2);
    expect(p3.session.turnIndex).toBe(1); // u2
    expect(p3.session.activeSuit).toBeNull();

    // u2 cannot draw on lead
    expect(() => cangkulDrawOrPass(p3.session, 'u2', 204)).toThrowError(
      CangkulanEngineError,
    );

    // u2 leads clubs K -> winning immediately because it was u2's last card!
    const p4 = playCangkulanCard(p3.session, 'u2', { index: 1 }, 205);
    expect(p4.ledNewSuit).toBe(true);
    expect(p4.finished).toBe(true);
    expect(p4.session.winResult?.winnerJid).toBe('u2');
    expect(p4.session.winResult?.pointsAwarded).toBe(70); // 50 + (1+1)*10
  });

  it('draws from drawPile until matching suit, or skips when drawPile is empty', () => {
    const session: CangkulanSession = {
      groupJid: 'g1@g.us',
      hostJid: 'u1',
      phase: 'PLAYING',
      initialHandSize: 5,
      players: [
        {
          jid: 'u1',
          name: 'Andi',
          isBot: false,
          hand: [{ id: 'clubs_4', suit: 'clubs', rank: '4' }],
        },
        {
          jid: 'u2',
          name: 'Budi',
          isBot: false,
          hand: [
            { id: 'spades_8', suit: 'spades', rank: '8' },
            { id: 'diamonds_2', suit: 'diamonds', rank: '2' },
          ],
        },
      ],
      drawPile: [
        { id: 'spades_K', suit: 'spades', rank: 'K' },
        { id: 'hearts_5', suit: 'hearts', rank: '5' },
      ],
      discardPile: [],
      activeSuit: 'spades',
      trickNumber: 1,
      trickPlays: [],
      trickSkippedJids: [],
      turnIndex: 0,
      turnCount: 0,
      isProcessing: false,
      createdAt: 100,
      updatedAt: 100,
    };

    // Draws 5♥️ then K♠️ -> stops and keeps turn on u1
    const drawn = cangkulDrawOrPass(session, 'u1', 200);
    expect(drawn.action).toBe('drew_matching');
    expect(drawn.drawnCards).toHaveLength(2);
    expect(drawn.matchedCard?.id).toBe('spades_K');
    expect(drawn.session.turnIndex).toBe(0);

    // Rejects cangkul once u1 holds spades
    expect(() => cangkulDrawOrPass(drawn.session, 'u1', 201)).toThrowError(
      CangkulanEngineError,
    );

    // If drawPile empty and no matching suit -> passes trick
    const emptyDeckSession: CangkulanSession = {
      ...session,
      drawPile: [],
      trickPlays: [
        {
          playerJid: 'u2',
          playerName: 'Budi',
          card: { id: 'spades_8', suit: 'spades', rank: '8' },
        },
      ],
    };
    const passed = cangkulDrawOrPass(emptyDeckSession, 'u1', 300);
    expect(passed.action).toBe('passed');
    expect(passed.resolvedTrick?.winnerJid).toBe('u2');
    expect(passed.session.activeSuit).toBeNull();
    expect(passed.session.turnIndex).toBe(1);
  });

  it('picks sensible bot moves and handles forfeit leave cleanly', () => {
    let lobby = createCangkulanLobby('g1@g.us', 'u1', 'Andi', 5, 100);
    lobby = joinCangkulanLobby(lobby, 'u2', 'Budi', false, 101);
    const started = startCangkulanGame(lobby, () => 0.2, 200);

    const leadSession: CangkulanSession = { ...started, activeSuit: null };
    const botIdx = pickCangkulanBotCardIndex(leadSession, leadSession.players[0]);
    expect(botIdx).not.toBeNull();

    const left = leaveCangkulanSession(started, 'u1', 300);
    expect(left.forfeitWinner?.winnerJid).toBe('u2');
    expect(left.session.phase).toBe('FINISHED');
  });
});
