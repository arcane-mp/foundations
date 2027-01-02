import assert = require("node:assert");
import { normalizeConfig } from "../server/config";
import { createNpcsService } from "../server/service";
import type { NativeNpc, NativeNpcSpawnOptions } from "../server/internal";
import type { HmpNpcDisposition, HmpNpcIdle } from "../types";

assert.deepStrictEqual(normalizeConfig({ maximumManagedNpcs: 8, maximumPerResource: 4 }), {
    maximumManagedNpcs: 8,
    maximumPerResource: 4,
    moddedEnemies: [],
});
assert.throws(() => normalizeConfig({ maximumManagedNpcs: 2, maximumPerResource: 3 }), /cannot exceed/);

// A mod's enemies: plugin-rooted Blueprint class paths, as a bare path or { id, label }.
const GHOUL = "/GhoulMod/Enemies/BP_Ghoul.BP_Ghoul_C";
const WRAITH = "/Wraiths/BP_Wraith_Elder.BP_Wraith_Elder_C";
const limits = { maximumManagedNpcs: 8, maximumPerResource: 4 };
assert.deepStrictEqual(normalizeConfig({ ...limits, moddedEnemies: [GHOUL, { id: WRAITH, label: " Elder wraith " }] }).moddedEnemies, [
    { id: GHOUL, label: "BP_Ghoul" },
    { id: WRAITH, label: "Elder wraith" },
]);
for (const bad of [
    "/Game/Pawn/NPC/BP_Troll.BP_Troll_C", // the game's own class, not a mod's
    "/Script/Phoenix.Enemy_C",
    "/GhoulMod/Enemies/BP_Ghoul.BP_Other_C", // object and asset names differ
    "/GhoulMod/Enemies/BP_Ghoul.BP_Ghoul", // not a class
    "GhoulMod/Enemies/BP_Ghoul.BP_Ghoul_C", // not rooted
    "/GhoulMod/Enemies/../BP_Ghoul.BP_Ghoul_C",
    "Goblin_Grunt",
    42,
]) {
    assert.throws(() => normalizeConfig({ ...limits, moddedEnemies: [bad] }), /class path/, String(bad));
}
assert.throws(() => normalizeConfig({ ...limits, moddedEnemies: [GHOUL, { id: GHOUL }] }), /listed twice/);
assert.throws(() => normalizeConfig({ ...limits, moddedEnemies: [{ id: GHOUL, label: "" }] }), /label/);
assert.throws(() => normalizeConfig({ ...limits, moddedEnemies: [{ id: GHOUL, label: "a\nb" }] }), /label/);
assert.throws(() => normalizeConfig({ ...limits, moddedEnemies: GHOUL }), /must be an array/);
assert.throws(() => normalizeConfig({ ...limits, moddedEnemies: Array.from({ length: 129 }, (_, i) => `/M/BP_${i}.BP_${i}_C`) }), /at most 128/);

let nextId = 1;
const destroyed: number[] = [];
const positional: unknown[][] = [];
// A HogwartsMP 1.10 host: NPC.create takes only the positional form and throws a TypeError for the options form.
const native = {
    create(enemyId: string, x: number | NativeNpcSpawnOptions, y?: number, z?: number, disposition: HmpNpcDisposition = "hostile", ownerId?: number) {
        if (typeof x !== "number") throw new TypeError("NPC.create(enemyId, x, y, z, disposition?, preferredOwnerId?)");
        positional.push([enemyId, x, y, z, disposition, ownerId]);
        const npc = {
            id: nextId++, enemyId, disposition, ownerId, alive: true, scale: 1, health: 100, maxHealth: 100,
            setScale(value: number) { this.scale = value; },
            setMaxHealth(value: number) { this.maxHealth = value; },
            setHealth(value: number) { this.health = value; },
            destroy() { destroyed.push(this.id); this.alive = false; },
        };
        return npc;
    },
};
const service = createNpcsService({ config: { maximumManagedNpcs: 3, maximumPerResource: 2 }, native });
assert.strictEqual(service.catalog.has("Goblin_Grunt"), true);
assert.strictEqual(service.catalog.list().length, 39);
assert.throws(() => service.spawn({ resource: "arena", enemyId: "Nope", position: { x: 0, y: 0, z: 0 } }), /Unknown/);
const first = service.spawn({ resource: "arena", enemyId: "Goblin_Grunt", position: { x: 1, y: 2, z: 3 }, maxHealth: 250, scale: 1.2 });
assert.deepStrictEqual({ id: first.id, health: first.health, maxHealth: first.maxHealth, scale: first.scale }, { id: 1, health: 250, maxHealth: 250, scale: 1.2 });
service.spawn({ resource: "arena", enemyId: "Wolf", position: { x: 1, y: 2, z: 3 } });
assert.throws(() => service.spawn({ resource: "arena", enemyId: "Wolf", position: { x: 1, y: 2, z: 3 } }), /limit reached/);
const other = service.spawn({ resource: "quest", enemyId: "Inferius", position: { x: 1, y: 2, z: 3 } });
assert.strictEqual(service.status().managed, 3);
assert.strictEqual(service.destroy(other.id, "arena"), false);
assert.strictEqual(service.died(first.id), true);
assert.strictEqual(service.clear("arena"), 1);
assert.deepStrictEqual(destroyed, [2]);
// An id that crosses a resource boundary as a string still finds the NPC; it must leave the registry too.
const loose = service.spawn({ resource: "quest", enemyId: "Wolf", position: { x: 1, y: 2, z: 3 } });
assert.strictEqual(service.destroy(String(loose.id) as unknown as number, "quest"), true);
assert.strictEqual(service.status().managed, 1);
assert.strictEqual(service.destroy(loose.id, "quest"), false);
service.stop();
assert.deepStrictEqual(destroyed, [2, 4, 3]);
assert.throws(() => service.catalog.list().push({ id: "x", label: "x" }) && service.spawn({ resource: "x", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 } }), /stopped/);

// The options form carries a yaw; a 1.10 host refuses it with a TypeError and gets the positional form, without one.
const spawned: unknown[][] = [];
const current = createNpcsService({
    config: { maximumManagedNpcs: 4, maximumPerResource: 4 },
    native: { create(enemyId: string, at: NativeNpcSpawnOptions | number, ...rest: unknown[]) { spawned.push([enemyId, at, ...rest]); return native.create(enemyId, 0, 0, 0); } },
});
current.spawn({ resource: "camps", enemyId: "Wolf", position: { x: 1, y: 2, z: 3 }, yaw: 90, disposition: "friendly", ownerId: 5 });
current.spawn({ resource: "camps", enemyId: "Wolf", position: { x: 1, y: 2, z: 3 } });
assert.deepStrictEqual(spawned, [
    ["Wolf", { x: 1, y: 2, z: 3, yaw: 90, disposition: "friendly", preferredOwnerId: 5 }],
    ["Wolf", { x: 1, y: 2, z: 3, disposition: "hostile" }],
]);
assert.throws(() => current.spawn({ resource: "camps", enemyId: "Wolf", position: { x: 1, y: 2, z: 3 }, yaw: 720 }), /NPC yaw/);
assert.strictEqual(spawned.length, 2);
const before = positional.length;
const fallback = createNpcsService({ config: { maximumManagedNpcs: 4, maximumPerResource: 4 }, native });
fallback.spawn({ resource: "camps", enemyId: "Wolf", position: { x: 1, y: 2, z: 3 }, yaw: 90, disposition: "friendly", ownerId: 5 });
assert.deepStrictEqual(positional.slice(before), [["Wolf", 1, 2, 3, "friendly", 5]]);
let attempts = 0;
const failing = createNpcsService({ config: { maximumManagedNpcs: 4, maximumPerResource: 4 }, native: { create() { attempts++; throw new Error("spawn path unavailable"); } } });
assert.throws(() => failing.spawn({ resource: "camps", enemyId: "Wolf", position: { x: 1, y: 2, z: 3 } }), /spawn path unavailable/);
assert.strictEqual(attempts, 1, "only a refused form falls back");

// Movement is the owner's alone, validated before the host sees it, and its events reach the owner by resource.
const moves: unknown[][] = [];
const events: Array<{ name: string; payload: { npc: { id: number; resource: string }; [key: string]: unknown } }> = [];
const walkers: Array<{ movement: NativeNpc["movement"] }> = [];
const walker = {
    create(enemyId: string, at: NativeNpcSpawnOptions | number) {
        const npc = native.create(enemyId, 0, 0, 0, typeof at === "object" ? at.disposition : undefined);
        const handle = Object.assign(npc, {
            idle: "native" as HmpNpcIdle,
            home: null as { x: number; y: number; z: number } | null,
            movement: { mode: "path", waypoint: 1, waypoints: 2, lap: 0, paused: false } as NativeNpc["movement"],
            waypoints: [{ x: 1, y: 2, z: 3, wait: 0, gait: "walk" as const }],
            moveAlong(...args: unknown[]) { moves.push(["along", ...args]); return true; },
            moveTo(...args: unknown[]) { moves.push(["to", ...args]); return true; },
            follow(...args: unknown[]) { moves.push(["follow", ...args]); return true; },
            stop() { moves.push(["stop"]); },
            pause() { moves.push(["pause"]); },
            resume() { moves.push(["resume"]); },
        });
        walkers.push(handle);
        return handle;
    },
};
const paths = createNpcsService({
    config: { maximumManagedNpcs: 8, maximumPerResource: 8 },
    native: walker,
    emit: (name, payload) => events.push({ name, payload: payload as never }),
});
const guard = paths.spawn({ resource: "patrols", enemyId: "Poacher_Grunt", position: { x: 0, y: 0, z: 0 }, disposition: "friendly" });
const route = [{ x: 100, y: 0, z: 90, wait: 5 }, { x: 900, y: 0, z: 90, gait: "jog" as const }];
assert.strictEqual(paths.movement.along(guard.id, "patrols", route, { loop: "pingpong", speedScale: 1.5 }), true);
assert.deepStrictEqual(moves.at(-1), ["along", route, { loop: "pingpong", speedScale: 1.5 }]);
assert.strictEqual(paths.movement.along(guard.id, "intruder", route), false, "another resource cannot steer it");
assert.strictEqual(moves.length, 1);
assert.throws(() => paths.movement.along(guard.id, "patrols", []), /1 to 64 waypoints/);
assert.throws(() => paths.movement.along(guard.id, "patrols", [{ x: 0, y: 0, z: Number.NaN }]), /waypoint 0\.z/);
assert.throws(() => paths.movement.along(guard.id, "patrols", [{ x: 0, y: 0, z: 0, gait: "crawl" as never }]), /gait must be one of/);
assert.throws(() => paths.movement.to(guard.id, "patrols", { x: 0, y: 0, z: 0 }, { speedScale: 9 }), /speedScale/);
assert.strictEqual(paths.movement.to(guard.id, "patrols", { x: 5, y: 6, z: 7 }, { then: "wander" }), true);
assert.deepStrictEqual(moves.at(-1), ["to", 5, 6, 7, { then: "wander" }]);
assert.deepStrictEqual([paths.movement.pause(guard.id, "patrols"), paths.movement.resume(guard.id, "patrols"), paths.movement.stop(guard.id, "patrols")], [true, true, true]);
assert.deepStrictEqual(moves.slice(-3), [["pause"], ["resume"], ["stop"]]);
assert.strictEqual(paths.movement.stop(guard.id, "intruder"), false);
assert.strictEqual(paths.movement.setIdle(guard.id, "patrols", "stand", { x: 1, y: 2, z: 3 }), true);
assert.deepStrictEqual(paths.movement.get(guard.id), {
    state: { mode: "path", waypoint: 1, waypoints: 2, lap: 0, paused: false, targetId: 0 },
    waypoints: [{ x: 1, y: 2, z: 3, wait: 0, gait: "walk" }],
    idle: "stand",
    home: { x: 1, y: 2, z: 3 },
});
assert.throws(() => paths.movement.setIdle(guard.id, "patrols", "sleep" as never), /idle must be one of/);
assert.strictEqual(paths.waypoint(guard.id, 1, 0), true);
assert.strictEqual(paths.moveEnded(guard.id, "replaced"), true);
assert.strictEqual(paths.moveEnded(guard.id, "targetGone"), true);
assert.deepStrictEqual(events.map((event) => [event.name, event.payload.npc.resource, event.payload.index ?? event.payload.reason]), [
    ["hmp:npcs:waypoint", "patrols", 1],
    ["hmp:npcs:moveEnded", "patrols", "replaced"],
    ["hmp:npcs:moveEnded", "patrols", "targetGone"],
]);
assert.strictEqual(paths.moveEnded(9999, "arrived"), false, "an NPC this service does not manage is not forwarded");
assert.strictEqual(events.length, 3);

// Follow: the owner's alone, validated, and the host is handed only the target's id.
const leader = { id: 77, nickname: "Poppy" };
assert.strictEqual(paths.movement.follow(guard.id, "patrols", leader, { gait: "jog", distanceCm: 300, teleportBeyond: 0, then: "wander" }), true);
assert.deepStrictEqual(moves.at(-1), ["follow", { id: 77 }, { gait: "jog", distanceCm: 300, teleportBeyond: 0, then: "wander" }]);
assert.strictEqual(paths.movement.follow(guard.id, "intruder", leader), false, "another resource cannot lead it");
assert.throws(() => paths.movement.follow(guard.id, "patrols", { id: guard.id }), /cannot follow itself/);
assert.throws(() => paths.movement.follow(guard.id, "patrols", null as never), /target must be an entity/);
assert.throws(() => paths.movement.follow(guard.id, "patrols", { id: 0 }), /target id/);
assert.throws(() => paths.movement.follow(guard.id, "patrols", leader, { distanceCm: 50 }), /distanceCm/);
assert.throws(() => paths.movement.follow(guard.id, "patrols", leader, { teleportBeyond: -1 }), /teleportBeyond/);
assert.throws(() => paths.movement.follow(guard.id, "patrols", leader, { gait: "fly" as never }), /gait must be one of/);
walkers[0].movement = { mode: "follow", waypoint: 0, waypoints: 0, lap: 0, paused: false, targetId: 77 };
assert.deepStrictEqual(paths.movement.get(guard.id)?.state, { mode: "follow", waypoint: 0, waypoints: 0, lap: 0, paused: false, targetId: 77 });
// A 1.10 host walks paths but has no follow.
const pathsOnly = createNpcsService({
    config: { maximumManagedNpcs: 2, maximumPerResource: 2 },
    native: { create: (enemyId: string) => Object.assign(native.create(enemyId, 0, 0, 0), { moveAlong: () => true }) },
});
const plodder = pathsOnly.spawn({ resource: "patrols", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 } });
assert.strictEqual(pathsOnly.movement.follow(plodder.id, "patrols", leader), false);

// Virtual worlds: the owner's alone, with the map passed only when given.
const placed: unknown[][] = [];
const placing = createNpcsService({
    config: { maximumManagedNpcs: 2, maximumPerResource: 2 },
    native: { create: (...args: Parameters<typeof native.create>) => Object.assign(native.create(...args), { setVirtualWorld: (...place: unknown[]) => { placed.push(place); } }) },
});
const instanced = placing.spawn({ resource: "dungeons", enemyId: "Inferius", position: { x: 0, y: 0, z: 0 } });
assert.strictEqual(placing.setVirtualWorld(instanced.id, "dungeons", 7, "Dungeon_Crypt"), true);
assert.strictEqual(placing.setVirtualWorld(instanced.id, "dungeons", 8), true);
assert.deepStrictEqual(placed, [[7, "Dungeon_Crypt"], [8]]);
assert.strictEqual(placing.setVirtualWorld(instanced.id, "intruder", 9), false);
assert.throws(() => placing.setVirtualWorld(instanced.id, "dungeons", -1), /virtual world/);
assert.throws(() => placing.setVirtualWorld(instanced.id, "dungeons", 1, 5 as never), /NPC map/);
assert.strictEqual(placed.length, 2);

// A host before NPC paths: the handle has no moveAlong, so every call is a plain false.
const older = createNpcsService({ config: { maximumManagedNpcs: 2, maximumPerResource: 2 }, native });
const still = older.spawn({ resource: "patrols", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 } });
assert.strictEqual(older.movement.along(still.id, "patrols", route), false);
assert.strictEqual(older.movement.follow(still.id, "patrols", leader), false);
assert.strictEqual(older.movement.setIdle(still.id, "patrols", "wander"), false);
assert.strictEqual(older.movement.get(still.id), null);

// ArcaneMP 1.16: the configured modded enemies join the catalog and spawn by class path.
const moddedConfig = { ...limits, moddedEnemies: normalizeConfig({ ...limits, moddedEnemies: [GHOUL, { id: WRAITH, label: "Elder wraith" }] }).moddedEnemies };
const created: string[] = [];
const recording = { create(enemyId: string, at: NativeNpcSpawnOptions | number) { created.push(enemyId); return native.create(enemyId, 0, 0, 0, typeof at === "object" ? at.disposition : undefined); } };
const modding = createNpcsService({ config: moddedConfig, native: recording, moddedEnemies: true });
assert.strictEqual(modding.catalog.has(GHOUL), true);
assert.deepStrictEqual(modding.catalog.get(WRAITH), { id: WRAITH, label: "Elder wraith", modded: true });
assert.strictEqual(modding.catalog.get("Wolf")?.modded, undefined, "the verified catalog is not marked");
assert.strictEqual(modding.catalog.list().length, 41);
assert.deepStrictEqual(modding.catalog.list().slice(-2).map((entry) => entry.id), [GHOUL, WRAITH]);
modding.catalog.list()[39].label = "changed";
assert.strictEqual(modding.catalog.get(GHOUL)?.label, "BP_Ghoul", "callers get copies");
const ghoul = modding.spawn({ resource: "crypt", enemyId: GHOUL, position: { x: 0, y: 0, z: 0 }, maxHealth: 400 });
assert.deepStrictEqual([ghoul.enemyId, ghoul.maxHealth, created], [GHOUL, 400, [GHOUL]]);
assert.throws(() => modding.spawn({ resource: "crypt", enemyId: "/GhoulMod/Enemies/BP_Imp.BP_Imp_C", position: { x: 0, y: 0, z: 0 } }), /Unknown/, "only configured classes spawn");
assert.deepStrictEqual([modding.status().catalogSize, modding.status().moddedEnemies], [39, 2]);

// A host before ArcaneMP 1.16 keeps the verified catalog: the configured classes never reach NPC.create.
created.length = 0;
const before116 = createNpcsService({ config: moddedConfig, native: recording });
assert.strictEqual(before116.catalog.has(GHOUL), false);
assert.strictEqual(before116.catalog.get(GHOUL), null);
assert.strictEqual(before116.catalog.list().length, 39);
assert.throws(() => before116.spawn({ resource: "crypt", enemyId: GHOUL, position: { x: 0, y: 0, z: 0 } }), /Unknown/);
assert.deepStrictEqual(created, []);
assert.strictEqual(before116.status().moddedEnemies, 0);
before116.spawn({ resource: "crypt", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 } });
assert.deepStrictEqual(created, ["Wolf"]);

// ArcaneMP 1.18: a spawn health, the AI's owner, and client combat claims relayed only when they can be true.
const owned: Array<number | null> = [];
const healths: number[] = [];
let ownerAnswer: boolean | undefined = true;
const arenaHandles: Array<{ alive: boolean }> = [];
const arena = { create(enemyId: string, at: NativeNpcSpawnOptions | number) {
    const npc = native.create(enemyId, 0, 0, 0, typeof at === "object" ? at.disposition : undefined);
    arenaHandles.push(npc);
    return Object.assign(npc, {
        position: { x: 0, y: 0, z: 0 }, virtualWorld: 0,
        setHealth(value: number) { healths.push(value); npc.health = value; },
        setOwner(playerId: number | null) {
            owned.push(playerId);
            if (ownerAnswer !== false && refills === "at once") npc.health = npc.maxHealth;
            return ownerAnswer;
        },
    });
} };
// A new owner's client that refills the NPC: at once, or with its first report.
let refills: "never" | "at once" | "later" = "never";
const timers: Array<() => void> = [];
const overland = () => ({ areaId: "Overland" });
const fighters = new Map([
    [1, { id: 1, position: { x: 1000, y: 0, z: 0 }, virtualWorld: 0, location: overland }],
    [2, { id: 2, position: { x: 20_000, y: 0, z: 0 }, virtualWorld: 0, location: overland }],
    [3, { id: 3, position: { x: 0, y: 0, z: 0 }, virtualWorld: 7, location: overland }],
]);
let clock = 1_000;
const claims: Array<{ name: string; payload: Record<string, unknown> & { npc: { id: number; resource: string } } }> = [];
const combat = createNpcsService({
    config: { maximumManagedNpcs: 8, maximumPerResource: 8 },
    native: arena,
    emit: (name, payload) => claims.push({ name, payload: payload as never }),
    player: (id) => fighters.get(id) || null,
    now: () => clock,
    later: (callback) => { timers.push(callback); },
});
const troll = combat.spawn({ resource: "gauntlet", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, maxHealth: 900, health: 300 });
combat.spawn({ resource: "gauntlet", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, maxHealth: 900 });
combat.spawn({ resource: "gauntlet", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, health: 50 });
assert.deepStrictEqual([troll.maxHealth, healths], [900, [300, 900, 50]], "health follows maxHealth; maxHealth alone still fills");
assert.throws(() => combat.spawn({ resource: "gauntlet", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, health: 0 }), /NPC health/);
assert.strictEqual(combat.setOwner(troll.id, "gauntlet", fighters.get(1)!), true);
assert.strictEqual(combat.setOwner(troll.id, "gauntlet", 2), true);
assert.strictEqual(combat.setOwner(troll.id, "gauntlet", null), true);
assert.deepStrictEqual(owned, [1, 2, null]);
ownerAnswer = undefined;
assert.strictEqual(combat.setOwner(troll.id, "gauntlet", 1), true, "a host that answers nothing took it");
owned.pop();
ownerAnswer = false;
assert.strictEqual(combat.setOwner(troll.id, "gauntlet", 2), false, "the host's refusal (out of range, another world) is surfaced");
assert.strictEqual(combat.setOwner(troll.id, "intruder", 1), false, "another resource cannot take its AI");
assert.strictEqual(owned.length, 4);
// An owner hand-off keeps the health the NPC had.
ownerAnswer = true;
const keeper = combat.spawn({ resource: "gauntlet", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, maxHealth: 900, health: 400 });
const keeperHandle = arenaHandles.at(-1) as unknown as { health: number; alive: boolean };
healths.length = 0;
timers.length = 0;
assert.strictEqual(combat.setOwner(keeper.id, "gauntlet", 1), true);
assert.deepStrictEqual([healths, timers.length], [[], 2], "nothing to set back when it kept its health");
timers.splice(0).forEach((run) => run());
assert.deepStrictEqual(healths, []);
refills = "at once";
assert.strictEqual(combat.setOwner(keeper.id, "gauntlet", 2), true);
assert.deepStrictEqual([healths, keeperHandle.health], [[400], 400], "a refill the readback shows at once is set back");
timers.length = 0;
refills = "later";
assert.strictEqual(combat.setOwner(keeper.id, "gauntlet", 1), true);
keeperHandle.health = 380; // a hit before the new owner's first report
keeperHandle.health = 900;
timers.splice(0).forEach((run) => run());
assert.deepStrictEqual(healths, [400, 400], "a refill the new owner reports later is set back too");
keeperHandle.health = 250;
assert.strictEqual(combat.setOwner(keeper.id, "gauntlet", 2), true);
const superseded = timers.splice(0);
assert.strictEqual(combat.setOwner(keeper.id, "gauntlet", 1), true, "a later hand-off replaces the earlier one's health");
keeperHandle.health = 300;
superseded.forEach((run) => run());
assert.deepStrictEqual(healths, [400, 400], "the earlier hand-off's checks no longer act");
timers.splice(0).forEach((run) => run());
assert.deepStrictEqual(healths, [400, 400, 250]);
keeperHandle.health = 900;
keeperHandle.alive = false;
assert.strictEqual(combat.setOwner(keeper.id, "gauntlet", 2), true);
assert.deepStrictEqual(healths, [400, 400, 250], "a dead NPC is left alone");
keeperHandle.alive = true;
keeperHandle.health = 0;
timers.length = 0;
assert.strictEqual(combat.setOwner(keeper.id, "gauntlet", 1), true);
assert.strictEqual(timers.length, 0, "health no owner has reported yet is nothing to keep");
ownerAnswer = false;
keeperHandle.health = 500;
assert.strictEqual(combat.setOwner(keeper.id, "gauntlet", 2), false);
assert.strictEqual(timers.length, 0, "a refused hand-off keeps nothing");
refills = "never";
combat.destroy(keeper.id, "gauntlet");
owned.length = 4;
assert.throws(() => combat.setOwner(troll.id, "gauntlet", -1), /owner id/);
assert.strictEqual(older.setOwner(still.id, "patrols", 1), false, "a host before 1.18 keeps its own owner");

// ArcaneMP 1.19.2: an NPC the game does not finish off near death, set at spawn or later.
const spared: Array<[number, boolean]> = [];
const sparing = createNpcsService({ config: { maximumManagedNpcs: 8, maximumPerResource: 8 }, native: { create(enemyId: string) {
    const npc = native.create(enemyId, 0, 0, 0);
    return Object.assign(npc, { setAutoExecuteEnabled(enabled: boolean) { spared.push([npc.id, enabled]); } });
} } });
const origin = { x: 0, y: 0, z: 0 };
const escort = sparing.spawn({ resource: "quest", enemyId: "Wolf", position: origin, autoExecute: false });
sparing.spawn({ resource: "quest", enemyId: "Wolf", position: origin });
assert.deepStrictEqual(spared, [[escort.id, false]], "an NPC spawned without the option keeps the game's own rule");
assert.strictEqual(sparing.setAutoExecute(escort.id, "quest", true), true);
assert.deepStrictEqual(spared.at(-1), [escort.id, true]);
assert.strictEqual(sparing.setAutoExecute(escort.id, "intruder", false), false, "another resource cannot change it");
assert.strictEqual(sparing.setAutoExecute(9999, "quest", false), false);
assert.throws(() => sparing.setAutoExecute(escort.id, "quest", "no" as never), /autoExecute must be a boolean/);
assert.throws(() => sparing.spawn({ resource: "quest", enemyId: "Wolf", position: origin, autoExecute: 0 as never }), /autoExecute must be a boolean/);
assert.deepStrictEqual([spared.length, sparing.status().managed], [2, 2], "a refused input changes and spawns nothing");
assert.strictEqual(older.setAutoExecute(still.id, "patrols", false), false, "a host before 1.19.2 keeps the game's rule");

assert.strictEqual(combat.verifyClaim(troll.id, 1)?.id, troll.id);
assert.strictEqual(combat.verifyClaim(troll.id, 2), null, "too far from the player");
assert.strictEqual(combat.verifyClaim(troll.id, 3), null, "another virtual world");
assert.strictEqual(combat.verifyClaim(troll.id, 9), null, "no such player");
assert.strictEqual(combat.verifyClaim(9999, 1), null, "an NPC this service does not manage");
assert.strictEqual(combat.verifyClaim(null as never, 1), null);
// Fails closed: a handle that reports no world is in the one setVirtualWorld last gave it, else world 0.
const unplaced = createNpcsService({
    config: { maximumManagedNpcs: 2, maximumPerResource: 2 },
    native: { create: (enemyId: string) => Object.assign(native.create(enemyId, 0, 0, 0), { position: { x: 0, y: 0, z: 0 }, setVirtualWorld() {} }) },
    player: (id) => fighters.get(id) || null,
});
const ghost = unplaced.spawn({ resource: "gauntlet", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 } });
assert.strictEqual(unplaced.verifyClaim(ghost.id, 3), null, "no world readback is world 0, not any world");
assert.strictEqual(unplaced.verifyClaim(ghost.id, 1)?.id, ghost.id);
assert.strictEqual(unplaced.setVirtualWorld(ghost.id, "gauntlet", 7), true);
assert.strictEqual(unplaced.verifyClaim(ghost.id, 1), null, "placed in world 7 by this service");
assert.strictEqual(unplaced.verifyClaim(ghost.id, 3)?.id, ghost.id);
const fallen = combat.spawn({ resource: "gauntlet", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 } });
arenaHandles.at(-1)!.alive = false;
assert.strictEqual(combat.verifyClaim(fallen.id, 1), null, "a dead NPC names no claim");
assert.strictEqual(combat.playerDied(1, fallen.id), false);
combat.destroy(fallen.id, "gauntlet");
assert.strictEqual(combat.playerDied(1, troll.id), true);
assert.strictEqual(combat.playerDied(1, null), false, "a death with no NPC to name");
assert.strictEqual(combat.playerDamaged(1, 42.5, troll.id), true);
assert.strictEqual(combat.playerDamaged(1, -4, troll.id), false);
assert.strictEqual(combat.playerDamaged(1, Number.NaN, troll.id), false);
assert.strictEqual(combat.spellHit(1, troll.id, "Confringo", 120), true);
assert.strictEqual(combat.spellHit(1, troll.id, "x".repeat(257), 120), false);
assert.strictEqual(combat.spellHit(2, troll.id, "Confringo", 120), false);
assert.deepStrictEqual(claims.map((claim) => [claim.name, claim.payload.npc.resource, claim.payload.playerId ?? claim.payload.casterId]), [
    ["hmp:npcs:playerKilled", "gauntlet", 1],
    ["hmp:npcs:playerDamaged", "gauntlet", 1],
    ["hmp:npcs:spellHit", "gauntlet", 1],
]);
assert.deepStrictEqual([claims[1].payload.amount, claims[2].payload.spell, claims[2].payload.damage], [42.5, "Confringo", 120]);
claims.length = 0;
let relayed = 0;
for (let index = 0; index < 30; index++) if (combat.spellHit(1, troll.id, "Confringo", 1)) relayed++;
assert.strictEqual(relayed, 19, "20 a second per caster, the one above included");
clock += 1000;
assert.strictEqual(combat.spellHit(1, troll.id, "Confringo", 1), true, "a new second");
// Maps: a dungeon's coordinates overlap Overland's, so a known map on either side must match the other's.
let loaded: string | null = null;
const travellers = new Map<number, { id: number; position: { x: number; y: number; z: number }; virtualWorld: number; location(): { areaId: string } | null }>([
    [11, { id: 11, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, location: () => ({ areaId: "Overland" }) }],
    [12, { id: 12, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, location: () => ({ areaId: "Azkaban_Dungeon" }) }],
    [13, { id: 13, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, location: () => null }],
    [14, { id: 14, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, location: () => ({ areaId: "" }) }],
    [15, { id: 15, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, location: () => (loaded === null ? null : { areaId: loaded }) }],
]);
const mapped = createNpcsService({
    config: { maximumManagedNpcs: 8, maximumPerResource: 8 },
    native: { create: (enemyId: string) => Object.assign(native.create(enemyId, 0, 0, 0), { position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, setVirtualWorld() {} }) },
    player: (id) => travellers.get(id) || null,
    now: () => clock,
});
const sentry = mapped.spawn({ resource: "arena", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, ownerId: 11 });
assert.strictEqual(mapped.verifyClaim(sentry.id, 11)?.id, sentry.id, "spawned in its owner's map");
assert.strictEqual(mapped.verifyClaim(sentry.id, 14)?.id, sentry.id, "\"\" is the shared map");
assert.strictEqual(mapped.verifyClaim(sentry.id, 12), null, "a dungeon at the same coordinates");
assert.strictEqual(mapped.verifyClaim(sentry.id, 13), null, "a player whose map is unknown, against a known one");
assert.strictEqual(mapped.setVirtualWorld(sentry.id, "arena", 0, "Azkaban_Dungeon"), true);
assert.strictEqual(mapped.verifyClaim(sentry.id, 12)?.id, sentry.id, "setVirtualWorld moved it into the dungeon");
assert.strictEqual(mapped.verifyClaim(sentry.id, 11), null);
assert.strictEqual(mapped.setVirtualWorld(sentry.id, "arena", 0), true);
assert.strictEqual(mapped.verifyClaim(sentry.id, 12)?.id, sentry.id, "left out, the map stays");
const stray = mapped.spawn({ resource: "arena", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 } });
assert.strictEqual(mapped.verifyClaim(stray.id, 11)?.id, stray.id, "an NPC spawned without an owner is in Overland");
assert.strictEqual(mapped.verifyClaim(stray.id, 12), null, "not in a dungeon at the same coordinates");
assert.strictEqual(mapped.verifyClaim(stray.id, 13), null, "a player whose map is unknown, against Overland");
// An owner loading a world at spawn: the NPC's map stays unknown until the owner's is known, then it is kept.
const loader = travellers.get(15)!;
const late = mapped.spawn({ resource: "arena", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, ownerId: 15 });
assert.strictEqual(mapped.verifyClaim(late.id, 13)?.id, late.id, "both unknown: world and distance decide");
assert.strictEqual(mapped.verifyClaim(late.id, 12), null, "an unknown map, against a known one");
mapped.located(15);
assert.strictEqual(mapped.verifyClaim(late.id, 12), null, "a location change that still names no map");
loaded = "Azkaban_Dungeon";
mapped.located(15);
loaded = "Overland";
assert.strictEqual(mapped.verifyClaim(late.id, 12)?.id, late.id, "the owner's map once their load settled");
assert.strictEqual(mapped.verifyClaim(late.id, 11), null, "kept once known, wherever the owner goes next");
// Without a location change, the first claim within the window reads the owner's map.
loaded = null;
const early = mapped.spawn({ resource: "arena", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, ownerId: 15 });
loaded = "Azkaban_Dungeon";
assert.strictEqual(mapped.verifyClaim(early.id, 12)?.id, early.id);
// A disconnected owner's id may be someone else's next: their map names nothing.
loaded = null;
const orphan = mapped.spawn({ resource: "arena", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, ownerId: 15 });
mapped.playerLeft(15);
loaded = "Overland";
mapped.located(15);
assert.strictEqual(mapped.verifyClaim(orphan.id, 11), null, "still unknown after the owner left");
assert.strictEqual(mapped.verifyClaim(orphan.id, 13)?.id, orphan.id);
// An owner who moved to another virtual world, or whose map came too late, names nothing either.
loaded = null;
const moved = mapped.spawn({ resource: "arena", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, ownerId: 15 });
loader.virtualWorld = 5;
loaded = "Overland";
mapped.located(15);
loader.virtualWorld = 0;
mapped.located(15);
assert.strictEqual(mapped.verifyClaim(moved.id, 11), null, "left the spawn's world before their map was known");
loaded = null;
const stale = mapped.spawn({ resource: "arena", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, ownerId: 15 });
clock += 60_001;
loaded = "Overland";
mapped.located(15);
assert.strictEqual(mapped.verifyClaim(stale.id, 11), null, "a map known only after the window names nothing");
// Any argument the host leaves null or undefined drops the claim without throwing.
for (const args of [[null, troll.id, "Confringo", 1], [1, undefined, "Confringo", 1], [1, troll.id, null, 1], [1, troll.id, "Confringo", undefined]] as const) {
    assert.strictEqual(combat.spellHit(...(args as unknown as [number, number, unknown, unknown])), false);
}
assert.strictEqual(combat.playerDamaged(Number.NaN, 5, troll.id), false);
assert.strictEqual(combat.playerDamaged(1, null, troll.id), false);
assert.strictEqual(combat.playerDamaged(1, 5, undefined as never), false);
assert.strictEqual(combat.playerDied(Number.NaN, troll.id), false);
assert.strictEqual(combat.playerDied(1, undefined), false);
assert.strictEqual(combat.died(troll.id), true);
assert.strictEqual(combat.playerDamaged(1, 5, troll.id), false, "a dead NPC leaves the registry");

let guardOwnerAnswer: boolean | undefined = true;
const guardTimers: Array<() => void> = [];
let throwNpcId = false;
let guardHandle: { id: number; health: number; alive: boolean };
const guardHealths: number[] = [];
const guardService = createNpcsService({
    config: { maximumManagedNpcs: 4, maximumPerResource: 4 },
    native: {
        create(enemyId: string) {
            const npc = native.create(enemyId, 0, 0, 0);
            const realId = npc.id;
            const handle = Object.assign(npc, {
                setHealth(value: number) { guardHealths.push(value); npc.health = value; },
                setOwner() { return guardOwnerAnswer; },
            });
            Object.defineProperty(handle, "id", {
                get() {
                    if (throwNpcId) throw new Error("handle gone");
                    return realId;
                },
            });
            guardHandle = handle;
            return handle;
        },
    },
    later: (callback) => { guardTimers.push(callback); },
});
const guarded = guardService.spawn({ resource: "arena", enemyId: "Wolf", position: origin, maxHealth: 100, health: 40 });
guardHealths.length = 0;
assert.strictEqual(guardService.setOwner(guarded.id, "arena", 1), true);
const firstGuardTimers = guardTimers.splice(0);
assert.strictEqual(firstGuardTimers.length, 2);
guardOwnerAnswer = false;
assert.strictEqual(guardService.setOwner(guarded.id, "arena", 2), false);
guardHandle!.health = 90;
firstGuardTimers[0]();
assert.deepStrictEqual(guardHealths, [40], "a refused hand-off keeps the previous guard");
guardOwnerAnswer = true;
guardHandle!.health = 0;
assert.strictEqual(guardService.setOwner(guarded.id, "arena", 2), true);
guardHandle!.health = 100;
firstGuardTimers[1]();
assert.deepStrictEqual(guardHealths, [40], "an accepted zero-health hand-off clears the previous guard");
guardHandle!.health = 50;
assert.strictEqual(guardService.setOwner(guarded.id, "arena", 1), true);
const removedHandleTimers = guardTimers.splice(0);
throwNpcId = true;
removedHandleTimers.forEach((run) => run());
throwNpcId = false;
assert.strictEqual(guardHealths.length, 1);
assert.strictEqual(guardService.setOwner(guarded.id, "arena", 2), true);
const diedTimers = guardTimers.splice(0);
assert.strictEqual(guardService.died(guarded.id), true);
guardHandle!.health = 100;
diedTimers.forEach((run) => run());
assert.strictEqual(guardHealths.length, 1);

let claimClock = 10_000;
let claimNowCalls = 0;
const claimFighters = new Map([
    [10, { id: 10, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, location: overland }],
    [11, { id: 11, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, location: overland }],
]);
const rateService = createNpcsService({
    config: { maximumManagedNpcs: 4, maximumPerResource: 4 },
    native: arena,
    player: (id) => claimFighters.get(id) || null,
    now: () => { claimNowCalls++; return claimClock; },
});
const rateTarget = rateService.spawn({ resource: "arena", enemyId: "Wolf", position: origin });
assert.strictEqual(rateService.spellHit(-1, rateTarget.id, "Confringo", 1), false);
assert.strictEqual(claimNowCalls, 0);
for (let i = 0; i < 20; i++) {
    assert.strictEqual(rateService.spellHit(10, rateTarget.id, "Confringo", 1), true);
    assert.strictEqual(rateService.playerDamaged(10, 1, rateTarget.id), true);
}
for (let i = 0; i < 3; i++) assert.strictEqual(rateService.playerDied(10, rateTarget.id), true);
assert.strictEqual(rateService.spellHit(10, rateTarget.id, "Confringo", 1), false);
assert.strictEqual(rateService.playerDamaged(10, 1, rateTarget.id), false);
assert.strictEqual(rateService.playerDied(10, rateTarget.id), false);
for (let i = 0; i < 20; i++) assert.strictEqual(rateService.spellHit(11, rateTarget.id, "Confringo", 1), true);
assert.strictEqual(rateService.spellHit(11, rateTarget.id, "Confringo", 1), false);
rateService.playerLeft(10);
assert.strictEqual(rateService.spellHit(10, rateTarget.id, "Confringo", 1), true);
assert.strictEqual(rateService.playerDamaged(10, 1, rateTarget.id), true);
assert.strictEqual(rateService.playerDied(10, rateTarget.id), true);
assert.strictEqual(rateService.spellHit(11, rateTarget.id, "Confringo", 1), false);

const stopEvents: string[] = [];
let reentrantService!: ReturnType<typeof createNpcsService>;
reentrantService = createNpcsService({
    config: { maximumManagedNpcs: 4, maximumPerResource: 4 },
    native: {
        create(enemyId: string) {
            const npc = native.create(enemyId, 0, 0, 0);
            return Object.assign(npc, {
                destroy() {
                    stopEvents.push(`status:${reentrantService.status().state}`);
                    stopEvents.push(`forward:${reentrantService.moveEnded(npc.id, "stopped")}`);
                },
            });
        },
    },
    emit: (name) => stopEvents.push(name),
});
reentrantService.spawn({ resource: "alpha", enemyId: "Wolf", position: origin });
reentrantService.spawn({ resource: "beta", enemyId: "Wolf", position: origin });
assert.strictEqual(reentrantService.cleanup("my.mod"), 0);
assert.strictEqual(reentrantService.cleanup(null), 0);
assert.throws(() => reentrantService.clear("my.mod"), /resource name/);
assert.strictEqual(reentrantService.cleanup("alpha"), 1);
stopEvents.length = 0;
reentrantService.stop();
assert.deepStrictEqual(stopEvents, ["status:stopped", "forward:false"]);
assert.strictEqual(reentrantService.cleanup("beta"), 0);
reentrantService.stop();
assert.strictEqual(reentrantService.status().managed, 0);

console.log("hmp-npcs tests passed");
