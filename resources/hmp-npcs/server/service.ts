import { getCatalogEntry, hasCatalogEntry, listCatalogEntries } from "../shared/catalog";
import type {
    HmpNpcCatalogEntry,
    HmpNpcFollowOptions,
    HmpNpcIdle,
    HmpNpcMoveEndReason,
    HmpNpcMoveOptions,
    HmpNpcMovement,
    HmpNpcSnapshot,
    HmpNpcSpawnInput,
    HmpNpcStatus,
    HmpNpcVector3,
    HmpNpcWaypoint,
    HmpNpcs,
} from "../types";
import type { NativeNpc, NativeNpcSpawnOptions, NativeNpcs, NpcsServiceOptions } from "./internal";

/**
 * `world` is the last world setVirtualWorld gave it, for a handle that reports none. `area` is the map it is in, as
 * `location().areaId` names it: Overland for an NPC spawned without an owner, its spawn owner's for one spawned with
 * one, then the one setVirtualWorld gives it. The host reports none. `pendingArea` is a spawn owner whose map was
 * unknown at spawn (a world load): their map is taken when it becomes known, while they stay connected and in the
 * spawn's virtual world, within AREA_LEARN_MS of the spawn.
 */
interface ManagedNpc {
    resource: string;
    npc: NativeNpc;
    world?: number;
    area?: string;
    pendingArea?: { owner: number; world: number; until: number };
    /** The health its last owner hand-off started from; a later hand-off replaces it. */
    handOff?: { health: number };
}

interface NpcsService extends HmpNpcs {
    died(id: number): boolean;
    /** The host's npcWaypoint, forwarded as hmp:npcs:waypoint when this service manages the NPC. */
    waypoint(id: number, index: number, lap: number): boolean;
    /** The host's npcMoveEnded, forwarded as hmp:npcs:moveEnded when this service manages the NPC. */
    moveEnded(id: number, reason: HmpNpcMoveEndReason): boolean;
    /** The host's npcSpellHit, relayed as hmp:npcs:spellHit when the claim passes verifyClaim and the rate limit. */
    spellHit(casterId: number, npcId: number, spell: unknown, damage: unknown): boolean;
    /** The host's playerDamaged, relayed as hmp:npcs:playerDamaged when the claim passes verifyClaim and the rate limit. */
    playerDamaged(playerId: number, amount: unknown, npcId: number): boolean;
    /** The host's playerDied with a `killerNpcId`, relayed as hmp:npcs:playerKilled when the claim passes verifyClaim and the rate limit. */
    playerDied(playerId: number, killerNpcId: unknown): boolean;
    /** The host's playerLocationChanged: names the map of NPCs this player spawned while their map was unknown. */
    located(playerId: number): void;
    /** The host's playerDisconnect: a pending spawn owner's map is no longer theirs to name. */
    playerLeft(playerId: number): void;
    cleanup(resource: unknown): number;
    stop(): void;
}

const GAITS = ["walk", "jog", "sprint"] as const;
const LOOPS = ["once", "loop", "pingpong"] as const;
const IDLES = ["native", "stand", "wander"] as const;
const MAXIMUM_WAYPOINTS = 64;
const RESOURCE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
/** How far from the player a claimed NPC may stand: a ranged attacker's or a long cast's reach, with room for a knock-back. */
const CLAIM_RANGE_CM = 15_000;
/** Claims a player may make of each kind per window; the host sums one NPC's hits within a frame. */
const CLAIM_RATES = { spellHit: [20, 1000], playerDamaged: [20, 1000], playerKilled: [3, 10_000] } as const;
const MAXIMUM_CLAIM_AMOUNT = 100_000_000;
/** How long after spawn an owner who was loading a world may still name the NPC's map: one world load. */
const AREA_LEARN_MS = 60_000;
/** When after an owner hand-off its health is compared with the health it had: the new owner's first reports. */
const HAND_OFF_CHECKS_MS = [1000, 3000];

function resourceName(value: unknown): string {
    if (typeof value !== "string" || !RESOURCE_NAME.test(value)) {
        throw new TypeError("NPC resource must be a non-empty resource name up to 64 characters");
    }
    return value;
}

function finite(value: unknown, label: string, minimum: number, maximum: number): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) {
        throw new TypeError(`${label} must be a number from ${minimum} to ${maximum}`);
    }
    return parsed;
}

function integer(value: unknown, label: string, minimum: number): number {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new TypeError(`${label} must be an integer of at least ${minimum}`);
    return parsed;
}

function vector(value: unknown, label: string): HmpNpcVector3 {
    if (!value || typeof value !== "object") throw new TypeError(`${label} must be an object`);
    const point = value as Record<string, unknown>;
    return {
        x: finite(point.x, `${label}.x`, -10_000_000, 10_000_000),
        y: finite(point.y, `${label}.y`, -10_000_000, 10_000_000),
        z: finite(point.z, `${label}.z`, -10_000_000, 10_000_000),
    };
}

function oneOf<T extends string>(value: unknown, label: string, choices: readonly T[]): T | undefined {
    if (value === undefined) return undefined;
    if (!choices.includes(value as T)) throw new TypeError(`${label} must be one of ${choices.join(", ")}`);
    return value as T;
}

function waypoint(value: unknown, index: number): HmpNpcWaypoint {
    const label = `NPC waypoint ${index}`;
    const point: HmpNpcWaypoint = vector(value, label);
    const raw = value as HmpNpcWaypoint;
    if (raw.wait !== undefined) point.wait = finite(raw.wait, `${label} wait`, 0, 3600);
    const gait = oneOf(raw.gait, `${label} gait`, GAITS);
    if (gait) point.gait = gait;
    return point;
}

function moveOptions(raw: HmpNpcMoveOptions | undefined): HmpNpcMoveOptions {
    if (raw === undefined) return {};
    if (!raw || typeof raw !== "object") throw new TypeError("NPC move options must be an object");
    const options: HmpNpcMoveOptions = {};
    const gait = oneOf(raw.gait, "NPC move gait", GAITS);
    const loop = oneOf(raw.loop, "NPC move loop", LOOPS);
    const then = oneOf(raw.then, "NPC move then", IDLES);
    if (gait) options.gait = gait;
    if (loop) options.loop = loop;
    if (then) options.then = then;
    if (raw.radius !== undefined) options.radius = finite(raw.radius, "NPC move radius", 0, 5000);
    if (raw.speedScale !== undefined) options.speedScale = finite(raw.speedScale, "NPC move speedScale", 0.25, 3);
    return options;
}

function followOptions(raw: HmpNpcFollowOptions | undefined): HmpNpcFollowOptions {
    if (raw === undefined) return {};
    if (!raw || typeof raw !== "object") throw new TypeError("NPC follow options must be an object");
    const options: HmpNpcFollowOptions = {};
    const gait = oneOf(raw.gait, "NPC follow gait", GAITS);
    const then = oneOf(raw.then, "NPC follow then", IDLES);
    if (gait) options.gait = gait;
    if (then) options.then = then;
    if (raw.speedScale !== undefined) options.speedScale = finite(raw.speedScale, "NPC follow speedScale", 0.25, 3);
    if (raw.distanceCm !== undefined) options.distanceCm = finite(raw.distanceCm, "NPC follow distanceCm", 100, 3000);
    if (raw.teleportBeyond !== undefined) options.teleportBeyond = finite(raw.teleportBeyond, "NPC follow teleportBeyond", 0, 100_000);
    return options;
}

/** The options form, which alone takes a yaw; a host before it throws a TypeError, and gets the positional form. */
function createNative(native: NativeNpcs, enemyId: string, at: NativeNpcSpawnOptions): NativeNpc | undefined {
    try {
        return native.create(enemyId, at);
    } catch (error) {
        // The input is validated, so a TypeError here is the host refusing the form.
        if ((error as Error | undefined)?.name !== "TypeError") throw error;
    }
    return native.create(enemyId, at.x, at.y, at.z, at.disposition, at.preferredOwnerId);
}

/** NPC paths arrived after HogwartsMP 1.9.2; an older host's handle has none of it. */
function movable(npc: NativeNpc): npc is NativeNpc & Required<Pick<NativeNpc, "moveAlong" | "moveTo" | "stop" | "pause" | "resume">> {
    return typeof npc.moveAlong === "function";
}

/** A map as `location().areaId` names it; "" is the shared map, Overland. */
function areaOf(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    return value === "" ? "Overland" : value;
}

function snapshot(entry: ManagedNpc): HmpNpcSnapshot {
    const npc = entry.npc;
    return {
        id: npc.id,
        enemyId: npc.enemyId,
        resource: entry.resource,
        disposition: npc.disposition,
        ownerId: npc.ownerId,
        alive: npc.alive,
        health: npc.health,
        maxHealth: npc.maxHealth,
        scale: npc.scale,
    };
}

export function createNpcsService(options: NpcsServiceOptions): NpcsService {
    const { config, native, emit } = options;
    const now = options.now || Date.now;
    const later = options.later || ((callback: () => void, ms: number) => { setTimeout(callback, ms); });
    const managed = new Map<number, ManagedNpc>();
    const claimWindows = new Map<string, { start: number; count: number }>();
    let state: "ready" | "stopped" = "ready";

    function ensureReady(): void {
        if (state === "stopped") throw new Error("hmp-npcs is stopped");
    }

    function count(resource: string): number {
        let total = 0;
        for (const entry of managed.values()) if (entry.resource === resource) total += 1;
        return total;
    }

    function destroy(id: number, resource: string): boolean {
        ensureReady();
        const owner = resourceName(resource);
        const key = integer(id, "NPC id", 0);
        const entry = managed.get(key);
        if (!entry || entry.resource !== owner) return false;
        managed.delete(key);
        try { entry.npc.destroy(); } catch { /* Native actor may already be gone. */ }
        return true;
    }

    function clear(resource: string): number {
        ensureReady();
        const owner = resourceName(resource);
        const ids = [...managed].filter(([, entry]) => entry.resource === owner).map(([id]) => id);
        for (const id of ids) destroy(id, owner);
        return ids.length;
    }

    function cleanup(resource: unknown): number {
        if (state === "stopped" || typeof resource !== "string" || !RESOURCE_NAME.test(resource)) return 0;
        return clear(resource);
    }

    function setVirtualWorld(id: number, resource: string, world: number, map?: string): boolean {
        ensureReady();
        const owner = resourceName(resource);
        const key = integer(id, "NPC id", 0);
        const virtualWorld = integer(world, "NPC virtual world", 0);
        if (virtualWorld > 4_294_967_295) throw new TypeError("NPC virtual world must be at most 4294967295");
        if (map !== undefined && (typeof map !== "string" || map.length > 128)) throw new TypeError("NPC map must be an area id up to 128 characters");
        const entry = managed.get(key);
        if (!entry || entry.resource !== owner || typeof entry.npc.setVirtualWorld !== "function") return false;
        const npc = entry.npc as Required<Pick<NativeNpc, "setVirtualWorld">>;
        // Without a map, the call an older host's world-only setVirtualWorld knows.
        if (map === undefined) npc.setVirtualWorld(virtualWorld);
        else npc.setVirtualWorld(virtualWorld, map);
        entry.world = virtualWorld;
        if (map !== undefined) { entry.area = areaOf(map); entry.pendingArea = undefined; }
        return true;
    }

    /** The NPC, when `resource` owns it and the host can move it. */
    function owned(id: number, resource: string) {
        ensureReady();
        const owner = resourceName(resource);
        const entry = managed.get(integer(id, "NPC id", 0));
        return entry && entry.resource === owner && movable(entry.npc) ? entry.npc : null;
    }

    function along(id: number, resource: string, waypoints: ReadonlyArray<HmpNpcWaypoint>, options?: HmpNpcMoveOptions): boolean {
        if (!Array.isArray(waypoints) || waypoints.length < 1 || waypoints.length > MAXIMUM_WAYPOINTS) {
            throw new TypeError(`NPC path must have 1 to ${MAXIMUM_WAYPOINTS} waypoints`);
        }
        const points = waypoints.map(waypoint);
        const normalized = moveOptions(options);
        const npc = owned(id, resource);
        return npc ? npc.moveAlong(points, normalized) === true : false;
    }

    function forward(id: number, eventName: string, detail: Record<string, unknown>): boolean {
        const entry = managed.get(Number(id));
        if (state === "stopped" || !entry) return false;
        emit?.(eventName, { npc: snapshot(entry), ...detail });
        return true;
    }

    function setOwner(id: number, resource: string, player: { id: number } | number | null): boolean {
        ensureReady();
        const owner = resourceName(resource);
        const key = integer(id, "NPC id", 0);
        const playerId = player === null ? 0 : integer(typeof player === "object" ? player.id : player, "NPC owner id", 0);
        const entry = managed.get(key);
        // npc.setOwner arrived in ArcaneMP 1.18; an older host keeps its own choice of owner.
        if (!entry || entry.resource !== owner || typeof entry.npc.setOwner !== "function") return false;
        const npc = entry.npc;
        const before = Number(npc.health);
        // The contract answers false for a refusal. Anything else counts as taken: reading an unanswered call as a
        // refusal would have a caller try the next player, and every such call would move the AI again.
        if (npc.setOwner!(playerId || null) === false) return false;
        entry.handOff = undefined;
        // A hand-off must not heal it: a new owner's client may refill it to its maximum, so health above what it had
        // is set back. Health reads 0 until an owner has reported it; then there is nothing to keep.
        if (Number.isFinite(before) && before > 0 && typeof npc.setHealth === "function") {
            const guard = { health: before };
            entry.handOff = guard;
            keepHealth(key, entry, guard);
            for (const ms of HAND_OFF_CHECKS_MS) later(() => keepHealth(key, entry, guard), ms);
        }
        return true;
    }

    function setAutoExecute(id: number, resource: string, enabled: boolean): boolean {
        ensureReady();
        const owner = resourceName(resource);
        const key = integer(id, "NPC id", 0);
        if (typeof enabled !== "boolean") throw new TypeError("NPC autoExecute must be a boolean");
        const entry = managed.get(key);
        if (!entry || entry.resource !== owner || !entry.npc.alive || typeof entry.npc.setAutoExecuteEnabled !== "function") return false;
        entry.npc.setAutoExecuteEnabled(enabled);
        return true;
    }

    /** Sets an NPC back to the health its latest hand-off started from, when it has more and is still alive. */
    function keepHealth(npcId: number, entry: ManagedNpc, guard: { health: number }): void {
        if (state === "stopped" || entry.handOff !== guard || managed.get(npcId) !== entry) return;
        try {
            const npc = entry.npc;
            if (npc.alive && Number(npc.health) > guard.health) npc.setHealth(guard.health);
        } catch { /* Gone. */ }
    }

    /** A connected player's map, as `location().areaId` names it; undefined while it is unknown. */
    function mapOf(playerId: number): string | undefined {
        try { return areaOf(options.player?.(playerId)?.location?.()?.areaId); } catch { return undefined; }
    }

    /** Takes a pending spawn owner's map once it is known, while they are still in the spawn's world and in time. */
    function learnArea(entry: ManagedNpc): void {
        const pending = entry.pendingArea;
        if (!pending) return;
        if (now() > pending.until) { entry.pendingArea = undefined; return; }
        const owner = options.player?.(pending.owner);
        if (!owner) return;
        if (Number(owner.virtualWorld ?? 0) !== pending.world) { entry.pendingArea = undefined; return; }
        const area = mapOf(pending.owner);
        if (area === undefined) return;
        entry.area = area;
        entry.pendingArea = undefined;
    }

    /** The managed NPC a claim names, when it stands in the claiming player's world within reach of them. */
    function claimed(npcId: unknown, playerId: unknown): ManagedNpc | null {
        if (state === "stopped" || npcId === null || npcId === undefined || npcId === "") return null;
        const key = Number(npcId);
        const who = Number(playerId);
        if (!Number.isSafeInteger(key) || key < 0 || !Number.isSafeInteger(who) || who < 0) return null;
        const entry = managed.get(key);
        const player = entry ? options.player?.(who) : null;
        if (!entry || !player) return null;
        const npc = entry.npc;
        if (!npc.alive) return null;
        // The host's readback, else the world this service last gave it; either side unknown is the shared world 0.
        const world = typeof npc.virtualWorld === "number" ? npc.virtualWorld : entry.world ?? 0;
        if (Number(player.virtualWorld ?? 0) !== Number(world)) return null;
        // A spawn owner who was loading a world at spawn names the NPC's map, if no location change has yet.
        learnArea(entry);
        // Coordinates of different maps overlap: a known map on one side must match the other's, which must be known too.
        let playerArea: string | undefined;
        try { playerArea = areaOf(player.location?.()?.areaId); } catch { playerArea = undefined; }
        if ((entry.area !== undefined || playerArea !== undefined) && entry.area !== playerArea) return null;
        const from = npc.position;
        const to = player.position;
        if (!from || !to) return null;
        const distance = (from.x - to.x) ** 2 + (from.y - to.y) ** 2 + (from.z - to.z) ** 2;
        return Number.isFinite(distance) && distance <= CLAIM_RANGE_CM ** 2 ? entry : null;
    }

    function withinRate(kind: keyof typeof CLAIM_RATES, playerId: number): boolean {
        const [limit, windowMs] = CLAIM_RATES[kind];
        const key = `${kind}:${playerId}`;
        const at = now();
        let window = claimWindows.get(key);
        if (!window || at - window.start >= windowMs) {
            if (!window && claimWindows.size >= 4096) claimWindows.clear();
            window = { start: at, count: 0 };
            claimWindows.set(key, window);
        }
        window.count += 1;
        return window.count <= limit;
    }

    function amount(value: unknown, minimum: number): number | null {
        const parsed = typeof value === "number" ? value : Number.NaN;
        return Number.isFinite(parsed) && parsed >= minimum && parsed <= MAXIMUM_CLAIM_AMOUNT ? parsed : null;
    }

    /** Relays a client's combat claim about a managed NPC once it is possible and within the claimant's rate. */
    function relay(kind: keyof typeof CLAIM_RATES, playerId: number, npcId: unknown, detail: Record<string, unknown>): boolean {
        if (state === "stopped" || !Number.isSafeInteger(playerId) || playerId < 0 || !withinRate(kind, playerId)) return false;
        const entry = claimed(npcId, playerId);
        if (!entry) return false;
        emit?.(`hmp:npcs:${kind}`, { npc: snapshot(entry), ...detail });
        return true;
    }

    const movement = Object.freeze({
        along,
        to(id: number, resource: string, position: HmpNpcVector3, options?: HmpNpcMoveOptions): boolean {
            const point = vector(position, "NPC move position");
            const normalized = moveOptions(options);
            const npc = owned(id, resource);
            return npc ? npc.moveTo(point.x, point.y, point.z, normalized) === true : false;
        },
        follow(id: number, resource: string, target: { id: number }, options?: HmpNpcFollowOptions): boolean {
            if (!target || typeof target !== "object") throw new TypeError("NPC follow target must be an entity");
            const targetId = integer(target.id, "NPC follow target id", 1);
            if (targetId === Number(id)) throw new TypeError("An NPC cannot follow itself");
            const normalized = followOptions(options);
            const npc = owned(id, resource);
            // The host reads only the target's id; follow arrived after HogwartsMP 1.10.
            return npc && typeof npc.follow === "function" ? npc.follow({ id: targetId }, normalized) === true : false;
        },
        stop(id: number, resource: string): boolean {
            const npc = owned(id, resource);
            if (npc) npc.stop();
            return Boolean(npc);
        },
        pause(id: number, resource: string): boolean {
            const npc = owned(id, resource);
            if (npc) npc.pause();
            return Boolean(npc);
        },
        resume(id: number, resource: string): boolean {
            const npc = owned(id, resource);
            if (npc) npc.resume();
            return Boolean(npc);
        },
        setIdle(id: number, resource: string, idle: HmpNpcIdle, home?: HmpNpcVector3): boolean {
            const mode = oneOf(idle, "NPC idle", IDLES);
            if (!mode) throw new TypeError(`NPC idle must be one of ${IDLES.join(", ")}`);
            const at = home === undefined ? undefined : vector(home, "NPC home");
            const npc = owned(id, resource);
            if (!npc) return false;
            // Home first: a stand or wander with no home yet would take where the NPC stands.
            if (at) npc.home = at;
            npc.idle = mode;
            return true;
        },
        get(id: number): HmpNpcMovement | null {
            ensureReady();
            const npc = managed.get(integer(id, "NPC id", 0))?.npc;
            if (!npc || !movable(npc)) return null;
            const current = npc.movement;
            const home = npc.home;
            return {
                state: current
                    ? {
                        mode: current.mode,
                        waypoint: current.waypoint,
                        waypoints: current.waypoints,
                        lap: current.lap,
                        paused: current.paused,
                        targetId: Number(current.targetId) || 0,
                    }
                    : { mode: "idle", waypoint: 0, waypoints: 0, lap: 0, paused: false, targetId: 0 },
                waypoints: (npc.waypoints || []).map((point) => ({ ...point })),
                idle: npc.idle || "native",
                home: home ? { x: home.x, y: home.y, z: home.z } : null,
            };
        },
    });

    // A mod's enemies join the catalog only on a host whose NPC.create takes them; an older one keeps the verified catalog.
    const modded = new Map<string, HmpNpcCatalogEntry>(
        options.moddedEnemies ? (config.moddedEnemies || []).map((entry) => [entry.id, Object.freeze({ id: entry.id, label: entry.label, modded: true })]) : [],
    );
    const catalog = Object.freeze({
        get: (id: string): HmpNpcCatalogEntry | null => {
            const entry = modded.get(id);
            return entry ? { ...entry } : getCatalogEntry(id);
        },
        has: (id: string): boolean => hasCatalogEntry(id) || modded.has(id),
        list: (): HmpNpcCatalogEntry[] => [...listCatalogEntries(), ...[...modded.values()].map((entry) => ({ ...entry }))],
    });

    return Object.freeze({
        catalog,
        spawn(input: HmpNpcSpawnInput): HmpNpcSnapshot {
            ensureReady();
            if (!input || typeof input !== "object") throw new TypeError("NPC spawn input must be an object");
            const resource = resourceName(input.resource);
            if (typeof input.enemyId !== "string" || !catalog.has(input.enemyId)) {
                throw new TypeError(`Unknown Framework enemy id '${String(input.enemyId)}'`);
            }
            if (managed.size >= config.maximumManagedNpcs) throw new Error("hmp-npcs managed NPC limit reached");
            if (count(resource) >= config.maximumPerResource) throw new Error(`hmp-npcs limit reached for '${resource}'`);
            const { x, y, z } = vector(input.position, "NPC position");
            const yaw = input.yaw === undefined ? undefined : finite(input.yaw, "NPC yaw", -360, 360);
            const disposition = input.disposition || "hostile";
            if (!(["hostile", "friendly"] as const).includes(disposition)) throw new TypeError("NPC disposition is invalid");
            const ownerId = input.ownerId === undefined ? undefined : integer(input.ownerId, "NPC ownerId", 0);
            const maxHealth = input.maxHealth === undefined ? undefined : finite(input.maxHealth, "NPC maxHealth", 1, 100_000_000);
            const health = input.health === undefined ? undefined : finite(input.health, "NPC health", 1, 100_000_000);
            const scale = input.scale === undefined ? undefined : finite(input.scale, "NPC scale", 0.05, 100);
            if (input.autoExecute !== undefined && typeof input.autoExecute !== "boolean") throw new TypeError("NPC autoExecute must be a boolean");
            const at: NativeNpcSpawnOptions = { x, y, z, disposition };
            if (yaw !== undefined) at.yaw = yaw;
            if (ownerId !== undefined) at.preferredOwnerId = ownerId;
            const npc = createNative(native, input.enemyId, at);
            if (!npc) throw new Error(`Framework could not spawn '${input.enemyId}'`);
            if (managed.has(npc.id)) {
                try { npc.destroy(); } catch { /* Best effort rollback. */ }
                throw new Error(`Framework returned duplicate NPC id ${npc.id}`);
            }
            try {
                if (maxHealth !== undefined) npc.setMaxHealth(maxHealth);
                // Before ArcaneMP 1.18 setHealth is lost on an NPC nobody is near, which then spawns at full.
                if (health !== undefined || maxHealth !== undefined) npc.setHealth(health ?? maxHealth!);
                if (scale !== undefined) npc.setScale(scale);
                if (input.autoExecute !== undefined) npc.setAutoExecuteEnabled?.(input.autoExecute);
            } catch (error) {
                try { npc.destroy(); } catch { /* Best effort rollback. */ }
                throw error;
            }
            const entry: ManagedNpc = { resource, npc };
            // NPC.create starts an owned NPC in its owner's world and map, and one without an owner in Overland.
            if (ownerId) {
                entry.area = mapOf(ownerId);
                const spawner = entry.area === undefined ? options.player?.(ownerId) : null;
                if (spawner) entry.pendingArea = { owner: ownerId, world: Number(spawner.virtualWorld ?? 0), until: now() + AREA_LEARN_MS };
            } else {
                entry.area = "Overland";
            }
            managed.set(npc.id, entry);
            return snapshot(entry);
        },
        destroy,
        clear,
        get(id: number) {
            ensureReady();
            const entry = managed.get(integer(id, "NPC id", 0));
            return entry ? snapshot(entry) : null;
        },
        list(resource?: string) {
            ensureReady();
            const owner = resource === undefined ? undefined : resourceName(resource);
            return [...managed.values()].filter((entry) => !owner || entry.resource === owner).map(snapshot);
        },
        status(): HmpNpcStatus {
            const resources: Record<string, number> = {};
            for (const entry of managed.values()) resources[entry.resource] = (resources[entry.resource] || 0) + 1;
            return {
                state,
                managed: managed.size,
                resources,
                catalogSize: listCatalogEntries().length,
                moddedEnemies: modded.size,
                maximumManagedNpcs: config.maximumManagedNpcs,
                maximumPerResource: config.maximumPerResource,
            };
        },
        setVirtualWorld,
        setOwner,
        setAutoExecute,
        verifyClaim(npcId: number, playerId: number) {
            const entry = claimed(npcId, playerId);
            return entry ? snapshot(entry) : null;
        },
        movement,
        died(id: number) { return managed.delete(id); },
        located(playerId: number) {
            for (const entry of managed.values()) if (entry.pendingArea?.owner === playerId) learnArea(entry);
        },
        playerLeft(playerId: number) {
            for (const entry of managed.values()) if (entry.pendingArea?.owner === playerId) entry.pendingArea = undefined;
            if (Number.isSafeInteger(playerId) && playerId >= 0) {
                for (const kind of Object.keys(CLAIM_RATES)) claimWindows.delete(`${kind}:${playerId}`);
            }
        },
        waypoint: (id: number, index: number, lap: number) => forward(id, "hmp:npcs:waypoint", { index, lap }),
        moveEnded: (id: number, reason: HmpNpcMoveEndReason) => forward(id, "hmp:npcs:moveEnded", { reason }),
        spellHit(casterId: number, npcId: number, spell: unknown, damage: unknown) {
            const priced = amount(damage, 0);
            if (typeof spell !== "string" || !spell || spell.length > 256 || priced === null) return false;
            return relay("spellHit", casterId, npcId, { casterId, spell, damage: priced });
        },
        playerDamaged(playerId: number, lost: unknown, npcId: number) {
            const health = amount(lost, Number.MIN_VALUE);
            return health === null ? false : relay("playerDamaged", playerId, npcId, { playerId, amount: health });
        },
        playerDied(playerId: number, killerNpcId: unknown) {
            return killerNpcId === null || killerNpcId === undefined ? false : relay("playerKilled", playerId, killerNpcId, { playerId });
        },
        cleanup,
        stop() {
            if (state === "stopped") return;
            const entries = [...managed.values()];
            state = "stopped";
            managed.clear();
            claimWindows.clear();
            for (const entry of entries) {
                try { entry.npc.destroy(); } catch { /* Best effort shutdown. */ }
            }
        },
    });
}
