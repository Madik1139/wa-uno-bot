import { describe, expect, it } from 'vitest';
import { parseUndercoverCommand } from '../../../src/games/undercover/commands.js';
import {
  addUndercoverBots,
  computeRoleDistribution,
  createUndercoverLobby,
  getCurrentCluePlayer,
  joinUndercoverLobby,
  resolveUndercoverVoting,
  startUndercoverGame,
  submitMrWhiteGuess,
  submitUndercoverClue,
  submitUndercoverVote,
  UndercoverEngineError,
} from '../../../src/games/undercover/engine.js';
import { parseWordPairJson } from '../../../src/games/undercover/prompts.js';
import type { UndercoverWordPair } from '../../../src/games/undercover/types.js';

const PAIR: UndercoverWordPair = {
  category: 'Minuman',
  civilianWord: 'Kopi',
  undercoverWord: 'Teh',
};

describe('Undercover Commands & Prompts', () => {
  it('parses undercover commands properly', () => {
    expect(parseUndercoverCommand('.uc minuman', '.')).toEqual({
      type: 'create',
      theme: 'minuman',
    });
    expect(parseUndercoverCommand('.clue minuman pagi', '.')).toEqual({
      type: 'clue',
      text: 'minuman pagi',
    });
    expect(parseUndercoverCommand('.vote 2', '.')).toEqual({
      type: 'vote',
      targetNumber: 2,
    });
    expect(parseUndercoverCommand('.kata', '.')).toEqual({ type: 'my_word' });
  });

  it('parses AI word pair JSON and rejects identical words', () => {
    expect(
      parseWordPairJson('{"category":"Buah","civilianWord":"Apel","undercoverWord":"Pir"}'),
    ).toEqual({ category: 'Buah', civilianWord: 'Apel', undercoverWord: 'Pir' });
    expect(
      parseWordPairJson('{"category":"Buah","civilianWord":"Apel","undercoverWord":"apel"}'),
    ).toBeNull();
  });
});

describe('Undercover Pure Engine', () => {
  it('computes proper role distributions for 3, 5, and 8 players', () => {
    const r3 = computeRoleDistribution(3);
    expect(r3.filter((r) => r === 'undercover')).toHaveLength(1);
    expect(r3.filter((r) => r === 'mr_white')).toHaveLength(0);

    const r5 = computeRoleDistribution(5);
    expect(r5.filter((r) => r === 'undercover')).toHaveLength(1);
    expect(r5.filter((r) => r === 'mr_white')).toHaveLength(1);

    const r8 = computeRoleDistribution(8);
    expect(r8.filter((r) => r === 'undercover')).toHaveLength(2);
    expect(r8.filter((r) => r === 'mr_white')).toHaveLength(1);
  });

  it('blocks clues containing own secret word and transitions CLUE -> VOTING -> FINISHED', () => {
    let lobby = createUndercoverLobby('g1@g.us', 'u1', 'Andi');
    lobby = joinUndercoverLobby(lobby, 'u2', 'Budi');
    lobby = joinUndercoverLobby(lobby, 'u3', 'Citra');

    let session = startUndercoverGame(lobby, PAIR, 'local', () => 0.5);
    expect(session.phase).toBe('CLUE_PHASE');

    // First speaker tries to say their own secret word -> rejected
    const p1 = getCurrentCluePlayer(session)!;
    expect(() =>
      submitUndercoverClue(session, p1.jid, `Saya suka ${p1.word}`),
    ).toThrow(UndercoverEngineError);

    // All 3 players submit valid clues
    for (let i = 0; i < 3; i++) {
      const curr = getCurrentCluePlayer(session)!;
      const res = submitUndercoverClue(session, curr.jid, `Petunjuk aman ${i + 1}`);
      session = res.session;
    }
    expect(session.phase).toBe('VOTING_PHASE');

    // Vote out the undercover player -> civilians win!
    const ucIdx = session.players.findIndex((p) => p.role === 'undercover');
    const ucNumber = ucIdx + 1;
    const otherNum = ucNumber === 1 ? 2 : 1;

    for (const p of session.players) {
      const target = p.role === 'undercover' ? otherNum : ucNumber;
      const res = submitUndercoverVote(session, p.jid, target);
      session = res.session;
    }

    const resolved = resolveUndercoverVoting(session, () => 0.5);
    expect(resolved.outcome).toBe('finished');
    if (resolved.outcome === 'finished') {
      expect(resolved.winningFaction).toBe('civilian');
    }
  });

  it('triggers MR_WHITE_GUESS when Mr. White is eliminated and lets them steal win', () => {
    let lobby = createUndercoverLobby('g1@g.us', 'u1', 'Andi');
    lobby = joinUndercoverLobby(lobby, 'u2', 'Budi');
    lobby = addUndercoverBots(lobby, 3).session; // 5 players -> includes Mr. White

    let session = startUndercoverGame(lobby, PAIR, 'local', () => 0.5);
    for (let i = 0; i < 5; i++) {
      const curr = getCurrentCluePlayer(session)!;
      session = submitUndercoverClue(session, curr.jid, `Clue ${i + 1}`).session;
    }

    const mrWhiteIdx = session.players.findIndex((p) => p.role === 'mr_white');
    expect(mrWhiteIdx).toBeGreaterThanOrEqual(0);
    const mwNum = mrWhiteIdx + 1;
    const otherNum = mwNum === 1 ? 2 : 1;

    for (const p of session.players) {
      const target = p.role === 'mr_white' ? otherNum : mwNum;
      session = submitUndercoverVote(session, p.jid, target).session;
    }

    const resolved = resolveUndercoverVoting(session, () => 0.5);
    expect(resolved.outcome).toBe('mr_white_chance');
    expect(resolved.session.phase).toBe('MR_WHITE_GUESS');

    const mwJid = session.players[mrWhiteIdx].jid;
    const guessRes = submitMrWhiteGuess(resolved.session, mwJid, 'kopi');
    expect(guessRes.correct).toBe(true);
    expect(guessRes.winningFaction).toBe('mr_white');
    expect(guessRes.session.phase).toBe('FINISHED');
  });
});
