export type HmpQueuePlayerState = "checking" | "waiting" | "admitted" | "none";

/** A join, as resources asked about it see it. Only `accountId` is proven; the rest is what the client reported. */
export interface HmpQueueConnection {
    /** The host's account ID, as `player.accountId` reads once they are in. */
    readonly accountId: string;
    readonly nickname: string;
    readonly ticket: string;
    readonly steamId: string;
    readonly epicId: string;
    readonly discordId: string;
    readonly hardwareId: string;
    readonly ip: string;
}

export interface HmpQueuePlayer {
    accountId: string;
    nickname: string;
    state: HmpQueuePlayerState;
    /** 1 for whoever is next; 0 unless `state` is `waiting`. */
    position: number;
    priority: number;
    waitedMs: number;
    /** From the pace of recent admissions; null while there is none to go by. */
    estimatedMs: number | null;
}

export interface HmpQueuePriorityProvider {
    name: string;
    /** Resource name, used to unregister the provider when that resource stops. */
    resource: string;
    /** A whole number, or a Promise of one; the highest answer counts. Anything else, a throw or no answer in time counts for nothing. */
    priority(connection: HmpQueueConnection): unknown;
}

export interface HmpQueueCondition {
    name: string;
    /** Resource name, used to unregister the condition when that resource stops. */
    resource: string;
    /**
     * `true` lets the player into the queue, a string turns them away with it as the reason. Anything else, a throw or
     * no answer in time turns them away without one.
     */
    check(connection: HmpQueueConnection): unknown;
}

export interface HmpQueueRegistration { name: string; resource: string }

export interface HmpQueueStatus {
    state: "ready" | "disabled" | "degraded" | "stopped";
    lastError: string;
    paused: boolean;
    maintenance: boolean;
    maxPlayers: number;
    /** Players on the server. */
    active: number;
    /** Admitted and still loading. */
    admitted: number;
    /** Slots held through `reservations`. */
    held: number;
    waiting: number;
    /** Slots free for the next admission. */
    free: number;
    estimatedMsPerPlace: number | null;
    totals: {
        joined: number;
        admitted: number;
        connected: number;
        /** Left the queue on their own. */
        left: number;
        /** Turned away by the queue, a condition, maintenance or staff. */
        refused: number;
        /** A newer connection of the same account took their place. */
        replaced: number;
        /** Admitted, but not connected within `joinTimeoutSeconds`. */
        missed: number;
        /** Status lines sent to waiting players. */
        updates: number;
        peakWaiting: number;
        averageWaitMs: number;
    };
}

export interface HmpQueuePlayersApi {
    get(accountId: string): HmpQueuePlayer;
    /** Waiting players in admission order; at most 200 a call. */
    list(options?: { offset?: number; limit?: number }): HmpQueuePlayer[];
}

export interface HmpQueuePrioritiesApi {
    register(provider: HmpQueuePriorityProvider): () => boolean;
    unregister(name: string): boolean;
    list(): HmpQueueRegistration[];
    /** Sets an account's priority for `seconds`, over every provider. Moves them at once if they are waiting. */
    grant(accountId: string, priority: number, seconds: number, by?: string): boolean;
    revoke(accountId: string, by?: string): boolean;
}

export interface HmpQueueConditionsApi {
    register(condition: HmpQueueCondition): () => boolean;
    unregister(name: string): boolean;
    list(): HmpQueueRegistration[];
}

export interface HmpQueueReservationsApi {
    /** Holds a slot for an account's next join for `seconds`. False when every slot is already held. */
    hold(accountId: string, seconds: number, by?: string): boolean;
    release(accountId: string, by?: string): boolean;
}

/** For trusted server-side resources: these check no permission. `by` names who asked in the log. */
export interface HmpQueueAdminApi {
    remove(accountId: string, reason?: string, by?: string): boolean;
    pause(by?: string): boolean;
    resume(by?: string): boolean;
    setMaintenance(enabled: boolean, message?: string, by?: string): boolean;
    /** Keeps the server below its `maxplayers`; null goes back to it. */
    setMaxPlayers(maxPlayers: number | null, by?: string): boolean;
}

/** `hmp:queue:waiting`, `hmp:queue:admitted` and `hmp:queue:left`. */
export interface HmpQueueEvent {
    accountId: string;
    nickname: string;
    position?: number;
    waitedMs?: number;
    reason?: "left" | "refused" | "removed" | "replaced" | "missed";
}

/** `hmp:queue:admin`: a staff member, the console or a resource changed the queue. */
export interface HmpQueueAdminEvent {
    action: string;
    by: string;
    accountId: string;
    detail: string;
}

export interface HmpQueue {
    status(): HmpQueueStatus;
    players: HmpQueuePlayersApi;
    priorities: HmpQueuePrioritiesApi;
    conditions: HmpQueueConditionsApi;
    reservations: HmpQueueReservationsApi;
    admin: HmpQueueAdminApi;
}
