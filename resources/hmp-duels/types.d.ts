export interface HmpDuelPlayer {
    id: number;
    nickname: string;
    connected?: boolean;
    virtualWorld?: number;
    position?: { x: number; y: number; z: number };
    location?(): { areaId: string; regionId: string } | null;
    emit(eventName: string, payload?: unknown): void;
    sendChat?(message: string): void;
}

export interface HmpDuelChallenge { sessionId: string; invitationId: string; challengerId: number; targetId: number; expiresAt: string }
export interface HmpDuelsStatus { state: "ready" | "stopped"; pending: number; countdowns: number; live: number; uptimeMs: number }

export interface HmpDuels<P = HmpDuelPlayer> {
    challenge(challenger: P, target: P): Promise<HmpDuelChallenge>;
    accept(target: P, challenger?: P | number): Promise<boolean>;
    decline(target: P, reason?: string, challenger?: P | number): Promise<boolean>;
    cancel(challenger: P): Promise<boolean>;
    forfeit(player: P): Promise<boolean>;
    status(): HmpDuelsStatus;
}

/** `clash` in data/hmp-duels.json: the wand clash mode. */
export interface HmpDuelClashConfig {
    /** Off registers no clash activity and leaves the command to other resources; on by default. */
    enabled: boolean;
    /** The chat command, `/clash` by default. */
    command: string;
    /** Farthest apart two players may start a clash, in cm (default 1200; the game itself needs at least 150). */
    maxDistance: number;
    /** Presses ahead of the opponent, from the middle, that drive the clash point to their wand (default 30). */
    pushesToWin: number;
    /** A player's presses closer together than this are dropped (default 75). */
    minPushIntervalMs: number;
    /** A clash whose beams have not met by then is called off (default 10). */
    connectTimeoutSeconds: number;
    /** A clash still undecided after this is a draw (default 120). */
    maxSeconds: number;
    /** The share of the loser's maximum health the clash takes, 0-1 (default 0.25); it never takes the last point. */
    loserHealthShare: number;
    /** How long both players stay stunned after a decided clash; 0 turns it off (default 4). */
    stunSeconds: number;
    /** How long each character waits after a clash before another (default 300; 0 none). */
    cooldownSeconds: number;
    /** The key players press to push, as Key.bind names it (default "e"); on ArcaneMP 1.18 the default of a Controls row players may rebind. */
    pushKey: string;
}

/** How a wand clash with a winner ended: pushed out, forfeited, or the loser left or fell. */
export type HmpDuelClashReason = "push" | "forfeit" | "disconnect" | "died";

/** The payload of the server event `hmp:duels:clashed`, raised once per wand clash that has a winner. */
export interface HmpDuelClashEvent {
    /** The clash's activity session id. */
    reference: string;
    winnerPlayerId: number;
    loserPlayerId: number;
    /** The characters as the clash began; null for a player without one. */
    winnerCharacterId: number | null;
    loserCharacterId: number | null;
    reason: HmpDuelClashReason;
    /** Health the clash took from the loser; 0 unless it was pushed out or forfeited. */
    healthLost: number;
    /** Presses the server counted for each side. */
    presses: { winner: number; loser: number };
    /** Milliseconds since the beams met, or null when they never did. */
    foughtMs: number | null;
}

export interface HmpDuelClashStatus { state: "ready" | "off" | "stopped"; pending: number; live: number; stunned: number }

/** The `clash` export. */
export interface HmpDuelClashes<P = HmpDuelPlayer> {
    /** Refused while the challenger offers too fast, or the target turned down their last offer under 30 s ago. */
    challenge(challenger: P, target: P): Promise<HmpDuelChallenge>;
    /** Accepts that challenger's offer (a player or player id), or the newest one when none is named. */
    accept(target: P, challenger?: P | number): Promise<boolean>;
    decline(target: P, reason?: string, challenger?: P | number): Promise<boolean>;
    cancel(challenger: P): Promise<boolean>;
    forfeit(player: P): Promise<boolean>;
    /** Seconds before this player's character may clash again; 0 when it may. */
    cooldown(player: P): number;
    status(): HmpDuelClashStatus;
}

/** `ranking` in data/hmp-duels.json. */
export interface HmpDuelRankingConfig {
    /** Off records nothing and refuses the ranking commands; on by default. */
    enabled: boolean;
    /** A character's rating before their first rated duel (default 1000). */
    initialRating: number;
    /** How far one duel moves an established rating (Elo K, default 32). */
    kFactor: number;
    /** How far one duel moves a rating during its first `provisionalMatches` duels (default 48). */
    provisionalKFactor: number;
    provisionalMatches: number;
    /** No loss takes a rating below this (default 100). */
    floor: number;
    /** How a duel must end to count: any of "ko", "forfeit", "disconnect", "died" (default the first three). */
    ratedReasons: string[];
    /** A pair's duels past this many rated ones within `repeatWindowMinutes` are recorded unrated; 0 never limits (default 3). */
    repeatLimit: number;
    repeatWindowMinutes: number;
    /** A pair's rated duels in 24 hours past this many are unrated, window or no window (default 10; 0 disables). */
    dailyPairLimit: number;
    /** A duel that ends any way but a knock-out within this many seconds of the fight starting is unrated (default 3). */
    minimumFightSeconds: number;
    /** How many characters `/duel top` lists (default 10, at most 50). */
    leaderboardSize: number;
    /** Rated duels a character plays before they take a rank (default 1). */
    minimumMatches: number;
}

export interface HmpDuelStanding {
    characterId: number;
    name: string;
    rating: number;
    wins: number;
    losses: number;
    matches: number;
    /** Positive for consecutive wins, negative for consecutive losses. */
    streak: number;
    bestStreak: number;
    /** 1 for the top rating, shared by ties; null before `minimumMatches`. */
    rank: number | null;
}

export interface HmpDuelRatingChange { before: number; after: number; delta: number }

export interface HmpDuelMatchRecord {
    id: number;
    /** The duel's activity session id. */
    reference: string;
    /** null once that character is soft-deleted; these ids, not the player ids, are the result. */
    winnerCharacterId: number | null;
    loserCharacterId: number | null;
    winnerName: string;
    loserName: string;
    reason: string;
    rated: boolean;
    /** Each side's rating change; null for an unrated duel. */
    winner: HmpDuelRatingChange | null;
    loser: HmpDuelRatingChange | null;
    createdAt: string | Date;
}

export interface HmpDuelRankingStatus {
    state: "disabled" | "starting" | "ready" | "degraded";
    lastError: string;
    /** Duels rated and recorded unrated since the resource started. */
    rated: number;
    unrated: number;
    uptimeMs: number;
}

/** The `ranking` export. Character ids are hmp-core's. */
export interface HmpDuelRanking {
    standing(characterId: number): Promise<HmpDuelStanding | null>;
    leaderboard(limit?: number): Promise<HmpDuelStanding[]>;
    history(characterId: number, limit?: number): Promise<HmpDuelMatchRecord[]>;
    status(): HmpDuelRankingStatus;
    config(): HmpDuelRankingConfig;
}

/** The payload of the server event `hmp:duels:rated`, raised once per recorded duel. */
export interface HmpDuelRatedEvent {
    match: HmpDuelMatchRecord;
    /** null once that player no longer holds the character; trust `match`'s character ids. */
    winnerPlayerId: number | null;
    loserPlayerId: number | null;
    unrated: "reason" | "early" | "repeat" | "daily" | null;
}
