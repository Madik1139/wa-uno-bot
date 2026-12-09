import type { LockableSession } from '../../core/sessionStore.js';

export type CangkulanPhase = 'LOBBY' | 'DEALING' | 'PLAYING' | 'FINISHED';

export type CangkulanDrawMode = 'until_match' | 'max3' | 'one';

export type CangkulanAceMode = 'high' | 'low';

export interface CangkulanRules {
  initialHandSize: number;
  drawMode: CangkulanDrawMode;
  aceMode: CangkulanAceMode;
  turnTimeoutSec: number;
}

export type PlayingSuit = 'spades' | 'hearts' | 'clubs' | 'diamonds';

export type PlayingRank =
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '10'
  | 'J'
  | 'Q'
  | 'K'
  | 'A';

export interface PlayingCard {
  id: string;
  suit: PlayingSuit;
  rank: PlayingRank;
}

export interface CangkulanPlayer {
  jid: string;
  name: string;
  isBot: boolean;
  hand: PlayingCard[];
}

export interface TrickPlay {
  playerJid: string;
  playerName: string;
  card: PlayingCard;
}

export interface TrickResolution {
  trickNumber: number;
  suit: PlayingSuit;
  winnerJid: string;
  winnerName: string;
  winningCard: PlayingCard;
  plays: TrickPlay[];
}

export interface CangkulanWinResult {
  reason: 'empty_hand' | 'forfeit';
  winnerJid: string;
  winnerName: string;
  pointsAwarded: number;
  standings: Array<{
    jid: string;
    name: string;
    cardsLeft: number;
  }>;
}

export interface CangkulanSession extends LockableSession {
  groupJid: string;
  groupName?: string;
  hostJid: string;
  phase: CangkulanPhase;
  initialHandSize: number;
  players: CangkulanPlayer[];
  drawPile: PlayingCard[];
  discardPile: PlayingCard[];
  openingCard?: PlayingCard;
  activeSuit: PlayingSuit | null;
  trickNumber: number;
  trickPlays: TrickPlay[];
  trickSkippedJids: string[];
  turnIndex: number;
  turnCount: number;
  lastTrickResolution?: TrickResolution;
  winResult?: CangkulanWinResult;
  rules?: CangkulanRules;
  createdAt: number;
  updatedAt: number;
}
