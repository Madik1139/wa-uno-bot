import { afterEach, describe, expect, it, vi } from 'vitest';
import { IncomingRateLimiter } from '../../src/adapter/commandParser.js';
import { OutgoingQueue } from '../../src/adapter/outgoingQueue.js';
import { UnoBotController, type MessageTransport } from '../../src/adapter/whatsapp.js';
import type { BotIncomingContext, BotServices } from '../../src/core/botServices.js';
import { GameRulesCache } from '../../src/core/rulesCache.js';
import { CangkulanController } from '../../src/games/cangkulan/controller.js';
import { DominoController } from '../../src/games/domino/controller.js';
import { TriviaController } from '../../src/games/trivia/controller.js';
import { UndercoverController } from '../../src/games/undercover/controller.js';
import { RoomStore } from '../../src/store/roomStore.js';
import { StatsRepository } from '../../src/store/statsRepository.js';

function makeServices(stats?: StatsRepository) {
  const sent: Array<{ jid: string; text: string; mentions?: string[] }> = [];
  const dms: Array<{ jid: string; text: string }> = [];
  const services: BotServices = {
    getPrefix: () => '.',
    enqueueText: vi.fn(async (jid, text, mentions) => {
      sent.push({ jid, text, mentions });
    }),
    safeEnqueueDm: vi.fn(async (jid, _name, text) => {
      dms.push({ jid, text });
      return true;
    }),
    stats,
    nowFn: () => 1_700_000_000_000,
    botTurnDelayMs: 10,
  };
  return { sent, dms, services };
}

function groupCtx(
  chatJid: string,
  senderJid: string,
  senderName: string,
  text: string,
  isGroupAdmin = false,
): BotIncomingContext {
  return {
    chatJid,
    senderJid,
    senderName,
    text,
    isGroup: true,
    groupName: 'Grup Test',
    isGroupAdmin,
  };
}

describe('Phase 3 Multi-Game Controller, Allowlist & RulesCache Coverage', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.GROUP_ACCESS_MODE;
    delete process.env.ALLOWED_GROUP_JIDS;
  });

  it('runs a full 3-human Undercover game through clue, voting, elimination, and stats', async () => {
    const stats = new StatsRepository(':memory:');
    const { sent, dms, services } = makeServices(stats);
    const controller = new UndercoverController(services, { rng: () => 0.25 });

    const g = 'g-uc-full@g.us';
    await controller.handleMessage(groupCtx(g, 'u1@s.whatsapp.net', 'Andi', '.uc makanan'));
    await controller.handleMessage(groupCtx(g, 'u2@s.whatsapp.net', 'Budi', '.join'));
    await controller.handleMessage(groupCtx(g, 'u3@s.whatsapp.net', 'Citra', '.join'));
    await controller.handleMessage(groupCtx(g, 'u1@s.whatsapp.net', 'Andi', '.start'));

    expect(dms).toHaveLength(3);

    // Inspect session state via clue turns: each speaker submits a valid non-secret clue
    const clueAuthors = ['u1@s.whatsapp.net', 'u2@s.whatsapp.net', 'u3@s.whatsapp.net'];
    for (let roundStep = 0; roundStep < 3; roundStep++) {
      let submitted = false;
      for (const jid of clueAuthors) {
        const name = jid.startsWith('u1') ? 'Andi' : jid.startsWith('u2') ? 'Budi' : 'Citra';
        const marker = `petunjuk unik ${roundStep}`;
        await controller.handleMessage(groupCtx(g, jid, name, `.clue ${marker}`));
        if (sent.some((m) => m.text.includes(marker))) {
          submitted = true;
          break;
        }
      }
      expect(submitted).toBe(true);
    }

    // Should now be in VOTING_PHASE
    expect(sent.some((m) => m.text.includes('FASE VOTING'))).toBe(true);

    // u1 & u3 vote for #2, while #2 votes for #1 (cannot vote self)
    await controller.handleMessage(groupCtx(g, 'u1@s.whatsapp.net', 'Andi', '.vote 2'));
    await controller.handleMessage(groupCtx(g, 'u2@s.whatsapp.net', 'Budi', '.vote 1'));
    await controller.handleMessage(groupCtx(g, 'u3@s.whatsapp.net', 'Citra', '.vote 2'));

    // With 3 players and 1 eliminated, either Civilian wins (if #2 was Undercover) or Undercover wins (1C vs 1U)
    expect(controller.hasActiveSession(g)).toBe(false);
    expect(sent.some((m) => m.text.includes('UNDERCOVER SELESAI'))).toBe(true);
    expect(stats.getMinigameLeaderboard('undercover', 5).length).toBe(3);

    controller.clearAll();
    stats.close();
  });

  it('handles Domino human play, .leave forfeit, and records stats for both humans', async () => {
    const stats = new StatsRepository(':memory:');
    const { sent, services } = makeServices(stats);
    const controller = new DominoController(services, { rng: () => 0.5 });

    const g = 'g-dom-full@g.us';
    await controller.handleMessage(groupCtx(g, 'u1@s.whatsapp.net', 'Andi', '.domino'));
    await controller.handleMessage(groupCtx(g, 'u2@s.whatsapp.net', 'Budi', '.join'));
    await controller.handleMessage(groupCtx(g, 'u1@s.whatsapp.net', 'Andi', '.start'));

    // Determine who has first turn and play .1
    const turnMsg = sent.at(-1)?.text ?? '';
    const firstIsAndi = turnMsg.includes('@u1');
    const firstJid = firstIsAndi ? 'u1@s.whatsapp.net' : 'u2@s.whatsapp.net';
    const firstName = firstIsAndi ? 'Andi' : 'Budi';
    await controller.handleMessage(groupCtx(g, firstJid, firstName, '.1'));
    expect(sent.some((m) => m.text.includes('membuka meja dengan'))).toBe(true);

    // Second player forfeits via .leave -> first player wins & both are recorded in stats
    const secondJid = firstIsAndi ? 'u2@s.whatsapp.net' : 'u1@s.whatsapp.net';
    const secondName = firstIsAndi ? 'Budi' : 'Andi';
    await controller.handleMessage(groupCtx(g, secondJid, secondName, '.leave'));

    expect(controller.hasActiveSession(g)).toBe(false);
    expect(sent.at(-1)?.text).toContain('mengundurkan diri');
    expect(stats.getMinigameLeaderboard('domino', 5)).toHaveLength(2);

    controller.clearAll();
    stats.close();
  });

  it('handles Cangkulan human lead play and .leave forfeit stats', async () => {
    const stats = new StatsRepository(':memory:');
    const { sent, dms, services } = makeServices(stats);
    const controller = new CangkulanController(services, { rng: () => 0.4 });

    const g = 'g-cang-full@g.us';
    await controller.handleMessage(groupCtx(g, 'u1@s.whatsapp.net', 'Andi', '.cangkulan'));
    await controller.handleMessage(groupCtx(g, 'u2@s.whatsapp.net', 'Budi', '.join'));
    await controller.handleMessage(groupCtx(g, 'u1@s.whatsapp.net', 'Andi', '.start'));

    // Pick a legal card from u1's DM (marked with ✅) or fall back to .cangkul
    const u1Dm = dms.find((d) => d.jid === 'u1@s.whatsapp.net')?.text ?? '';
    const legalLine = u1Dm.split('\n').find((l) => l.includes('✅'));
    const match = legalLine?.match(/\[\.(\d+)\]/);
    if (match) {
      await controller.handleMessage(groupCtx(g, 'u1@s.whatsapp.net', 'Andi', `.${match[1]}`));
      expect(sent.some((m) => m.text.includes('mengeluarkan'))).toBe(true);
    } else {
      await controller.handleMessage(groupCtx(g, 'u1@s.whatsapp.net', 'Andi', '.cangkul'));
      expect(sent.some((m) => m.text.includes('mencangkul'))).toBe(true);
    }

    // Player 2 forfeits
    await controller.handleMessage(groupCtx(g, 'u2@s.whatsapp.net', 'Budi', '.leave'));
    expect(controller.hasActiveSession(g)).toBe(false);
    expect(stats.getMinigameLeaderboard('cangkulan', 5)).toHaveLength(2);

    controller.clearAll();
    stats.close();
  });

  it('handles Trivia timeout, .skip, and keeps solo DM games out of group leaderboard', async () => {
    vi.useFakeTimers();
    const stats = new StatsRepository(':memory:');
    const { sent, services } = makeServices(stats);
    const controller = new TriviaController(services, {
      questionTimeoutMs: 2000,
      nextQuestionDelayMs: 500,
      rng: () => 0,
    });

    // Solo DM Trivia
    await controller.handleMessage({
      chatJid: 'u1@s.whatsapp.net',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.kuis umum 3',
      isGroup: false,
    });
    expect(controller.hasActiveSession('u1@s.whatsapp.net')).toBe(true);

    // Timeout Q1
    await vi.advanceTimersByTimeAsync(2100);
    expect(sent.some((m) => m.text.includes('Waktu habis!'))).toBe(true);

    // Advance to Q2 and skip
    await vi.advanceTimersByTimeAsync(600);
    await controller.handleMessage({
      chatJid: 'u1@s.whatsapp.net',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.skip',
      isGroup: false,
    });
    expect(sent.some((m) => m.text.includes('Soal dilewati!'))).toBe(true);

    await controller.handleMessage({
      chatJid: 'u1@s.whatsapp.net',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.stop',
      isGroup: false,
    });
    expect(stats.getMinigameLeaderboard('trivia', 5)).toHaveLength(0);

    controller.clearAll();
    stats.close();
  });

  it('enforces GROUP_ACCESS_MODE=allowlist end-to-end in UnoBotController', async () => {
    process.env.GROUP_ACCESS_MODE = 'allowlist';
    process.env.ALLOWED_GROUP_JIDS = 'allowed@g.us';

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
    });

    await controller.handleMessage(groupCtx('blocked@g.us', 'u1@s.whatsapp.net', 'A', '.uno'));
    await controller.handleBotAddedToGroup('blocked@g.us');
    expect(sent).toHaveLength(0);

    await controller.handleMessage(groupCtx('allowed@g.us', 'u1@s.whatsapp.net', 'A', '.uno'));
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('MEJA UNO DIBUKA!');

    controller.clearAllGames();
  });

  it('evicts oldest entries in GameRulesCache when exceeding maxEntries', () => {
    const stats = new StatsRepository(':memory:');
    const cache = new GameRulesCache(
      'domino',
      { a: 1 },
      (base, patch) => ({ ...base, ...patch }),
      () => stats,
      2,
    );
    cache.save('g1', { a: 10 });
    cache.save('g2', { a: 20 });
    cache.save('g3', { a: 30 });
    expect(cache.get('g3').a).toBe(30);
    // g1 was evicted from memory cache, but still loads from SQLite cleanly
    expect(cache.get('g1').a).toBe(10);
    stats.close();
  });
});
