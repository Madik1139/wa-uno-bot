import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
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
    expect(sentTexts[0].text).toContain('PANDUAN PERINTAH WA-UNO BOT');
    expect(sentTexts[1]).toMatchObject({ jid: 'p1@s.whatsapp.net' });
    expect(sentTexts[1].text).toContain('PANDUAN PERINTAH WA-UNO BOT');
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
    expect(sentTexts[1].text).toContain('WA-UNO Bot telah bergabung');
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
      text: '.tanya lagi',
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
});
