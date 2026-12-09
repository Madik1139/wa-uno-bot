export type UndercoverRole = 'civilian' | 'undercover' | 'mr_white';

export type UndercoverPhase =
  | 'LOBBY'
  | 'DEALING'
  | 'CLUE_PHASE'
  | 'VOTING_PHASE'
  | 'MR_WHITE_GUESS'
  | 'FINISHED';

export type UndercoverFaction = 'civilian' | 'undercover' | 'mr_white';

export type UndercoverMrWhiteMode = 'auto' | 'on' | 'off';

export type UndercoverCountMode = 'auto' | 1 | 2;

export interface UndercoverRules {
  mrWhiteMode: UndercoverMrWhiteMode;
  undercoverCount: UndercoverCountMode;
  allowMrWhiteFirst: boolean;
  phaseTimeoutSec: number;
}

export interface UndercoverWordPair {
  category: string;
  civilianWord: string;
  undercoverWord: string;
}

export interface UndercoverPlayer {
  jid: string;
  name: string;
  isBot: boolean;
  alive: boolean;
  role?: UndercoverRole;
  word?: string;
}

export interface UndercoverClueEntry {
  playerJid: string;
  playerName: string;
  clue: string;
}

export interface UndercoverSession {
  groupJid: string;
  groupName?: string;
  hostJid: string;
  theme?: string;
  source?: 'ai' | 'local';
  phase: UndercoverPhase;
  round: number;
  wordPair?: UndercoverWordPair;
  players: UndercoverPlayer[];
  clueOrder: string[];
  clueTurnIndex: number;
  clues: UndercoverClueEntry[];
  votes: Record<string, string>; // voterJid -> targetJid
  consecutiveTies?: number;
  pendingMrWhiteJid?: string;
  winningFaction?: UndercoverFaction;
  rules?: UndercoverRules;
  isProcessing: boolean;
  updatedAt: number;
}

export type UndercoverCommand =
  | { type: 'create'; theme?: string }
  | { type: 'join' }
  | { type: 'leave' }
  | { type: 'addbot'; count: number }
  | { type: 'delbot' }
  | { type: 'start' }
  | { type: 'clue'; text: string }
  | { type: 'vote'; targetNumber: number }
  | { type: 'mr_white_guess'; guess: string }
  | { type: 'my_word' }
  | { type: 'rule'; args: string[] }
  | { type: 'stop' };
