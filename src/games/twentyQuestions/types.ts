export interface TwentyQuestionsRules {
  maxQuestions: number;
  maxHints: number;
  idleTimeoutMin: number;
}

export interface SecretTarget {
  word: string;
  aliases: string[];
  category: string;
  hints: [string, string, string];
  traits?: string[];
}

export type YesNoVerdict = 'YA' | 'TIDAK' | 'SEBAGIAN' | 'TIDAK_RELEVAN';

export interface QuestionLogEntry {
  askerName: string;
  question: string;
  verdict: YesNoVerdict;
  note?: string;
}

export interface TwentyQuestionsSession {
  chatJid: string;
  hostJid: string;
  hostName: string;
  target: SecretTarget;
  source: 'ai' | 'local';
  maxQuestions: number;
  maxHints?: number;
  questionsAsked: QuestionLogEntry[];
  hintsUsed: number;
  participants: Record<string, string>; // jid -> name
  status: 'PREPARING' | 'PLAYING' | 'FINISHED';
  rules?: TwentyQuestionsRules;
  isProcessing: boolean;
  startedAt: number;
  updatedAt: number;
}

export type TwentyQuestionsCommand =
  | { type: 'start'; category?: string }
  | { type: 'ask'; question: string }
  | { type: 'guess'; guess: string }
  | { type: 'hint' }
  | { type: 'rule'; args: string[] }
  | { type: 'give_up' };
