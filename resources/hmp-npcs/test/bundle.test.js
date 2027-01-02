const assert = require("node:assert");
const path = require("node:path");

const exportsMap = new Map();
const handlers = new Map();
let nextId = 10;
const emitted = [];
const warnings = [];
let emitThrow = false;
const walks = [];
global.Exports = { register: (name, value) => exportsMap.set(name, value) };
const GHOUL = "/GhoulMod/Enemies/BP_Ghoul.BP_Ghoul_C";
global.Imports = { get: () => ({ logger: { create: () => ({ info() {}, warn: (msg) => warnings.push(String(msg)), error() {}, debug() {} }) }, config: { load: (_path, options) => ({ ...options.defaults, moddedEnemies: [GHOUL] }) } }) };
// An ArcaneMP 1.16 host, whose NPC.create takes a mod's enemy class.
global.ExecutionEnvironment = { modVersion: "1.16.2" };
global.Events = { on: (name, handler) => handlers.set(name, handler), emit: (name, payload) => { emitted.push({ name, payload }); if (emitThrow) throw new Error("sync emit failed"); } };
const spawns = [];
const owners = [];
// In the map the smoke NPC is moved to below, which a claim must share.
global.PlayerManager = { getById: (id) => id === 4 ? { id: 4, position: { x: 300, y: 0, z: 0 }, virtualWorld: 0, location: () => ({ areaId: "Dungeon_Crypt" }) } : null };
global.NPC = { create: (enemyId, at) => (spawns.push(at), {
    id: nextId++, enemyId, disposition: at.disposition, ownerId: at.preferredOwnerId, alive: true, scale: 1, health: 100, maxHealth: 100,
    position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, setOwner: (playerId) => (owners.push(playerId), true),
    setScale(value) { this.scale = value; }, setMaxHealth(value) { this.maxHealth = value; }, setHealth(value) { this.health = value; }, destroy() { this.alive = false; },
    moveAlong: (waypoints, options) => { walks.push({ waypoints, options }); return true; },
    follow: (target, options) => { walks.push({ follow: [target, options] }); return true; },
    setVirtualWorld: (...place) => { walks.push({ place }); },
}) };

require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...exportsMap.keys()], ["catalog", "spawn", "destroy", "clear", "get", "list", "status", "movement", "setVirtualWorld", "setOwner", "setAutoExecute", "verifyClaim"]);
assert.strictEqual(exportsMap.get("catalog").list().length, 40);
assert.deepStrictEqual(exportsMap.get("catalog").get(GHOUL), { id: GHOUL, label: "BP_Ghoul", modded: true });
assert.strictEqual(exportsMap.get("status")().moddedEnemies, 1);
const npc = exportsMap.get("spawn")({ resource: "smoke", enemyId: "Wolf", position: { x: 0, y: 0, z: 0 }, yaw: 45 });
assert.strictEqual(npc.id, 10);
assert.deepStrictEqual(spawns, [{ x: 0, y: 0, z: 0, yaw: 45, disposition: "hostile" }]);
assert.strictEqual(exportsMap.get("movement").along(10, "smoke", [{ x: 1, y: 2, z: 3 }], { loop: "loop" }), true);
assert.deepStrictEqual(walks, [{ waypoints: [{ x: 1, y: 2, z: 3 }], options: { loop: "loop" } }]);
assert.strictEqual(exportsMap.get("setVirtualWorld")(10, "smoke", 3, "Dungeon_Crypt"), true);
assert.deepStrictEqual(walks.at(-1), { place: [3, "Dungeon_Crypt"] });
assert.strictEqual(exportsMap.get("movement").follow(10, "smoke", { id: 4 }, { gait: "jog" }), true);
assert.deepStrictEqual(walks.at(-1), { follow: [{ id: 4 }, { gait: "jog" }] });
handlers.get("npcWaypoint")({ id: 10 }, 0, 1);
handlers.get("npcMoveEnded")({ id: 10 }, "targetGone");
assert.deepStrictEqual(emitted.map((event) => [event.name, event.payload.npc.resource]), [["hmp:npcs:waypoint", "smoke"], ["hmp:npcs:moveEnded", "smoke"]]);
assert.strictEqual(emitted[1].payload.reason, "targetGone");
assert.strictEqual(exportsMap.get("setOwner")(10, "smoke", { id: 4 }), true);
assert.deepStrictEqual(owners, [4]);
handlers.get("playerDied")({ id: 4 }, 10);
handlers.get("playerDied")({ id: 4 }, null);
handlers.get("playerDamaged")({ id: 4 }, 12, 10, "Wolf");
handlers.get("npcSpellHit")(5, 10, "Confringo", 80);
// A host that leaves an argument out drops the claim instead of throwing.
handlers.get("playerDied")(null, 10);
handlers.get("playerDied")({ id: 4 });
handlers.get("playerDamaged")(undefined, 12, 10, "Wolf");
handlers.get("playerDamaged")({ id: 4 }, null, null, null);
handlers.get("npcSpellHit")(null, null, null, null);
assert.deepStrictEqual(emitted.slice(2).map((event) => [event.name, event.payload.npc.id, event.payload.playerId]), [["hmp:npcs:playerKilled", 10, 4], ["hmp:npcs:playerDamaged", 10, 4]]);
// A location change or a disconnect with no NPC awaiting its owner's map, or from a host that leaves the player out, is a no-op.
handlers.get("playerLocationChanged")({ id: 4 }, { areaId: "Dungeon_Crypt" }, null);
handlers.get("playerLocationChanged")(undefined);
handlers.get("playerDisconnect")({ id: 4 });
handlers.get("playerDisconnect")(null);
handlers.get("npcDied")(10);
assert.strictEqual(exportsMap.get("status")().managed, 0);
const ghoul = exportsMap.get("spawn")({ resource: "smoke", enemyId: GHOUL, position: { x: 0, y: 0, z: 0 } });
assert.strictEqual(ghoul.enemyId, GHOUL);
emitThrow = true;
handlers.get("npcWaypoint")({ id: ghoul.id }, 0, 1);
emitThrow = false;
assert.ok(warnings.some((message) => message.includes("A hmp:npcs:waypoint listener failed")));
handlers.get("resourceStop")("my.mod");
assert.strictEqual(exportsMap.get("status")().managed, 1);
handlers.get("resourceStop")("smoke");
assert.strictEqual(exportsMap.get("status")().managed, 0);
handlers.get("resourceStop")("hmp-npcs");
assert.strictEqual(exportsMap.get("status")().state, "stopped");
handlers.get("resourceStop")("other");
require(path.resolve(__dirname, "..", "dist", "client.js"));

console.log("hmp-npcs bundle contract passed");
