import { describe, expect, it } from 'vitest';
import {
  isDominoHandCommand,
  isDominoStartCommand,
  parseDominoCommand,
} from '../../../src/games/domino/commands.js';
import {
  addDominoBots,
  createDominoDeck,
  createDominoLobby,
  DominoEngineError,
  drawOrPassDomino,
  joinDominoLobby,
  leaveDominoSession,
  pickDominoBotMove,
  playDominoTile,
  removeDominoBot,
  startDominoGame,
} from '../../../src/games/domino/engine.js';
import type { DominoSession } from '../../../src/games/domino/types.js';

describe('Domino Command Parser', () => {
  it('parses start, lobby, shorthand index, side, tile notation, and pass commands', () => {
    expect(isDominoStartCommand('.domino')).toBe(true);
    expect(isDominoStartCommand('.gaple')).toBe(true);
    expect(isDominoStartCommand('.uno')).toBe(false);
    expect(isDominoHandCommand('.hand')).toBe(true);
    expect(isDominoHandCommand('.batu')).toBe(true);

    expect(parseDominoCommand('.domino')).toEqual({ type: 'create' });
    expect(parseDominoCommand('.2')).toEqual({
      type: 'play_index',
      index: 2,
      side: undefined,
    });
    expect(parseDominoCommand('.2 kiri')).toEqual({
      type: 'play_index',
      index: 2,
      side: 'left',
    });
    expect(parseDominoCommand('.play 4 kanan')).toEqual({
      type: 'play_index',
      index: 4,
      side: 'right',
    });
    expect(parseDominoCommand('.3-5 kiri')).toEqual({
      type: 'play_tile',
      left: 3,
      right: 5,
      side: 'left',
    });
    expect(parseDominoCommand('.play 6 6')).toEqual({
      type: 'play_tile',
      left: 6,
      right: 6,
      side: undefined,
    });
    expect(parseDominoCommand('.pass')).toEqual({ type: 'pass_or_draw' });
    expect(parseDominoCommand('.draw')).toEqual({ type: 'pass_or_draw' });
    expect(parseDominoCommand('.help domino')).toBeNull();
  });
});

describe('Domino Engine', () => {
  it('creates a valid 28-tile double-six deck with unique IDs', () => {
    const deck = createDominoDeck();
    expect(deck).toHaveLength(28);
    expect(new Set(deck.map((t) => t.id)).size).toBe(28);
  });

  it('deals 7 tiles per player and leaves remaining tiles in boneyard', () => {
    let lobby = createDominoLobby('g1@g.us', 'u1', 'Andi', 100);
    lobby = joinDominoLobby(lobby, 'u2', 'Budi', false, 101);
    const started2 = startDominoGame(lobby, () => 0.42, 200);
    expect(started2.phase).toBe('PLAYING');
    expect(started2.players[0].hand).toHaveLength(7);
    expect(started2.players[1].hand).toHaveLength(7);
    expect(started2.boneyard).toHaveLength(14);

    const withBots = addDominoBots(lobby, 2, 102);
    expect(withBots.addedNames).toHaveLength(2);
    const started4 = startDominoGame(withBots.session, () => 0.25, 200);
    expect(started4.players).toHaveLength(4);
    expect(started4.boneyard).toHaveLength(0);

    const removed = removeDominoBot(withBots.session, 103);
    expect(removed.removedName).toBeTruthy();
    expect(removed.session.players).toHaveLength(3);
  });

  it('orients tiles properly on left/right ends and asks side choice when both ends match', () => {
    const session: DominoSession = {
      groupJid: 'g1@g.us',
      hostJid: 'u1',
      phase: 'PLAYING',
      players: [
        {
          jid: 'u1',
          name: 'Andi',
          isBot: false,
          hand: [
            { id: '2-5', left: 2, right: 5 },
            { id: '0-1', left: 0, right: 1 },
          ],
        },
        {
          jid: 'u2',
          name: 'Budi',
          isBot: false,
          hand: [{ id: '2-6', left: 2, right: 6 }],
        },
      ],
      boneyard: [],
      board: [{ id: '2-5_init', left: 2, right: 5 }],
      leftEnd: 2,
      rightEnd: 5,
      turnIndex: 0,
      turnCount: 1,
      consecutivePasses: 0,
      isProcessing: false,
      createdAt: 100,
      updatedAt: 100,
    };

    // Matches both ends (2 and 5) -> requires explicit side choice
    expect(() => playDominoTile(session, 'u1', { index: 1 })).toThrowError(
      DominoEngineError,
    );
    try {
      playDominoTile(session, 'u1', { index: 1 });
    } catch (err) {
      expect((err as DominoEngineError).code).toBe('NEED_SIDE_CHOICE');
    }

    // Play on left: [2|5] must flip to [5|2] so right(2) touches leftEnd(2)
    const playedLeft = playDominoTile(session, 'u1', { left: 5, right: 2 }, 'left', 200);
    expect(playedLeft.placedSide).toBe('left');
    expect(playedLeft.session.leftEnd).toBe(5);
    expect(playedLeft.session.rightEnd).toBe(5);
    expect(playedLeft.session.board[0]).toEqual({ id: '2-5', left: 5, right: 2 });
  });

  it('draws from boneyard until playable, and rejects pass if player has a playable tile', () => {
    const session: DominoSession = {
      groupJid: 'g1@g.us',
      hostJid: 'u1',
      phase: 'PLAYING',
      players: [
        {
          jid: 'u1',
          name: 'Andi',
          isBot: false,
          hand: [{ id: '0-1', left: 0, right: 1 }],
        },
        {
          jid: 'u2',
          name: 'Budi',
          isBot: false,
          hand: [{ id: '6-6', left: 6, right: 6 }],
        },
      ],
      boneyard: [
        { id: '3-6', left: 3, right: 6 },
        { id: '1-4', left: 1, right: 4 },
      ],
      board: [{ id: '3-5', left: 3, right: 5 }],
      leftEnd: 3,
      rightEnd: 5,
      turnIndex: 0,
      turnCount: 1,
      consecutivePasses: 0,
      isProcessing: false,
      createdAt: 100,
      updatedAt: 100,
    };

    // Draws 1-4 (no match), then 3-6 (matches leftEnd 3) -> keeps turn
    const drawn = drawOrPassDomino(session, 'u1', 200);
    expect(drawn.action).toBe('drew_playable');
    expect(drawn.drawnTiles).toHaveLength(2);
    expect(drawn.session.turnIndex).toBe(0);
    expect(drawn.session.boneyard).toHaveLength(0);

    // Now u1 has a playable tile -> cannot draw/pass anymore
    expect(() => drawOrPassDomino(drawn.session, 'u1', 201)).toThrowError(
      DominoEngineError,
    );
  });

  it('detects Domino win (0 tiles) and Deadlock (lowest pips wins)', () => {
    // 1) Domino win
    const winSession: DominoSession = {
      groupJid: 'g1@g.us',
      hostJid: 'u1',
      phase: 'PLAYING',
      players: [
        { jid: 'u1', name: 'Andi', isBot: false, hand: [{ id: '4-5', left: 4, right: 5 }] },
        { jid: 'u2', name: 'Budi', isBot: false, hand: [{ id: '6-6', left: 6, right: 6 }] },
      ],
      boneyard: [],
      board: [{ id: '3-4', left: 3, right: 4 }],
      leftEnd: 3,
      rightEnd: 4,
      turnIndex: 0,
      turnCount: 5,
      consecutivePasses: 0,
      isProcessing: false,
      createdAt: 100,
      updatedAt: 100,
    };

    const won = playDominoTile(winSession, 'u1', { index: 1 }, undefined, 300);
    expect(won.finished).toBe(true);
    expect(won.session.winResult?.reason).toBe('domino');
    expect(won.session.winResult?.winnerJid).toBe('u1');
    expect(won.session.winResult?.pointsAwarded).toBe(62); // 50 + 12 pips

    // 2) Deadlock win (after u1 plays 3-0, ends are 0 and 4; neither player has 0 or 4)
    const deadlockSession: DominoSession = {
      ...winSession,
      players: [
        {
          jid: 'u1',
          name: 'Andi',
          isBot: false,
          hand: [
            { id: '0-3', left: 0, right: 3 },
            { id: '5-6', left: 5, right: 6 }, // 11 pips remaining
          ],
        },
        {
          jid: 'u2',
          name: 'Budi',
          isBot: false,
          hand: [{ id: '1-2', left: 1, right: 2 }], // 3 pips remaining -> wins deadlock!
        },
      ],
    };

    const deadlocked = playDominoTile(deadlockSession, 'u1', { index: 1 }, undefined, 400);
    expect(deadlocked.finished).toBe(true);
    expect(deadlocked.session.winResult?.reason).toBe('deadlock');
    expect(deadlocked.session.winResult?.winnerJid).toBe('u2');
  });

  it('handles forfeit leave and bot move picking cleanly', () => {
    let lobby = createDominoLobby('g1@g.us', 'u1', 'Andi', 100);
    lobby = joinDominoLobby(lobby, 'u2', 'Budi', false, 101);
    const started = startDominoGame(lobby, () => 0.1, 200);

    const botMove = pickDominoBotMove(started, started.players[started.turnIndex]);
    expect(botMove).not.toBeNull();

    const left = leaveDominoSession(started, 'u1', 300);
    expect(left.forfeitWinner?.winnerJid).toBe('u2');
    expect(left.session.phase).toBe('FINISHED');
  });
});
