export type HmpNpcDisposition = "hostile" | "friendly";

export interface HmpNpcVector3 {
    x: number;
    y: number;
    z: number;
}

export interface HmpNpcCatalogEntry {
    /** A verified enemy id, or a mod's Blueprint class path for a `modded` entry. */
    id: string;
    label: string;
    /** True for a mod's enemy from the `moddedEnemies` configuration (ArcaneMP 1.16 or newer); absent for the verified catalog. */
    modded?: true;
}

export interface HmpNpcSpawnInput {
    resource: string;
    /** A catalog id: a verified enemy, or a configured mod's enemy by its class path. */
    enemyId: string;
    position: HmpNpcVector3;
    /** Heading in degrees it spawns facing, -360 to 360: 0 faces +X, 90 faces +Y. A host before HogwartsMP 1.11 ignores it. */
    yaw?: number;
    disposition?: HmpNpcDisposition;
    ownerId?: number;
    maxHealth?: number;
    /**
     * Health it spawns with, 1 to 100000000, after `maxHealth`; the game clamps it to the maximum. Before ArcaneMP 1.18
     * it is lost on an NPC nobody is near when it spawns, which then starts at full.
     */
    health?: number;
    scale?: number;
    /** False keeps the game from finishing it off near death, as `setAutoExecute`. An older host than ArcaneMP 1.19.2 ignores it. */
    autoExecute?: boolean;
}

export interface HmpNpcSnapshot {
    id: number;
    enemyId: string;
    resource: string;
    disposition: HmpNpcDisposition;
    ownerId?: number;
    alive: boolean;
    health: number;
    maxHealth: number;
    scale: number;
}

/** A named speed: walk is the NPC family's calm wander, jog its combat move, sprint that move at 1.3 times. */
export type HmpNpcGait = "walk" | "jog" | "sprint";

/** What an NPC does while no path runs: the game's own wander where it spawned, hold at its home, or roam around it. */
export type HmpNpcIdle = "native" | "stand" | "wander";

/** One point of a path, at a player's origin height (as `player.position`). */
export interface HmpNpcWaypoint extends HmpNpcVector3 {
    /** Seconds to stand here on arrival, 0 to 3600. */
    wait?: number;
    /** The speed of the leg that arrives here. */
    gait?: HmpNpcGait;
}

export interface HmpNpcMoveOptions {
    /** The gait of legs whose waypoint names none; "walk" when omitted. */
    gait?: HmpNpcGait;
    /** Once to the end, back to point 0 and round again, or back and forth; "once" when omitted. */
    loop?: "once" | "loop" | "pingpong";
    /** How near a point counts as reached, 0 to 5000 cm; the game's own (about 50) when omitted. */
    radius?: number;
    /** The game's speed scale for every leg, 0.25 to 3; jog and sprint follow it, the calm walk keeps its stride. */
    speedScale?: number;
    /** The idle a "once" path ends in at its last point, which becomes its home; "stand" when omitted. */
    then?: HmpNpcIdle;
}

/** How `movement.follow` walks after its target, in the NPC's own gaits. */
export interface HmpNpcFollowOptions {
    /** "walk" when omitted, the calm wander, which in some families is slower than a walking player; jog keeps up. */
    gait?: HmpNpcGait;
    /** The game's speed scale, 0.25 to 3; jog and sprint follow it, the calm walk keeps its stride. */
    speedScale?: number;
    /** 100 to 3000 cm, default 200: it rests inside this and walks again once the target pulls 100 cm past it. */
    distanceCm?: number;
    /** Metres behind the target past which the server puts the NPC beside it, 0 to 100000; 0 never. Default 60. */
    teleportBeyond?: number;
    /** The idle it takes up where it stands once the follow ends, which becomes its home; "stand" when omitted. */
    then?: HmpNpcIdle;
}

/**
 * Why a path or follow ended: it finished, `stop()` or a death ended it, a new command replaced it, the game found no
 * way, or the followed entity left.
 */
export type HmpNpcMoveEndReason = "arrived" | "stopped" | "replaced" | "unreachable" | "targetGone";

export interface HmpNpcMovementState {
    /** "path" while one runs, waiting at a point and paused included; "follow" while it follows. */
    mode: "idle" | "path" | "follow";
    /** Index of the waypoint it heads for or waits at. */
    waypoint: number;
    /** How many waypoints the path has; 0 when idle. */
    waypoints: number;
    /** Laps a loop or pingpong has completed. */
    lap: number;
    /** Held by `pause()`, or by the NPC's own AI pause. */
    paused: boolean;
    /** The followed entity's id; 0 when it follows nothing. */
    targetId: number;
}

export interface HmpNpcMovement {
    state: HmpNpcMovementState;
    /** The running path's points as given, each gait resolved; empty when idle or following. */
    waypoints: HmpNpcWaypoint[];
    idle: HmpNpcIdle;
    /** Where the stand and wander idles keep it; null until set, until a "once" path arrives or a follow ends. */
    home: HmpNpcVector3 | null;
}

/** `hmp:npcs:waypoint`: a managed NPC reached `waypoints[index]`, before its wait. */
export interface HmpNpcWaypointEvent {
    npc: HmpNpcSnapshot;
    index: number;
    lap: number;
}

/** `hmp:npcs:moveEnded`: a managed NPC's path or follow ended. */
export interface HmpNpcMoveEndedEvent {
    npc: HmpNpcSnapshot;
    reason: HmpNpcMoveEndReason;
}

/** `hmp:npcs:spellHit`: a player's client reports its spell struck a managed NPC (ArcaneMP 1.18 or newer). A claim. */
export interface HmpNpcSpellHitEvent {
    npc: HmpNpcSnapshot;
    casterId: number;
    /** A defined spell's id, else its record's path. */
    spell: string;
    /** What the caster's game priced the hit at; 0 for one that deals none. */
    damage: number;
}

/** `hmp:npcs:playerDamaged`: a player's client reports a managed NPC's hit cost them `amount` health (ArcaneMP 1.18 or newer). A claim. */
export interface HmpNpcPlayerDamagedEvent {
    npc: HmpNpcSnapshot;
    playerId: number;
    amount: number;
}

/** `hmp:npcs:playerKilled`: a player's client reports a managed NPC's hit killed them (ArcaneMP 1.18 or newer). A claim. */
export interface HmpNpcPlayerKilledEvent {
    npc: HmpNpcSnapshot;
    playerId: number;
}

export interface HmpNpcStatus {
    state: "ready" | "stopped";
    managed: number;
    resources: Record<string, number>;
    /** Verified enemy definitions. */
    catalogSize: number;
    /** A mod's enemies `spawn` takes on this host: the configured `moddedEnemies`, or 0 on a host before ArcaneMP 1.16. */
    moddedEnemies?: number;
    maximumManagedNpcs: number;
    maximumPerResource: number;
}

export interface HmpNpcs {
    /** The verified enemies, then the configured `moddedEnemies` on a host that takes them (ArcaneMP 1.16 or newer). */
    catalog: {
        get(id: string): HmpNpcCatalogEntry | null;
        has(id: string): boolean;
        list(): HmpNpcCatalogEntry[];
    };
    spawn(input: HmpNpcSpawnInput): HmpNpcSnapshot;
    destroy(id: number, resource: string): boolean;
    clear(resource: string): number;
    get(id: number): HmpNpcSnapshot | null;
    list(resource?: string): HmpNpcSnapshot[];
    status(): HmpNpcStatus;
    /**
     * Moves an NPC the resource spawned into a virtual world within a map (a `player.location().areaId`; "Overland"
     * or "" the shared map), where it meets the players in that world of that map. Left out, the map stays.
     */
    setVirtualWorld(id: number, resource: string, world: number, map?: string): boolean;
    /**
     * Has a player's client run the AI of an NPC the resource spawned, while they stay in its world within 400 m;
     * null gives it back to the host's choice. False for an NPC another resource owns, a dead NPC, a player not in its
     * world within 300 m (the host's explicit false; any other answer counts as taken), and on a host whose NPC has
     * no `setOwner`, as before ArcaneMP 1.18. It keeps the NPC's current health: health above what it had before the
     * hand-off is set back, at once and over the next 3 seconds.
     */
    setOwner(id: number, resource: string, player: { id: number } | number | null): boolean;
    /**
     * Whether the client that runs an NPC the resource spawned finishes it at 12% health or on a near-death kneel, as
     * the game does by default. Off, it kneels and recovers, and still dies to damage that takes all its health. False
     * for an NPC another resource owns, a dead NPC, and on a host before ArcaneMP 1.19.2.
     */
    setAutoExecute(id: number, resource: string, enabled: boolean): boolean;
    /**
     * The managed NPC a client's combat claim names (a `killerNpcId`, a `playerDamaged` or `npcSpellHit` NPC), when it
     * is alive and stands in the connected player's virtual world and map within 150 m of them; null otherwise. An NPC
     * spawned without an `ownerId` is in Overland until `setVirtualWorld` gives it a map. It says the claim is
     * possible, not true.
     */
    verifyClaim(npcId: number, playerId: number): HmpNpcSnapshot | null;
    /**
     * Paths for NPCs the calling resource spawned. Each call is false for an NPC another resource owns, a gone or dead
     * NPC, or a host without NPC movement, and throws on malformed input.
     */
    movement: {
        /** Walks 1 to 64 waypoints with the game's own pathfinding, replacing any running path. */
        along(id: number, resource: string, waypoints: ReadonlyArray<HmpNpcWaypoint>, options?: HmpNpcMoveOptions): boolean;
        /** `along` with one point. */
        to(id: number, resource: string, position: HmpNpcVector3, options?: HmpNpcMoveOptions): boolean;
        /**
         * Walks after a player, beast, NPC or Character (any other than this NPC) until `stop` or a new command,
         * replacing a running one, and ends "targetGone" when it leaves. Throws when the host finds no live target.
         */
        follow(id: number, resource: string, target: { id: number }, options?: HmpNpcFollowOptions): boolean;
        /** Ends the running path or follow as "stopped", leaving the NPC to its idle where it stands. */
        stop(id: number, resource: string): boolean;
        /** Holds the running path or follow where it is. */
        pause(id: number, resource: string): boolean;
        resume(id: number, resource: string): boolean;
        /** Sets what it does while no path or follow runs, at `home` when given (else where it stands, the first time). */
        setIdle(id: number, resource: string, idle: HmpNpcIdle, home?: HmpNpcVector3): boolean;
        /** Null for an NPC this service does not manage, or on a host without NPC movement. */
        get(id: number): HmpNpcMovement | null;
    };
}
