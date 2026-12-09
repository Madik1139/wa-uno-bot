# 03 - Entity Relationship Diagram & Data Schema

## 1. Entity Relationship Diagram (ERD)
Sesi permainan aktif disimpan di memori (`Map`) demi kecepatan akses *real-time*, sementara profil pemain, rekap pertandingan, dan *leaderboard* permanen disimpan ke **SQLite**.

```mermaid
erDiagram
    GROUP_SESSION {
        string group_jid PK
        string group_name
        string status
        string host_jid
        int turn_index
        int direction
        datetime created_at
        datetime updated_at
    }

    PLAYER_PROFILE {
        string player_jid PK
        string push_name
        int total_matches
        int total_wins
        int total_points
        datetime last_played_at
    }

    GAME_MATCH {
        string match_id PK
        string group_jid FK
        string winner_jid FK
        int player_count
        int total_turns
        datetime started_at
        datetime ended_at
    }

    MATCH_PARTICIPANT {
        string id PK
        string match_id FK
        string player_jid FK
        int seat_order
        int cards_remaining
        boolean is_winner
    }

    GROUP_RULES {
        string group_jid PK
        string rules_json
        datetime updated_at
    }

    MINIGAME_STATS {
        string player_jid PK
        string game_type PK
        string push_name
        int total_matches
        int total_wins
        int total_points
        datetime last_played_at
    }

    GAME_RULES {
        string chat_jid PK
        string game_id PK
        string rules_json
        datetime updated_at
    }

    GROUP_SESSION ||--o{ GAME_MATCH : "menyelenggarakan"
    GAME_MATCH ||--|{ MATCH_PARTICIPANT : "diikuti_oleh"
    PLAYER_PROFILE ||--o{ MATCH_PARTICIPANT : "berpartisipasi_dalam"
```

## 2. Kontrak Tipe Data Inti (`src/types/game.ts`)

```typescript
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
```
