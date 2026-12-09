import { describe, expect, it, vi } from 'vitest';
import { IncomingRateLimiter } from '../../src/adapter/commandParser.js';
import { OutgoingQueue } from '../../src/adapter/outgoingQueue.js';
import {
  UnoBotController,
  type IncomingMessageContext,
  type MessageTransport,
} from '../../src/adapter/whatsapp.js';
import {
  cangkulDrawOrPass,
  createCangkulanLobby,
  getCurrentTrickLeaderPlay,
  joinCangkulanLobby,
  startCangkulanGame,
} from '../../src/games/cangkulan/engine.js';
import {
  createDominoLobby,
  drawOrPassDomino,
  joinDominoLobby,
  startDominoGame,
} from '../../src/games/domino/engine.js';
import {
  createTriviaSession,
  submitTriviaAnswer,
  TRIVIA_CORRECT_POINTS,
  TRIVIA_WRONG_PENALTY_POINTS,
} from '../../src/games/trivia/engine.js';
import {
  createTwentyQuestionsSession,
  FALLBACK_SECRET_BANK,
  revealNextHint,
} from '../../src/games/twentyQuestions/engine.js';
import { computeRoleDistribution } from '../../src/games/undercover/engine.js';
import { RoomStore } from '../../src/store/roomStore.js';
import { StatsRepository } from '../../src/store/statsRepository.js';

function createHarness() {
  const sent: Array<{ jid: string; text: string }> = [];
  const transport: MessageTransport = {
    sendText: vi.fn(async (jid, text) => {
      sent.push({ jid, text });
    }),
    sendSticker: vi.fn(async () => {}),
  };
  const queue = new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0 });
  const store = new RoomStore();
  const stats = new StatsRepository(':memory:');
  const controller = new UnoBotController({
    transport,
    queue,
    store,
    rateLimiter: new IncomingRateLimiter(0),
    stats,
    botTurnDelayMs: 10,
  });
  return { sent, store, stats, controller };
}

function makeMsg(
  text: string,
  overrides: Partial<IncomingMessageContext> = {},
): IncomingMessageContext {
  return {
    chatJid: 'group-rules@g.us',
    senderJid: 'host@s.whatsapp.net',
    senderName: 'Host',
    text,
    isGroup: true,
    ...overrides,
  };
}

describe('Per-Game Rules Engine & Multi-Game .rule Routing', () => {
  it('persists generic per-game rules in StatsRepository', () => {
    const stats = new StatsRepository(':memory:');
    expect(stats.getGameRules('g1@g.us', 'domino')).toBeNull();

    stats.saveGameRules('g1@g.us', 'domino', {
      drawMode: 'pass',
      initialHandSize: 6,
      firstTurn: 'random',
      turnTimeoutSec: 60,
    });

    const loaded = stats.getGameRules<{ drawMode: string; initialHandSize: number }>(
      'g1@g.us',
      'domino',
    );
    expect(loaded?.drawMode).toBe('pass');
    expect(loaded?.initialHandSize).toBe(6);
    expect(stats.getGameRules('g1@g.us', 'cangkulan')).toBeNull();
    stats.close();
  });

  it('applies Domino engine rules: initialHandSize, drawMode pass & one', () => {
    let lobby = createDominoLobby('g@g.us', 'p1', 'A', 1000, {
      initialHandSize: 5,
      drawMode: 'pass',
    });
    lobby = joinDominoLobby(lobby, 'p2', 'B', false, 1001);
    const started = startDominoGame(lobby, () => 0.5, 1002);
    expect(started.players[0].hand).toHaveLength(5);
    expect(started.players[1].hand).toHaveLength(5);
    expect(started.boneyard).toHaveLength(18);

    // Force a blocked hand with non-empty boneyard in drawMode='pass'
    const passSession = {
      ...started,
      board: [{ id: '6-6', left: 6, right: 6 }],
      leftEnd: 6,
      rightEnd: 6,
      turnIndex: 0,
      players: [
        { ...started.players[0], hand: [{ id: '0-1', left: 0, right: 1 }] },
        { ...started.players[1], hand: [{ id: '0-6', left: 0, right: 6 }] },
      ],
      boneyard: [{ id: '1-6', left: 1, right: 6 }],
    };
    const passRes = drawOrPassDomino(passSession, 'p1', 1003);
    expect(passRes.action).toBe('passed');
    expect(passRes.drawnTiles).toHaveLength(0);
    expect(passRes.session.boneyard).toHaveLength(1);

    // Same setup in drawMode='one' with non-matching top tile draws only 1 and passes
    const oneSession = {
      ...passSession,
      rules: { ...passSession.rules!, drawMode: 'one' as const },
      boneyard: [
        { id: '1-6', left: 1, right: 6 },
        { id: '2-3', left: 2, right: 3 },
      ],
    };
    const oneRes = drawOrPassDomino(oneSession, 'p1', 1004);
    expect(oneRes.action).toBe('passed');
    expect(oneRes.drawnTiles).toHaveLength(1);
    expect(oneRes.session.boneyard).toHaveLength(1);
  });

  it('applies Cangkulan engine rules: drawMode one/max3 and aceMode low', () => {
    const plays = [
      { playerJid: 'p1', playerName: 'A', card: { id: 'spades_A', suit: 'spades' as const, rank: 'A' as const } },
      { playerJid: 'p2', playerName: 'B', card: { id: 'spades_2', suit: 'spades' as const, rank: '2' as const } },
    ];
    expect(getCurrentTrickLeaderPlay(plays, 'high')?.playerJid).toBe('p1');
    expect(getCurrentTrickLeaderPlay(plays, 'low')?.playerJid).toBe('p2');

    let lobby = createCangkulanLobby('g@g.us', 'p1', 'A', undefined, 1000, {
      initialHandSize: 6,
      drawMode: 'one',
      aceMode: 'low',
    });
    lobby = joinCangkulanLobby(lobby, 'p2', 'B', false, 1001);
    const started = startCangkulanGame(lobby, () => 0.4, 1002);
    expect(started.players[0].hand).toHaveLength(6);

    const drawSession = {
      ...started,
      activeSuit: 'spades' as const,
      turnIndex: 0,
      players: [
        { ...started.players[0], hand: [{ id: 'hearts_5', suit: 'hearts' as const, rank: '5' as const }] },
        started.players[1],
      ],
      drawPile: [
        { id: 'spades_9', suit: 'spades' as const, rank: '9' as const },
        { id: 'clubs_4', suit: 'clubs' as const, rank: '4' as const },
      ],
    };
    const res = cangkulDrawOrPass(drawSession, 'p1', 1003);
    expect(res.action).toBe('passed');
    expect(res.drawnCards).toHaveLength(1);
    expect(res.session.drawPile).toHaveLength(1);
  });

  it('applies Undercover engine rules: mrWhiteMode & undercoverCount', () => {
    const noWhite = computeRoleDistribution(6, { mrWhiteMode: 'off' });
    expect(noWhite.filter((r) => r === 'mr_white')).toHaveLength(0);

    const forceWhite4 = computeRoleDistribution(4, { mrWhiteMode: 'on' });
    expect(forceWhite4.filter((r) => r === 'mr_white')).toHaveLength(1);
    expect(forceWhite4.filter((r) => r === 'civilian')).toHaveLength(2);

    const twoUc5 = computeRoleDistribution(5, { undercoverCount: 2, mrWhiteMode: 'off' });
    expect(twoUc5.filter((r) => r === 'undercover')).toHaveLength(2);
    expect(twoUc5.filter((r) => r === 'civilian')).toHaveLength(3);
  });

  it('applies Trivia engine rules: answerMode all & wrongPenalty', () => {
    const q = {
      question: '2+2?',
      options: ['3', '4', '5', '6'] as [string, string, string, string],
      correctIndex: 1 as const,
      explanation: '2+2=4',
    };
    let session = createTriviaSession('g@g.us', 'h', 'Host', 'Math', [q], 'local', 1000, {
      answerMode: 'all',
      wrongPenalty: true,
    });

    const r1 = submitTriviaAnswer(session, 'p1', 'A', 1, 1001);
    expect(r1.outcome).toBe('correct');
    if (r1.outcome === 'correct') {
      expect(r1.closeQuestion).toBe(false);
    }
    expect(r1.session.status).toBe('PLAYING');
    session = r1.session;

    const r2 = submitTriviaAnswer(session, 'p2', 'B', 1, 1002);
    expect(r2.outcome).toBe('correct');
    expect(r2.session.scores['p1'].points).toBe(TRIVIA_CORRECT_POINTS);
    expect(r2.session.scores['p2'].points).toBe(TRIVIA_CORRECT_POINTS);

    // Wrong answer deducts penalty from existing score
    const nextQSession = {
      ...r2.session,
      answeredJids: [],
    };
    const wrongRes = submitTriviaAnswer(nextQSession, 'p1', 'A', 0, 1003);
    expect(wrongRes.outcome).toBe('wrong');
    expect(wrongRes.session.scores['p1'].points).toBe(
      TRIVIA_CORRECT_POINTS - TRIVIA_WRONG_PENALTY_POINTS,
    );
  });

  it('applies Tebak Kata (20Q) engine rules: maxQuestions & maxHints', () => {
    const target = FALLBACK_SECRET_BANK[0];
    const s = createTwentyQuestionsSession('g@g.us', 'h', 'Host', target, 'local', 1000, {
      maxQuestions: 12,
      maxHints: 1,
      idleTimeoutMin: 5,
    });
    expect(s.maxQuestions).toBe(12);
    expect(s.maxHints).toBe(1);

    const h1 = revealNextHint(s, 1001);
    expect(h1.hint).toBeTruthy();
    const h2 = revealNextHint(h1.session, 1002);
    expect(h2.hint).toBeNull();
  });

  it('routes .rule <game> when idle and .rule inside active lobbies via UnoBotController', async () => {
    const { sent, stats, controller } = createHarness();

    // 0. Non-admin cannot change idle group rules
    await controller.handleMessage(
      makeMsg('.rule domino draw pass', { isGroupAdmin: false }),
    );
    expect(sent[sent.length - 1].text).toContain('Hanya Admin Grup');

    // 1. Admin can configure Domino from idle
    await controller.handleMessage(
      makeMsg('.rule domino draw pass', { isGroupAdmin: true }),
    );
    expect(sent[sent.length - 1].text).toContain('Aturan Domino diperbarui');
    expect(sent[sent.length - 1].text).toContain('Pass langsung');
    expect(
      stats.getGameRules<{ drawMode: string }>('group-rules@g.us', 'domino')?.drawMode,
    ).toBe('pass');

    // 2. Open Domino lobby & update rule inside lobby with plain `.rule`
    await controller.handleMessage(makeMsg('.domino'));
    await controller.handleMessage(makeMsg('.rule cards 6'));
    expect(sent[sent.length - 1].text).toContain('6 batu');

    // Non-host cannot change lobby rule
    await controller.handleMessage(
      makeMsg('.rule cards 5', { senderJid: 'other@s.whatsapp.net', senderName: 'Other' }),
    );
    expect(sent[sent.length - 1].text).toContain('Hanya Host meja atau Admin Grup');

    await controller.handleMessage(makeMsg('.stop'));

    // 3. Admin configures Cangkulan, Undercover, Trivia, and Tebak Kata from idle
    await controller.handleMessage(
      makeMsg('.rule cangkulan ace low', { isGroupAdmin: true }),
    );
    expect(sent[sent.length - 1].text).toContain('Terendah (A < 2)');

    await controller.handleMessage(
      makeMsg('.rule undercover mrwhite off', { isGroupAdmin: true }),
    );
    expect(sent[sent.length - 1].text).toContain('Nonaktif (tanpa Mr. White)');

    await controller.handleMessage(
      makeMsg('.rule kuis mode all', { isGroupAdmin: true }),
    );
    expect(sent[sent.length - 1].text).toContain('Semua menjawab');

    await controller.handleMessage(
      makeMsg('.rule tebakkata questions 15', { isGroupAdmin: true }),
    );
    expect(sent[sent.length - 1].text).toContain('15 pertanyaan');

    // 4. Reset rule back to default
    await controller.handleMessage(
      makeMsg('.rule tebakkata reset', { isGroupAdmin: true }),
    );
    expect(sent[sent.length - 1].text).toContain('20 pertanyaan');

    controller.clearAllGames();
    stats.close();
  });
});
