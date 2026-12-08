import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiResponder } from '../../../src/adapter/aiClient.js';
import type { BotIncomingContext, BotServices } from '../../../src/core/botServices.js';
import { TriviaController } from '../../../src/games/trivia/controller.js';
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
  const controller = new TriviaController(services, {
    questionTimeoutMs: 5000,
    nextQuestionDelayMs: 100,
    rng: () => 0,
  });
  return { sent, stats, services, controller };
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

describe('TriviaController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs a full AI-generated trivia match and records stats', async () => {
    vi.useFakeTimers();
    const aiMock: AiResponder = {
      ask: vi.fn(async () => ''),
      generate: vi.fn(async () =>
        JSON.stringify([
          {
            question: 'Warna langit cerah?',
            options: ['Merah', 'Biru', 'Ungu', 'Hitam'],
            correctIndex: 1,
            explanation: 'Langit cerah berwarna biru.',
          },
          {
            question: 'Ibukota Prancis?',
            options: ['Paris', 'Roma', 'Berlin', 'Madrid'],
            correctIndex: 0,
            explanation: 'Paris adalah ibu kota Prancis.',
          },
          {
            question: 'Hasil 3 x 3?',
            options: ['6', '8', '9', '12'],
            correctIndex: 2,
            explanation: '3 x 3 = 9.',
          },
        ]),
      ),
    };

    const { sent, stats, controller } = createHarness(aiMock);

    expect(await controller.handleMessage(makeCtx('.kuis umum 3'))).toBe(true);
    expect(controller.hasActiveSession('g1@g.us')).toBe(true);
    expect(sent.some((m) => m.text.includes('Warna langit cerah?'))).toBe(true);

    // Wrong answer is silently ignored (no spam)
    const countBeforeWrong = sent.length;
    await controller.handleMessage(makeCtx('.a', 'u2@s.whatsapp.net', 'Budi'));
    expect(sent.length).toBe(countBeforeWrong);

    // Correct answer Q1
    await controller.handleMessage(makeCtx('.b', 'u1@s.whatsapp.net', 'Andi'));
    expect(sent[sent.length - 1].text).toContain('BENAR!');

    // Advance to Q2
    await vi.advanceTimersByTimeAsync(150);
    expect(sent[sent.length - 1].text).toContain('Ibukota Prancis?');

    // Correct answer Q2
    await controller.handleMessage(makeCtx('.a', 'u1@s.whatsapp.net', 'Andi'));

    // Advance to Q3
    await vi.advanceTimersByTimeAsync(150);
    expect(sent[sent.length - 1].text).toContain('Hasil 3 x 3?');

    // Correct answer Q3 -> finishes session
    await controller.handleMessage(makeCtx('.c', 'u1@s.whatsapp.net', 'Andi'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(false);
    expect(sent[sent.length - 1].text).toContain('Kuis Trivia Selesai!');

    const lb = stats.getMinigameLeaderboard('trivia', 5);
    expect(lb[0]).toMatchObject({ pushName: 'Andi', totalWins: 1, totalPoints: 300 });

    stats.close();
  });

  it('falls back to local question bank when AI fails', async () => {
    const failingAi: AiResponder = {
      ask: vi.fn(async () => ''),
      generate: vi.fn(async () => {
        throw new Error('GEMINI_HTTP_429');
      }),
    };
    const { sent, stats, controller } = createHarness(failingAi);

    await controller.handleMessage(makeCtx('.kuis sains 3'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(true);
    expect(sent.some((m) => m.text.includes('📚 Lokal'))).toBe(true);

    controller.clearAll();
    stats.close();
  });
});
