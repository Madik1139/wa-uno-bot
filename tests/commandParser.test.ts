import { describe, expect, it } from 'vitest';
import {
  IncomingRateLimiter,
  isDmGreeting,
  isGroupAllowed,
  normalizePlayerJid,
  parseCommand,
} from '../src/adapter/commandParser.js';

describe('CommandParser & Security Specs (docs/10-SECURITY-ABUSE.md)', () => {
  it('normalizes JID/LID preferring participantPn and stripping device suffix', () => {
    expect(
      normalizePlayerJid({
        remoteJid: '12345@g.us',
        participant: '999999@lid',
        participantPn: '628123456789:12@s.whatsapp.net',
      }),
    ).toBe('628123456789@s.whatsapp.net');

    expect(
      normalizePlayerJid({
        remoteJid: '12345@g.us',
        participant: '628123456789:5@s.whatsapp.net',
      }),
    ).toBe('628123456789@s.whatsapp.net');
  });

  it('parses valid commands and drops messages > 64 chars or without prefix', () => {
    expect(parseCommand('halo semua')).toBeNull();
    expect(parseCommand(`.${'a'.repeat(64)}`)).toBeNull();

    expect(parseCommand('.uno')).toEqual({ type: 'uno' });
    expect(parseCommand('.join')).toEqual({ type: 'join' });
    expect(parseCommand('.uno!')).toEqual({ type: 'uno!' });
    expect(parseCommand('.help')).toEqual({ type: 'help' });
    expect(parseCommand('.menu')).toEqual({ type: 'help' });
    expect(parseCommand('.play merah 7')).toEqual({
      type: 'play',
      args: { isWild: false, color: 'red', value: '7' },
    });
    expect(parseCommand('.play wild biru')).toEqual({
      type: 'play',
      args: { isWild: true, value: 'wild', chosenColor: 'blue' },
    });
    expect(parseCommand('.play +4 kuning')).toEqual({
      type: 'play',
      args: { isWild: true, value: 'wild_draw4', chosenColor: 'yellow' },
    });
    expect(parseCommand('.1')).toEqual({ type: 'play_index', index: 1 });
    expect(parseCommand('.3 biru')).toEqual({
      type: 'play_index',
      index: 3,
      chosenColor: 'blue',
    });
    expect(parseCommand('.d')).toEqual({ type: 'draw' });
    expect(parseCommand('.u')).toEqual({ type: 'uno!' });
    expect(parseCommand('.c')).toEqual({ type: 'catch' });
    expect(parseCommand('.j')).toEqual({ type: 'join' });
    expect(parseCommand('.h')).toEqual({ type: 'hand' });
    expect(parseCommand('.kuning 8')).toEqual({
      type: 'play',
      args: { isWild: false, color: 'yellow', value: '8' },
    });
    expect(parseCommand('.8 kuning')).toEqual({
      type: 'play_index',
      index: 8,
      chosenColor: 'yellow',
    });
    expect(parseCommand('.0 biru')).toEqual({
      type: 'play_index',
      index: 0,
      chosenColor: 'blue',
    });
    expect(parseCommand('.wild biru')).toEqual({
      type: 'play',
      args: { isWild: true, value: 'wild', chosenColor: 'blue' },
    });
    expect(parseCommand('.+4 merah')).toEqual({
      type: 'play',
      args: { isWild: true, value: 'wild_draw4', chosenColor: 'red' },
    });
    expect(parseCommand('.h 5')).toEqual({
      type: 'play',
      args: { isWild: false, color: 'green', value: '5' },
    });
    expect(parseCommand('.ai')).toEqual({ type: 'ai_empty' });
    expect(parseCommand('.tanya apa itu kartu wild dalam permainan uno?')).toEqual({
      type: 'ai',
      prompt: 'apa itu kartu wild dalam permainan uno?',
    });
    const longPrompt = 'a'.repeat(120);
    expect(parseCommand(`.ai ${longPrompt}`)).toEqual({
      type: 'ai',
      prompt: longPrompt,
    });
    expect(parseCommand('.2 4')).toEqual({
      type: 'play_combo',
      indices: [2, 4],
    });
    expect(parseCommand('.2 .4 5')).toEqual({
      type: 'play_combo',
      indices: [2, 4, 5],
    });
    expect(parseCommand('.1,3 biru')).toEqual({
      type: 'play_combo',
      indices: [1, 3],
      chosenColor: 'blue',
    });
    expect(parseCommand('.rule')).toEqual({
      type: 'rule',
      action: undefined,
      value: undefined,
    });
    expect(parseCommand('.aturan seru')).toEqual({
      type: 'rule',
      action: 'seru',
      value: undefined,
    });
    expect(parseCommand('.rule cards 5')).toEqual({
      type: 'rule',
      action: 'cards',
      value: '5',
    });
  });

  it('enforces 1500ms per-user cooldown', () => {
    const limiter = new IncomingRateLimiter(1500);
    expect(limiter.allow('p1@s.whatsapp.net', 1000)).toBe(true);
    expect(limiter.allow('p1@s.whatsapp.net', 2000)).toBe(false);
    expect(limiter.allow('p1@s.whatsapp.net', 2500)).toBe(true);
    expect(limiter.allow('p2@s.whatsapp.net', 2000)).toBe(true);
  });

  it('prunes expired entries when exceeding maxEntries', () => {
    const limiter = new IncomingRateLimiter(1500, 2);
    expect(limiter.allow('p1@s.whatsapp.net', 1000)).toBe(true);
    expect(limiter.allow('p2@s.whatsapp.net', 1100)).toBe(true);
    expect(limiter.size).toBe(2);

    // At t=3000 both p1 and p2 are expired (>1500ms) so pruning clears them before inserting p3
    expect(limiter.allow('p3@s.whatsapp.net', 3000)).toBe(true);
    expect(limiter.size).toBe(1);
  });

  it('enforces public vs allowlist group access mode', () => {
    expect(isGroupAllowed('any@g.us', 'public', '')).toBe(true);
    expect(isGroupAllowed('g1@g.us', 'allowlist', 'g1@g.us, g2@g.us')).toBe(true);
    expect(isGroupAllowed('g3@g.us', 'allowlist', 'g1@g.us, g2@g.us')).toBe(false);
  });

  it('detects casual DM greetings without matching prefix commands', () => {
    expect(isDmGreeting('halo')).toBe(true);
    expect(isDmGreeting('P!')).toBe(true);
    expect(isDmGreeting('hai bot')).toBe(true);
    expect(isDmGreeting('.help')).toBe(false);
    expect(isDmGreeting('pesan biasa yang panjang tentang hal lain')).toBe(false);
  });
});
