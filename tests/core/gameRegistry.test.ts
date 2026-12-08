import { describe, expect, it, vi } from 'vitest';
import type { BotIncomingContext } from '../../src/core/botServices.js';
import type { GameModule } from '../../src/core/gameModule.js';
import { GameRegistry } from '../../src/core/gameRegistry.js';

function makeMockModule(overrides: Partial<GameModule> & { id: string; displayName: string }): GameModule {
  return {
    aliases: [overrides.id],
    hasActiveSession: () => false,
    isStartCommand: () => false,
    handleMessage: vi.fn(async () => true),
    getHelpText: () => `help ${overrides.id}`,
    clearAll: vi.fn(),
    ...overrides,
  };
}

function makeCtx(text: string, isGroup = true): BotIncomingContext {
  return {
    chatJid: isGroup ? 'group-1@g.us' : 'user-1@s.whatsapp.net',
    senderJid: 'user-1@s.whatsapp.net',
    senderName: 'Dika',
    text,
    isGroup,
  };
}

describe('GameRegistry', () => {
  it('routes start command to matching module when no other game is active', async () => {
    const registry = new GameRegistry();
    const trivia = makeMockModule({
      id: 'trivia',
      displayName: 'Kuis Trivia',
      aliases: ['kuis', 'trivia'],
      isStartCommand: (raw, prefix) => raw.startsWith(`${prefix}kuis`),
    });
    registry.register(trivia);

    const res = await registry.routeMessage(makeCtx('.kuis anime'), '.', false);
    expect(res).toEqual({ status: 'handled' });
    expect(trivia.handleMessage).toHaveBeenCalledTimes(1);
  });

  it('blocks starting a new game when UNO is active in the group', async () => {
    const registry = new GameRegistry();
    const trivia = makeMockModule({
      id: 'trivia',
      displayName: 'Kuis Trivia',
      isStartCommand: (raw, prefix) => raw.startsWith(`${prefix}kuis`),
    });
    registry.register(trivia);

    const res = await registry.routeMessage(makeCtx('.kuis'), '.', true);
    expect(res).toEqual({ status: 'blocked', activeGameName: 'UNO' });
    expect(trivia.handleMessage).not.toHaveBeenCalled();
  });

  it('blocks starting another game when a non-UNO game is already active', async () => {
    const registry = new GameRegistry();
    const trivia = makeMockModule({
      id: 'trivia',
      displayName: 'Kuis Trivia',
      hasActiveSession: () => true,
      isStartCommand: (raw, prefix) => raw.startsWith(`${prefix}kuis`),
    });
    const uc = makeMockModule({
      id: 'undercover',
      displayName: 'Undercover',
      isStartCommand: (raw, prefix) => raw.startsWith(`${prefix}uc`),
    });
    registry.register(trivia);
    registry.register(uc);

    const res = await registry.routeMessage(makeCtx('.uc'), '.', false);
    expect(res).toEqual({ status: 'blocked', activeGameName: 'Kuis Trivia' });
    expect(uc.handleMessage).not.toHaveBeenCalled();
  });

  it('allows global commands to fall through if active module does not consume them', async () => {
    const registry = new GameRegistry();
    const trivia = makeMockModule({
      id: 'trivia',
      displayName: 'Kuis Trivia',
      hasActiveSession: () => true,
      handleMessage: vi.fn(async () => false),
    });
    registry.register(trivia);

    const res = await registry.routeMessage(makeCtx('.help'), '.', false);
    expect(res).toEqual({ status: 'unhandled' });
  });

  it('clears all registered modules on clearAll()', () => {
    const registry = new GameRegistry();
    const m1 = makeMockModule({ id: 'm1', displayName: 'M1' });
    const m2 = makeMockModule({ id: 'm2', displayName: 'M2' });
    registry.register(m1);
    registry.register(m2);

    registry.clearAll();
    expect(m1.clearAll).toHaveBeenCalledTimes(1);
    expect(m2.clearAll).toHaveBeenCalledTimes(1);
  });
});
