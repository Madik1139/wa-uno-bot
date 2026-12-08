import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotIncomingContext, BotServices } from '../../../src/core/botServices.js';
import { DominoController } from '../../../src/games/domino/controller.js';
import { StatsRepository } from '../../../src/store/statsRepository.js';

function createHarness() {
  const sent: Array<{ jid: string; text: string }> = [];
  const dms: Array<{ jid: string; text: string }> = [];
  const stats = new StatsRepository(':memory:');
  const services: BotServices = {
    getPrefix: () => '.',
    enqueueText: vi.fn(async (jid, text) => {
      sent.push({ jid, text });
    }),
    safeEnqueueDm: vi.fn(async (jid, _name, text) => {
      dms.push({ jid, text });
      return true;
    }),
    stats,
    nowFn: () => 1_700_000_000_000,
    botTurnDelayMs: 50,
  };
  const controller = new DominoController(services, {
    lobbyTimeoutMs: 10_000,
    turnTimeoutMs: 2_000,
    rng: () => 0.3,
  });
  return { sent, dms, stats, controller };
}

function makeGroupCtx(
  text: string,
  senderJid = 'u1@s.whatsapp.net',
  senderName = 'Andi',
): BotIncomingContext {
  return {
    chatJid: 'g1@g.us',
    senderJid,
    senderName,
    text,
    isGroup: true,
    groupName: 'Grup Gaple',
  };
}

describe('DominoController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates lobby, adds bots, deals hands via DM, supports DM .hand, and runs bot turns', async () => {
    vi.useFakeTimers();
    const { sent, dms, stats, controller } = createHarness();

    await controller.handleMessage(makeGroupCtx('.domino'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(true);
    expect(sent[0].text).toContain('MEJA DOMINO (GAPLE) DIBUKA');

    await controller.handleMessage(makeGroupCtx('.addbot 1'));
    await controller.handleMessage(makeGroupCtx('.start'));

    // 1 DM sent to the human player
    expect(dms).toHaveLength(1);
    expect(dms[0].jid).toBe('u1@s.whatsapp.net');
    expect(dms[0].text).toContain('BATU DOMINO DI TANGANMU');

    // DM .hand lookup works
    const dmCtx: BotIncomingContext = {
      chatJid: 'u1@s.whatsapp.net',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.hand',
      isGroup: false,
    };
    expect(controller.canHandleDmCommand(dmCtx, '.')).toBe(true);
    expect(await controller.handleMessage(dmCtx)).toBe(true);
    expect(sent[sent.length - 1].jid).toBe('u1@s.whatsapp.net');
    expect(sent[sent.length - 1].text).toContain('BATU DOMINO DI TANGANMU');

    // Advance timers so either bot plays or human times out & auto-plays
    await vi.advanceTimersByTimeAsync(2500);
    expect(sent.some((m) => m.text.includes('Ujung Aktif:'))).toBe(true);

    // Stop game as host
    await controller.handleMessage(makeGroupCtx('.stop'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(false);

    controller.clearAll();
    stats.close();
  });

  it('rejects DM .domino start politely and enforces host/admin on .stop', async () => {
    const { sent, stats, controller } = createHarness();

    await controller.handleMessage({
      chatJid: 'u1@s.whatsapp.net',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.domino',
      isGroup: false,
    });
    expect(sent[sent.length - 1].text).toContain('grup WhatsApp');

    await controller.handleMessage(makeGroupCtx('.domino'));
    await controller.handleMessage(makeGroupCtx('.stop', 'u2@s.whatsapp.net', 'Budi'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(true);
    expect(sent[sent.length - 1].text).toContain('Hanya host atau admin grup');

    controller.clearAll();
    stats.close();
  });
});
