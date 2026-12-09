import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { IncomingRateLimiter } from '../src/adapter/commandParser.js';
import { OutgoingQueue } from '../src/adapter/outgoingQueue.js';
import { UnoBotController, type MessageTransport } from '../src/adapter/whatsapp.js';
import { canPlayCard } from '../src/engine/unoEngine.js';
import { loadCardAssets } from '../src/store/assetCache.js';
import { RoomStore } from '../src/store/roomStore.js';
import type { Card } from '../src/types/game.js';

function cardToPlayCommand(card: Card): string {
  const colorMap = {
    red: 'merah',
    yellow: 'kuning',
    green: 'hijau',
    blue: 'biru',
  } as const;

  if (card.value === 'wild') return '.play wild merah';
  if (card.value === 'wild_draw4') return '.play +4 merah';

  const valMap: Record<string, string> = {
    draw2: '+2',
    skip: 'skip',
    reverse: 'reverse',
  };
  const val = valMap[card.value] ?? card.value;
  return `.play ${colorMap[card.color as keyof typeof colorMap]} ${val}`;
}

describe('UnoBotController End-to-End Flow (Milestone 4 DoD)', () => {
  beforeAll(async () => {
    await loadCardAssets(path.resolve(process.cwd(), 'assets/cards'));
  });

  it('runs a full 2-player game from .uno -> .join -> .start -> .play/.draw -> FINISHED', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const sentStickers: Array<{ jid: string; buffer: Buffer }> = [];

    const transport: MessageTransport = {
      async sendText(jid, text) {
        sentTexts.push({ jid, text });
      },
      async sendSticker(jid, webpBuffer) {
        sentStickers.push({ jid, buffer: webpBuffer });
      },
    };

    const store = new RoomStore();
    const queue = new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} });
    const rateLimiter = new IncomingRateLimiter(0);

    const controller = new UnoBotController({
      transport,
      queue,
      store,
      rateLimiter,
    });

    const groupJid = 'uno-test@g.us';
    const p1 = 'p1@s.whatsapp.net';
    const p2 = 'p2@s.whatsapp.net';

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p1,
      senderName: 'Andi',
      text: '.uno',
      isGroup: true,
      groupName: 'Grup Test',
    });
    expect(store.getRoom(groupJid)?.status).toBe('LOBBY');

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p2,
      senderName: 'Budi',
      text: '.join',
      isGroup: true,
      groupName: 'Grup Test',
    });
    expect(store.getRoom(groupJid)?.players).toHaveLength(2);

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p1,
      senderName: 'Andi',
      text: '.start',
      isGroup: true,
      groupName: 'Grup Test',
    });

    expect(store.getRoom(groupJid)?.status).toBe('PLAYING');
    expect(sentTexts.some((m) => m.jid === p1 && m.text.includes('KARTU DI TANGANMU'))).toBe(true);
    expect(sentTexts.some((m) => m.jid === p2 && m.text.includes('KARTU DI TANGANMU'))).toBe(true);
    expect(sentStickers.length).toBeGreaterThanOrEqual(1);

    // Drive turns automatically until one player wins
    let safetyCounter = 0;
    while (store.hasRoom(groupJid) && safetyCounter < 400) {
      safetyCounter++;
      const room = store.getRoom(groupJid)!;
      const current = room.players[room.turnIndex];
      const topCard = room.discardPile[room.discardPile.length - 1];
      const playable = current.hand.find((c) => canPlayCard(c, topCard));

      await controller.handleMessage({
        chatJid: groupJid,
        senderJid: current.jid,
        senderName: current.name,
        text: playable ? cardToPlayCommand(playable) : '.draw',
        isGroup: true,
        groupName: 'Grup Test',
      });
    }

    expect(store.hasRoom(groupJid)).toBe(false);
    expect(sentTexts.some((m) => m.jid === groupJid && m.text.includes('PERMAINAN SELESAI!'))).toBe(true);
  });

  it('restricts .stop to host or group admin and keeps group flow running if DM fails', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const sentStickers: Array<{ jid: string; buffer: Buffer }> = [];

    const transport: MessageTransport = {
      async sendText(jid, text) {
        if (jid === 'p2@s.whatsapp.net') {
          throw new Error('DM_BLOCKED');
        }
        sentTexts.push({ jid, text });
      },
      async sendSticker(jid, webpBuffer) {
        sentStickers.push({ jid, buffer: webpBuffer });
      },
    };

    const store = new RoomStore();
    const controller = new UnoBotController({
      transport,
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
    });

    const groupJid = 'stop-auth@g.us';
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Host',
      text: '.uno',
      isGroup: true,
    });
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Guest',
      text: '.join',
      isGroup: true,
    });

    // Non-host, non-admin cannot stop
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Guest',
      text: '.stop',
      isGroup: true,
      isGroupAdmin: false,
    });
    expect(store.hasRoom(groupJid)).toBe(true);
    expect(sentTexts.some((m) => m.text.includes('Hanya Host meja atau Admin Grup'))).toBe(true);

    // Start game even though DM to p2 throws: opening sticker and turn message still reach group
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Host',
      text: '.start',
      isGroup: true,
    });
    expect(sentStickers).toHaveLength(1);
    expect(sentTexts.some((m) => m.jid === groupJid && m.text.includes('Gagal mengirim DM'))).toBe(true);
    expect(sentTexts.some((m) => m.jid === groupJid && m.text.includes('Kartu Aktif:'))).toBe(true);

    // Group admin can stop
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'admin@s.whatsapp.net',
      senderName: 'Admin',
      text: '.stop',
      isGroup: true,
      isGroupAdmin: true,
    });
    expect(store.hasRoom(groupJid)).toBe(false);
  });

  it('allows .uno! immediately after .play without being blocked by 1500ms cooldown', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const transport: MessageTransport = {
      async sendText(jid, text) {
        sentTexts.push({ jid, text });
      },
      async sendSticker() {},
    };

    const store = new RoomStore();
    const controller = new UnoBotController({
      transport,
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(1500),
    });

    const groupJid = 'uno-bang@g.us';
    store.setRoom({
      groupJid,
      status: 'PLAYING',
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'red_7_a', color: 'red', value: '7' },
            { id: 'red_9_a', color: 'red', value: '9' },
          ],
          calledUno: false,
        },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [{ id: 'blue_1_a', color: 'blue', value: '1' }],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1,
      drawPile: [{ id: 'green_2_a', color: 'green', value: '2' }],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
      allowStacking: false,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: Date.now(),
    });

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.play merah 7',
      isGroup: true,
    });
    // Immediate .uno! within < 1500ms must still succeed
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.uno!',
      isGroup: true,
    });

    expect(store.getRoom(groupJid)?.players[0].calledUno).toBe(true);
    expect(sentTexts.some((m) => m.text.includes('berteriak *UNO!*'))).toBe(true);
  });

  it('responds to .help and .menu in both group and DM chats', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      rateLimiter: new IncomingRateLimiter(0),
    });

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.help',
      isGroup: true,
    });
    await controller.handleMessage({
      chatJid: 'p1@s.whatsapp.net',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.menu',
      isGroup: false,
    });

    expect(sentTexts).toHaveLength(2);
    expect(sentTexts[0]).toMatchObject({ jid: 'g1@g.us' });
    expect(sentTexts[0].text).toContain('PANDUAN PERINTAH WA GAME BOT');
    expect(sentTexts[1]).toMatchObject({ jid: 'p1@s.whatsapp.net' });
    expect(sentTexts[1].text).toContain('PANDUAN PERINTAH WA GAME BOT');
  });

  it('replies to casual greetings in DM while staying silent on non-command messages in groups', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      rateLimiter: new IncomingRateLimiter(0),
    });

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: 'halo',
      isGroup: true,
    });
    expect(sentTexts).toHaveLength(0);

    await controller.handleMessage({
      chatJid: 'p1@s.whatsapp.net',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: 'halo',
      isGroup: false,
    });
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0]).toMatchObject({ jid: 'p1@s.whatsapp.net' });
    expect(sentTexts[0].text).toContain('Halo *Andi*');
    expect(sentTexts[0].text).toContain('.help');
  });

  it('plays cards by DM list index (.1, .2 biru) and 1-letter shortcuts (.j, .d, .u)', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store: new RoomStore(),
      rateLimiter: new IncomingRateLimiter(0),
    });

    const groupJid = 'quick-play@g.us';
    const room = {
      groupJid,
      status: 'PLAYING' as const,
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'red_7_a', color: 'red' as const, value: '7' as const },
            { id: 'wild_1', color: 'wild' as const, value: 'wild' as const },
          ],
          calledUno: false,
        },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [{ id: 'blue_1_a', color: 'blue' as const, value: '1' as const }],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1 as const,
      drawPile: [{ id: 'green_2_a', color: 'green' as const, value: '2' as const }],
      discardPile: [{ id: 'red_5_a', color: 'red' as const, value: '5' as const }],
      allowStacking: false,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: Date.now(),
    };
    const store = (controller as unknown as { store: RoomStore }).store;
    store.setRoom(room);

    // Andi plays card #1 (red_7_a) via .1, then calls .u
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1',
      isGroup: true,
    });
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.u',
      isGroup: true,
    });

    expect(store.getRoom(groupJid)?.discardPile.at(-1)?.id).toBe('red_7_a');
    expect(store.getRoom(groupJid)?.players[0].calledUno).toBe(true);

    // Budi has no matching card -> draws via .d
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.d',
      isGroup: true,
    });
    expect(store.getRoom(groupJid)?.players[1].hand).toHaveLength(2);

    // Andi plays remaining wild card (#1) with chosen color blue via ".1 biru" -> wins!
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1 biru',
      isGroup: true,
    });
    expect(store.hasRoom(groupJid)).toBe(false);
    expect(sentTexts.some((m) => m.text.includes('PERMAINAN SELESAI!'))).toBe(true);
  });

  it('replies when mentioned in a group and welcomes when newly added to a group', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      rateLimiter: new IncomingRateLimiter(0),
    });

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '@BotUNO halo',
      isGroup: true,
      isBotMentioned: true,
    });
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0].text).toContain('Halo *Andi*');
    expect(sentTexts[0].text).toContain('.uno');

    await controller.handleBotAddedToGroup('g2@g.us');
    expect(sentTexts).toHaveLength(2);
    expect(sentTexts[1]).toMatchObject({ jid: 'g2@g.us' });
    expect(sentTexts[1].text).toContain('WA Game Bot telah bergabung');
  });

  it('gives clear index hint on .8 with 6 cards and auto-draws wild_draw4 when victim cannot stack', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const store = new RoomStore();
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
      allowStacking: true,
    });

    const groupJid = 'stack-ux@g.us';
    store.setRoom({
      groupJid,
      status: 'PLAYING',
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'wild_draw4_1', color: 'wild', value: 'wild_draw4' },
            { id: 'yellow_8_a', color: 'yellow', value: '8' },
          ],
          calledUno: false,
        },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [
            { id: 'red_1_a', color: 'red', value: '1' },
            { id: 'blue_2_a', color: 'blue', value: '2' },
          ],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1,
      drawPile: [
        { id: 'green_3_a', color: 'green', value: '3' },
        { id: 'green_4_a', color: 'green', value: '4' },
        { id: 'green_5_a', color: 'green', value: '5' },
        { id: 'green_6_a', color: 'green', value: '6' },
      ],
      discardPile: [{ id: 'yellow_9_a', color: 'yellow', value: '9' }],
      allowStacking: true,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: Date.now(),
    });

    // Andi has 2 cards and mistakenly types .8 (card face value) -> helpful index hint
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.8',
      isGroup: true,
    });
    expect(sentTexts.some((m) => m.text.includes('Nomor urut *.8* tidak ada!'))).toBe(true);
    expect(sentTexts.some((m) => m.text.includes('.1* s/d *.2*'))).toBe(true);

    // Andi plays wild_draw4 (#1) choosing red; Budi has no +4 -> auto-draws 4 cards & turn returns to Andi
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1 merah',
      isGroup: true,
    });

    const updatedRoom = store.getRoom(groupJid)!;
    expect(updatedRoom.players[1].hand).toHaveLength(6);
    expect(updatedRoom.pendingDrawStack).toBe(0);
    expect(updatedRoom.turnIndex).toBe(0);
    expect(
      sentTexts.some((m) => m.text.includes('tidak memiliki kartu penumpuk dan otomatis menarik *+4 kartu*')),
    ).toBe(true);
  });

  it('plays cards via .kuning 8, .8 kuning, .0 biru, and .wild biru shortcuts', async () => {
    const store = new RoomStore();
    const controller = new UnoBotController({
      transport: {
        async sendText() {},
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
    });

    const groupJid = 'shorthand@g.us';
    store.setRoom({
      groupJid,
      status: 'PLAYING',
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'yellow_8_a', color: 'yellow', value: '8' },
            { id: 'blue_0', color: 'blue', value: '0' },
            { id: 'wild_1', color: 'wild', value: 'wild' },
          ],
          calledUno: false,
        },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [
            { id: 'yellow_2_a', color: 'yellow', value: '2' },
            { id: 'blue_5_a', color: 'blue', value: '5' },
          ],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1,
      drawPile: [{ id: 'green_3_a', color: 'green', value: '3' }],
      discardPile: [{ id: 'yellow_9_a', color: 'yellow', value: '9' }],
      allowStacking: false,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: Date.now(),
    });

    // Andi plays yellow_8_a via ".8 kuning"
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.8 kuning',
      isGroup: true,
    });
    expect(store.getRoom(groupJid)?.discardPile.at(-1)?.id).toBe('yellow_8_a');

    // Budi plays yellow_2_a via ".kuning 2"
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.kuning 2',
      isGroup: true,
    });
    expect(store.getRoom(groupJid)?.discardPile.at(-1)?.id).toBe('yellow_2_a');

    // Andi plays wild_1 via ".wild biru"
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.wild biru',
      isGroup: true,
    });
    expect(store.getRoom(groupJid)?.discardPile.at(-1)?.chosenColor).toBe('blue');

    // Budi plays blue_5_a via ".biru 5" -> Budi wins!
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.biru 5',
      isGroup: true,
    });
    expect(store.hasRoom(groupJid)).toBe(false);
  });

  it('answers .ai and group @mention questions via AiResponder with cooldown protection', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const askMock = async (prompt: string, senderName: string) =>
      `Jawaban untuk ${senderName}: ${prompt}`;

    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      rateLimiter: new IncomingRateLimiter(0),
      aiRateLimiter: new IncomingRateLimiter(8000),
      aiGroupCooldownMs: 0,
      aiClient: { ask: askMock },
    });

    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.ai jelaskan aturan reverse 2 pemain',
      isGroup: true,
    });
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0].text).toContain('Jawaban untuk Andi: jelaskan aturan reverse 2 pemain');

    // Second AI call within 8000ms cooldown is silently dropped
    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.ai lagi',
      isGroup: true,
    });
    expect(sentTexts).toHaveLength(1);

    // Another user (@mention with question) gets an AI reply
    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '@628123456 cara main uno gimana?',
      isGroup: true,
      isBotMentioned: true,
    });
    expect(sentTexts).toHaveLength(2);
    expect(sentTexts[1].text).toContain('Jawaban untuk Budi: cara main uno gimana?');

    // .ai reset clears AI conversation history
    await controller.handleMessage({
      chatJid: 'g1@g.us',
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.ai reset',
      isGroup: true,
    });
    expect(sentTexts).toHaveLength(3);
    expect(sentTexts[2].text).toContain('Riwayat percakapan AI');
  });

  it('plays multi-card same-value combo via .1 2 in UnoBotController', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const sentStickers: Array<{ jid: string; buffer: Buffer }> = [];
    const store = new RoomStore();

    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker(jid, buffer) {
          sentStickers.push({ jid, buffer });
        },
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
    });

    const groupJid = 'combo@g.us';
    store.setRoom({
      groupJid,
      status: 'PLAYING',
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'yellow_4_a', color: 'yellow', value: '4' },
            { id: 'green_4_a', color: 'green', value: '4' },
            { id: 'blue_9_a', color: 'blue', value: '9' },
          ],
          calledUno: false,
        },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [{ id: 'red_1_a', color: 'red', value: '1' }],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1,
      drawPile: [{ id: 'red_2_a', color: 'red', value: '2' }],
      discardPile: [{ id: 'red_4_a', color: 'red', value: '4' }],
      allowStacking: false,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: Date.now(),
    });

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1 2',
      isGroup: true,
    });

    const updated = store.getRoom(groupJid)!;
    expect(updated.players[0].hand).toHaveLength(1);
    expect(updated.discardPile.at(-1)?.id).toBe('green_4_a');
    expect(sentStickers).toHaveLength(1);
    expect(sentTexts.some((m) => m.text.includes('combo *2 kartu*'))).toBe(true);
    expect(sentTexts.some((m) => m.text.includes('tinggal memiliki *1 KARTU*'))).toBe(true);
  });

  it('auto-plays a matching card on timeout when AFK_MODE=auto_play and auto-draws if none matches', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const sentStickers: Array<{ jid: string; buffer: Buffer }> = [];
    const store = new RoomStore();

    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker(jid, buffer) {
          sentStickers.push({ jid, buffer });
        },
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
      afkMode: 'auto_play',
    });

    const groupJid = 'afk-autoplay@g.us';
    store.setRoom({
      groupJid,
      status: 'PLAYING',
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'red_7_a', color: 'red', value: '7' },
            { id: 'blue_9_a', color: 'blue', value: '9' },
          ],
          calledUno: false,
        },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [{ id: 'green_1_a', color: 'green', value: '1' }],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1,
      drawPile: [{ id: 'yellow_2_a', color: 'yellow', value: '2' }],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
      allowStacking: false,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: Date.now(),
    });

    // Andi times out with red_7_a available -> auto-plays red_7_a
    await controller.handleTurnTimeout(groupJid, 'p1@s.whatsapp.net', 'Grup');
    const afterAndi = store.getRoom(groupJid)!;
    expect(afterAndi.discardPile.at(-1)?.id).toBe('red_7_a');
    expect(afterAndi.players[0].hand).toHaveLength(1);
    expect(sentStickers).toHaveLength(1);
    expect(sentTexts.some((m) => m.text.includes('otomatis memainkan *Merah 7*'))).toBe(true);

    // Budi times out with only green_1_a (no match on red_7_a) -> falls back to auto-draw
    await controller.handleTurnTimeout(groupJid, 'p2@s.whatsapp.net', 'Grup');
    const afterBudi = store.getRoom(groupJid)!;
    expect(afterBudi.players[1].hand).toHaveLength(2);
    expect(sentTexts.some((m) => m.text.includes('otomatis menarik 1 kartu'))).toBe(true);
    store.deleteRoom(groupJid);
  });

  it('announces KARTU 0! and sends updated DM hands to all players when 0 is played', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const store = new RoomStore();
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
    });

    const groupJid = 'zero-swap@g.us';
    store.setRoom({
      groupJid,
      status: 'PLAYING',
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'red_0', color: 'red', value: '0' },
            { id: 'red_9_a', color: 'red', value: '9' },
          ],
          calledUno: false,
        },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [{ id: 'blue_1_a', color: 'blue', value: '1' }],
          calledUno: false,
        },
        {
          jid: 'p3@s.whatsapp.net',
          name: 'Cici',
          hand: [{ id: 'green_2_a', color: 'green', value: '2' }],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1,
      drawPile: [{ id: 'yellow_3_a', color: 'yellow', value: '3' }],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
      allowStacking: false,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: Date.now(),
    });

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1',
      isGroup: true,
    });

    expect(sentTexts.some((m) => m.jid === groupJid && m.text.includes('KARTU 0!'))).toBe(true);
    expect(sentTexts.some((m) => m.jid === 'p1@s.whatsapp.net' && m.text.includes('Hijau 2'))).toBe(true);
    expect(sentTexts.some((m) => m.jid === 'p2@s.whatsapp.net' && m.text.includes('Merah 9'))).toBe(true);
    expect(sentTexts.some((m) => m.jid === 'p3@s.whatsapp.net' && m.text.includes('Biru 1'))).toBe(true);
    store.deleteRoom(groupJid);
  });

  it('configures lobby rules via .rule and applies custom initialHandSize on .start', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const store = new RoomStore();
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
    });

    const groupJid = 'lobby-rules@g.us';
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.uno',
      isGroup: true,
    });
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.join',
      isGroup: true,
    });

    // Non-host, non-admin cannot edit rules
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.rule seru',
      isGroup: true,
      isGroupAdmin: false,
    });
    expect(sentTexts.some((m) => m.text.includes('Hanya Host meja atau Admin Grup'))).toBe(true);

    // Host activates "seru" preset and sets 5 initial cards
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.rule seru',
      isGroup: true,
    });
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.rule cards 5',
      isGroup: true,
    });

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.start',
      isGroup: true,
    });

    const started = store.getRoom(groupJid)!;
    expect(started.players[1].hand).toHaveLength(5);
    expect(started.rules?.sevenSwap).toBe(true);
    expect(started.rules?.drawUntilPlayable).toBe(true);
    expect(started.rules?.continueAfterWin).toBe(true);
    store.deleteRoom(groupJid);

    // Opening a new round in the same group automatically inherits saved rules!
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.uno',
      isGroup: true,
    });
    const newRound = store.getRoom(groupJid)!;
    expect(newRound.rules?.initialHandSize).toBe(5);
    expect(newRound.rules?.sevenSwap).toBe(true);
    expect(newRound.rules?.continueAfterWin).toBe(true);
    store.deleteRoom(groupJid);
  });

  it('passes UNO game context to AI in group (without leaking hands) and private hand context in DM', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const capturedContexts: Array<{ isSession: string; context?: string }> = [];

    const transport: MessageTransport = {
      async sendText(jid, text) {
        sentTexts.push({ jid, text });
      },
      async sendSticker() {},
    };

    const store = new RoomStore();
    const queue = new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} });
    const controller = new UnoBotController({
      transport,
      queue,
      store,
      rateLimiter: new IncomingRateLimiter(0),
      aiRateLimiter: new IncomingRateLimiter(0),
      enableAiCommentary: false,
      aiClient: {
        async ask(_prompt, _senderName, opts) {
          const sessionKey = typeof opts === 'string' ? opts : opts?.sessionKey ?? '';
          const context = typeof opts === 'string' ? undefined : opts?.context;
          capturedContexts.push({ isSession: sessionKey, context });
          return 'Jawaban sadar UNO';
        },
      },
    });

    const groupJid = 'ctx-ai@g.us';
    const p1 = 'p1@s.whatsapp.net';
    const p2 = 'p2@s.whatsapp.net';

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p1,
      senderName: 'Andi',
      text: '.uno',
      isGroup: true,
    });
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p2,
      senderName: 'Budi',
      text: '.join',
      isGroup: true,
    });
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p1,
      senderName: 'Andi',
      text: '.start',
      isGroup: true,
    });

    // Ask AI in group -> sees public table state, NEVER sees private hand
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p1,
      senderName: 'Andi',
      text: '.ai giliran siapa sekarang?',
      isGroup: true,
    });
    expect(capturedContexts[0]?.context).toContain('[DAFTAR PERINTAH BOT');
    expect(capturedContexts[0]?.context).toContain('.addbot');
    expect(capturedContexts[0]?.context).toContain('.rule seru');
    expect(capturedContexts[0]?.context).toContain('Status meja: PLAYING');
    expect(capturedContexts[0]?.context).toContain('Kartu teratas:');
    expect(capturedContexts[0]?.context).not.toContain('Kartu rahasia milik');

    // Ask AI in DM -> sees private hand & legal cards!
    await controller.handleMessage({
      chatJid: p1,
      senderJid: p1,
      senderName: 'Andi',
      text: '.ai kartu apa yang bagus kumainkan?',
      isGroup: false,
    });
    expect(capturedContexts[1]?.context).toContain('Lokasi chat: DM PRIBADI');
    expect(capturedContexts[1]?.context).toContain('Kartu rahasia milik Andi');
    expect(capturedContexts[1]?.context).toContain('Kartu yang legal dimainkan Andi');
    store.deleteRoom(groupJid);
  });

  it('supports .addbot/.delbot, AI Bot Player turns without bot DMs, and AI auto-commentary', async () => {
    const sentTexts: Array<{ jid: string; text: string; mentions?: string[] }> = [];
    const commentsRequested: string[] = [];
    const botMovePrompts: string[] = [];

    const transport: MessageTransport = {
      async sendText(jid, text, mentions) {
        sentTexts.push({ jid, text, mentions });
      },
      async sendSticker() {},
    };

    const store = new RoomStore();
    const queue = new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} });
    const controller = new UnoBotController({
      transport,
      queue,
      store,
      rateLimiter: new IncomingRateLimiter(0),
      aiRateLimiter: new IncomingRateLimiter(0),
      enableAiCommentary: true,
      commentaryCooldownMs: 0,
      botTurnDelayMs: 10,
      aiClient: {
        async ask() {
          return 'ok';
        },
        async comment(eventSummary) {
          commentsRequested.push(eventSummary);
          return 'Seru banget kartunya! 🔥';
        },
        async chooseUnoMove(prompt) {
          botMovePrompts.push(prompt);
          return '1 blue';
        },
      },
    });

    const groupJid = 'bot-ai@g.us';
    const p1 = 'p1@s.whatsapp.net';

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p1,
      senderName: 'Andi',
      text: '.uno',
      isGroup: true,
    });
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p1,
      senderName: 'Andi',
      text: '.addbot 2',
      isGroup: true,
    });
    expect(store.getRoom(groupJid)?.players).toHaveLength(3);

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p1,
      senderName: 'Andi',
      text: '.delbot',
      isGroup: true,
    });
    expect(store.getRoom(groupJid)?.players).toHaveLength(2);
    expect(store.getRoom(groupJid)?.players[1].isBot).toBe(true);

    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: p1,
      senderName: 'Andi',
      text: '.start',
      isGroup: true,
    });

    // No DM should ever be sent to bot JID
    expect(sentTexts.some((m) => m.jid.startsWith('bot_uno_'))).toBe(false);

    // Force a deterministic state where it's Bot UNO 1's turn with 2 cards (including Wild +4)
    const room = store.getRoom(groupJid)!;
    const bot = room.players.find((p) => p.isBot)!;
    room.turnIndex = room.players.findIndex((p) => p.isBot);
    room.discardPile = [{ id: 'red_5_a', color: 'red', value: '5' }];
    bot.hand = [
      { id: 'wild_draw4_1', color: 'wild', value: 'wild_draw4' },
      { id: 'blue_7_a', color: 'blue', value: '7' },
    ];
    store.setRoom(room);

    await controller.executeBotTurn(groupJid, bot.jid, 'Grup AI');

    // AI chooseUnoMove was consulted and Bot played Wild +4 (blue), leaving 1 card and calling UNO!
    expect(botMovePrompts.length).toBeGreaterThanOrEqual(1);
    expect(
      sentTexts.some(
        (m) => m.jid === groupJid && m.text.includes('Bot UNO 1') && m.text.includes('Wild +4 (Biru)'),
      ),
    ).toBe(true);
    expect(sentTexts.some((m) => m.jid === groupJid && m.text.includes('berteriak *UNO!*'))).toBe(
      true,
    );
    // AI commentary was triggered on the Wild +4 / UNO! moment
    expect(commentsRequested.length).toBeGreaterThanOrEqual(1);
    expect(sentTexts.some((m) => m.jid === groupJid && m.text.includes('🎙️'))).toBe(true);
    // Mentions never include synthetic bot JIDs
    expect(
      sentTexts.some((m) => m.mentions?.some((jid) => jid.startsWith('bot_uno_'))),
    ).toBe(false);

    store.deleteRoom(groupJid);
  });

  it('uses smart gating in decideBotMove() to skip AI on normal turns and call AI on strategic moments', async () => {
    const store = new RoomStore();
    const chooseUnoMove = vi.fn(async () => '1 blue');

    const controller = new UnoBotController({
      transport: {
        async sendText() {},
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
      enableAiCommentary: false,
      aiClient: {
        async ask() {
          return 'ok';
        },
        chooseUnoMove,
      },
    });

    const groupJid = 'bot-gating@g.us';
    // 1. Normal turn: non-wild legal cards, opponents have >= 3 cards, pendingDrawStack === 0 -> local pickAutoPlayCard
    store.setRoom({
      groupJid,
      status: 'PLAYING',
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'bot_uno_1@bot.uno',
          name: 'Bot UNO 1',
          isBot: true,
          hand: [
            { id: 'red_4_a', color: 'red', value: '4' },
            { id: 'red_skip_a', color: 'red', value: 'skip' },
            { id: 'blue_8_a', color: 'blue', value: '8' },
          ],
          calledUno: false,
        },
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'green_1_a', color: 'green', value: '1' },
            { id: 'green_2_a', color: 'green', value: '2' },
            { id: 'green_3_a', color: 'green', value: '3' },
          ],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1,
      drawPile: [{ id: 'yellow_1_a', color: 'yellow', value: '1' }],
      discardPile: [{ id: 'red_9_a', color: 'red', value: '9' }],
      allowStacking: false,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: Date.now(),
    });

    await controller.executeBotTurn(groupJid, 'bot_uno_1@bot.uno', 'Grup');
    expect(chooseUnoMove).not.toHaveBeenCalled();
    expect(store.getRoom(groupJid)?.discardPile.at(-1)?.id).toBe('red_4_a');

    // 2. Opponent near win (<= 2 cards) with >1 legal cards -> calls chooseUnoMove
    const roomNearWin = store.getRoom(groupJid)!;
    roomNearWin.turnIndex = 0;
    roomNearWin.discardPile = [{ id: 'red_9_a', color: 'red', value: '9' }];
    roomNearWin.players[0].hand = [
      { id: 'red_2_a', color: 'red', value: '2' },
      { id: 'red_skip_a', color: 'red', value: 'skip' },
      { id: 'blue_8_a', color: 'blue', value: '8' },
    ];
    roomNearWin.players[1].hand = [
      { id: 'green_1_a', color: 'green', value: '1' },
      { id: 'green_2_a', color: 'green', value: '2' },
    ];
    store.setRoom(roomNearWin);

    await controller.executeBotTurn(groupJid, 'bot_uno_1@bot.uno', 'Grup');
    expect(chooseUnoMove).toHaveBeenCalledTimes(1);

    // 3. pendingDrawStack > 0 with >1 stackable legal options -> calls chooseUnoMove
    const roomStack = store.getRoom(groupJid)!;
    roomStack.turnIndex = 0;
    roomStack.allowStacking = true;
    roomStack.pendingDrawStack = 2;
    roomStack.discardPile = [{ id: 'red_draw2_a', color: 'red', value: 'draw2' }];
    roomStack.players[0].hand = [
      { id: 'blue_draw2_a', color: 'blue', value: 'draw2' },
      { id: 'green_draw2_a', color: 'green', value: 'draw2' },
      { id: 'yellow_3_a', color: 'yellow', value: '3' },
    ];
    roomStack.players[1].hand = [
      { id: 'green_1_a', color: 'green', value: '1' },
      { id: 'green_2_a', color: 'green', value: '2' },
      { id: 'green_3_a', color: 'green', value: '3' },
    ];
    store.setRoom(roomStack);

    await controller.executeBotTurn(groupJid, 'bot_uno_1@bot.uno', 'Grup');
    expect(chooseUnoMove).toHaveBeenCalledTimes(2);

    store.deleteRoom(groupJid);
  });

  it('caps regular AI commentary at 3 per round, enforces 30s default cooldown, and uses local fallback on error', async () => {
    let now = 1_000_000;
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const commentMock = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('Komentar 1!')
      .mockRejectedValueOnce(new Error('GEMINI_HTTP_429'))
      .mockResolvedValueOnce('Komentar 3!')
      .mockResolvedValueOnce('Komentar Menang Wajib!');

    const store = new RoomStore();
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
      enableAiCommentary: true,
      nowFn: () => now,
      aiClient: {
        async ask() {
          return 'ok';
        },
        comment: commentMock,
      },
    });

    const groupJid = 'commentary-cap@g.us';
    store.setRoom({
      groupJid,
      status: 'PLAYING',
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'wild_draw4_1', color: 'wild', value: 'wild_draw4' },
            { id: 'wild_draw4_2', color: 'wild', value: 'wild_draw4' },
            { id: 'wild_draw4_3', color: 'wild', value: 'wild_draw4' },
            { id: 'wild_draw4_4', color: 'wild', value: 'wild_draw4' },
            { id: 'red_1_a', color: 'red', value: '1' },
            { id: 'red_2_a', color: 'red', value: '2' },
          ],
          calledUno: false,
        },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [
            { id: 'blue_1_a', color: 'blue', value: '1' },
            { id: 'blue_2_a', color: 'blue', value: '2' },
            { id: 'blue_3_a', color: 'blue', value: '3' },
            { id: 'blue_4_a', color: 'blue', value: '4' },
            { id: 'blue_5_a', color: 'blue', value: '5' },
          ],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1,
      drawPile: Array.from({ length: 20 }, (_, i) => ({
        id: `yellow_${(i % 9) + 1}_a`,
        color: 'yellow' as const,
        value: String((i % 9) + 1) as Card['value'],
      })),
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
      allowStacking: false,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: now,
    });

    // Event 1 at t=1_000_000 -> calls comment (#1)
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1 merah',
      isGroup: true,
    });
    expect(commentMock).toHaveBeenCalledTimes(1);
    expect(sentTexts.some((m) => m.text.includes('🎙️ Komentar 1!'))).toBe(true);

    // Event 2 at t + 10s (< 30s default cooldown) -> skipped by cooldown
    now += 10_000;
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1 merah',
      isGroup: true,
    });
    expect(commentMock).toHaveBeenCalledTimes(1);

    // Event 3 at t + 30s -> calls comment (#2), throws 429, sends local fallback!
    now += 30_000;
    const beforeFallbackCount = sentTexts.length;
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1 merah',
      isGroup: true,
    });
    expect(commentMock).toHaveBeenCalledTimes(2);
    expect(sentTexts.slice(beforeFallbackCount).some((m) => m.text.startsWith('🎙️ '))).toBe(true);

    // Event 4 at t + 30s -> calls comment (#3)
    now += 30_000;
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1 merah',
      isGroup: true,
    });
    expect(commentMock).toHaveBeenCalledTimes(3);

    // Event 5 at t + 30s -> regular cap of 3 reached! Should NOT call comment again
    now += 30_000;
    const roomForUno = store.getRoom(groupJid)!;
    roomForUno.players[0].hand = [{ id: 'red_1_a', color: 'red', value: '1' }];
    store.setRoom(roomForUno);
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.uno!',
      isGroup: true,
    });
    expect(commentMock).toHaveBeenCalledTimes(3);

    // Winning play (force=true) -> STILL triggers mandatory 1 win commentary!
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1',
      isGroup: true,
    });
    expect(commentMock).toHaveBeenCalledTimes(4);
    expect(sentTexts.some((m) => m.text.includes('Komentar Menang Wajib!'))).toBe(true);
  });

  it('sends 1 end-of-round recap & roast (with local fallback when AI is busy)', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const recapGame = vi
      .fn<(prompt: string) => Promise<string>>()
      .mockResolvedValueOnce('Selamat Andi menang telak! Budi masih betah gendong 3 kartu nih 😂')
      .mockRejectedValueOnce(new Error('GEMINI_HTTP_503'));

    const store = new RoomStore();
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
      enableAiCommentary: false,
      aiClient: {
        async ask() {
          return 'ok';
        },
        recapGame,
      },
    });

    const createWinningRoom = (groupJid: string) => {
      store.setRoom({
        groupJid,
        status: 'PLAYING',
        hostJid: 'p1@s.whatsapp.net',
        players: [
          {
            jid: 'p1@s.whatsapp.net',
            name: 'Andi',
            hand: [{ id: 'red_7_a', color: 'red', value: '7' }],
            calledUno: true,
          },
          {
            jid: 'p2@s.whatsapp.net',
            name: 'Budi',
            hand: [
              { id: 'blue_1_a', color: 'blue', value: '1' },
              { id: 'blue_2_a', color: 'blue', value: '2' },
              { id: 'blue_3_a', color: 'blue', value: '3' },
            ],
            calledUno: false,
          },
          {
            jid: 'p3@s.whatsapp.net',
            name: 'Cici',
            hand: [{ id: 'green_4_a', color: 'green', value: '4' }],
            calledUno: true,
          },
        ],
        turnIndex: 0,
        direction: 1,
        drawPile: [{ id: 'yellow_1_a', color: 'yellow', value: '1' }],
        discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
        allowStacking: false,
        pendingDrawStack: 0,
        isProcessing: false,
        updatedAt: Date.now(),
      });
    };

    createWinningRoom('recap-1@g.us');
    await controller.handleMessage({
      chatJid: 'recap-1@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1',
      isGroup: true,
    });
    expect(recapGame).toHaveBeenCalledTimes(1);
    expect(recapGame.mock.calls[0][0]).toContain('Budi (3 kartu)');
    expect(
      sentTexts.some((m) => m.jid === 'recap-1@g.us' && m.text.includes('Selamat Andi menang telak!')),
    ).toBe(true);

    // Second win where recapGame fails -> local fallback roast naming winner & top loser
    createWinningRoom('recap-2@g.us');
    await controller.handleMessage({
      chatJid: 'recap-2@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.1',
      isGroup: true,
    });
    expect(recapGame).toHaveBeenCalledTimes(2);
    expect(
      sentTexts.some(
        (m) =>
          m.jid === 'recap-2@g.us' &&
          m.text.startsWith('🎙️ ') &&
          m.text.includes('Andi') &&
          m.text.includes('Budi') &&
          m.text.includes('3 kartu'),
      ),
    ).toBe(true);
  });

  it('supports .hint / .saran in DM during PLAYING without consuming daily .ai quota', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const suggestUnoMove = vi
      .fn<(prompt: string) => Promise<string>>()
      .mockResolvedValueOnce('Mainkan [.1] Merah 7 untuk menghabiskan kartu berwarna merah.')
      .mockRejectedValueOnce(new Error('GEMINI_HTTP_429'));

    const store = new RoomStore();
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
      aiDailyLimit: 0, // Daily .ai chat quota exhausted, .hint must still work!
      aiClient: {
        async ask() {
          return 'ok';
        },
        suggestUnoMove,
      },
    });

    // .hint in group is rejected to protect private hand
    await controller.handleMessage({
      chatJid: 'g-hint@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.hint',
      isGroup: true,
    });
    expect(sentTexts.at(-1)?.text).toContain('DM pribadi');

    // .saran in DM when not in a game
    await controller.handleMessage({
      chatJid: 'p1@s.whatsapp.net',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.saran',
      isGroup: false,
    });
    expect(sentTexts.at(-1)?.text).toContain('tidak sedang dalam permainan');

    // Active game in PLAYING
    store.setRoom({
      groupJid: 'g-hint@g.us',
      status: 'PLAYING',
      hostJid: 'p1@s.whatsapp.net',
      players: [
        {
          jid: 'p1@s.whatsapp.net',
          name: 'Andi',
          hand: [
            { id: 'red_7_a', color: 'red', value: '7' },
            { id: 'blue_2_a', color: 'blue', value: '2' },
          ],
          calledUno: false,
        },
        {
          jid: 'p2@s.whatsapp.net',
          name: 'Budi',
          hand: [{ id: 'green_1_a', color: 'green', value: '1' }],
          calledUno: false,
        },
      ],
      turnIndex: 0,
      direction: 1,
      drawPile: [{ id: 'yellow_3_a', color: 'yellow', value: '3' }],
      discardPile: [{ id: 'red_5_a', color: 'red', value: '5' }],
      allowStacking: false,
      pendingDrawStack: 0,
      isProcessing: false,
      updatedAt: Date.now(),
    });

    await controller.handleMessage({
      chatJid: 'p1@s.whatsapp.net',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.hint',
      isGroup: false,
    });
    expect(suggestUnoMove).toHaveBeenCalledTimes(1);
    expect(sentTexts.at(-1)?.text).toContain('Saran UNO:');
    expect(sentTexts.at(-1)?.text).toContain('[.1] Merah 7');

    // AI error -> local fallback suggestion
    await controller.handleMessage({
      chatJid: 'p1@s.whatsapp.net',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.saran',
      isGroup: false,
    });
    expect(suggestUnoMove).toHaveBeenCalledTimes(2);
    expect(sentTexts.at(-1)?.text).toContain('[.1] Merah 7');

    // 0 legal cards -> skips AI call and recommends .d
    const noLegalRoom = store.getRoom('g-hint@g.us')!;
    noLegalRoom.discardPile = [{ id: 'yellow_9_a', color: 'yellow', value: '9' }];
    store.setRoom(noLegalRoom);
    await controller.handleMessage({
      chatJid: 'p1@s.whatsapp.net',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.hint',
      isGroup: false,
    });
    expect(suggestUnoMove).toHaveBeenCalledTimes(2);
    expect(sentTexts.at(-1)?.text).toContain('.d');

    store.deleteRoom('g-hint@g.us');
  });

  it('handles natural @mention lobby commands for Host/Admin with strict validation and permission checks', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const parseLobbyCommand = vi
      .fn<(instruction: string, lobbyContext: string) => Promise<string>>()
      .mockResolvedValueOnce('{"preset":"seru","addBot":2}')
      .mockResolvedValueOnce('{"rules":{"initialHandSize":5},"delBot":1}')
      .mockResolvedValueOnce('{"rules":{"initialHandSize":99}}');

    const store = new RoomStore();
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
      aiClient: {
        async ask() {
          return 'ok';
        },
        parseLobbyCommand,
      },
    });

    const groupJid = 'natural-lobby@g.us';
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'host@s.whatsapp.net',
      senderName: 'Host',
      text: '.uno',
      isGroup: true,
    });
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'guest@s.whatsapp.net',
      senderName: 'Guest',
      text: '.join',
      isGroup: true,
    });

    // Non-host, non-admin is rejected WITHOUT calling AI
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'guest@s.whatsapp.net',
      senderName: 'Guest',
      text: '@BotUNO bikin aturan seru terus tambah 2 bot',
      isGroup: true,
      isGroupAdmin: false,
      isBotMentioned: true,
    });
    expect(parseLobbyCommand).not.toHaveBeenCalled();
    expect(sentTexts.at(-1)?.text).toContain('Hanya Host meja atau Admin Grup');

    // Host issues natural command -> preset seru + 2 bots added
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'host@s.whatsapp.net',
      senderName: 'Host',
      text: '@BotUNO bikin aturan seru terus tambah 2 bot',
      isGroup: true,
      isBotMentioned: true,
    });
    expect(parseLobbyCommand).toHaveBeenCalledTimes(1);
    const afterHost = store.getRoom(groupJid)!;
    expect(afterHost.rules?.allowStacking).toBe(true);
    expect(afterHost.rules?.sevenSwap).toBe(true);
    expect(afterHost.players.filter((p) => p.isBot)).toHaveLength(2);

    // Group admin (non-host) updates initialHandSize=5 & removes 1 bot
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'admin@s.whatsapp.net',
      senderName: 'Admin',
      text: '@BotUNO ganti kartu awal jadi 5 dan hapus 1 bot',
      isGroup: true,
      isGroupAdmin: true,
      isBotMentioned: true,
    });
    expect(parseLobbyCommand).toHaveBeenCalledTimes(2);
    const afterAdmin = store.getRoom(groupJid)!;
    expect(afterAdmin.rules?.initialHandSize).toBe(5);
    expect(afterAdmin.players.filter((p) => p.isBot)).toHaveLength(1);

    // Out-of-bounds rule value returned by AI is strictly rejected
    await controller.handleMessage({
      chatJid: groupJid,
      senderJid: 'host@s.whatsapp.net',
      senderName: 'Host',
      text: '@BotUNO ubah kartu awal jadi 99',
      isGroup: true,
      isBotMentioned: true,
    });
    expect(sentTexts.at(-1)?.text).toContain('antara *3* sampai *12*');

    store.deleteRoom(groupJid);
  });

  it('uses adaptive UNO context, 5-min FAQ cache, group cooldown, and daily .ai quota protection', async () => {
    let now = Date.UTC(2026, 0, 1, 10, 0, 0);
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const capturedCalls: Array<{ prompt: string; context?: string }> = [];
    const askMock = vi.fn(
      async (
        prompt: string,
        _senderName: string,
        opts?: string | { sessionKey?: string; context?: string },
      ) => {
        const context = typeof opts === 'string' ? undefined : opts?.context;
        capturedCalls.push({ prompt, context });
        return `Jawab:${prompt}`;
      },
    );

    const store = new RoomStore();
    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store,
      rateLimiter: new IncomingRateLimiter(0),
      aiRateLimiter: new IncomingRateLimiter(0),
      aiGroupCooldownMs: 15_000,
      aiDailyLimit: 2,
      aiFaqCacheTtlMs: 300_000,
      nowFn: () => now,
      aiClient: { ask: askMock },
    });

    // 1. General prompt with NO active room omits [DAFTAR PERINTAH BOT]
    await controller.handleMessage({
      chatJid: 'g-opt@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.ai siapa penemu lampu pijar?',
      isGroup: true,
    });
    expect(askMock).toHaveBeenCalledTimes(1);
    expect(capturedCalls[0].context).not.toContain('[DAFTAR PERINTAH BOT');

    // 2. Group cooldown blocks another user's different question within 15s
    now += 5_000;
    await controller.handleMessage({
      chatJid: 'g-opt@g.us',
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.ai jelaskan aturan kartu combo uno',
      isGroup: true,
    });
    expect(askMock).toHaveBeenCalledTimes(1);

    // 3. Repeated identical FAQ question hits cache without burning API call or group cooldown!
    await controller.handleMessage({
      chatJid: 'g-opt@g.us',
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.ai   Siapa Penemu Lampu Pijar?  ',
      isGroup: true,
    });
    expect(askMock).toHaveBeenCalledTimes(1);
    expect(sentTexts.at(-1)?.text).toContain('Jawab:siapa penemu lampu pijar?');

    // 4. After group cooldown expires, UNO-related prompt includes [DAFTAR PERINTAH BOT] (daily usage = 2/2)
    now += 20_000;
    await controller.handleMessage({
      chatJid: 'g-opt@g.us',
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: '.ai jelaskan aturan kartu combo uno',
      isGroup: true,
    });
    expect(askMock).toHaveBeenCalledTimes(2);
    expect(capturedCalls[1].context).toContain('[DAFTAR PERINTAH BOT');

    // 5. Daily limit (2) reached -> 3rd unique non-cached .ai prompt is blocked with polite notice
    now += 20_000;
    await controller.handleMessage({
      chatJid: 'g-opt@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.ai pertanyaan baru ketiga',
      isGroup: true,
    });
    expect(askMock).toHaveBeenCalledTimes(2);
    expect(sentTexts.at(-1)?.text).toContain('Kuota harian');

    // 6. Next UTC day + expired FAQ cache (> 5m) -> daily quota resets and cache expires
    now += 24 * 60 * 60 * 1000;
    await controller.handleMessage({
      chatJid: 'g-opt@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.ai siapa penemu lampu pijar?',
      isGroup: true,
    });
    expect(askMock).toHaveBeenCalledTimes(3);
  });

  it('answers AI questions using replied/quoted message context and supports direct reply to bot without .ai', async () => {
    const sentTexts: Array<{ jid: string; text: string }> = [];
    const capturedCalls: Array<{
      prompt: string;
      context?: string;
      quoted?: { text: string; isBot?: boolean };
    }> = [];
    const askMock = vi.fn(
      async (
        prompt: string,
        _sender: string,
        opts?: string | { context?: string; quoted?: { text: string; isBot?: boolean } },
      ) => {
        const context = typeof opts === 'object' ? opts.context : undefined;
        const quoted = typeof opts === 'object' ? opts.quoted : undefined;
        capturedCalls.push({ prompt, context, quoted });
        return `Balas:${prompt}`;
      },
    );

    const controller = new UnoBotController({
      transport: {
        async sendText(jid, text) {
          sentTexts.push({ jid, text });
        },
        async sendSticker() {},
      },
      queue: new OutgoingQueue({ minDelayMs: 0, maxDelayMs: 0, sleep: async () => {} }),
      store: new RoomStore(),
      rateLimiter: new IncomingRateLimiter(0),
      aiRateLimiter: new IncomingRateLimiter(0),
      aiGroupCooldownMs: 0,
      aiClient: { ask: askMock },
    });

    // 1. Replying to another user's message with .ai passes quoted text via options.quoted (NOT systemInstruction context)
    await controller.handleMessage({
      chatJid: 'g-reply@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.ai maksud kalimat ini apa?',
      isGroup: true,
      quotedText: 'Server mengalami timeout 504 karena upstream lambat.',
      isReplyingToBot: false,
    });
    expect(askMock).toHaveBeenCalledTimes(1);
    expect(capturedCalls[0].prompt).toBe('maksud kalimat ini apa?');
    expect(capturedCalls[0].context).not.toContain('Server mengalami timeout 504');
    expect(capturedCalls[0].quoted?.text).toContain('Server mengalami timeout 504');
    expect(capturedCalls[0].quoted?.isBot).toBe(false);
    expect(sentTexts.at(-1)?.text).toContain('🤖 Balas:maksud kalimat ini apa?');

    // 2. Replying to a message with bare ".ai" still triggers AI using quoted text
    await controller.handleMessage({
      chatJid: 'g-reply@g.us',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: '.ai',
      isGroup: true,
      quotedText: 'Apa bedanya TCP dan UDP?',
      isReplyingToBot: false,
    });
    expect(askMock).toHaveBeenCalledTimes(2);
    expect(capturedCalls[1].quoted?.text).toContain('Apa bedanya TCP dan UDP?');

    // 3. Direct reply to bot message in group WITHOUT .ai or @mention triggers AI
    await controller.handleMessage({
      chatJid: 'g-reply@g.us',
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: 'bisa kasih contoh lebih singkat?',
      isGroup: true,
      quotedText: '🤖 TCP bersifat connection-oriented sedangkan UDP connectionless.',
      isReplyingToBot: true,
    });
    expect(askMock).toHaveBeenCalledTimes(3);
    expect(capturedCalls[2].prompt).toBe('bisa kasih contoh lebih singkat?');
    expect(capturedCalls[2].quoted?.isBot).toBe(true);
    expect(capturedCalls[2].quoted?.text).toContain('TCP bersifat connection-oriented');

    // 4. Direct reply to bot message in DM WITHOUT .ai triggers AI
    await controller.handleMessage({
      chatJid: 'p1@s.whatsapp.net',
      senderJid: 'p1@s.whatsapp.net',
      senderName: 'Andi',
      text: 'lanjutin dong',
      isGroup: false,
      quotedText: '🤖 Berikut ringkasan langkah pertama...',
      isReplyingToBot: true,
    });
    expect(askMock).toHaveBeenCalledTimes(4);
    expect(capturedCalls[3].prompt).toBe('lanjutin dong');
    expect(capturedCalls[3].quoted?.text).toContain('Berikut ringkasan langkah pertama');

    // 5. Replying to a non-bot message without .ai or @mention does NOT trigger AI
    await controller.handleMessage({
      chatJid: 'g-reply@g.us',
      senderJid: 'p2@s.whatsapp.net',
      senderName: 'Budi',
      text: 'oh gitu ya',
      isGroup: true,
      quotedText: 'Besok jadi kumpul jam 7?',
      isReplyingToBot: false,
    });
    expect(askMock).toHaveBeenCalledTimes(4);
  });
});
