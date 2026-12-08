import { describe, expect, it } from 'vitest';
import { parseTwentyQuestionsCommand } from '../../../src/games/twentyQuestions/commands.js';
import {
  checkSecretGuess,
  createTwentyQuestionsSession,
  pickFallbackSecret,
  recordQuestion,
  revealNextHint,
  sanitizeSpoilerNote,
} from '../../../src/games/twentyQuestions/engine.js';
import {
  parseSecretTargetJson,
  parseYesNoResponseJson,
} from '../../../src/games/twentyQuestions/prompts.js';
import type { SecretTarget } from '../../../src/games/twentyQuestions/types.js';

const SAMPLE_TARGET: SecretTarget = {
  word: 'Rendang',
  aliases: ['rendang padang'],
  category: 'Makanan',
  hints: ['Masakan daging khas Sumatera Barat.', 'Dimasak dengan santan.', 'Sangat terkenal di dunia.'],
  traits: ['makanan', 'daging', 'pedas'],
};

describe('20 Questions Commands & Prompts', () => {
  it('parses start, ask, guess, hint, and give_up commands', () => {
    expect(parseTwentyQuestionsCommand('.tebakkata hewan', '.')).toEqual({
      type: 'start',
      category: 'hewan',
    });
    expect(parseTwentyQuestionsCommand('.tk', '.')).toEqual({
      type: 'start',
      category: undefined,
    });
    expect(parseTwentyQuestionsCommand('.tanya apakah ini hidup?', '.')).toEqual({
      type: 'ask',
      question: 'apakah ini hidup?',
    });
    expect(parseTwentyQuestionsCommand('.g rendang', '.')).toEqual({
      type: 'guess',
      guess: 'rendang',
    });
    expect(parseTwentyQuestionsCommand('.hint', '.')).toEqual({ type: 'hint' });
    expect(parseTwentyQuestionsCommand('.nyerah', '.')).toEqual({ type: 'give_up' });
  });

  it('parses secret target JSON and yes/no verdict JSON safely', () => {
    const secret = parseSecretTargetJson(
      '{"word":"Kopi","aliases":["coffee"],"category":"Minuman","hints":["Hitam","Pahit","Berkafein"]}',
    );
    expect(secret?.word).toBe('Kopi');
    expect(secret?.hints).toHaveLength(3);

    expect(parseYesNoResponseJson('{"verdict":"YA","note":"Benar sekali"}')).toEqual({
      verdict: 'YA',
      note: 'Benar sekali',
    });
    expect(parseYesNoResponseJson('{"verdict":"INVALID"}')).toBeNull();
  });
});

describe('20 Questions Pure Engine', () => {
  it('blocks spoiler notes that accidentally mention secret word or aliases', () => {
    expect(sanitizeSpoilerNote('Ini adalah Rendang yang enak', SAMPLE_TARGET)).toBeUndefined();
    expect(sanitizeSpoilerNote('Mirip rendang padang banget', SAMPLE_TARGET)).toBeUndefined();
    expect(sanitizeSpoilerNote('Rasanya gurih dan pedas', SAMPLE_TARGET)).toBe(
      'Rasanya gurih dan pedas',
    );
  });

  it('matches normalized secret word and aliases and computes score', () => {
    let session = createTwentyQuestionsSession(
      'g1@g.us',
      'u1@s.whatsapp.net',
      'Andi',
      SAMPLE_TARGET,
      'local',
    );

    const wrong = checkSecretGuess(session, 'u1@s.whatsapp.net', 'Andi', 'Bakso');
    expect(wrong.correct).toBe(false);
    session = wrong.session;

    const hint1 = revealNextHint(session);
    expect(hint1.hintNumber).toBe(1);
    expect(hint1.hint).toBe(SAMPLE_TARGET.hints[0]);
    session = hint1.session;

    const win = checkSecretGuess(session, 'u2@s.whatsapp.net', 'Budi', '  RENDANG PADANG! ');
    expect(win.correct).toBe(true);
    expect(win.points).toBeGreaterThanOrEqual(50);
    expect(win.session.status).toBe('FINISHED');
  });

  it('exhausts session after 20 questions', () => {
    let session = createTwentyQuestionsSession(
      'g1@g.us',
      'u1@s.whatsapp.net',
      'Andi',
      SAMPLE_TARGET,
      'local',
    );
    let exhausted = false;
    for (let i = 0; i < 20; i++) {
      const res = recordQuestion(
        session,
        'u1@s.whatsapp.net',
        'Andi',
        `Pertanyaan ${i + 1}`,
        'TIDAK',
      );
      session = res.session;
      exhausted = res.exhausted;
    }
    expect(exhausted).toBe(true);
    expect(session.status).toBe('FINISHED');
  });

  it('picks fallback secret matching category when available', () => {
    const picked = pickFallbackSecret('makanan', () => 0);
    expect(picked.category).toBe('Makanan');
  });
});
