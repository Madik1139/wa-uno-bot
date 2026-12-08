import { describe, expect, it } from 'vitest';
import { parseTriviaCommand } from '../../../src/games/trivia/commands.js';
import {
  advanceTriviaQuestion,
  createTriviaSession,
  getFallbackTriviaQuestions,
  getTriviaStandings,
  submitTriviaAnswer,
  TRIVIA_CORRECT_POINTS,
} from '../../../src/games/trivia/engine.js';
import { parseTriviaQuestionsJson } from '../../../src/games/trivia/prompts.js';
import type { TriviaQuestion } from '../../../src/games/trivia/types.js';

const SAMPLE_QUESTIONS: TriviaQuestion[] = [
  {
    question: 'Ibu kota Indonesia?',
    options: ['Bandung', 'Jakarta', 'Surabaya', 'Medan'],
    correctIndex: 1,
    explanation: 'Jakarta adalah ibu kota Indonesia.',
  },
  {
    question: '2 + 2 = ?',
    options: ['3', '4', '5', '6'],
    correctIndex: 1,
    explanation: '2 + 2 = 4.',
  },
];

describe('Trivia Commands & Prompts', () => {
  it('parses start, answer, skip, and stop commands properly', () => {
    expect(parseTriviaCommand('.kuis', '.')).toEqual({
      type: 'start',
      topic: 'Pengetahuan Umum',
      count: 5,
    });
    expect(parseTriviaCommand('.kuis anime 8', '.')).toEqual({
      type: 'start',
      topic: 'anime',
      count: 8,
    });
    expect(parseTriviaCommand('.trivia sejarah dunia 99', '.')).toEqual({
      type: 'start',
      topic: 'sejarah dunia',
      count: 10,
    });
    expect(parseTriviaCommand('.a', '.')).toEqual({ type: 'answer', optionIndex: 0 });
    expect(parseTriviaCommand('.c', '.')).toEqual({ type: 'answer', optionIndex: 2 });
    expect(parseTriviaCommand('.jawab d', '.')).toEqual({ type: 'answer', optionIndex: 3 });
    expect(parseTriviaCommand('.skip', '.')).toEqual({ type: 'skip' });
    expect(parseTriviaCommand('.stop', '.')).toEqual({ type: 'stop' });
    expect(parseTriviaCommand('.help', '.')).toBeNull();
  });

  it('parses valid AI JSON array and rejects malformed output', () => {
    const raw = '```json\n[{"question":"Q1","options":["A","B","C","D"],"correctIndex":2,"explanation":"C benar"}]\n```';
    const parsed = parseTriviaQuestionsJson(raw);
    expect(parsed).toHaveLength(1);
    expect(parsed?.[0].correctIndex).toBe(2);

    expect(parseTriviaQuestionsJson('bukan json')).toBeNull();
    expect(
      parseTriviaQuestionsJson('[{"question":"Q","options":["A","B"],"correctIndex":0}]'),
    ).toBeNull();
  });
});

describe('Trivia Pure Engine', () => {
  it('enforces single attempt per player per question and awards points on correct answer', () => {
    let session = createTriviaSession(
      'g1@g.us',
      'u1@s.whatsapp.net',
      'Andi',
      'Umum',
      SAMPLE_QUESTIONS,
      'local',
      1000,
    );

    const wrong = submitTriviaAnswer(session, 'u1@s.whatsapp.net', 'Andi', 0, 1100);
    expect(wrong.outcome).toBe('wrong');
    session = wrong.session;

    // Second attempt by same player is rejected
    const repeat = submitTriviaAnswer(session, 'u1@s.whatsapp.net', 'Andi', 1, 1200);
    expect(repeat.outcome).toBe('already_answered');

    // Another player answers correctly
    const correct = submitTriviaAnswer(session, 'u2@s.whatsapp.net', 'Budi', 1, 1300);
    expect(correct.outcome).toBe('correct');
    if (correct.outcome === 'correct') {
      expect(correct.pointsAwarded).toBe(TRIVIA_CORRECT_POINTS);
    }
    session = correct.session;
    expect(session.status).toBe('BETWEEN_QUESTIONS');

    const standings = getTriviaStandings(session);
    expect(standings[0]).toMatchObject({ name: 'Budi', points: 100, correctCount: 1 });
    expect(standings[1]).toMatchObject({ name: 'Andi', points: 0, correctCount: 0 });
  });

  it('advances questions cleanly until FINISHED', () => {
    let session = createTriviaSession(
      'g1@g.us',
      'u1@s.whatsapp.net',
      'Andi',
      'Umum',
      SAMPLE_QUESTIONS,
      'local',
    );
    const step1 = advanceTriviaQuestion(session);
    expect(step1.finished).toBe(false);
    expect(step1.session.currentIndex).toBe(1);

    const step2 = advanceTriviaQuestion(step1.session);
    expect(step2.finished).toBe(true);
    expect(step2.session.status).toBe('FINISHED');
  });

  it('selects fallback questions prioritizing topic keywords', () => {
    const qs = getFallbackTriviaQuestions('anime', 5, () => 0.1);
    expect(qs).toHaveLength(5);
    expect(qs.some((q) => q.tags?.includes('anime'))).toBe(true);
  });
});
