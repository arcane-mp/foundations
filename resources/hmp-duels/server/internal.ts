// TypeScript source.
import type { HmpMySQLMigration } from "../../hmp-mysql/types";
import type { HmpDuelMatchRecord, HmpDuelStanding } from "../types";

/** One character's stored rating. */
export interface RatingRow {
    characterId: number;
    rating: number;
    wins: number;
    losses: number;
    /** Positive for consecutive wins, negative for consecutive losses. */
    streak: number;
    bestStreak: number;
}

/** A duelist as the duel began: their character is captured then, since a player who leaves takes it with them. */
export interface MatchSide {
    playerId: number;
    characterId: number;
    name: string;
    /** The character's account, when the host reports one; the repeat limit counts accounts too. */
    accountId?: number;
}

/** A finished duel handed to the ranking. */
export interface MatchDraft {
    /** The duel's activity session id; a duel finished twice is recorded once. */
    reference: string;
    winner: MatchSide;
    loser: MatchSide;
    reason: string;
    /** Milliseconds of actual fight, or null when the countdown never ended. */
    foughtMs: number | null;
}

/** The pair's rated duels, counted inside the rating transaction. */
export interface PairCounts {
    recent: number;
    recentAccount: number;
    today: number;
    todayAccount: number;
}

export type MatchDecision =
    | { rated: true; winner: RatingRow; loser: RatingRow }
    | { rated: false; why: "reason" | "early" | "repeat" | "daily" };

export interface DuelRepository {
    migrate(migrations: HmpMySQLMigration[]): Promise<void>;
    /** Locks both ratings, counts the pair's and accounts' rated duels, applies `decide` and stores the match, in one transaction. */
    record(draft: MatchDraft, initialRating: number, repeatWindowMinutes: number, decide: (winner: RatingRow, loser: RatingRow, counts: PairCounts) => MatchDecision): Promise<HmpDuelMatchRecord>;
    standing(characterId: number, minimumMatches: number): Promise<HmpDuelStanding | null>;
    leaderboard(limit: number, minimumMatches: number): Promise<HmpDuelStanding[]>;
    history(characterId: number, limit: number): Promise<HmpDuelMatchRecord[]>;
}

/** What a wand clash needs of the host's wand link (WandLink, HogwartsMP 1.9 or newer). */
export interface ClashLink {
    readonly active: boolean;
    readonly connected: boolean;
    /** 0 at the first member's wand, 1 at the second's: it rises while the first member is winning. */
    readonly ratio: number;
}

/** How the contest strip shows a clash to one of its players. */
export interface ClashView {
    left: string;
    right: string;
    /** How far the viewer is winning, 0-1. */
    value: number;
    /** Whether the beams have met, so presses count. */
    connected: boolean;
    /** The viewer's push key; "" when their push row sits on no key their client can name. */
    key?: string;
    result?: "won" | "lost" | "draw";
    detail?: string;
}

/** What the ranking made of a finished duel. */
export interface RecordedDuel {
    match: HmpDuelMatchRecord;
    /** Why the duel left the ratings alone: its reason, an early finish, the rolling limit or the daily limit. */
    unrated: "reason" | "early" | "repeat" | "daily" | null;
}
