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

  close(): void {
    this.db.close();
  }
}
