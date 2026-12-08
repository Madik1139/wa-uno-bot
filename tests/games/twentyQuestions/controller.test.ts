import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiResponder } from '../../../src/adapter/aiClient.js';
import type { BotIncomingContext, BotServices } from '../../../src/core/botServices.js';
import { TwentyQuestionsController } from '../../../src/games/twentyQuestions/controller.js';
import { StatsRepository } from '../../../src/store/statsRepository.js';

function createHarness(aiClient?: AiResponder) {
  const sent: Array<{ jid: string; text: string }> = [];
  const stats = new StatsRepository(':memory:');
  const services: BotServices = {
    getPrefix: () => '.',
    enqueueText: vi.fn(async (jid, text) => {
      sent.push({ jid, text });
    }),
    safeEnqueueDm: vi.fn(async () => true),
    aiClient,
    stats,
    nowFn: () => 1_700_000_000_000,
    botTurnDelayMs: 10,
  };
  const controller = new TwentyQuestionsController(services, {
    idleTimeoutMs: 5000,
    rng: () => 0,
  });
  return { sent, stats, controller };
}

function makeCtx(text: string, senderJid = 'u1@s.whatsapp.net', senderName = 'Andi'): BotIncomingContext {
  return {
    chatJid: 'g1@g.us',
    senderJid,
    senderName,
    text,
    isGroup: true,
  };
}

describe('TwentyQuestionsController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('plays an AI-driven 20Q round, filters spoiler notes, and records stats on win', async () => {
    const aiMock: AiResponder = {
      ask: vi.fn(async () => ''),
      generate: vi
        .fn()
        .mockResolvedValueOnce(
          JSON.stringify({
            word: 'Kucing',
            aliases: ['meong'],
            category: 'Hewan',
            hints: ['Berkaki empat', 'Suka mengeong', 'Peliharaan rumah'],
          }),
        )
        .mockResolvedValueOnce(
          JSON.stringify({
            verdict: 'YA',
            note: 'Ya ini adalah Kucing peliharaan', // Intentional spoiler to verify filter
          }),
        ),
    };

    const { sent, stats, controller } = createHarness(aiMock);

    await controller.handleMessage(makeCtx('.tk hewan'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(true);
    expect(sent[0].text).toContain('TEBAK KATA');

    await controller.handleMessage(makeCtx('.tanya apakah ini mamalia?'));
    expect(sent[1].text).toContain('YA!');
    expect(sent[1].text.toLowerCase()).not.toContain('kucing');

    await controller.handleMessage(makeCtx('.hint'));
    expect(sent[2].text).toContain('Berkaki empat');

    await controller.handleMessage(makeCtx('.tebak meong', 'u2@s.whatsapp.net', 'Budi'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(false);
    expect(sent[3].text).toContain('TEBAKAN TEPAT!');

    const lb = stats.getMinigameLeaderboard('twenty_questions', 5);
    expect(lb[0]).toMatchObject({ pushName: 'Budi', totalWins: 1 });

    stats.close();
  });

  it('closes idle sessions automatically after timeout', async () => {
    vi.useFakeTimers();
    const { sent, stats, controller } = createHarness(undefined);

    await controller.handleMessage(makeCtx('.tebakkata hewan'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(true);

    await vi.advanceTimersByTimeAsync(5100);
    expect(controller.hasActiveSession('g1@g.us')).toBe(false);
    expect(sent[sent.length - 1].text).toContain('tidak ada aktivitas');

    stats.close();
  });
});
