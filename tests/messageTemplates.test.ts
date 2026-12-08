import { describe, expect, it } from 'vitest';
import { createRoom, joinRoom, startGame } from '../src/engine/unoEngine.js';
import {
  formatCardLabel,
  formatErrorMessage,
  formatHandDmMessage,
  formatHelpMessage,
  formatLobbyMessage,
  formatOneCardWarning,
  formatTurnMessage,
  formatUnoHelpMessage,
  formatWinnerMessage,
} from '../src/formatter/messageTemplates.js';
import type { Card, Player } from '../src/types/game.js';

describe('Message Templates (docs/06-UX-MESSAGE-TEMPLATES.md)', () => {
  it('formats card labels for normal and wild cards', () => {
    expect(formatCardLabel({ id: 'red_7_a', color: 'red', value: '7' })).toBe('Merah 7');
    expect(formatCardLabel({ id: 'blue_draw2_a', color: 'blue', value: 'draw2' })).toBe('Biru +2');
    expect(
      formatCardLabel({ id: 'wild_1', color: 'wild', value: 'wild', chosenColor: 'yellow' }),
    ).toBe('Wild (Kuning)');
  });

  it('formats lobby, turn, warning, winner, DM hand, and error templates', () => {
    let room = createRoom('g1@g.us', 'p0@s.whatsapp.net', 'Andi');
    room = joinRoom(room, 'p1@s.whatsapp.net', 'Budi');

    const lobbyMsg = formatLobbyMessage(room);
    expect(lobbyMsg).toContain('MEJA UNO DIBUKA!');
    expect(lobbyMsg).toContain('Pemain (2/10):');
    expect(lobbyMsg).toContain('1. Andi');
    expect(lobbyMsg).toContain('2. Budi');

    const started = startGame(room, () => 0.1);
    const topCard: Card = { id: 'red_5_a', color: 'red', value: '5' };
    const turnMsg = formatTurnMessage(started, topCard);
    expect(turnMsg).toContain('🎯 *Kartu Aktif:* 🔴 *Merah 5*');
    expect(turnMsg).toContain('🔄 *Arah:*');
    expect(turnMsg).toContain('👉 *Giliran:*');

    const p0: Player = started.players[0];
    expect(formatOneCardWarning(p0)).toContain('tinggal memiliki *1 KARTU*');

    const winnerMsg = formatWinnerMessage(started, p0);
    expect(winnerMsg).toContain('PERMAINAN SELESAI!');
    expect(winnerMsg).toContain('Andi');

    const dmMsg = formatHandDmMessage('Grup Santai', p0.hand);
    expect(dmMsg).toContain('KARTU DI TANGANMU (Grup: Grup Santai)');
    expect(dmMsg).toContain('Total: *7 kartu*');
    expect(dmMsg).toContain('[.1]');

    const stackTurnMsg = formatTurnMessage(
      { ...started, pendingDrawStack: 4 },
      { id: 'wild_draw4_1', color: 'wild', value: 'wild_draw4', chosenColor: 'red' },
    );
    expect(stackTurnMsg).toContain('TUMPUKAN HUKUMAN: +4 KARTU');

    expect(formatErrorMessage('INVALID_CARD_MATCH')).toContain('tidak cocok');
    expect(formatErrorMessage('NOT_YOUR_TURN')).toContain('bukan giliranmu');

    const helpMsg = formatHelpMessage('.');
    expect(helpMsg).toContain('PANDUAN PERINTAH WA GAME BOT');
    expect(helpMsg).toContain('.uno');
    expect(helpMsg).toContain('.domino');
    expect(helpMsg).toContain('.cangkulan');
    expect(helpMsg).toContain('.hint');
    expect(helpMsg).toContain('.saran');
    expect(helpMsg).toContain('.leaderboard');

    const unoHelpMsg = formatUnoHelpMessage('.');
    expect(unoHelpMsg).toContain('Panduan UNO');
    expect(unoHelpMsg).toContain('.kuning 8');
  });
});
