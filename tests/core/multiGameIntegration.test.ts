import { afterEach, describe, expect, it, vi } from 'vitest';
import { IncomingRateLimiter } from '../../src/adapter/commandParser.js';
import { OutgoingQueue } from '../../src/adapter/outgoingQueue.js';
import {
  UnoBotController,
  type IncomingMessageContext,
  type MessageTransport,
} from '../../src/adapter/whatsapp.js';
import { RoomStore } from '../../src/store/roomStore.js';
import { StatsRepository } from '../../src/store/statsRepository.js';

function createControllerHarness() {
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
    chatJid: 'group-multi@g.us',
    senderJid: 'u1@s.whatsapp.net',
    senderName: 'Dika',
    text,
    isGroup: true,
    ...overrides,
  };
}

describe('Multi-Game Integration via UnoBotController + GameRegistry', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('enforces 1 active game per group between UNO and new game modules', async () => {
    const { sent, store, stats, controller } = createControllerHarness();

    // Start UNO -> .kuis must be blocked
    await controller.handleMessage(makeMsg('.uno'));
    expect(store.hasRoom('group-multi@g.us')).toBe(true);

    await controller.handleMessage(makeMsg('.kuis anime 3'));
    expect(sent[sent.length - 1].text).toContain('Sedang ada permainan *UNO* aktif');

    // Stop UNO -> start Trivia -> .uno must be blocked
    await controller.handleMessage(makeMsg('.stop'));
    expect(store.hasRoom('group-multi@g.us')).toBe(false);

    await controller.handleMessage(makeMsg('.kuis umum 3'));
    await controller.handleMessage(makeMsg('.uno'));
    expect(sent[sent.length - 1].text).toContain(
      'Sedang ada permainan *Kuis Trivia* aktif',
    );

    // .help kuis still falls through cleanly while Trivia is active
    await controller.handleMessage(makeMsg('.help kuis'));
    expect(sent[sent.length - 1].text).toContain('Panduan Kuis Trivia');

    // Stop Trivia
    await controller.handleMessage(makeMsg('.stop'));
    expect(sent[sent.length - 1].text).toContain('Kuis Trivia Dihentikan');

    controller.clearAllGames();
    store.clearAllRooms();
    stats.close();
  });

  it('routes per-game help, rank, and combined leaderboard (.lb all)', async () => {
    const { sent, store, stats, controller } = createControllerHarness();

    stats.recordMinigameResult({
      gameType: 'trivia',
      participants: [{ jid: 'u1@s.whatsapp.net', name: 'Dika', isWinner: true, points: 200 }],
    });
    stats.recordMinigameResult({
      gameType: 'undercover',
      participants: [{ jid: 'u1@s.whatsapp.net', name: 'Dika', isWinner: true, points: 150 }],
    });

    await controller.handleMessage(makeMsg('.help undercover'));
    expect(sent[sent.length - 1].text).toContain('Panduan Undercover');

    await controller.handleMessage(makeMsg('.rank kuis'));
    expect(sent[sent.length - 1].text).toContain('STATISTIK KUIS TRIVIA');
    expect(sent[sent.length - 1].text).toContain('200');

    await controller.handleMessage(makeMsg('.lb'));
    expect(sent[sent.length - 1].text).toContain('LEADERBOARD GLOBAL');
    expect(sent[sent.length - 1].text).toContain('350 poin');

    await controller.handleMessage(makeMsg('.rank'));
    expect(sent[sent.length - 1].text).toContain('STATISTIK GLOBAL');
    expect(sent[sent.length - 1].text).toContain('350');

    await controller.handleMessage(makeMsg('.lb all'));
    expect(sent[sent.length - 1].text).toContain('LEADERBOARD GLOBAL');
    expect(sent[sent.length - 1].text).toContain('350 poin');

    await controller.handleMessage(makeMsg('.lb gameasing'));
    expect(sent[sent.length - 1].text).toContain('tidak ditemukan');

    await controller.handleMessage(makeMsg('.help uno'));
    expect(sent[sent.length - 1].text).toContain('Panduan UNO');

    await controller.handleMessage(makeMsg('.rule'));
    expect(sent[sent.length - 1].text).toContain('ATURAN PERMAINAN');
    expect(sent[sent.length - 1].text).toContain('.rule domino');

    await controller.handleMessage(makeMsg('.join'));
    expect(sent[sent.length - 1].text).toContain('Belum ada permainan aktif');
    expect(sent[sent.length - 1].text).not.toContain('meja UNO');

    controller.clearAllGames();
    store.clearAllRooms();
    stats.close();
  });

  it('injects all 4 games into AI context when user asks general game questions', async () => {
    const askSpy = vi.fn(
      async (
        _prompt: string,
        _senderName: string,
        _opts?: string | { sessionKey?: string; context?: string },
      ) => 'Ada 4 game seru!',
    );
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
      aiRateLimiter: new IncomingRateLimiter(0),
      aiGroupCooldownMs: 0,
      aiClient: { ask: askSpy },
    });

    await controller.handleMessage(makeMsg('.ai bisa main apa aja?'));
    expect(askSpy).toHaveBeenCalledTimes(1);
    const options = askSpy.mock.calls[0]?.[2];
    const context = typeof options === 'object' ? options?.context : '';
    expect(context).toContain('.uno');
    expect(context).toContain('.domino');
    expect(context).toContain('.cangkulan');
    expect(context).toContain('.kuis');
    expect(context).toContain('.tebakkata');
    expect(context).toContain('.undercover');
    controller.clearAllGames();
  });

  it('routes Domino and Remi Cangkulan lifecycle, mutual exclusion, DM .hand, help, and stats', async () => {
    const { sent, store, stats, controller } = createControllerHarness();

    // Start Domino -> .cangkulan and .uno must be blocked
    await controller.handleMessage(makeMsg('.domino'));
    expect(sent[sent.length - 1].text).toContain('MEJA DOMINO (GAPLE) DIBUKA');

    await controller.handleMessage(makeMsg('.cangkulan'));
    expect(sent[sent.length - 1].text).toContain('Sedang ada permainan *Domino* aktif');

    await controller.handleMessage(makeMsg('.addbot 1'));
    await controller.handleMessage(makeMsg('.start'));

    // DM .hand routes to Domino (NOT swallowed by UNO!)
    await controller.handleMessage(
      makeMsg('.hand', {
        chatJid: 'u1@s.whatsapp.net',
        isGroup: false,
      }),
    );
    expect(sent[sent.length - 1].jid).toBe('u1@s.whatsapp.net');
    expect(sent[sent.length - 1].text).toContain('BATU DOMINO DI TANGANMU');

    await controller.handleMessage(makeMsg('.stop'));
    expect(sent[sent.length - 1].text).toContain('Domino Dihentikan');

    // Start Remi Cangkulan -> .domino must be blocked
    await controller.handleMessage(makeMsg('.remi'));
    expect(sent[sent.length - 1].text).toContain('MEJA REMI CANGKULAN DIBUKA');

    await controller.handleMessage(makeMsg('.domino'));
    expect(sent[sent.length - 1].text).toContain('Sedang ada permainan *Remi Cangkulan* aktif');

    await controller.handleMessage(makeMsg('.addbot 1'));
    await controller.handleMessage(makeMsg('.start'));

    // DM .hand routes to Remi Cangkulan
    await controller.handleMessage(
      makeMsg('.hand', {
        chatJid: 'u1@s.whatsapp.net',
        isGroup: false,
      }),
    );
    expect(sent[sent.length - 1].jid).toBe('u1@s.whatsapp.net');
    expect(sent[sent.length - 1].text).toContain('KARTU REMI CANGKULAN DI TANGANMU');

    // Help & Rank routing via aliases
    await controller.handleMessage(makeMsg('.help gaple'));
    expect(sent[sent.length - 1].text).toContain('Panduan Domino (Gaple)');

    await controller.handleMessage(makeMsg('.help remi'));
    expect(sent[sent.length - 1].text).toContain('Panduan Remi Cangkulan');

    stats.recordMinigameResult({
      gameType: 'domino',
      participants: [{ jid: 'u1@s.whatsapp.net', name: 'Dika', isWinner: true, points: 90 }],
    });
    stats.recordMinigameResult({
      gameType: 'cangkulan',
      participants: [{ jid: 'u1@s.whatsapp.net', name: 'Dika', isWinner: true, points: 110 }],
    });

    await controller.handleMessage(makeMsg('.rank domino'));
    expect(sent[sent.length - 1].text).toContain('STATISTIK DOMINO');
    expect(sent[sent.length - 1].text).toContain('90');

    await controller.handleMessage(makeMsg('.rank remi'));
    expect(sent[sent.length - 1].text).toContain('STATISTIK REMI CANGKULAN');
    expect(sent[sent.length - 1].text).toContain('110');

    await controller.handleMessage(makeMsg('.stop'));
    controller.clearAllGames();
    store.clearAllRooms();
    stats.close();
  });
});
