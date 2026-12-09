import type { LockableSession } from '../../core/sessionStore.js';

export type DominoPhase = 'LOBBY' | 'DEALING' | 'PLAYING' | 'FINISHED';

export type DominoSide = 'left' | 'right';

export type DominoDrawMode = 'until_match' | 'one' | 'pass';

export type DominoFirstTurnMode = 'double' | 'random';

export interface DominoRules {
  drawMode: DominoDrawMode;
  initialHandSize: number;
  firstTurn: DominoFirstTurnMode;
  turnTimeoutSec: number;
}

export interface DominoTile {
  id: string;
  left: number;
  right: number;
}

export interface DominoPlayer {
  jid: string;
  name: string;
  isBot: boolean;
  hand: DominoTile[];
}

export interface DominoWinResult {
  reason: 'domino' | 'deadlock' | 'forfeit';
  winnerJid: string;
  winnerName: string;
  pointsAwarded: number;
  standings: Array<{
    jid: string;
    name: string;
    tilesLeft: number;
    pipsLeft: number;
  }>;
}

export interface DominoSession extends LockableSession {
  groupJid: string;
  groupName?: string;
  hostJid: string;
  phase: DominoPhase;
  players: DominoPlayer[];
  boneyard: DominoTile[];
  board: DominoTile[];
  leftEnd: number | null;
  rightEnd: number | null;
  turnIndex: number;
  turnCount: number;
  consecutivePasses: number;
  lastActionText?: string;
  winResult?: DominoWinResult;
  rules?: DominoRules;
  createdAt: number;
  updatedAt: number;
}
