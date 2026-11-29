import { describe, expect, it } from 'vitest';
import {
  catchUno,
  createDeck,
  createRoom,
  drawCard,
  forfeitPlayer,
  getActiveColor,
  joinRoom,
  pickAutoPlayCard,
  playCard,
  playComboCards,
  sortHand,
  startGame,
  UnoEngineError,
  updateRoomRules,
} from '../src/engine/unoEngine.js';
import type { Card, GameRoom, Player } from '../src/types/game.js';

function makePlayer(jid: string, name: string, hand: Card[], calledUno = false): Player {
  return { jid, name, hand, calledUno };
}

function makePlayingRoom(overrides: Partial<GameRoom> = {}): GameRoom {
  return {
    groupJid: '123456@g.us',
    status: 'PLAYING',
    hostJid: 'p0@s.whatsapp.net',
    players: [
      makePlayer('p0@s.whatsapp.net', 'Player 0', [{ id: 'red_9_a', color: 'red', value: '9' }]),
      makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'blue_1_a', color: 'blue', value: '1' }]),
      makePlayer('p2@s.whatsapp.net', 'Player 2', [{ id: 'green_3_a', color: 'green', value: '3' }]),
    ],
    turnIndex: 0,
    direction: 1,
    drawPile: [
      { id: 'yellow_4_a', color: 'yellow', value: '4' },
      { id: 'blue_7_a', color: 'blue', value: '7' },
      { id: 'green_8_a', color: 'green', value: '8' },
      { id: 'red_2_a', color: 'red', value: '2' },
    ],
    discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    allowStacking: false,
    pendingDrawStack: 0,
    isProcessing: false,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('UNO Core Game Engine (docs/07-TEST-PLAN.md)', () => {
  it('UT-01: createDeck() returns 108 cards with valid color and value distribution', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(108);

    const uniqueIds = new Set(deck.map((c) => c.id));
    expect(uniqueIds.size).toBe(108);

    for (const color of ['red', 'yellow', 'green', 'blue'] as const) {
      const colored = deck.filter((c) => c.color === color);
      expect(colored).toHaveLength(25);
      expect(colored.filter((c) => c.value === '0')).toHaveLength(1);
      for (const val of ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'skip', 'reverse', 'draw2'] as const) {
        expect(colored.filter((c) => c.value === val)).toHaveLength(2);
      }
    }

    expect(deck.filter((c) => c.color === 'wild' && c.value === 'wild')).toHaveLength(4);
    expect(deck.filter((c) => c.color === 'wild' && c.value === 'wild_draw4')).toHaveLength(4);
  });

  it('UT-02: matching color (red_5 -> red_9) is valid, discardPile +1, hand -1', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [
          { id: 'red_9_a', color: 'red', value: '9' },
          { id: 'blue_2_a', color: 'blue', value: '2' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'green_1_a', color: 'green', value: '1' }]),
      ],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });

    const result = playCard(room, 'p0@s.whatsapp.net', 'red_9_a');
    expect(result.playedCard.id).toBe('red_9_a');
    expect(result.room.discardPile).toHaveLength(2);
    expect(result.room.discardPile[1].id).toBe('red_9_a');
    expect(result.room.players[0].hand).toHaveLength(1);
    expect(room.discardPile).toHaveLength(1);
  });

  it('UT-03: matching value (red_5 -> blue_5) is valid and active color becomes blue', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [
          { id: 'blue_5_a', color: 'blue', value: '5' },
          { id: 'red_2_a', color: 'red', value: '2' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'green_1_a', color: 'green', value: '1' }]),
      ],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });

    const result = playCard(room, 'p0@s.whatsapp.net', 'blue_5_a');
    const topCard = result.room.discardPile[result.room.discardPile.length - 1];
    expect(topCard.id).toBe('blue_5_a');
    expect(getActiveColor(topCard)).toBe('blue');
  });

  it('UT-04: non-matching card (red_5 -> green_2) throws INVALID_CARD_MATCH without mutating room', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [{ id: 'green_2_a', color: 'green', value: '2' }]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'blue_1_a', color: 'blue', value: '1' }]),
      ],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });
    const snapshot = JSON.stringify(room);

    expect(() => playCard(room, 'p0@s.whatsapp.net', 'green_2_a')).toThrow(UnoEngineError);
    expect(() => playCard(room, 'p0@s.whatsapp.net', 'green_2_a')).toThrow('INVALID_CARD_MATCH');
    expect(JSON.stringify(room)).toBe(snapshot);
  });

  it('UT-05: playing out of turn throws NOT_YOUR_TURN', () => {
    const room = makePlayingRoom({
      turnIndex: 0,
    });

    expect(() => playCard(room, 'p1@s.whatsapp.net', 'blue_1_a')).toThrow('NOT_YOUR_TURN');
  });

  it('UT-06: wild with chosenColor yellow sets active color to yellow for next play', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [
          { id: 'wild_1', color: 'wild', value: 'wild' },
          { id: 'red_2_a', color: 'red', value: '2' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [
          { id: 'yellow_3_a', color: 'yellow', value: '3' },
          { id: 'red_4_a', color: 'red', value: '4' },
        ]),
      ],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });

    const afterWild = playCard(room, 'p0@s.whatsapp.net', 'wild_1', 'yellow');
    const topAfterWild = afterWild.room.discardPile[afterWild.room.discardPile.length - 1];
    expect(getActiveColor(topAfterWild)).toBe('yellow');

    expect(() => playCard(afterWild.room, 'p1@s.whatsapp.net', 'red_4_a')).toThrow('INVALID_CARD_MATCH');

    const afterYellow = playCard(afterWild.room, 'p1@s.whatsapp.net', 'yellow_3_a');
    expect(afterYellow.playedCard.id).toBe('yellow_3_a');
  });

  it('UT-07: reverse with 2 players keeps turnIndex at 0', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [
          { id: 'red_reverse_a', color: 'red', value: 'reverse' },
          { id: 'red_1_a', color: 'red', value: '1' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'blue_2_a', color: 'blue', value: '2' }]),
      ],
      turnIndex: 0,
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });

    const result = playCard(room, 'p0@s.whatsapp.net', 'red_reverse_a');
    expect(result.room.turnIndex).toBe(0);
  });

  it('UT-08: reverse with 3 players sets direction to -1 and turnIndex to 2', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [
          { id: 'red_reverse_a', color: 'red', value: 'reverse' },
          { id: 'red_1_a', color: 'red', value: '1' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'blue_2_a', color: 'blue', value: '2' }]),
        makePlayer('p2@s.whatsapp.net', 'Player 2', [{ id: 'green_3_a', color: 'green', value: '3' }]),
      ],
      turnIndex: 0,
      direction: 1,
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });

    const result = playCard(room, 'p0@s.whatsapp.net', 'red_reverse_a');
    expect(result.room.direction).toBe(-1);
    expect(result.room.turnIndex).toBe(2);
  });

  it('UT-09: draw2 with 3 players gives player 1 two cards and skips to player 2', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [
          { id: 'red_draw2_a', color: 'red', value: 'draw2' },
          { id: 'red_1_a', color: 'red', value: '1' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'blue_2_a', color: 'blue', value: '2' }]),
        makePlayer('p2@s.whatsapp.net', 'Player 2', [{ id: 'green_3_a', color: 'green', value: '3' }]),
      ],
      turnIndex: 0,
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });

    const result = playCard(room, 'p0@s.whatsapp.net', 'red_draw2_a');
    expect(result.room.players[1].hand).toHaveLength(3);
    expect(result.penaltyCards).toHaveLength(2);
    expect(result.room.turnIndex).toBe(2);
  });

  it('UT-10: catchUno penalizes player with 1 card and calledUno=false by adding 2 cards', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [{ id: 'red_9_a', color: 'red', value: '9' }], false),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'blue_1_a', color: 'blue', value: '1' }], false),
      ],
    });

    const result = catchUno(room, 'p1@s.whatsapp.net', 'p0@s.whatsapp.net');
    expect(result.caughtPlayer.jid).toBe('p0@s.whatsapp.net');
    expect(result.penaltyCards).toHaveLength(2);
    expect(result.room.players[0].hand).toHaveLength(3);
    expect(result.room.players[0].calledUno).toBe(false);
  });

  it('UT-11: drawing when drawPile is empty recycles 14 discard cards into drawPile and keeps top card', () => {
    const discardPile: Card[] = Array.from({ length: 15 }, (_, idx) => ({
      id: `red_${(idx % 9) + 1}_${idx}`,
      color: 'red',
      value: String((idx % 9) + 1) as Card['value'],
    }));
    const expectedTopId = discardPile[discardPile.length - 1].id;

    const room = makePlayingRoom({
      drawPile: [],
      discardPile,
      turnIndex: 0,
    });

    const result = drawCard(room, 'p0@s.whatsapp.net', () => 0.5);
    expect(result.recycled).toBe(true);
    expect(result.drawnCards).toHaveLength(1);
    expect(result.room.players[0].hand).toHaveLength(2);
    expect(result.room.drawPile).toHaveLength(13);
    expect(result.room.discardPile).toHaveLength(1);
    expect(result.room.discardPile[0].id).toBe(expectedTopId);
  });

  it('UT-12: playing last valid card sets room.status to FINISHED and records winner', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [{ id: 'red_9_a', color: 'red', value: '9' }], true),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'blue_1_a', color: 'blue', value: '1' }], false),
      ],
      turnIndex: 0,
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });

    const result = playCard(room, 'p0@s.whatsapp.net', 'red_9_a');
    expect(result.room.status).toBe('FINISHED');
    expect(result.room.winnerJid).toBe('p0@s.whatsapp.net');
    expect(result.winner?.jid).toBe('p0@s.whatsapp.net');
    expect(result.room.players[0].hand).toHaveLength(0);
  });

  it('enforces stacking (+2/+4) when allowStacking=true and clears stack on draw', () => {
    const room = makePlayingRoom({
      allowStacking: true,
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [
          { id: 'red_draw2_a', color: 'red', value: 'draw2' },
          { id: 'red_1_a', color: 'red', value: '1' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [
          { id: 'blue_draw2_a', color: 'blue', value: 'draw2' },
          { id: 'red_8_a', color: 'red', value: '8' },
        ]),
        makePlayer('p2@s.whatsapp.net', 'Player 2', [
          { id: 'green_3_a', color: 'green', value: '3' },
        ]),
      ],
      turnIndex: 0,
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });

    const afterP0 = playCard(room, 'p0@s.whatsapp.net', 'red_draw2_a');
    expect(afterP0.room.pendingDrawStack).toBe(2);
    expect(afterP0.room.turnIndex).toBe(1);

    // Normal matching card must be rejected while pendingDrawStack > 0
    expect(() => playCard(afterP0.room, 'p1@s.whatsapp.net', 'red_8_a')).toThrow(
      'MUST_STACK_OR_DRAW',
    );

    // Stacking another draw2 succeeds and increases stack to 4
    const afterP1 = playCard(afterP0.room, 'p1@s.whatsapp.net', 'blue_draw2_a');
    expect(afterP1.room.pendingDrawStack).toBe(4);
    expect(afterP1.room.turnIndex).toBe(2);

    // Player 2 draws all 4 stacked cards and resets pendingDrawStack
    const afterP2Draw = drawCard(afterP1.room, 'p2@s.whatsapp.net');
    expect(afterP2Draw.drawnCards).toHaveLength(4);
    expect(afterP2Draw.room.pendingDrawStack).toBe(0);
    expect(afterP2Draw.room.players[2].hand).toHaveLength(5);
  });

  it('forfeitPlayer ends game on 2 players and continues cleanly on 3 players', () => {
    const twoPlayerRoom = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [{ id: 'red_9_a', color: 'red', value: '9' }]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'blue_1_a', color: 'blue', value: '1' }]),
      ],
      turnIndex: 0,
    });

    const twoPlayerRes = forfeitPlayer(twoPlayerRoom, 'p0@s.whatsapp.net');
    expect(twoPlayerRes.room.status).toBe('FINISHED');
    expect(twoPlayerRes.winner?.jid).toBe('p1@s.whatsapp.net');
    expect(twoPlayerRes.room.drawPile.length).toBe(twoPlayerRoom.drawPile.length + 1);

    const threePlayerRoom = makePlayingRoom({
      turnIndex: 1,
      pendingDrawStack: 4,
    });
    const threePlayerRes = forfeitPlayer(threePlayerRoom, 'p1@s.whatsapp.net');
    expect(threePlayerRes.room.status).toBe('PLAYING');
    expect(threePlayerRes.winner).toBeUndefined();
    expect(threePlayerRes.room.players).toHaveLength(2);
    expect(threePlayerRes.room.turnIndex).toBe(1);
    expect(threePlayerRes.room.pendingDrawStack).toBe(0);
  });

  it('sorts hands by color (red -> yellow -> green -> blue -> wild) and value', () => {
    const sorted = sortHand([
      { id: 'wild_1', color: 'wild', value: 'wild' },
      { id: 'blue_0', color: 'blue', value: '0' },
      { id: 'yellow_8_a', color: 'yellow', value: '8' },
      { id: 'red_skip_a', color: 'red', value: 'skip' },
      { id: 'red_1_a', color: 'red', value: '1' },
      { id: 'green_3_a', color: 'green', value: '3' },
    ]);
    expect(sorted.map((c) => c.id)).toEqual([
      'red_1_a',
      'red_skip_a',
      'yellow_8_a',
      'green_3_a',
      'blue_0',
      'wild_1',
    ]);

    let room = createRoom('g1@g.us', 'p0@s.whatsapp.net', 'P0');
    room = joinRoom(room, 'p1@s.whatsapp.net', 'P1');
    const started = startGame(room, () => 0.2);
    for (const player of started.players) {
      expect(player.hand).toEqual(sortHand(player.hand));
    }
  });

  it('playComboCards plays multiple same-value cards and rejects mixed values', () => {
    const room = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'Player 0', [
          { id: 'yellow_4_a', color: 'yellow', value: '4' },
          { id: 'green_4_a', color: 'green', value: '4' },
          { id: 'blue_7_a', color: 'blue', value: '7' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'Player 1', [{ id: 'red_1_a', color: 'red', value: '1' }]),
      ],
      discardPile: [{ id: 'red_4_a', color: 'red', value: '4' }],
      turnIndex: 0,
    });

    expect(() =>
      playComboCards(room, 'p0@s.whatsapp.net', ['yellow_4_a', 'blue_7_a']),
    ).toThrow('INVALID_COMBO_VALUES');

    const res = playComboCards(room, 'p0@s.whatsapp.net', ['yellow_4_a', 'green_4_a']);
    expect(res.playedCards).toHaveLength(2);
    expect(res.room.players[0].hand).toHaveLength(1);
    expect(res.room.discardPile.at(-1)?.id).toBe('green_4_a');
    expect(getActiveColor(res.room.discardPile.at(-1)!)).toBe('green');
  });

  it('pickAutoPlayCard prioritizes normal cards, then action, then wild with dominant hand color', () => {
    const room = makePlayingRoom({
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });
    const player = makePlayer('p0@s.whatsapp.net', 'Player 0', [
      { id: 'wild_1', color: 'wild', value: 'wild' },
      { id: 'red_skip_a', color: 'red', value: 'skip' },
      { id: 'red_9_a', color: 'red', value: '9' },
    ]);
    expect(pickAutoPlayCard(room, player)?.card.id).toBe('red_9_a');

    const wildOnlyPlayer = makePlayer('p0@s.whatsapp.net', 'Player 0', [
      { id: 'wild_1', color: 'wild', value: 'wild' },
      { id: 'blue_2_a', color: 'blue', value: '2' },
      { id: 'blue_3_a', color: 'blue', value: '3' },
    ]);
    expect(pickAutoPlayCard(room, wildOnlyPlayer)).toEqual({
      card: { id: 'wild_1', color: 'wild', value: 'wild' },
      chosenColor: 'blue',
    });

    const noMatchPlayer = makePlayer('p0@s.whatsapp.net', 'Player 0', [
      { id: 'blue_2_a', color: 'blue', value: '2' },
    ]);
    expect(pickAutoPlayCard(room, noMatchPlayer)).toBeNull();
  });

  it('rotates all hands in direction of play when card 0 is played', () => {
    const baseRoom = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'P0', [
          { id: 'red_0', color: 'red', value: '0' },
          { id: 'red_9_a', color: 'red', value: '9' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'P1', [{ id: 'blue_1_a', color: 'blue', value: '1' }]),
        makePlayer('p2@s.whatsapp.net', 'P2', [{ id: 'green_2_a', color: 'green', value: '2' }]),
      ],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
      direction: 1,
      turnIndex: 0,
    });

    // Forward direction (+1): P0 -> P1 -> P2 -> P0
    const fwd = playCard(baseRoom, 'p0@s.whatsapp.net', 'red_0');
    expect(fwd.handsRotated).toBe(true);
    expect(fwd.room.players[0].hand.map((c) => c.id)).toEqual(['green_2_a']);
    expect(fwd.room.players[1].hand.map((c) => c.id)).toEqual(['red_9_a']);
    expect(fwd.room.players[2].hand.map((c) => c.id)).toEqual(['blue_1_a']);

    // Reverse direction (-1): P0 -> P2 -> P1 -> P0
    const rev = playCard({ ...baseRoom, direction: -1 }, 'p0@s.whatsapp.net', 'red_0');
    expect(rev.handsRotated).toBe(true);
    expect(rev.room.players[0].hand.map((c) => c.id)).toEqual(['blue_1_a']);
    expect(rev.room.players[2].hand.map((c) => c.id)).toEqual(['red_9_a']);
    expect(rev.room.players[1].hand.map((c) => c.id)).toEqual(['green_2_a']);

    // Playing 0 as last card still wins immediately without rotating
    const winRoom = makePlayingRoom({
      players: [
        makePlayer('p0@s.whatsapp.net', 'P0', [{ id: 'red_0', color: 'red', value: '0' }]),
        makePlayer('p1@s.whatsapp.net', 'P1', [{ id: 'blue_1_a', color: 'blue', value: '1' }]),
      ],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
    });
    const winRes = playCard(winRoom, 'p0@s.whatsapp.net', 'red_0');
    expect(winRes.room.status).toBe('FINISHED');
    expect(winRes.handsRotated).toBe(false);
  });

  it('supports RoomRules: sevenSwap, drawUntilPlayable, and custom initialHandSize', () => {
    let lobby = createRoom('g1@g.us', 'p0@s.whatsapp.net', 'P0');
    lobby = joinRoom(lobby, 'p1@s.whatsapp.net', 'P1');
    lobby = updateRoomRules(lobby, {
      initialHandSize: 5,
      sevenSwap: true,
      drawUntilPlayable: true,
      allowCombo: false,
    });
    const started = startGame(lobby, () => 0.2);
    expect(started.players[1].hand).toHaveLength(5);
    expect(() =>
      playComboCards(started, started.players[0].jid, [
        started.players[0].hand[0].id,
        started.players[0].hand[1].id,
      ]),
    ).toThrow('COMBO_DISABLED');

    // sevenSwap swaps hand with opponent holding fewest cards
    const sevenRoom = makePlayingRoom({
      rules: {
        allowStacking: false,
        allowCombo: true,
        zeroRotate: true,
        sevenSwap: true,
        drawUntilPlayable: false,
        continueAfterWin: false,
        afkMode: 'auto_play',
        initialHandSize: 7,
      },
      players: [
        makePlayer('p0@s.whatsapp.net', 'P0', [
          { id: 'red_7_a', color: 'red', value: '7' },
          { id: 'red_9_a', color: 'red', value: '9' },
          { id: 'red_8_a', color: 'red', value: '8' },
        ]),
        makePlayer('p1@s.whatsapp.net', 'P1', [
          { id: 'blue_1_a', color: 'blue', value: '1' },
          { id: 'blue_2_a', color: 'blue', value: '2' },
        ]),
        makePlayer('p2@s.whatsapp.net', 'P2', [{ id: 'green_3_a', color: 'green', value: '3' }]),
      ],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
      turnIndex: 0,
    });
    const sevenRes = playCard(sevenRoom, 'p0@s.whatsapp.net', 'red_7_a');
    expect(sevenRes.swappedWith?.jid).toBe('p2@s.whatsapp.net');
    expect(sevenRes.room.players[0].hand.map((c) => c.id)).toEqual(['green_3_a']);
    expect(sevenRes.room.players[2].hand.map((c) => c.id)).toEqual(['red_9_a', 'red_8_a']);

    // drawUntilPlayable keeps drawing until a matching card is found
    const drawRoom = makePlayingRoom({
      rules: {
        allowStacking: false,
        allowCombo: true,
        zeroRotate: true,
        sevenSwap: false,
        drawUntilPlayable: true,
        continueAfterWin: false,
        afkMode: 'auto_play',
        initialHandSize: 7,
      },
      drawPile: [
        { id: 'red_2_a', color: 'red', value: '2' },
        { id: 'blue_7_a', color: 'blue', value: '7' },
        { id: 'green_8_a', color: 'green', value: '8' },
      ],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
      turnIndex: 0,
    });
    const drawRes = drawCard(drawRoom, 'p0@s.whatsapp.net');
    expect(drawRes.drawnCards.map((c) => c.id)).toEqual(['green_8_a', 'blue_7_a', 'red_2_a']);
  });

  it('continueAfterWin keeps 3-player game going until 2nd player finishes', () => {
    const room = makePlayingRoom({
      rules: {
        allowStacking: false,
        allowCombo: true,
        zeroRotate: true,
        sevenSwap: false,
        drawUntilPlayable: false,
        continueAfterWin: true,
        afkMode: 'auto_play',
        initialHandSize: 7,
      },
      players: [
        makePlayer('p0@s.whatsapp.net', 'P0', [{ id: 'red_9_a', color: 'red', value: '9' }]),
        makePlayer('p1@s.whatsapp.net', 'P1', [{ id: 'red_1_a', color: 'red', value: '1' }]),
        makePlayer('p2@s.whatsapp.net', 'P2', [{ id: 'blue_2_a', color: 'blue', value: '2' }]),
      ],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
      turnIndex: 0,
    });

    const firstFinish = playCard(room, 'p0@s.whatsapp.net', 'red_9_a');
    expect(firstFinish.room.status).toBe('PLAYING');
    expect(firstFinish.winner).toBeUndefined();
    expect(firstFinish.finishedPlayer?.jid).toBe('p0@s.whatsapp.net');
    expect(firstFinish.room.players.map((p) => p.jid)).toEqual([
      'p1@s.whatsapp.net',
      'p2@s.whatsapp.net',
    ]);
    expect(firstFinish.room.turnIndex).toBe(0);

    // P1 finishes next -> game ends with P0 as #1 winner and podium [P0, P1]
    const secondFinish = playCard(firstFinish.room, 'p1@s.whatsapp.net', 'red_1_a');
    expect(secondFinish.room.status).toBe('FINISHED');
    expect(secondFinish.winner?.jid).toBe('p0@s.whatsapp.net');
    expect(secondFinish.room.finishedPlayers?.map((p) => p.jid)).toEqual([
      'p0@s.whatsapp.net',
      'p1@s.whatsapp.net',
    ]);
  });
});
