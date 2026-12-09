import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Card, Player, RoomRules } from '../types/game.js';

export interface PlayerRankInfo {
  playerJid: string;
  pushName: string;
  totalMatches: number;
  totalWins: number;
  totalPoints: number;
  rank: number;
}

export interface RecordMatchInput {
  groupJid: string;
  winner: Player;
  players: Player[];
  totalTurns?: number;
  startedAt?: number;
  endedAt?: number;
}

export interface MinigameParticipantResult {
  jid: string;
  name: string;
  isWinner: boolean;
  points: number;
}

export interface RecordMinigameInput {
  gameType: string;
  participants: MinigameParticipantResult[];
  endedAt?: number;
}

/**
 * Calculates official UNO points for a list of remaining cards in a player's hand.
 */
export function calculateCardPoints(cards: Card[]): number {
  let total = 0;
  for (const card of cards) {
    if (card.value === 'wild' || card.value === 'wild_draw4') {
      total += 50;
    } else if (
      card.value === 'skip' ||
      card.value === 'reverse' ||
      card.value === 'draw2'
    ) {
      total += 20;
    } else {
      total += Number(card.value) || 0;
    }
  }
  return total;
}

/**
 * SQLite persistence repository for player profiles, match history, and leaderboards.
 */
export class StatsRepository {
  private readonly db: Database.Database;

  constructor(dbPath = path.resolve(process.cwd(), 'data/uno-stats.sqlite')) {
    if (dbPath !== ':memory:') {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS player_profile (
        player_jid TEXT PRIMARY KEY,
        push_name TEXT NOT NULL,
        total_matches INTEGER NOT NULL DEFAULT 0,
        total_wins INTEGER NOT NULL DEFAULT 0,
        total_points INTEGER NOT NULL DEFAULT 0,
        last_played_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS game_match (
        match_id TEXT PRIMARY KEY,
        group_jid TEXT NOT NULL,
        winner_jid TEXT NOT NULL,
        player_count INTEGER NOT NULL,
        total_turns INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS match_participant (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL,
        player_jid TEXT NOT NULL,
        seat_order INTEGER NOT NULL,
        cards_remaining INTEGER NOT NULL,
        is_winner INTEGER NOT NULL,
        FOREIGN KEY (match_id) REFERENCES game_match(match_id),
        FOREIGN KEY (player_jid) REFERENCES player_profile(player_jid)
      );

      CREATE TABLE IF NOT EXISTS group_rules (
        group_jid TEXT PRIMARY KEY,
        rules_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS minigame_stats (
        player_jid TEXT NOT NULL,
        game_type TEXT NOT NULL,
        push_name TEXT NOT NULL,
        total_matches INTEGER NOT NULL DEFAULT 0,
        total_wins INTEGER NOT NULL DEFAULT 0,
        total_points INTEGER NOT NULL DEFAULT 0,
        last_played_at TEXT NOT NULL,
        PRIMARY KEY (player_jid, game_type)
      );

      CREATE TABLE IF NOT EXISTS game_rules (
        chat_jid TEXT NOT NULL,
        game_id TEXT NOT NULL,
        rules_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (chat_jid, game_id)
      );

      CREATE INDEX IF NOT EXISTS idx_minigame_stats_lb
        ON minigame_stats(game_type, total_wins DESC, total_points DESC, total_matches ASC);

      CREATE INDEX IF NOT EXISTS idx_match_participant_match
        ON match_participant(match_id);
    `);
  }

  getGroupRules(groupJid: string): Partial<RoomRules> | null {
    const row = this.db
      .prepare('SELECT rules_json AS rulesJson FROM group_rules WHERE group_jid = ?')
      .get(groupJid) as { rulesJson: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.rulesJson) as Partial<RoomRules>;
    } catch {
      return null;
    }
  }

  saveGroupRules(groupJid: string, rules: RoomRules): void {
    this.db
      .prepare(
        `
        INSERT INTO group_rules (group_jid, rules_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(group_jid) DO UPDATE SET
          rules_json = excluded.rules_json,
          updated_at = excluded.updated_at
      `,
      )
      .run(groupJid, JSON.stringify(rules), new Date().toISOString());
  }

  getGameRules<T extends object>(chatJid: string, gameId: string): Partial<T> | null {
    const row = this.db
      .prepare(
        'SELECT rules_json AS rulesJson FROM game_rules WHERE chat_jid = ? AND game_id = ?',
      )
      .get(chatJid, gameId) as { rulesJson: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.rulesJson) as Partial<T>;
    } catch {
      return null;
    }
  }

  saveGameRules<T extends object>(chatJid: string, gameId: string, rules: T): void {
    this.db
      .prepare(
        `
        INSERT INTO game_rules (chat_jid, game_id, rules_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(chat_jid, game_id) DO UPDATE SET
          rules_json = excluded.rules_json,
          updated_at = excluded.updated_at
      `,
      )
      .run(chatJid, gameId, JSON.stringify(rules), new Date().toISOString());
  }

  /**
   * Records a finished UNO match and updates all participants' profiles atomically.
   */
  recordMatch(input: RecordMatchInput): string {
    const matchId = randomUUID();
    const endedAtIso = new Date(input.endedAt ?? Date.now()).toISOString();
    const startedAtIso = new Date(
      input.startedAt ?? input.endedAt ?? Date.now(),
    ).toISOString();

    const winnerPoints = input.players
      .filter((p) => p.jid !== input.winner.jid)
      .reduce((sum, p) => sum + calculateCardPoints(p.hand), 0);

    const upsertPlayer = this.db.prepare(`
      INSERT INTO player_profile (
        player_jid, push_name, total_matches, total_wins, total_points, last_played_at
      ) VALUES (?, ?, 1, ?, ?, ?)
      ON CONFLICT(player_jid) DO UPDATE SET
        push_name = excluded.push_name,
        total_matches = player_profile.total_matches + 1,
        total_wins = player_profile.total_wins + excluded.total_wins,
        total_points = player_profile.total_points + excluded.total_points,
        last_played_at = excluded.last_played_at
    `);

    const insertMatch = this.db.prepare(`
      INSERT INTO game_match (
        match_id, group_jid, winner_jid, player_count, total_turns, started_at, ended_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const insertParticipant = this.db.prepare(`
      INSERT INTO match_participant (
        id, match_id, player_jid, seat_order, cards_remaining, is_winner
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);

    const tx = this.db.transaction(() => {
      for (const player of input.players) {
        const isWinner = player.jid === input.winner.jid;
        upsertPlayer.run(
          player.jid,
          player.name,
          isWinner ? 1 : 0,
          isWinner ? winnerPoints : 0,
          endedAtIso,
        );
      }

      insertMatch.run(
        matchId,
        input.groupJid,
        input.winner.jid,
        input.players.length,
        input.totalTurns ?? 0,
        startedAtIso,
        endedAtIso,
      );

      input.players.forEach((player, seatOrder) => {
        const isWinner = player.jid === input.winner.jid ? 1 : 0;
        insertParticipant.run(
          randomUUID(),
          matchId,
          player.jid,
          seatOrder,
          player.hand.length,
          isWinner,
        );
      });
    });

    tx();
    return matchId;
  }

  /**
   * Returns the global leaderboard ordered by wins, points, and fewer matches.
   */
  getLeaderboard(limit = 10): PlayerRankInfo[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          player_jid AS playerJid,
          push_name AS pushName,
          total_matches AS totalMatches,
          total_wins AS totalWins,
          total_points AS totalPoints
        FROM player_profile
        ORDER BY total_wins DESC, total_points DESC, total_matches ASC, push_name ASC
        LIMIT ?
      `,
      )
      .all(limit) as Omit<PlayerRankInfo, 'rank'>[];

    return rows.map((row, idx) => ({
      ...row,
      rank: idx + 1,
    }));
  }

  /**
   * Returns a single player's stats and global rank, or null if they haven't played yet.
   */
  getPlayerRank(playerJid: string): PlayerRankInfo | null {
    const row = this.db
      .prepare(
        `
        SELECT
          ranked.player_jid AS playerJid,
          ranked.push_name AS pushName,
          ranked.total_matches AS totalMatches,
          ranked.total_wins AS totalWins,
          ranked.total_points AS totalPoints,
          ranked.rank AS rank
        FROM (
          SELECT
            player_jid,
            push_name,
            total_matches,
            total_wins,
            total_points,
            ROW_NUMBER() OVER (
              ORDER BY total_wins DESC, total_points DESC, total_matches ASC, push_name ASC
            ) AS rank
          FROM player_profile
        ) AS ranked
        WHERE ranked.player_jid = ?
      `,
      )
      .get(playerJid) as PlayerRankInfo | undefined;

    return row ?? null;
  }

  /**
   * Records a finished minigame session for all human participants atomically.
   */
  recordMinigameResult(input: RecordMinigameInput): void {
    if (input.participants.length === 0) return;
    const endedAtIso = new Date(input.endedAt ?? Date.now()).toISOString();
    const upsert = this.db.prepare(`
      INSERT INTO minigame_stats (
        player_jid, game_type, push_name, total_matches, total_wins, total_points, last_played_at
      ) VALUES (?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(player_jid, game_type) DO UPDATE SET
        push_name = excluded.push_name,
        total_matches = minigame_stats.total_matches + 1,
        total_wins = minigame_stats.total_wins + excluded.total_wins,
        total_points = minigame_stats.total_points + excluded.total_points,
        last_played_at = excluded.last_played_at
    `);

    const tx = this.db.transaction(() => {
      for (const participant of input.participants) {
        upsert.run(
          participant.jid,
          input.gameType,
          participant.name,
          participant.isWinner ? 1 : 0,
          Math.max(0, Math.floor(participant.points)),
          endedAtIso,
        );
      }
    });

    tx();
  }

  /**
   * Returns leaderboard entries for a specific minigame type.
   */
  getMinigameLeaderboard(gameType: string, limit = 10): PlayerRankInfo[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          player_jid AS playerJid,
          push_name AS pushName,
          total_matches AS totalMatches,
          total_wins AS totalWins,
          total_points AS totalPoints
        FROM minigame_stats
        WHERE game_type = ?
        ORDER BY total_wins DESC, total_points DESC, total_matches ASC, push_name ASC
        LIMIT ?
      `,
      )
      .all(gameType, limit) as Omit<PlayerRankInfo, 'rank'>[];

    return rows.map((row, idx) => ({
      ...row,
      rank: idx + 1,
    }));
  }

  /**
   * Returns a single player's stats and rank for a specific minigame type.
   */
  getMinigamePlayerRank(playerJid: string, gameType: string): PlayerRankInfo | null {
    const row = this.db
      .prepare(
        `
        SELECT
          ranked.player_jid AS playerJid,
          ranked.push_name AS pushName,
          ranked.total_matches AS totalMatches,
          ranked.total_wins AS totalWins,
          ranked.total_points AS totalPoints,
          ranked.rank AS rank
        FROM (
          SELECT
            player_jid,
            push_name,
            total_matches,
            total_wins,
            total_points,
            ROW_NUMBER() OVER (
              ORDER BY total_wins DESC, total_points DESC, total_matches ASC, push_name ASC
            ) AS rank
          FROM minigame_stats
          WHERE game_type = ?
        ) AS ranked
        WHERE ranked.player_jid = ?
      `,
      )
      .get(gameType, playerJid) as PlayerRankInfo | undefined;

    return row ?? null;
  }

  /**
   * Returns a combined global leaderboard across UNO and all minigames.
   */
  getCombinedLeaderboard(limit = 10): PlayerRankInfo[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          player_jid AS playerJid,
          SUBSTR(
            MAX(last_played_at || CHAR(9) || push_name),
            INSTR(MAX(last_played_at || CHAR(9) || push_name), CHAR(9)) + 1
          ) AS pushName,
          SUM(total_matches) AS totalMatches,
          SUM(total_wins) AS totalWins,
          SUM(total_points) AS totalPoints
        FROM (
          SELECT player_jid, push_name, total_matches, total_wins, total_points, last_played_at
          FROM player_profile
          UNION ALL
          SELECT player_jid, push_name, total_matches, total_wins, total_points, last_played_at
          FROM minigame_stats
        )
        GROUP BY player_jid
        ORDER BY totalWins DESC, totalPoints DESC, totalMatches ASC, pushName ASC
        LIMIT ?
      `,
      )
      .all(limit) as Omit<PlayerRankInfo, 'rank'>[];

    return rows.map((row, idx) => ({
      ...row,
      rank: idx + 1,
    }));
  }

  /**
   * Returns a single player's combined stats and global rank across UNO and all minigames.
   */
  getCombinedPlayerRank(playerJid: string): PlayerRankInfo | null {
    const row = this.db
      .prepare(
        `
        SELECT
          ranked.playerJid AS playerJid,
          ranked.pushName AS pushName,
          ranked.totalMatches AS totalMatches,
          ranked.totalWins AS totalWins,
          ranked.totalPoints AS totalPoints,
          ranked.rank AS rank
        FROM (
          SELECT
            player_jid AS playerJid,
            SUBSTR(
              MAX(last_played_at || CHAR(9) || push_name),
              INSTR(MAX(last_played_at || CHAR(9) || push_name), CHAR(9)) + 1
            ) AS pushName,
            SUM(total_matches) AS totalMatches,
            SUM(total_wins) AS totalWins,
            SUM(total_points) AS totalPoints,
            ROW_NUMBER() OVER (
              ORDER BY SUM(total_wins) DESC, SUM(total_points) DESC, SUM(total_matches) ASC,
              SUBSTR(MAX(last_played_at || CHAR(9) || push_name), INSTR(MAX(last_played_at || CHAR(9) || push_name), CHAR(9)) + 1) ASC
            ) AS rank
          FROM (
            SELECT player_jid, push_name, total_matches, total_wins, total_points, last_played_at
            FROM player_profile
            UNION ALL
            SELECT player_jid, push_name, total_matches, total_wins, total_points, last_played_at
            FROM minigame_stats
          )
          GROUP BY player_jid
        ) AS ranked
        WHERE ranked.playerJid = ?
      `,
      )
      .get(playerJid) as PlayerRankInfo | undefined;

    return row ?? null;
  }

  close(): void {
    this.db.close();
  }
}
