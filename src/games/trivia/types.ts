export type TriviaAnswerMode = 'first' | 'all';

export interface TriviaRules {
  defaultCount: number;
  questionTimeoutSec: number;
  answerMode: TriviaAnswerMode;
  wrongPenalty: boolean;
}

export interface TriviaQuestion {
  question: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
  tags?: string[];
}

export interface TriviaPlayerScore {
  jid: string;
  name: string;
  points: number;
  correctCount: number;
}

export interface TriviaSession {
  chatJid: string;
  hostJid: string;
  hostName: string;
  topic: string;
  source: 'ai' | 'local';
  questions: TriviaQuestion[];
  currentIndex: number;
  answeredJids: string[];
  roundCorrectNames?: string[];
  scores: Record<string, TriviaPlayerScore>;
  status: 'PREPARING' | 'PLAYING' | 'BETWEEN_QUESTIONS' | 'FINISHED';
  rules?: TriviaRules;
  isProcessing: boolean;
  startedAt: number;
  updatedAt: number;
}

export type TriviaCommand =
  | { type: 'start'; topic: string; count: number }
  | { type: 'answer'; optionIndex: 0 | 1 | 2 | 3 }
  | { type: 'skip' }
  | { type: 'rule'; args: string[] }
  | { type: 'stop' };
