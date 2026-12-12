import type { HmpCore } from "../../hmp-core/types";
import type { HmpMySQL, HmpMySQLMigration } from "../../hmp-mysql/types";
import type { HmpEmoteActivityId, HmpEmoteAliasRecord, HmpEmoteDefinition, HmpEmotePlayer, HmpEmotesServer } from "../types";

export interface EmoteConfig {
    command: string;
    enabled: boolean;
    allowAll: boolean;
    /** Pre-0.1 compatibility name; normalized into allowAll. */
    browseUnaliased?: boolean;
    maxFavorites: number;
    maxAliases: number;
    editorGroups: Array<{ key: string; minimumGrade?: number }>;
    ui: { url: string };
    /** The default key of the menu's row on the game's Controls page, as Key.bind names it; "" offers none. */
    menuKey?: string;
    /** The game's emote wheel (ArcaneMP 1.18 or newer), filled with a player's first favourites. */
    wheel?: { enabled: boolean; key: string; icon: string };
    aliases: Record<string, string | Partial<HmpEmoteDefinition>>;
    /** The player activities offered through /emote and the menu; [] offers none. */
    activities: HmpEmoteActivityId[];
}

export interface PersistedAlias extends HmpEmoteAliasRecord {
    source: "database";
    hidden: boolean;
}

export interface EmoteRepository {
    start(migrations: HmpMySQLMigration[]): Promise<void>;
    list(): Promise<PersistedAlias[]>;
    put(record: { name: string; path: string | null; kind: string; channel: string; hidden: boolean; actorAccountId: number | null }): Promise<void>;
}

export interface EmoteDependencies<P extends HmpEmotePlayer> {
    database: HmpMySQL;
    repository: EmoteRepository;
    core: HmpCore<P>;
    config: EmoteConfig;
    migrations: HmpMySQLMigration[];
    players(): P[];
    events: { emit(name: string, ...args: unknown[]): unknown };
    warn?(message: string): void;
    now?: () => number;
}

/** A wheel slot as the server keeps it: what a pick plays, never what the client says. */
export interface WheelSlot {
    name: string;
    path: string;
    kind: "pose" | "ability";
    channel: "FullBody" | "PartialBody";
    /** A server alias names the path; otherwise only allowAll or an editor may play it. */
    aliased: boolean;
}

export interface EmoteService<P extends HmpEmotePlayer> extends HmpEmotesServer<P> {
    ready(): Promise<boolean>;
    /** `wheel`: the client has the game's emote wheel (ArcaneMP 1.18 or newer). */
    onClientReady(player: P, client?: { wheel?: boolean }): Promise<boolean>;
    /** Fills the player's wheel again from their favourites and what they may play now. */
    wheelRequest(player: P): Promise<boolean>;
    /**
     * Plays the player's wheel slot through the server's own checks; false when it is empty, no longer allowed, or no
     * longer holds `name`, the emote the client's wheel showed there.
     */
    wheelPlay(player: P, slot: number, name?: unknown): Promise<boolean>;
    aliasRequest(player: P): Promise<boolean>;
    favoriteRequest(player: P): Promise<boolean>;
    removeForResource(resource: string): number;
    disconnect(player: P): void;
    stop(): void;
}

export type Database = HmpMySQL;
