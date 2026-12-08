import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotIncomingContext, BotServices } from '../../../src/core/botServices.js';
import { UndercoverController } from '../../../src/games/undercover/controller.js';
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
  const controller = new UndercoverController(services, {
    lobbyTimeoutMs: 10_000,
    clueTimeoutMs: 5_000,
    voteTimeoutMs: 5_000,
    mrWhiteGuessTimeoutMs: 5_000,
    rng: () => 0.5,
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
    groupName: 'Grup Nongkrong',
  };
}

describe('UndercoverController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates lobby, adds bots, sends 1 DM per human on start, and supports DM .kata lookup', async () => {
    vi.useFakeTimers();
    const { sent, dms, stats, controller } = createHarness();

    await controller.handleMessage(makeGroupCtx('.uc minuman'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(true);
    expect(sent[0].text).toContain('LOBI UNDERCOVER');

    await controller.handleMessage(makeGroupCtx('.addbot 2'));
    await controller.handleMessage(makeGroupCtx('.start'));

    // Exactly 1 DM sent for the 1 human player (none for bots)
    expect(dms).toHaveLength(1);
    expect(dms[0].jid).toBe('u1@s.whatsapp.net');
    expect(dms[0].text).toContain('Kata rahasiamu:');

    // Player can re-check their secret word via DM .kata
    const dmCtx: BotIncomingContext = {
      chatJid: 'u1@s.whatsapp.net',
      senderJid: 'u1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.kata',
      isGroup: false,
    };
    expect(controller.canHandleDmCommand(dmCtx, '.')).toBe(true);
    expect(await controller.handleMessage(dmCtx)).toBe(true);
    expect(sent[sent.length - 1].jid).toBe('u1@s.whatsapp.net');
    expect(sent[sent.length - 1].text).toContain('Kata rahasiamu:');

    controller.clearAll();
    stats.close();
  });
});
