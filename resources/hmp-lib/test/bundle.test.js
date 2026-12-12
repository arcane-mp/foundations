const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const serverExports = new Map();
global.Exports = { register: (name, value) => serverExports.set(name, value) };
global.PlayerManager = { getAll: () => [{ id: 7, nickname: "Poppy" }] };

require(path.resolve(__dirname, "..", "dist", "server.js"));

const shared = ["text", "number", "position", "validation", "rateLimit", "locale", "logger"];
const server = [...shared, "config", "player", "command"];
assert.deepStrictEqual([...serverExports.keys()], server);
assert.strictEqual(serverExports.get("player").find("#7").nickname, "Poppy");
assert.strictEqual(serverExports.get("text").clean("  hello  "), "hello");

const clientExports = new Map();
global.Exports = { register: (name, value) => clientExports.set(name, value) };
global.Key = { bind: () => true, unbind: () => true, isDown: () => false };
global.Game = { lockControls() {}, areControlsLocked: () => false };
const clientListeners = [];
global.Events = { on: (name) => clientListeners.push(name) };
require(path.resolve(__dirname, "..", "dist", "client.js"));
assert.deepStrictEqual([...clientExports.keys()], [...shared, "input"]);
// A host without Keybinds (before ArcaneMP 1.18) keeps shortcuts on Key.bind and hears no keybind events.
assert.deepStrictEqual(clientListeners, ["resourceStop"]);
clientExports.get("input").shortcuts.register({ resource: "smoke", id: "use", key: "f", label: "Use", handler() {} });
assert.strictEqual(clientExports.get("input").shortcuts.get("use", "smoke").keybind, null);

// ArcaneMP 1.18: a labelled shortcut becomes a row of the game's Controls page, dispatched by its id.
const defined = new Map();
const keybindListeners = new Map();
global.Keybinds = { define: (id, options) => defined.set(id, options), undefine: (id) => defined.delete(id), getKey: (id) => defined.get(id).key };
global.Events = { on: (name, listener) => keybindListeners.set(name, listener) };
clientExports.clear();
delete require.cache[path.resolve(__dirname, "..", "dist", "client.js")];
require(path.resolve(__dirname, "..", "dist", "client.js"));
let used = 0;
clientExports.get("input").shortcuts.register({ resource: "smoke", id: "use", key: "f", label: "Use", category: "Smoke", handler() { used++; } });
assert.deepStrictEqual(defined.get("smoke.use"), { label: "Use", category: "Smoke", key: "f" });
keybindListeners.get("keybindPressed")("smoke.use");
assert.strictEqual(used, 1);
keybindListeners.get("resourceStop")("smoke");
assert.strictEqual(defined.size, 0);
delete global.Keybinds;
assert.strictEqual(clientExports.get("position").distance({ x: 0, y: 0, z: 0 }, { x: 0, y: 3, z: 4 }), 5);

const clientBundle = fs.readFileSync(path.resolve(__dirname, "..", "dist", "client.js"), "utf8");
assert.ok(!clientBundle.includes("node:fs"));
assert.ok(!clientBundle.includes("PlayerManager"));
console.log("hmp-lib bundle contract passed");
