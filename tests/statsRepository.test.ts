import { afterEach, describe, expect, it } from 'vitest';
import { IncomingRateLimiter } from '../src/adapter/commandParser.js';
import { OutgoingQueue } from '../src/adapter/outgoingQueue.js';
import { UnoBotController, type MessageTransport } from '../src/adapter/whatsapp.js';
import { calculateCardPoints, StatsRepository } from '../src/store/statsRepository.js';
import type { Player } from '../src/types/game.js';

describe('StatsRepository & Leaderboard (Milestone 5)', () => {
  const repos: StatsRepository[] = [];

  afterEach(() => {
    while (repos.length > 0) {
      repos.pop()!.close();
    }
  });

  it('calculates official UNO card points accurately', () => {
    expect(
      calculateCardPoints([
        { id: 'red_7_a', color: 'red', value: '7' },
        { id: 'blue_skip_a', color: 'blue', value: 'skip' },
        { id: 'wild_1', color: 'wild', value: 'wild' },
        { id: 'wild_draw4_1', color: 'wild', value: 'wild_draw4' },
      ]),
    ).toBe(7 + 20 + 50 + 50);
  });

  it('records matches, updates player stats, and computes leaderboard & rank', () => {
    const repo = new StatsRepository(':memory:');
    repos.push(repo);

    const p1: Player = { jid: 'p1@s.whatsapp.net', name: 'Andi', hand: [], calledUno: true };
    const p2: Player = {
      jid: 'p2@s.whatsapp.net',
      name: 'Budi',
      hand: [
        { id: 'red_5_a', color: 'red', value: '5' },
        { id: 'green_draw2_a', color: 'green', value: 'draw2' },
      ],
      calledUno: false,
    };

    repo.recordMatch({
      groupJid: 'g1@g.us',
      winner: p1,
      players: [p1, p2],
      totalTurns: 12,
    });

    const lb = repo.getLeaderboard(10);
    expect(lb).toHaveLength(2);
    expect(lb[0]).toMatchObject({
      playerJid: 'p1@s.whatsapp.net',
      pushName: 'Andi',
      totalMatches: 1,
      totalWins: 1,
      totalPoints: 25,
      rank: 1,
    });
    expect(lb[1]).toMatchObject({
      playerJid: 'p2@s.whatsapp.net',
      pushName: 'Budi',
      totalMatches: 1,
      totalWins: 0,
      totalPoints: 0,
      rank: 2,
    });

    expect(repo.getPlayerRank('p1@s.whatsapp.net')?.rank).toBe(1);
    expect(repo.getPlayerRank('unknown@s.whatsapp.net')).toBeNull();
  });

  it('handles .rank and .leaderboard commands via UnoBotController', async () => {
    const repo = new StatsRepository(':memory:');
    repos.push(repo);

    repo.recordMatch({
      groupJid: 'g1@g.us',
      winner: { jid: 'p1@s.whatsapp.net', name: 'Andi', hand: [], calledUno: true },
      players: [
        { jid: 'p1@s.whatsapp.net', name: 'Andi', hand: [], calledUno: true },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [{ id: 'wild_1', color: 'wild', value: 'wild' }],
          calledUno: false,
        },
      ],
    });

    const sent: Array<{ jid: string; text: string }> = [];
    const transport: MessageTransport = {
      async sendText(jid, text) {
        sent.push({ jid, text });
      },
      async sendSticker() {},
    };

    const controller = new UnoBotController({
      transport,
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      rateLimiter: new IncomingRateLimiter(0),
      stats: repo,
    });

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.rank',
      isGroup: true,
    });

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.leaderboard',
      isGroup: true,
    });

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.rank uno',
      isGroup: true,
    });

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.leaderboard uno',
      isGroup: true,
    });

    expect(sent[0].text).toContain('STATISTIK GLOBAL (SEMUA GAME)');
    expect(sent[0].text).toContain('#1');
    expect(sent[0].text).toContain('50');
    expect(sent[1].text).toContain('LEADERBOARD GLOBAL (SEMUA GAME)');
    expect(sent[1].text).toContain('Andi');
    expect(sent[2].text).toContain('STATISTIK UNO');
    expect(sent[3].text).toContain('LEADERBOARD UNO');
  });

  it('persists and retrieves per-group rules', () => {
    const repo = new StatsRepository(':memory:');
    repos.push(repo);

    expect(repo.getGroupRules('g1@g.us')).toBeNull();
    repo.saveGroupRules('g1@g.us', {
      allowStacking: true,
      allowCombo: true,
      zeroRotate: true,
      sevenSwap: true,
      drawUntilPlayable: false,
      continueAfterWin: true,
      afkMode: 'auto_play',
      initialHandSize: 5,
    });
    expect(repo.getGroupRules('g1@g.us')).toMatchObject({
      sevenSwap: true,
      continueAfterWin: true,
      initialHandSize: 5,
    });
  });
});
