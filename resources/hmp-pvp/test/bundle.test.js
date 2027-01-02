const assert = require("node:assert");
const path = require("node:path");

const exportsMap = new Map(), handlers = new Map();
const messages = [], emitted = [], warnings = [];
const player = { id: 1, nickname: "Smoke", emit: (name, payload) => emitted.push({ name, payload }), sendChat: (message) => messages.push(message) };
const throwingPlayer = {
  get id() { throw new Error("gone"); },
  nickname: "Broken",
  emit: () => { throw new Error("left"); },
  sendChat: () => { throw new Error("left"); },
};
let currentPlayers = [player];
let playerSessions = new Map([[1, { sessionId: "s1", connectedAt: 1 }]]);
let playerCharacters = new Map([[1, { id: 10 }]]);
let staffGate = null;
let staffAllow = true;
let staffCalls = 0;
let nativePolicy = null;
let eventThrow = false;
let narrowOnConfigure = false;
let narrowWithoutEvent = false;
const modeEvents = [];
const idOf = (target) => typeof target === "number" ? target : target?.id;
global.Exports = { register: (name, value) => exportsMap.set(name, value) };
global.Imports = { get: (name) => name === "hmp-core"
  ? {
    groups: { has: async () => true, staff: async () => { staffCalls++; if (staffGate) await staffGate; return staffAllow; } },
    sessions: { get: (target) => playerSessions.get(idOf(target)) || null },
    characters: { active: (target) => playerCharacters.get(idOf(target)) || null },
  }
  : { logger: { create: () => ({ info() {}, warn: (msg) => warnings.push(String(msg)), error() {} }) }, config: { load: (_p, o) => o.defaults } } };
global.PlayerManager = {
  getAll: () => currentPlayers,
  getById: (id) => currentPlayers.some((entry) => {
    try { return entry.id === id; } catch { return false; }
  }) ? { id } : null,
};
let rules = { who: "none" };
const configured = [];
global.Pvp = {
  setPolicy: (fn) => { nativePolicy = fn || null; return true; },
  getVitals: () => null,
  getRules: () => ({ ...rules }),
  configure: (patch) => {
    configured.push(patch);
    rules = { ...rules, ...patch };
    if (narrowOnConfigure && patch.who === "everyone") {
      narrowOnConfigure = false;
      rules = { who: "teams" };
      handlers.get("pvpRulesChanged")({ ...rules });
    } else if (narrowWithoutEvent && patch.who === "everyone") {
      narrowWithoutEvent = false;
      rules = { who: "teams" };
    }
    return { ...rules };
  },
};
global.Events = {
  on: (name, handler) => handlers.set(name, handler),
  emit: (name, payload) => {
    modeEvents.push({ name, payload });
    if (eventThrow) throw new Error("sync listener failed");
  },
};
require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...exportsMap.keys()], ["policy", "mode", "vitals", "status"]);
assert.strictEqual(typeof nativePolicy, "function");
assert.deepStrictEqual(configured, []);
assert.ok(handlers.has("resourceStop"));
assert.ok(handlers.has("chatCommand"));
assert.ok(handlers.has("pvpRulesChanged"));
handlers.get("chatCommand")(player, "", "pvp", ["lethal"]);

const flush = () => new Promise((resolve) => setImmediate(resolve));

(async () => {
  await flush();
  assert.strictEqual(exportsMap.get("mode").isLethal(), true);
  assert.deepStrictEqual(configured, [{ who: "everyone" }]);
  assert.ok(messages.some((message) => message.includes("LETHAL PvP ON")));
  assert.ok(emitted.some((entry) => entry.name === "hmp-pvp:mode" && JSON.parse(entry.payload).enabled === true));

  handlers.get("chatCommand")(player, "", "pvp", ["lethal", "of"]);
  await flush();
  assert.strictEqual(exportsMap.get("mode").isLethal(), true);
  assert.ok(messages.some((message) => message.includes("Usage:")));

  messages.length = 0;
  handlers.get("chatCommand")(player, "", "pvp", ["lethal", "on", "off"]);
  await flush();
  assert.ok(messages.some((message) => message.includes("Usage:")));

  // Someone else narrowing the rules ends lethal mode without hmp-pvp overwriting their choice.
  rules = { who: "teams" };
  handlers.get("pvpRulesChanged")({ who: "everyone" });
  assert.strictEqual(exportsMap.get("mode").isLethal(), false);
  assert.deepStrictEqual(configured, [{ who: "everyone" }]);

  let releaseStaff;
  staffGate = new Promise((resolve) => { releaseStaff = resolve; });
  handlers.get("chatCommand")(player, "", "pvp", ["lethal", "on"]);
  playerSessions.set(1, { sessionId: "s2", connectedAt: 2 });
  releaseStaff();
  await flush();
  assert.strictEqual(exportsMap.get("mode").isLethal(), false);

  staffGate = new Promise((resolve) => { releaseStaff = resolve; });
  handlers.get("chatCommand")(player, "", "pvp", ["lethal", "on"]);
  playerCharacters.set(1, { id: 11 });
  releaseStaff();
  await flush();
  assert.strictEqual(exportsMap.get("mode").isLethal(), false);

  staffGate = new Promise((resolve) => { releaseStaff = resolve; });
  handlers.get("chatCommand")(player, "", "pvp", ["lethal", "on"]);
  currentPlayers = [];
  releaseStaff();
  await flush();
  assert.strictEqual(exportsMap.get("mode").isLethal(), false);
  currentPlayers = [player];
  staffGate = null;

  narrowOnConfigure = true;
  messages.length = 0;
  emitted.length = 0;
  handlers.get("chatCommand")(player, "", "pvp", ["lethal", "on"]);
  await flush();
  assert.strictEqual(exportsMap.get("mode").isLethal(), false);
  assert.strictEqual(JSON.parse(emitted.at(-1).payload).enabled, false);
  assert.ok(!messages.some((message) => message.includes("LETHAL PvP ON")));
  assert.ok(messages.some((message) => message.includes("Host PvP rules kept lethal mode off")));

  narrowWithoutEvent = true;
  modeEvents.length = 0;
  messages.length = 0;
  emitted.length = 0;
  handlers.get("chatCommand")(player, "", "pvp", ["lethal", "on"]);
  await flush();
  assert.strictEqual(exportsMap.get("mode").isLethal(), false);
  assert.strictEqual(JSON.parse(emitted.at(-1).payload).enabled, false);
  assert.deepStrictEqual(modeEvents, []);
  assert.ok(!messages.some((message) => message.includes("LETHAL PvP ON")));
  assert.ok(messages.some((message) => message.includes("Host PvP rules kept lethal mode off")));

  currentPlayers = [throwingPlayer, player];
  eventThrow = true;
  messages.length = 0;
  emitted.length = 0;
  handlers.get("chatCommand")(player, "", "pvp", ["lethal", "on"]);
  await flush();
  assert.strictEqual(exportsMap.get("mode").isLethal(), true);
  assert.ok(emitted.some((entry) => entry.name === "hmp-pvp:mode" && JSON.parse(entry.payload).enabled === true));
  assert.ok(messages.some((message) => message.includes("LETHAL PvP ON")));
  assert.ok(warnings.some((message) => message.includes("A lethal-mode listener failed")));
  eventThrow = false;

  messages.length = 0;
  staffAllow = false;
  staffGate = new Promise((resolve) => { releaseStaff = resolve; });
  handlers.get("chatCommand")(player, "", "pvp", ["lethal", "off"]);

  modeEvents.length = 0;
  emitted.length = 0;
  handlers.get("resourceStop")("hmp-pvp");
  releaseStaff();
  await flush();
  staffAllow = true;
  assert.deepStrictEqual(configured.at(-1), { who: "none" });
  assert.strictEqual(nativePolicy, null);
  assert.strictEqual(exportsMap.get("status")().state, "stopped");
  assert.strictEqual(exportsMap.get("mode").isLethal(), false);
  assert.strictEqual(messages.length, 0);
  assert.ok(emitted.some((entry) => entry.name === "hmp-pvp:mode" && JSON.parse(entry.payload).enabled === false));
  assert.deepStrictEqual(modeEvents.map((entry) => [entry.name, entry.payload.enabled, entry.payload.resource]), [
    ["hmp:pvp:lethal-mode-changed", false, "resourceStop"],
  ]);
  handlers.get("pvpRulesChanged")({ who: "everyone" });
  handlers.get("pvp:lethalMode")(true);
  assert.strictEqual(exportsMap.get("mode").isLethal(), false);

  const staffBefore = staffCalls;
  messages.length = 0;
  handlers.get("chatCommand")(player, "", "pvp", ["status"]);
  await flush();
  assert.strictEqual(staffCalls, staffBefore);
  assert.strictEqual(messages.length, 0);

  const clientExports = new Map(), clientHandlers = new Map();
  global.Exports = { register: (name, value) => clientExports.set(name, value) };
  global.Events = { on: (name, handler) => clientHandlers.set(name, handler) };
  delete global.Pvp;
  require(path.resolve(__dirname, "..", "dist", "client.js"));
  assert.deepStrictEqual([...clientExports.keys()], ["mode"]);
  clientHandlers.get("hmp-pvp:mode")(JSON.stringify({ enabled: true }));
  assert.strictEqual(clientExports.get("mode").isLethal(), true);
  clientHandlers.get("resourceStop")("hmp-pvp");
  assert.strictEqual(clientExports.get("mode").isLethal(), false);
  console.log("hmp-pvp bundle contract passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
