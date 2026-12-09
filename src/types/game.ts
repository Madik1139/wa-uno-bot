export type CardColor = 'red' | 'yellow' | 'green' | 'blue' | 'wild';

export type ActiveColor = Exclude<CardColor, 'wild'>;

export type CardValue =
  | '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9'
  | 'skip' | 'reverse' | 'draw2' | 'wild' | 'wild_draw4';

export interface Card {
  id: string; // Contoh: "red_7_a" atau "wild_draw4_2"
  color: CardColor;
  value: CardValue;
  chosenColor?: ActiveColor;
}

export interface Player {
  jid: string;
  name: string;
  hand: Card[];
  calledUno: boolean;
  isBot?: boolean;
}

export interface RoomRules {
  allowStacking: boolean;
  allowCombo: boolean;
  zeroRotate: boolean;
  sevenSwap: boolean;
  drawUntilPlayable: boolean;
  continueAfterWin: boolean;
  afkMode: 'auto_play' | 'auto_draw';
  initialHandSize: number;
}

export interface GameRoom {
  groupJid: string;
  groupName?: string;
  status: 'LOBBY' | 'DEALING' | 'PLAYING' | 'FINISHED';
  hostJid: string;
  players: Player[];
  finishedPlayers?: Player[];
  turnIndex: number;
  direction: 1 | -1;
  drawPile: Card[];
  discardPile: Card[];
  allowStacking: boolean;
  rules?: RoomRules;
  pendingDrawStack: number;
  isProcessing: boolean;
  turnTimer?: NodeJS.Timeout;
  winnerJid?: string;
  updatedAt: number;
}
