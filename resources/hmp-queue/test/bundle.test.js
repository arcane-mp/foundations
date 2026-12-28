const assert = require("node:assert");
const { existsSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const bundle = path.resolve(__dirname, "..", "dist", "server.js");

function load(config, players = []) {
    delete require.cache[bundle];
    const exportsMap = new Map(), handlers = new Map(), intervals = [], logs = [];
    const log = (...args) => logs.push(args.join(" "));
    const logger = { info: log, warn: log, error: log, debug: log };
    const commands = new Map();
    global.Exports = { register: (name, value) => exportsMap.set(name, value) };
    global.Imports = { get: (name) => {
        if (name !== "hmp-lib") throw new Error(`${name} is not running`);
        return {
            logger: { create: () => logger },
            config: { load: (_file, options) => ({ ...options.defaults, ...config }), env: { boolean: Boolean } },
            player: { format: (player) => `#${player.id}` },
            command: { createRouter: () => ({ register: (name, spec, handler) => commands.set(name, { spec, handler }), handle: () => false }) },
        };
    } };
    global.Events = { on: (name, handler) => handlers.set(name, handler), emit: () => undefined };
    global.PlayerManager = { getAll: () => players };
    const { setInterval: realSet, clearInterval: realClear } = global;
    global.setInterval = (handler, ms) => { intervals.push({ handler, ms }); return intervals.length; };
    global.clearInterval = (id) => { delete intervals[id - 1]; };
    try { require(bundle); } finally { global.setInterval = realSet; }
    return { exportsMap, handlers, intervals, logs, commands, end() { handlers.get("resourceStop")("hmp-queue"); global.clearInterval = realClear; } };
}

(async () => {
    const names = ["status", "players", "priorities", "conditions", "reservations", "admin"];
    const manifest = require("../package.json").mafiahub;
    assert.deepStrictEqual(manifest.exports, names);
    assert.strictEqual(manifest.clientScripts, undefined, "nothing of the queue reaches a client");

    // Off, it must not touch joins: a playerConnecting handler alone changes how the host admits.
    const off = load({ maxPlayers: 2 });
    assert.deepStrictEqual([...off.exportsMap.keys()], names);
    assert.deepStrictEqual([...off.handlers.keys()].filter((name) => name.startsWith("player")), []);
    assert.strictEqual(off.exportsMap.get("status")().state, "disabled");
    assert.strictEqual(off.intervals.length, 0);
    off.end();

    const on = load({ enabled: true, maxPlayers: 1, groupPriorities: [{ key: "admin", priority: 100 }] }, [{ id: 7, accountId: "a" }]);
    for (const name of ["playerConnecting", "playerConnect", "playerDisconnect", "resourceStop", "chatCommand", "consoleCommand"]) assert.ok(on.handlers.has(name), `no ${name} handler`);
    assert.deepStrictEqual(on.intervals.map((entry) => entry.ms), [1000]);
    assert.strictEqual(on.exportsMap.get("status")().active, 1);
    const rejected = [];
    let settled = false;
    const connection = { accountId: "b", nickname: "B", update() {}, isPending: () => !rejected.length, reject: (reason) => rejected.push(reason) };
    const answer = on.handlers.get("playerConnecting")(connection).then(() => { settled = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(settled, false, "a full server holds the join, with hmp-core missing");
    assert.strictEqual(on.exportsMap.get("players").get("b").position, 1);
    on.handlers.get("consoleCommand")("queue", ["list"]);
    assert.ok(on.logs.some((line) => line.startsWith("#1 B b")));
    assert.match(await on.commands.get("queue").spec.guard({ player: { id: 7 } }), /permission/, "no staff without hmp-core");
    on.handlers.get("playerDisconnect")({ id: 7 });
    await answer;
    assert.deepStrictEqual(rejected, []);
    on.end();
    assert.strictEqual(on.intervals.filter(Boolean).length, 0);

    const directory = mkdtempSync(path.join(tmpdir(), "hmp-queue-bundle-"));
    try {
        const stateFile = path.join(directory, "state.json");
        const waiting = (accountId) => ({ accountId, nickname: accountId, update() {}, isPending: () => true, reject() {} });
        const line = (host) => host.exportsMap.get("players").list().map((player) => player.accountId);
        const config = { enabled: true, maxPlayers: 1, stateFile };
        const before = load(config, [{ id: 7, accountId: "a" }]);
        for (const accountId of ["b", "c"]) before.handlers.get("playerConnecting")(waiting(accountId));
        before.end();
        const after = load(config, [{ id: 7, accountId: "a" }]);
        assert.strictEqual(existsSync(stateFile), false, "a kept line is used once");
        for (const accountId of ["d", "c", "b"]) after.handlers.get("playerConnecting")(waiting(accountId));
        assert.deepStrictEqual(line(after), ["b", "c", "d"]);
        after.end();
    } finally { rmSync(directory, { recursive: true, force: true }); }
    console.log("hmp-queue bundle contract passed");
})().catch((error) => { console.error(error); process.exitCode = 1; });
