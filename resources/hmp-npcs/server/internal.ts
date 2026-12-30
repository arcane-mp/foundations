import type {
    HmpNpcCatalogEntry,
    HmpNpcDisposition,
    HmpNpcFollowOptions,
    HmpNpcIdle,
    HmpNpcMoveOptions,
    HmpNpcMovementState,
    HmpNpcVector3,
    HmpNpcWaypoint,
} from "../types";

export interface NpcsConfig {
    maximumManagedNpcs: number;
    maximumPerResource: number;
    /** A mod's enemy classes `spawn` takes besides the verified catalog; each `id` is its Blueprint class path. */
    moddedEnemies?: HmpNpcCatalogEntry[];
}

export interface NativeNpc {
    readonly id: number;
    readonly enemyId: string;
    readonly disposition: HmpNpcDisposition;
    readonly alive: boolean;
    readonly ownerId?: number;
    readonly scale: number;
    readonly health: number;
    readonly maxHealth: number;
    /** Where it stands, in world cm, and the virtual world scripts put it in; for checking a client's combat claims. */
    readonly position?: HmpNpcVector3;
    readonly virtualWorld?: number;
    setScale(scale: number): void;
    setMaxHealth(health: number): void;
    setHealth(health: number): void;
    destroy(): void;
    /** An older host takes the world alone and ignores `map`. */
    setVirtualWorld?(world: number, map?: string): void;
    // Movement: absent on a host before NPC paths.
    moveAlong?(waypoints: HmpNpcWaypoint[], options?: HmpNpcMoveOptions): boolean;
    moveTo?(x: number, y: number, z: number, options?: HmpNpcMoveOptions): boolean;
    stop?(): void;
    pause?(): void;
    resume?(): void;
    /** A host before follow reports no `targetId`. */
    readonly movement?: Omit<HmpNpcMovementState, "targetId"> & { targetId?: number };
    readonly waypoints?: HmpNpcWaypoint[];
    idle?: HmpNpcIdle;
    home?: HmpNpcVector3 | null;
    /** Absent on a host before NPC follow. */
    follow?(target: { id: number }, options?: HmpNpcFollowOptions): boolean;
    /** Pins its AI to a player's client; false when dead or the player is not in its world within 300 m. ArcaneMP 1.18 or newer (the contract declares it static). */
    setOwner?(playerId: number | null): boolean | void;
    /** Whether its owner finishes it near death; on by default. ArcaneMP 1.19.2 or newer. */
    setAutoExecuteEnabled?(enabled: boolean): void;
}

/** `NPC.create`'s options form; a host before it throws a TypeError for it. */
export interface NativeNpcSpawnOptions extends HmpNpcVector3 {
    yaw?: number;
    disposition?: HmpNpcDisposition;
    preferredOwnerId?: number;
}

export interface NativeNpcs {
    /** The options form, or the deprecated positional one (x, y, z, ...) every host knows, which takes no yaw. */
    create(
        enemyId: string,
        at: NativeNpcSpawnOptions | number,
        y?: number,
        z?: number,
        disposition?: HmpNpcDisposition,
        preferredOwnerId?: number,
    ): NativeNpc | undefined;
}

/** What a combat claim is checked against: the player's position and virtual world. */
export interface NativePlayer {
    readonly id: number;
    readonly position: HmpNpcVector3;
    readonly virtualWorld?: number;
    /** The map the player is in, as `areaId`; null while it is unknown (during a world load). */
    location?(): { areaId: string } | null;
}

export interface NpcsServiceOptions {
    config: NpcsConfig;
    native: NativeNpcs;
    /** Whether the host's `NPC.create` takes a mod's enemy class (ArcaneMP 1.16 or newer); off, `moddedEnemies` is ignored. */
    moddedEnemies?: boolean;
    /** Raises the `hmp:npcs:*` events other resources listen for. */
    emit?(eventName: string, payload: unknown): void;
    /** The connected player with that id, for checking the host's client-reported combat events; without it none is relayed. */
    player?(id: number): NativePlayer | null;
    now?: () => number;
    /** Runs `callback` after `ms`; setTimeout by default. */
    later?(callback: () => void, ms: number): void;
}
