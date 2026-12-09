import { afterEach, describe, expect, it, vi } from 'vitest';
import { IncomingRateLimiter } from '../../src/adapter/commandParser.js';
import { OutgoingQueue } from '../../src/adapter/outgoingQueue.js';
import { UnoBotController, type MessageTransport } from '../../src/adapter/whatsapp.js';
import { isBotJid } from '../../src/core/botIdentity.js';
import { createRoom, joinRoom, startGame, updateRoomRules } from '../../src/engine/unoEngine.js';
import {
  createCangkulanLobby,
  joinCangkulanLobby,
  pickCangkulanBotCardIndex,
  sortPlayingHand,
  startCangkulanGame,
} from '../../src/games/cangkulan/engine.js';
import { DominoController } from '../../src/games/domino/controller.js';
import {
  createDominoLobby,
  drawOrPassDomino,
  joinDominoLobby,
  startDominoGame,
} from '../../src/games/domino/engine.js';
import { sanitizeSpoilerNote } from '../../src/games/twentyQuestions/engine.js';
import { parseSecretTargetJson } from '../../src/games/twentyQuestions/prompts.js';
import {
  checkUndercoverWinCondition,
  computeRoleDistribution,
  createUndercoverLobby,
  joinUndercoverLobby,
  MAX_CONSECUTIVE_TIES,
  resolveUndercoverVoting,
  startUndercoverGame,
  submitUndercoverClue,
} from '../../src/games/undercover/engine.js';
import { RoomStore } from '../../src/store/roomStore.js';

describe('Phase 1 Audit Regression Fixes', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('recognizes both UNO/Domino/Cangkulan and Undercover bot JIDs', () => {
    expect(isBotJid('bot_uno_1@bot.uno')).toBe(true);
    expect(isBotJid('bot_uno_domino_1@bot')).toBe(true);
    expect(isBotJid('ucbot:1')).toBe(true);
    expect(isBotJid('628123456789@s.whatsapp.net')).toBe(false);
  });

  it('guards UNO startGame against deck overflow when players x initialHandSize > 100', () => {
    let room = createRoom('g1@g.us', 'p1@s.whatsapp.net', 'P1');
    room = updateRoomRules(room, { initialHandSize: 12 });
    for (let i = 2; i <= 9; i++) {
      room = joinRoom(room, `p${i}@s.whatsapp.net`, `P${i}`);
    }
    expect(() => startGame(room)).toThrow('INVALID_RULE_VALUE');
  });

  it('does not prematurely deadlock Domino drawMode=one while boneyard still has tiles', () => {
    let lobby = createDominoLobby('g@g.us', 'p1', 'A', 1000, { drawMode: 'one' });
    lobby = joinDominoLobby(lobby, 'p2', 'B', false, 1001);
    const started = startDominoGame(lobby, () => 0.5, 1002);

    const session = {
      ...started,
      board: [{ id: '6-6', left: 6, right: 6 }],
      leftEnd: 6,
      rightEnd: 6,
      turnIndex: 0,
      consecutivePasses: 1,
      players: [
        { ...started.players[0], hand: [{ id: '0-1', left: 0, right: 1 }] },
        { ...started.players[1], hand: [{ id: '0-2', left: 0, right: 2 }] },
      ],
      boneyard: [
        { id: '1-6', left: 1, right: 6 },
        { id: '2-3', left: 2, right: 3 },
      ],
    };

    const res = drawOrPassDomino(session, 'p1', 1003);
    expect(res.action).toBe('passed');
    expect(res.finished).toBe(false);
    expect(res.session.boneyard).toHaveLength(1);
  });

  it('preserves Domino lobby timeout when .start fails with NOT_ENOUGH_PLAYERS', async () => {
    vi.useFakeTimers();
    const sent: Array<{ jid: string; text: string }> = [];
    const controller = new DominoController(
      {
        getPrefix: () => '.',
        enqueueText: vi.fn(async (jid, text) => {
          sent.push({ jid, text });
        }),
        safeEnqueueDm: vi.fn(async () => true),
        nowFn: () => 1000,
        botTurnDelayMs: 10,
      },
      { lobbyTimeoutMs: 2000 },
    );

    await controller.handleMessage({
      chatJid: 'g-dom@g.us',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Host',
      text: '.domino',
      isGroup: true,
    });
    expect(controller.hasActiveSession('g-dom@g.us')).toBe(true);

    // Solo .start fails validation
    await controller.handleMessage({
      chatJid: 'g-dom@g.us',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Host',
      text: '.start',
      isGroup: true,
    });
    expect(controller.hasActiveSession('g-dom@g.us')).toBe(true);

    // Lobby timer must still fire and clean up the zombie lobby
    await vi.advanceTimersByTimeAsync(2100);
    expect(controller.hasActiveSession('g-dom@g.us')).toBe(false);
  });

  it('respects aceMode=low in Cangkulan hand sorting and bot AI selection', () => {
    const cards = [
      { id: 'spades_A', suit: 'spades' as const, rank: 'A' as const },
      { id: 'spades_2', suit: 'spades' as const, rank: '2' as const },
      { id: 'spades_K', suit: 'spades' as const, rank: 'K' as const },
    ];
    const sortedLow = sortPlayingHand(cards, 'low');
    expect(sortedLow[0].rank).toBe('A');
    expect(sortedLow[2].rank).toBe('K');

    let lobby = createCangkulanLobby('g@g.us', 'p1', 'A', undefined, 1000, {
      aceMode: 'low',
    });
    lobby = joinCangkulanLobby(lobby, 'p2', 'B', true, 1001);
    const started = startCangkulanGame(lobby, () => 0.3, 1002);
    const session = {
      ...started,
      activeSuit: 'spades' as const,
      trickPlays: [
        {
          playerJid: 'p1',
          playerName: 'A',
          card: { id: 'spades_3', suit: 'spades' as const, rank: '3' as const },
        },
      ],
    };
    const bot = {
      ...started.players[1],
      hand: [
        { id: 'spades_A', suit: 'spades' as const, rank: 'A' as const },
        { id: 'spades_4', suit: 'spades' as const, rank: '4' as const },
      ],
    };
    // With aceMode=low, Ace (strength 1) cannot beat 3 (strength 3), so bot picks index 2 (4 of spades)
    expect(pickCangkulanBotCardIndex(session, bot)).toBe(2);
  });

  it('fixes Undercover role distribution, Mr. White win math, spaced secret clues, and tie cap', () => {
    // 5 players with undercoverCount=2 must keep civilians > undercovers (3C, 2U, 0MW)
    const dist = computeRoleDistribution(5, { undercoverCount: 2, mrWhiteMode: 'on' });
    expect(dist.filter((r) => r === 'civilian')).toHaveLength(3);
    expect(dist.filter((r) => r === 'undercover')).toHaveLength(2);
    expect(dist.filter((r) => r === 'mr_white')).toHaveLength(0);

    // With 1C, 1U, 1MW alive, game should NOT immediately award win to Undercover
    const midPlayers = [
      { jid: '1', name: 'A', role: 'civilian' as const, alive: true, isBot: false },
      { jid: '2', name: 'B', role: 'undercover' as const, alive: true, isBot: false },
      { jid: '3', name: 'C', role: 'mr_white' as const, alive: true, isBot: false },
    ];
    expect(checkUndercoverWinCondition(midPlayers)).toBeUndefined();

    // Spaced/dotted secret clue must be rejected
    let lobby = createUndercoverLobby('g@g.us', 'p1', 'A');
    lobby = joinUndercoverLobby(lobby, 'p2', 'B');
    lobby = joinUndercoverLobby(lobby, 'p3', 'C');
    let game = startUndercoverGame(
      lobby,
      { category: 'Minuman', civilianWord: 'Kopi', undercoverWord: 'Teh' },
      'local',
      () => 0,
    );
    const speaker = game.players.find((p) => p.jid === game.clueOrder[0])!;
    const spacedSecret = (speaker.word ?? 'Kopi').split('').join('.');
    expect(() => submitUndercoverClue(game, speaker.jid, `suka ${spacedSecret}`)).toThrow(
      'CLUE_CONTAINS_SECRET',
    );

    // Consecutive ties terminate cleanly at MAX_CONSECUTIVE_TIES
    let votingSession = { ...game, phase: 'VOTING_PHASE' as const, votes: {}, consecutiveTies: MAX_CONSECUTIVE_TIES - 1 };
    const tieEnd = resolveUndercoverVoting(votingSession, () => 0);
    expect(tieEnd.outcome).toBe('draw_timeout');
  });

  it('blocks spaced spoilers in 20Q notes and hints', () => {
    const target = {
      word: 'Kucing',
      aliases: ['meong'],
      category: 'Hewan',
      hints: ['h1', 'h2', 'h3'] as [string, string, string],
    };
    expect(sanitizeSpoilerNote('Jawabannya adalah K u c i n g', target)).toBeUndefined();

    const parsed = parseSecretTargetJson(
      JSON.stringify({
        word: 'Kucing',
        aliases: ['meong'],
        category: 'Hewan',
        hints: ['Hewan peliharaan', 'Sering disebut K.u.c.i.n.g', 'Suka ikan'],
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.hints[1].toLowerCase()).not.toContain('k.u.c.i.n.g');
  });

  it('enforces daily AI quota on game module generate() calls', async () => {
    const generateSpy = vi.fn(async () =>
      JSON.stringify([
        {
          question: 'Q1?',
          options: ['A', 'B', 'C', 'D'],
          correctIndex: 0,
          explanation: 'Exp',
        },
        {
          question: 'Q2?',
          options: ['A', 'B', 'C', 'D'],
          correctIndex: 1,
          explanation: 'Exp',
        },
        {
          question: 'Q3?',
          options: ['A', 'B', 'C', 'D'],
          correctIndex: 2,
          explanation: 'Exp',
        },
      ]),
    );
    const transport: MessageTransport = {
      sendText: vi.fn(async () => {}),
      sendSticker: vi.fn(async () => {}),
    };
    const controller = new UnoBotController({
      transport,
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0 }),
      store: new RoomStore(),
      rateLimiter: new IncomingRateLimiter(0),
      aiDailyLimit: 1,
      aiClient: {
        ask: vi.fn(async () => 'ok'),
        generate: generateSpy,
      },
    });

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'A',
      text: '.kuis umum 3',
      isGroup: true,
    });
    expect(generateSpy).toHaveBeenCalledTimes(1);

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'A',
      text: '.stop',
      isGroup: true,
    });

    // Second trivia game hits daily limit=1 and falls back to local bank without calling Gemini again
    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'A',
      text: '.kuis sains 3',
      isGroup: true,
    });
    expect(generateSpy).toHaveBeenCalledTimes(1);
    controller.clearAllGames();
  });
});
