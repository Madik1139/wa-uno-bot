import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotIncomingContext, BotServices } from '../../../src/core/botServices.js';
import { CangkulanController } from '../../../src/games/cangkulan/controller.js';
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
  const controller = new CangkulanController(services, {
    lobbyTimeoutMs: 10_000,
    turnTimeoutMs: 2_000,
    rng: () => 0.35,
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
    groupName: 'Grup Remi',
  };
}

describe('CangkulanController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates lobby, adds bot, sends DM hands on start, supports DM .hand, and runs turns', async () => {
    vi.useFakeTimers();
    const { sent, dms, stats, controller } = createHarness();

    await controller.handleMessage(makeGroupCtx('.cangkulan 6'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(true);
    expect(sent[0].text).toContain('MEJA REMI CANGKULAN DIBUKA');
    expect(sent[0].text).toContain('6 lembar');

    await controller.handleMessage(makeGroupCtx('.addbot 1'));
    await controller.handleMessage(makeGroupCtx('.start'));

    expect(dms).toHaveLength(1);
    expect(dms[0].jid).toBe('u1@s.whatsapp.net');
    expect(dms[0].text).toContain('KARTU REMI CANGKULAN DI TANGANMU');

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
    expect(sent[sent.length - 1].text).toContain('KARTU REMI CANGKULAN DI TANGANMU');

    // Advance timers so human AFK auto-play + bot turn execute
    await vi.advanceTimersByTimeAsync(2500);
    expect(sent.some((m) => m.text.includes('REMI CANGKULAN — PUTARAN'))).toBe(true);

    // Stop game as host
    await controller.handleMessage(makeGroupCtx('.stop'));
    expect(controller.hasActiveSession('g1@g.us')).toBe(false);

    controller.clearAll();
    stats.close();
  });

  it('treats .cangkul as draw action during active PLAYING session', async () => {
    const { sent, stats, controller } = createHarness();

    await controller.handleMessage(makeGroupCtx('.remi'));
    await controller.handleMessage(makeGroupCtx('.join', 'u2@s.whatsapp.net', 'Budi'));
    await controller.handleMessage(makeGroupCtx('.start'));

    // Even if u1 has matching suit (error) or not (draws), `.cangkul` must NOT say "sudah aktif"
    await controller.handleMessage(makeGroupCtx('.cangkul'));
    const lastText = sent[sent.length - 1].text;
    expect(lastText).not.toContain('sudah aktif');

    controller.clearAll();
    stats.close();
  });
});
