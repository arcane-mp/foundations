const assert = require("node:assert");
const path = require("node:path");

const serverExports = new Map();
const serverHandlers = new Map();
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const core = { characters: { active: () => null }, groups: { has: async () => true } };
const inventory = { inventory: { has: async () => true } };
const ui = { notify: () => true, context: async () => null, progress: async () => true };
const commands = new Map();
let rateLimitClears = 0;
const lib = {
    logger: { create: () => logger },
    text: { clean: (value) => String(value).trim() },
    // As the example config ships it: the closed-test command on.
    config: { load: (_path, options) => ({ ...options.defaults, enableCommands: true }), env: { boolean: (_value, fallback) => fallback, number: (value, fallback) => value === undefined ? fallback : Number(value) } },
    rateLimit: {
        create: ({ limit }) => {
            const counts = new Map();
            return {
                allow(key) {
                    const count = counts.get(key) || 0;
                    if (count >= limit) return false;
                    counts.set(key, count + 1);
                    return true;
                },
                reset(key) { counts.delete(key); },
                clear() { rateLimitClears++; counts.clear(); },
            };
        },
    },
    command: { createRouter: () => ({ register: (name, _spec, handler) => { commands.set(name, handler); return () => true; }, handle() {} }) },
};
global.Exports = { register: (name, value) => serverExports.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return lib;
    if (name === "hmp-core") return core;
    if (name === "hmp-inventory") return inventory;
    if (name === "hmp-ui") return ui;
    throw new Error(`Unexpected import ${name}`);
} };
global.PlayerManager = { getAll: () => [] };
global.NPCManager = { getAll: () => [{ id: 42, position: { x: 100, y: 0, z: 0 }, virtualWorld: 0 }] };
const worldObjects = [];
global.WorldObject = { create: (key, model, options) => { worldObjects.push({ key, model, options }); return {}; }, destroy: () => true };
const held = [];
global.Character = {
    create: (key, characterId, options) => ({
        playClip: (clip) => { held.push(["clip", options.look, clip]); return true; },
        setWand: (shown, style) => { held.push(["wand", shown, style]); },
        equipProp: (path, prop) => { held.push(["prop", path, prop]); },
    }),
    destroy: () => true,
    isAllowed: () => true,
    canPlayClip: () => true,
    canHoldWand: () => true,
};
global.Events = {
    on: (name, handler) => serverHandlers.set(name, handler),
    onClient: (name, handler) => serverHandlers.set(`client:${name}`, handler),
    emit() {},
};

require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...serverExports.keys()], ["register", "unregister", "get", "list", "trigger", "sync", "status"]);
assert.ok(serverHandlers.has("client:hmp-interact:ready"));
assert.ok(serverHandlers.has("client:hmp-interact:trigger"));
assert.ok(serverHandlers.has("client:hmp-interact:stand"));
const sender = { id: 99, position: { x: 0, y: 0, z: 0 }, emit() {} };
assert.doesNotThrow(() => serverHandlers.get("client:hmp-interact:stand")(sender, '{"id":{"toString":null}}'));
let allowCalls = 0;
serverExports.get("register")({ id: "smoke.oversize", resource: "smoke", label: "Oversize", position: { x: 0, y: 0, z: 0 }, requirements: { allow() { allowCalls++; return true; } }, handler() {} });
serverHandlers.get("client:hmp-interact:trigger")(sender, JSON.stringify({ id: "smoke.oversize", pad: "x".repeat(600) }));
assert.strictEqual(allowCalls, 0);
serverHandlers.get("client:hmp-interact:trigger")(sender, JSON.stringify({ id: "a".repeat(65) }));
assert.strictEqual(allowCalls, 0);
serverHandlers.get("client:hmp-interact:trigger")(sender, JSON.stringify({ id: "   " }));
assert.strictEqual(allowCalls, 0);
serverHandlers.get("client:hmp-interact:trigger")(sender, JSON.stringify({ id: "smoke.oversize" }));
assert.strictEqual(allowCalls, 1);
const readyPlayer = { id: 98, position: { x: 0, y: 0, z: 0 }, messages: [], emit(name, payload) { this.messages.push({ name, payload }); } };
for (let index = 0; index < 4; index++) serverHandlers.get("client:hmp-interact:ready")(readyPlayer);
assert.strictEqual(readyPlayer.messages.length, 3);
serverHandlers.get("playerDisconnect")(readyPlayer);
serverHandlers.get("client:hmp-interact:ready")(readyPlayer);
assert.strictEqual(readyPlayer.messages.length, 4);
serverExports.get("unregister")("smoke.oversize");
assert.ok(serverHandlers.has("playerDetached"), "the host reports a rider's stand-up");
serverExports.get("register")({
    id: "smoke.prop", resource: "smoke", label: "Prop", position: { x: 0, y: 0, z: 0 }, handler() {},
    object: { model: "/Game/Smoke.Smoke", streamRange: 20000, drawDistance: 0, material: "/Game/M_Smoke.M_Smoke" },
});
assert.deepStrictEqual([worldObjects[0].options.streamRange, worldObjects[0].options.drawDistance, worldObjects[0].options.material], [20000, 0, "/Game/M_Smoke.M_Smoke"]);
serverExports.get("register")({
    id: "smoke.keeper", resource: "smoke", label: "Keeper", position: { x: 0, y: 0, z: 0 }, handler() {},
    character: { characterId: "AgnesCoffey", look: "{\"format\":\"hogwartsmp-look\"}", clip: "/Game/Hu_Idle.Hu_Idle", wand: true, prop: { path: "/Game/SM_Lamp.SM_Lamp", socket: "SKT_LeftHandSocket" } },
});
assert.deepStrictEqual(held, [
    ["clip", "{\"format\":\"hogwartsmp-look\"}", "/Game/Hu_Idle.Hu_Idle"],
    ["wand", true, undefined],
    ["prop", "/Game/SM_Lamp.SM_Lamp", { socket: "SKT_LeftHandSocket" }],
]);
assert.ok(serverHandlers.has("chatCommand"));
const tester = { id: 3, position: { x: 0, y: 0, z: 0 }, messages: [], emit(name, payload) { this.messages.push({ name, payload }); } };
const replies = [];
commands.get("interact")({ player: tester, args: ["outlines"], reply: (message) => replies.push(message), usage: "/interact outlines [on|off]" });
const outlined = JSON.parse(tester.messages.at(-1).payload);
assert.deepStrictEqual([outlined.outlines, outlined.interactions[0].radius], [true, 250]);
assert.match(replies[0], /Outlining/);
// A moving interaction: the server finds the NPC through NPCManager and measures from it when F arrives.
let cartUses = 0;
const removeCart = serverExports.get("register")({ id: "smoke.cart", resource: "smoke", label: "Cart", entity: { kind: "npc", id: 42 }, handler() { cartUses++; } });
serverExports.get("sync")(tester);
const cart = JSON.parse(tester.messages.at(-1).payload).interactions.find((zone) => zone.id === "smoke.cart");
assert.deepStrictEqual([cart.entity, cart.position], [{ kind: "npc", id: 42 }, undefined]);
serverExports.get("trigger")(tester, "smoke.cart").then((used) => {
    assert.deepStrictEqual([used, cartUses], [true, 1]);
    // The last moving interaction going away stops the scan timer, so this script can exit.
    assert.strictEqual(removeCart(), true);
    serverHandlers.get("resourceStop")("hmp-interact");
    assert.strictEqual(rateLimitClears, 1);
});

const clientExports = new Map();
const clientHandlers = new Map();
const sentToServer = [];
const anchors = [];
let keyHandler = null;
let hidden = false;
const input = { shortcuts: { register: (definition) => { keyHandler = () => { if (!definition.when || definition.when()) definition.handler("f", "down"); }; return () => true; } } };
global.Exports = { register: (name, value) => clientExports.set(name, value) };
global.Events = {
    on: (name, handler) => clientHandlers.set(name, handler),
    emitServer: (name, payload) => sentToServer.push({ name, payload }),
};
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return { input };
    throw new Error(`Unexpected client import ${name}`);
} };
const followed = [];
const prompted = [];
// A host before the Controls page (no Keybinds) keeps the plain "F", whatever the layout calls the key.
global.Key = { getLabel: () => "\u0410" };
global.Hud = { showPrompt: (...args) => { prompted.push(args); }, showPromptOn: (...args) => { followed.push(args); return true; }, hidePrompt: () => { hidden = true; } };
global.LocalPlayer = {
    getPosition: () => ({ x: 0, y: 0, z: 0 }),
    anchor: (at) => { anchors.push(["anchor", at]); return true; },
    releaseAnchor: (...exit) => { anchors.push(["release", ...exit]); return true; },
    playClip: () => true,
};
const swallowed = [];
global.Game = { areControlsLocked: () => false, setKeySwallowed: (key, held) => { swallowed.push([key, held]); } };
const shapes = [];
global.Shapes = { create: (key) => { shapes.push(key); return true; }, destroy: () => true, destroyAll: () => { shapes.push("all"); return 0; } };

require(path.resolve(__dirname, "..", "dist", "client.js"));
assert.deepStrictEqual([...clientExports.keys()], ["setEnabled", "status"]);
assert.ok(clientHandlers.has("hmp-interact:snapshot"));
assert.ok(clientHandlers.has("anchorReleased"));
assert.ok(clientHandlers.has("hmp-interact:near"));
assert.strictEqual(typeof keyHandler, "function");
clientHandlers.get("hmp-interact:snapshot")({ revision: 1, outlines: true, interactions: [
    { id: "smoke", label: "Smoke", position: { x: 0, y: 0, z: 0 }, promptDistance: 100, promptOffsetZ: 50, priority: 0, radius: 250 },
] });
assert.deepStrictEqual(shapes, ["radius:smoke", "prompt:smoke"]);
assert.deepStrictEqual(swallowed, [["f", true]], "F is the interaction's while its prompt shows");
assert.deepStrictEqual(prompted.at(-1), ["F", "Smoke", 0, 0, 50]);
clientHandlers.get("hmp-interact:snapshot")({ revision: 1, interactions: [
    { id: "smoke", label: "Smoke", position: { x: 0, y: 0, z: 0 }, promptDistance: 100, promptOffsetZ: 50, priority: 0 },
] });
assert.deepStrictEqual(shapes.at(-1), "all", "outlines off clears them");
const stands = () => sentToServer.filter((message) => message.name === "hmp-interact:stand").length;
clientHandlers.get("hmp-interact:seat")(JSON.stringify({ id: "smoke", position: { x: 0, y: 50, z: -90 }, exit: { x: 0, y: 100, z: -90 } }));
assert.deepStrictEqual(anchors, [["anchor", { x: 0, y: 50, z: -90, camera: true, seated: true }]]);
keyHandler();
assert.deepStrictEqual(anchors.at(-1), ["release", { x: 0, y: 100, z: -90 }], "F stands a seated player up at the exit");
assert.strictEqual(stands(), 1);
delete global.LocalPlayer.anchor;
clientHandlers.get("hmp-interact:seat")(JSON.stringify({ id: "smoke", position: { x: 0, y: 50, z: -90 } }));
assert.strictEqual(stands(), 2, "a host without LocalPlayer.anchor hands the seat back");
clientHandlers.get("hmp-interact:snapshot")({ revision: 2, interactions: [
    { id: "cart", label: "Cart", entity: { kind: "npc", id: 42 }, promptDistance: 250, promptOffsetZ: 110, priority: 0 },
] });
clientHandlers.get("hmp-interact:near")({ revision: 2, near: [{ id: "cart", distance: 120 }] });
assert.deepStrictEqual(followed.at(-1), ["npc", 42, "F", "Cart", 110]);
clientHandlers.get("resourceStop")("hmp-interact");
assert.deepStrictEqual(swallowed.at(-1), ["f", false], "stopping gives F back to the game");
assert.strictEqual(hidden, true);
console.log("hmp-interact bundle contract passed");
