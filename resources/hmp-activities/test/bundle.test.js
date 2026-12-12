const assert = require("node:assert");
const path = require("node:path");

const exported = new Map();
const handlers = new Map();
const player = { id: 1, nickname: "Smoke", virtualWorld: 0, location: () => ({ areaId: "Hogwarts", regionId: "GreatHall" }), sendChat() {} };
global.Exports = { register: (name, value) => exported.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return {
        logger: { create: () => ({ info() {}, warn() {}, error() {}, debug() {} }) },
        config: { load: (_path, options) => options.defaults, env: { boolean: (_value, fallback) => fallback } },
    };
    if (name === "hmp-core") return { characters: { active: () => ({ id: 1, name: "Smoke" }) } };
    throw new Error(`Unexpected import ${name}`);
} };
global.Events = { on: (name, handler) => handlers.set(name, handler), emit() {} };
require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...exported.keys()], ["definitions", "sessions", "invitations", "status"]);
assert.ok(handlers.has("playerDisconnect"));
assert.ok(handlers.has("resourceStop"));
assert.ok(handlers.has("chatCommand"));
assert.strictEqual(exported.get("status")().state, "ready");

(async () => {
    exported.get("definitions").register({ id: "smoke:party", resource: "smoke", label: "Smoke party", minimumPlayers: 1, maximumPlayers: 4, scope: "global", exclusive: false });
    const owner = { id: 2, nickname: "Owner", virtualWorld: 0, location: player.location, sendChat() {} };
    const replies = [];
    const guest = { id: 3, nickname: "Guest", virtualWorld: 0, location: player.location, sendChat: (message) => replies.push(message) };
    const sessions = exported.get("sessions");
    const hidden = await sessions.create(owner, "smoke:party", { visibility: "private" });
    const unlisted = await sessions.create(owner, "smoke:party", { visibility: "unlisted" });
    const open = await sessions.create(owner, "smoke:party", { visibility: "public" });
    const command = async (...args) => { handlers.get("chatCommand")(guest, "", "activities", args); await new Promise((resolve) => setTimeout(resolve, 10)); };
    await command("join", hidden.id);
    await command("join", unlisted.id);
    await command("status", hidden.id);
    await command("cancel", hidden.id);
    assert.deepStrictEqual(sessions.forPlayer(guest), [], "a private or unlisted session cannot be joined from chat");
    assert.strictEqual(sessions.list().length, 3, "a session the player is not in cannot be cancelled from chat");
    assert.ok(replies.every((message) => !message.includes(hidden.title) || message.includes("not found")), "a private session's details are not shown");
    await command("join", open.id);
    assert.deepStrictEqual(sessions.forPlayer(guest).map((session) => session.id), [open.id], "a public session is still joined from chat");
    handlers.get("resourceStop")("hmp-activities");
    console.log("hmp-activities bundle contract passed");
})().catch((error) => { console.error(error); process.exit(1); });
