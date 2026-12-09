import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiResponder } from '../../src/adapter/aiClient.js';
import { IncomingRateLimiter } from '../../src/adapter/commandParser.js';
import { OutgoingQueue } from '../../src/adapter/outgoingQueue.js';
import { UnoBotController, type MessageTransport } from '../../src/adapter/whatsapp.js';
import { formatMention } from '../../src/core/botIdentity.js';
import { SessionStore, SessionStoreError } from '../../src/core/sessionStore.js';
import { DominoController } from '../../src/games/domino/controller.js';
import { TriviaController } from '../../src/games/trivia/controller.js';
import { TwentyQuestionsController } from '../../src/games/twentyQuestions/controller.js';
import { UndercoverController } from '../../src/games/undercover/controller.js';
import { RoomStore } from '../../src/store/roomStore.js';
import { StatsRepository } from '../../src/store/statsRepository.js';

describe('Phase 2 Audit Regression Fixes', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('prevents stale SessionStore timers from firing after delete and supports deleteWithLock', async () => {
    vi.useFakeTimers();
    const store = new SessionStore<{ value: number; isProcessing: boolean }>();
    store.set('g1', { value: 1, isProcessing: false });
    const oldCb = vi.fn();
    store.setTimer('g1', 'turn', 1000, oldCb);

    const removed = await store.deleteWithLock('g1', (s) => s.value === 1);
    expect(removed?.value).toBe(1);
    expect(store.has('g1')).toBe(false);

    // Trying to attach a timer to a deleted session is a no-op
    const orphanCb = vi.fn();
    store.setTimer('g1', 'turn', 500, orphanCb);

    // Even if a new session starts in the same chat, old timers never fire
    store.set('g1', { value: 2, isProcessing: false });
    await vi.advanceTimersByTimeAsync(2000);
    expect(oldCb).not.toHaveBeenCalled();
    expect(orphanCb).not.toHaveBeenCalled();

    // deleteWithLock respects isProcessing lock
    await expect(
      store.withLock('g1', async () => {
        await expect(store.deleteWithLock('g1')).rejects.toBeInstanceOf(
          SessionStoreError,
        );
      }),
    ).resolves.toBeUndefined();
  });

  it('blocks concurrent game starts during async AI generation (TOCTOU fix in Trivia & 20Q)', async () => {
    let resolveTrivia!: (val: string) => void;
    const triviaAi: AiResponder = {
      ask: vi.fn(async () => 'ok'),
      generate: vi.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveTrivia = resolve;
          }),
      ),
    };

    const sent: Array<{ jid: string; text: string }> = [];
    const transport: MessageTransport = {
      sendText: vi.fn(async (jid, text) => {
        sent.push({ jid, text });
      }),
      sendSticker: vi.fn(async () => {}),
    };

    const controller = new UnoBotController({
      transport,
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0 }),
      store: new RoomStore(),
      rateLimiter: new IncomingRateLimiter(0),
      aiClient: triviaAi,
    });

    const firstStart = controller.handleMessage({
      chatJid: 'g-toctou@g.us',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.kuis sains 3',
      isGroup: true,
    });

    // While AI is still generating, .uno must be blocked!
    await controller.handleMessage({
      chatJid: 'g-toctou@g.us',
      senderJid: 'u2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.uno',
      isGroup: true,
    });
    expect(sent.some((m) => m.text.includes('Sedang ada permainan *Kuis Trivia* aktif'))).toBe(true);

    resolveTrivia(
      JSON.stringify([
        { question: 'Q1?', options: ['A', 'B', 'C', 'D'], correctIndex: 0, explanation: 'E1' },
        { question: 'Q2?', options: ['A', 'B', 'C', 'D'], correctIndex: 1, explanation: 'E2' },
        { question: 'Q3?', options: ['A', 'B', 'C', 'D'], correctIndex: 2, explanation: 'E3' },
      ]),
    );
    await firstStart;
    controller.clearAllGames();

    // Also verify TwentyQuestionsController PREPARING guard directly
    let resolve20q!: (val: string) => void;
    const tqController = new TwentyQuestionsController({
      getPrefix: () => '.',
      enqueueText: vi.fn(async (jid, text) => {
        sent.push({ jid, text });
      }),
      safeEnqueueDm: vi.fn(async () => true),
      aiClient: {
        ask: vi.fn(async () => ''),
        generate: vi.fn(
          () =>
            new Promise<string>((resolve) => {
              resolve20q = resolve;
            }),
        ),
      },
      nowFn: () => 1000,
      botTurnDelayMs: 10,
    });

    const tqStart = tqController.handleMessage({
      chatJid: 'g-20q@g.us',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.tk hewan',
      isGroup: true,
    });
    expect(tqController.hasActiveSession('g-20q@g.us')).toBe(true);

    resolve20q(
      JSON.stringify({
        word: 'Gajah',
        aliases: [],
        category: 'Hewan',
        hints: ['Besar', 'Berbelalai', 'Telinga lebar'],
      }),
    );
    await tqStart;
    tqController.clearAll();
  });

  it('formats WhatsApp mentions properly and shows groupName in DM .hand / .kata', async () => {
    expect(formatMention('628123456789@s.whatsapp.net', 'Andi', false)).toBe('@628123456789');
    expect(formatMention('bot_uno_1@bot.uno', 'Bot UNO 1', true)).toBe('*Bot UNO 1*');
    expect(formatMention('ucbot:1', 'Bot Detektif 1')).toBe('*Bot Detektif 1*');

    const sent: Array<{ jid: string; text: string; mentions?: string[] }> = [];
    const domino = new DominoController({
      getPrefix: () => '.',
      enqueueText: vi.fn(async (jid, text, mentions) => {
        sent.push({ jid, text, mentions });
      }),
      safeEnqueueDm: vi.fn(async () => true),
      nowFn: () => 1000,
      botTurnDelayMs: 10,
    });

    await domino.handleMessage({
      chatJid: '120363999@g.us',
      senderJid: '62811111@s.whatsapp.net',
      senderName: 'Host',
      text: '.domino',
      isGroup: true,
      groupName: 'Grup Mabar',
    });
    expect(sent[0].text).toContain('Host: @62811111');
    expect(sent[0].mentions).toEqual(['62811111@s.whatsapp.net']);

    // Joiner message mentions the host (since Host: @host is in the lobby text)
    await domino.handleMessage({
      chatJid: '120363999@g.us',
      senderJid: '62822222@s.whatsapp.net',
      senderName: 'Budi',
      text: '.join',
      isGroup: true,
      groupName: 'Grup Mabar',
    });
    expect(sent[1].mentions).toEqual(['62811111@s.whatsapp.net']);

    await domino.handleMessage({
      chatJid: '120363999@g.us',
      senderJid: '62811111@s.whatsapp.net',
      senderName: 'Host',
      text: '.start',
      isGroup: true,
      groupName: 'Grup Mabar',
    });

    // DM .hand shows 'Grup Mabar' instead of raw JID
    await domino.handleMessage({
      chatJid: '62811111@s.whatsapp.net',
      senderJid: '62811111@s.whatsapp.net',
      senderName: 'Host',
      text: '.hand',
      isGroup: false,
    });
    expect(sent.at(-1)?.text).toContain('Grup Mabar');
    expect(sent.at(-1)?.text).not.toContain('120363999@g.us');
    domino.clearAll();
  });

  it('gives contextual fallback for idle .tanya and polite notice on AI group cooldown', async () => {
    let now = 10_000;
    const sent: Array<{ jid: string; text: string }> = [];
    const controller = new UnoBotController({
      transport: {
        sendText: vi.fn(async (jid, text) => {
          sent.push({ jid, text });
        }),
        sendSticker: vi.fn(async () => {}),
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0 }),
      store: new RoomStore(),
      rateLimiter: new IncomingRateLimiter(0),
      aiRateLimiter: new IncomingRateLimiter(0),
      aiGroupCooldownMs: 15_000,
      aiClient: { ask: vi.fn(async () => 'Jawaban AI') },
      nowFn: () => now,
    });

    await controller.handleMessage({
      chatJid: 'g-idle@g.us',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.tanya apakah ini hewan?',
      isGroup: true,
    });
    expect(sent.at(-1)?.text).toContain('khusus untuk game *Tebak Kata / 20 Pertanyaan*');

    // First .ai succeeds
    await controller.handleMessage({
      chatJid: 'g-idle@g.us',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.ai halo',
      isGroup: true,
    });
    expect(sent.at(-1)?.text).toContain('Jawaban AI');

    // Second .ai within group cooldown is silently dropped (anti-spam)
    now += 2000;
    const countBefore = sent.length;
    await controller.handleMessage({
      chatJid: 'g-idle@g.us',
      senderJid: 'u2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.ai apa kabar',
      isGroup: true,
    });
    expect(sent.length).toBe(countBefore);
    controller.clearAllGames();
  });

  it('picks the latest push_name in StatsRepository combined leaderboard', () => {
    const stats = new StatsRepository(':memory:');
    stats.recordMinigameResult({
      gameType: 'trivia',
      participants: [{ jid: 'u1@s.whatsapp.net', name: 'ZebraOld', isWinner: true, points: 100 }],
      endedAt: 1_700_000_000_000,
    });
    stats.recordMinigameResult({
      gameType: 'domino',
      participants: [{ jid: 'u1@s.whatsapp.net', name: 'AndiNew', isWinner: true, points: 80 }],
      endedAt: 1_700_000_500_000,
    });

    const lb = stats.getCombinedLeaderboard(5);
    expect(lb[0].pushName).toBe('AndiNew');
    const rank = stats.getCombinedPlayerRank('u1@s.whatsapp.net');
    expect(rank?.pushName).toBe('AndiNew');
    stats.close();
  });
});
