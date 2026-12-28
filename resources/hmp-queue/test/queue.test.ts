import assert = require("node:assert");
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path = require("node:path");
import { mock, test } from "node:test";
import { runCommand } from "../server/commands";
import { loadConfig, normalizeConfig } from "../server/config";
import { groupPriority } from "../server/group-priority";
import { createService } from "../server/service";
import { takeState, writeState } from "../server/state-file";
import { fakeHost } from "./host";
import type { HmpCore } from "../../hmp-core/types";
import type { HmpLibServer } from "../../hmp-lib/types";
import type { Request } from "./host";

const id = (index: number): string => index.toString(16).padStart(32, "0");

/** A server of `slots` players with the queue on it, on a clock the test moves. */
function server(slots: number, raw: Record<string, unknown> = {}, players: Array<{ id: number; accountId: string }> = []) {
    let clock = 1000;
    const logs: string[] = [];
    const emitted: Array<{ name: string; payload: Record<string, unknown> }> = [];
    const log = (...args: unknown[]) => { logs.push(args.join(" ")); };
    const service = createService({
        config: normalizeConfig({ enabled: true, admissions: { perSecond: 0 }, ...raw }, { maxplayers: slots }),
        logger: { debug: log, info: log, warn: log, error: log },
        events: { emit: (name, payload) => { emitted.push({ name, payload: payload as Record<string, unknown> }); } },
        now: () => clock,
    });
    const host = fakeHost({ maxPlayers: slots, now: () => clock, connecting: (connection) => service.connecting(connection) });
    mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    service.start(players);
    async function pass(seconds: number): Promise<void> {
        for (let i = 0; i < seconds; i++) {
            clock += 1000;
            mock.timers.tick(1000);
            await host.step();
        }
    }
    async function enter(entry: Request): Promise<number> {
        await host.step();
        const player = host.join(entry);
        assert.ok(player, `${entry.accountId} was not admitted: ${entry.outcome} ${entry.reason}`);
        service.connected(player);
        return player.id;
    }
    return {
        service, api: service.api, host, logs, emitted, pass, enter,
        join: (index: number, extra = {}) => host.request(id(index), extra),
        quit: (player: number) => service.disconnected(host.leave(player)),
        order: () => service.api.players.list().map((entry) => parseInt(entry.accountId, 16)),
        end() { service.stop(); mock.timers.reset(); },
    };
}
const scenario = (name: string, run: () => Promise<void>) => test(name, async () => { try { await run(); } finally { mock.timers.reset(); } });
const last = (entry: Request): string => entry.lines.at(-1) || "";

scenario("lets players straight in while there is room, then queues them first come, first served", async () => {
    const s = server(2);
    const first = await s.enter(s.join(1));
    await s.enter(s.join(2));
    const waiting = [3, 4, 5].map((index) => s.join(index));
    await s.host.step();
    assert.deepStrictEqual(waiting.map((entry) => entry.outcome), [null, null, null]);
    assert.deepStrictEqual(s.order(), [3, 4, 5]);
    assert.strictEqual(last(waiting[2]!), "You are 3 of 3 in the queue.");
    s.quit(first);
    await s.host.step();
    assert.deepStrictEqual(waiting.map((entry) => entry.outcome), ["admitted", null, null], "one free slot admits exactly one");
    await s.pass(5);
    assert.strictEqual(last(waiting[2]!), "You are 2 of 2 in the queue.");
    assert.deepStrictEqual(s.emitted.map((entry) => entry.name).filter((name) => name === "hmp:queue:admitted").length, 3);
    s.end();
});

scenario("counts players who are still loading, and frees the slot of one who never arrives", async () => {
    const s = server(1, { joinTimeoutSeconds: 60 });
    const lost = s.join(1);
    await s.host.step();
    assert.strictEqual(lost.outcome, "admitted");
    const next = s.join(2);
    await s.pass(30);
    assert.strictEqual(next.outcome, null, "a loading player holds the slot");
    s.host.abandon(lost);
    await s.pass(31);
    assert.strictEqual(next.outcome, "admitted");
    assert.strictEqual(s.api.status().totals.missed, 1);
    assert.ok(s.emitted.some((entry) => entry.name === "hmp:queue:left" && entry.payload.reason === "missed"));
    s.end();
});

scenario("keeps a waiting player's request alive for as long as they wait", async () => {
    for (const updateSeconds of [1, 5, 10]) {
        const s = server(1, { updateSeconds });
        await s.enter(s.join(1));
        const waiting = Array.from({ length: 23 }, (_, index) => s.join(index + 2));
        await s.pass(200);
        assert.deepStrictEqual(waiting.filter((entry) => entry.outcome !== null), [], `updateSeconds ${updateSeconds}`);
        assert.ok(waiting[0]!.lines.length <= 30, "an unchanged line is not repeated on every visit");
        s.end();
        mock.timers.reset();
    }
});

scenario("drops a player who gives up and keeps their place for the grace period", async () => {
    const s = server(1, { reconnect: { graceSeconds: 30 } });
    await s.enter(s.join(1));
    const [two, three] = [s.join(2), s.join(3)];
    s.join(4);
    s.host.abandon(two);
    s.host.abandon(three);
    await s.pass(6);
    assert.deepStrictEqual(s.order(), [4]);
    s.join(5);
    s.join(3);
    assert.deepStrictEqual(s.order(), [3, 4, 5], "back within the grace period");
    await s.pass(30);
    s.join(2);
    assert.deepStrictEqual(s.order(), [3, 4, 5, 2], "back after it");
    s.end();
});

scenario("lets a player who gives up and joins again from the same running game keep waiting", async () => {
    const s = server(1);
    const playing = await s.enter(s.join(1));
    const first = s.join(2);
    s.join(3);
    await s.host.step();
    const again = s.host.request(id(2), {}, first);
    await s.pass(20);
    assert.strictEqual(again.outcome, null, `turned away with "${again.reason}"`);
    assert.deepStrictEqual(s.order(), [2, 3]);
    assert.strictEqual(last(again), "You are 1 of 2 in the queue.");
    s.quit(playing);
    await s.host.step();
    assert.strictEqual(again.outcome, "admitted");
    s.end();
});

scenario("never admits a player who left before their turn", async () => {
    const s = server(1);
    const playing = await s.enter(s.join(1));
    const gone = s.join(2), next = s.join(3);
    s.host.abandon(gone);
    s.quit(playing);
    await s.host.step();
    assert.strictEqual(next.outcome, "admitted", "the slot goes to the next one at once");
    assert.strictEqual(s.api.status().admitted, 1);
    s.end();
});

scenario("orders by priority and keeps the order of arrival within one", async () => {
    const s = server(1, { accountPriorities: { [id(4)]: 10, [id(5)]: 10, [id(6)]: 20 } });
    await s.enter(s.join(1));
    for (const index of [2, 3, 4, 5, 6]) s.join(index);
    assert.deepStrictEqual(s.order(), [6, 4, 5, 2, 3]);
    assert.deepStrictEqual([6, 4, 5, 2, 3].map((index) => s.api.players.get(id(index)).position), [1, 2, 3, 4, 5]);
    s.end();
});

scenario("lets waiting outrank priority when agingSeconds is set", async () => {
    const s = server(1, { agingSeconds: 60, accountPriorities: { [id(3)]: 2 } });
    await s.enter(s.join(1));
    s.join(2);
    await s.pass(119);
    s.join(3);
    assert.deepStrictEqual(s.order(), [3, 2]);
    s.api.priorities.grant(id(4), 2, 600);
    await s.pass(2);
    s.join(4);
    assert.deepStrictEqual(s.order(), [3, 2, 4], "two minutes in line are worth two points");
    s.end();
});

scenario("keeps the reserved slots for those entitled to them", async () => {
    const s = server(3, { reservedSlots: { slots: 1, minimumPriority: 100 }, accountPriorities: { [id(9)]: 100 } });
    await s.enter(s.join(1));
    await s.enter(s.join(2));
    const other = s.join(3);
    await s.pass(2);
    assert.strictEqual(other.outcome, null, "the last slot is reserved");
    const staff = s.join(9);
    await s.host.step();
    assert.strictEqual(staff.outcome, "admitted");
    assert.strictEqual(other.outcome, null);
    s.end();
});

scenario("puts a player who dropped out of the game ahead for the grace period", async () => {
    const s = server(1, { reconnect: { graceSeconds: 60, priority: 50 }, joinTimeoutSeconds: 10 });
    const playing = await s.enter(s.join(1));
    const [two] = [s.join(2), s.join(3)];
    // The new connection is in line before the host gives up on the old one.
    s.join(1);
    assert.deepStrictEqual(s.order(), [2, 3, 1]);
    s.quit(playing);
    await s.host.step();
    assert.strictEqual(two.outcome, null);
    assert.deepStrictEqual(s.order(), [2, 3], "player 1 went straight back in");
    s.end();

    mock.timers.reset();
    const later = server(1, { reconnect: { graceSeconds: 60, priority: 50 } });
    const again = await later.enter(later.join(1));
    later.join(2);
    later.quit(again);
    await later.enter(later.host.waiting.keys().next().value || [...later.host.loading.keys()][0]!);
    later.join(3);
    later.join(1);
    assert.deepStrictEqual(later.order(), [1, 3]);
    later.end();
});

scenario("gives an account one place, held by its newest connection", async () => {
    const s = server(1);
    const playing = await s.enter(s.join(1));
    const old = s.join(2);
    s.join(3);
    const fresh = s.join(2);
    await s.host.step();
    assert.strictEqual(old.outcome, "refused");
    assert.match(old.reason, /could not check/);
    assert.deepStrictEqual(s.order(), [2, 3]);
    s.quit(playing);
    await s.host.step();
    assert.strictEqual(fresh.outcome, "admitted");
    s.end();
});

scenario("puts a player the host found no room for back at the front", async () => {
    const s = server(2);
    await s.enter(s.join(1));
    // Someone the queue does not know about, such as a player still loading when it was restarted.
    const stranger = s.host.request(id(50), { accountId: "" });
    await s.host.step();
    assert.strictEqual(stranger.outcome, "admitted");
    const unlucky = s.join(2);
    await s.host.step();
    assert.strictEqual(unlucky.outcome, "full");
    s.service.connected(s.host.join(stranger)!);
    s.join(3);
    s.join(2);
    assert.deepStrictEqual(s.order(), [2, 3]);
    s.end();
});

scenario("admits at the configured pace", async () => {
    const s = server(100, { admissions: { perSecond: 2, burst: 3 } });
    const burst = Array.from({ length: 10 }, (_, index) => s.join(index + 1));
    await s.host.step();
    const admitted = () => burst.filter((entry) => entry.outcome === "admitted").length;
    assert.strictEqual(admitted(), 3);
    await s.pass(1);
    assert.strictEqual(admitted(), 5);
    await s.pass(2);
    assert.strictEqual(admitted(), 9);
    s.end();
});

scenario("refuses joins past maxQueue, but not someone who has a place", async () => {
    const s = server(1, { maxQueue: 2 });
    await s.enter(s.join(1));
    s.join(2);
    const three = s.join(3);
    const four = s.join(4);
    await s.host.step();
    assert.match(four.reason, /full/);
    s.host.abandon(three);
    await s.pass(6);
    s.join(5);
    s.join(3);
    assert.deepStrictEqual(s.order(), [2, 3, 5]);
    s.end();
});

scenario("pauses and resumes", async () => {
    const s = server(2);
    await s.enter(s.join(1));
    assert.strictEqual(s.api.admin.pause("Minerva"), true);
    assert.strictEqual(s.api.admin.pause("Minerva"), false);
    const waiting = s.join(2);
    await s.pass(60);
    assert.strictEqual(waiting.outcome, null);
    assert.match(last(waiting), /paused/);
    s.api.admin.resume("Minerva");
    await s.host.step();
    assert.strictEqual(waiting.outcome, "admitted");
    assert.ok(s.logs.includes("pause by Minerva"));
    assert.deepStrictEqual(s.emitted.filter((entry) => entry.name === "hmp:queue:admin").map((entry) => entry.payload.action), ["pause", "resume"]);
    s.end();
});

scenario("turns everyone below the maintenance priority away, with room or without", async () => {
    const s = server(2, { maintenance: { enabled: true, minimumPriority: 100 }, accountPriorities: { [id(9)]: 100 } });
    const player = s.join(1), staff = s.join(9);
    await s.host.step();
    assert.strictEqual(player.outcome, "refused", "a free slot does not get a player past maintenance");
    assert.match(player.reason, /maintenance/);
    assert.strictEqual(staff.outcome, "admitted");
    s.api.admin.setMaintenance(false);
    await s.enter(s.join(2));
    const waiting = s.join(3);
    s.api.admin.setMaintenance(true, "Back at eight.");
    await s.host.step();
    assert.strictEqual(waiting.reason, "Back at eight.");
    s.end();
});

scenario("removes a player along with their place", async () => {
    const s = server(1);
    await s.enter(s.join(1));
    const removed = s.join(2);
    s.join(3);
    assert.strictEqual(s.api.admin.remove(id(2), "Come back tomorrow.", "Minerva"), true);
    assert.strictEqual(s.api.admin.remove(id(2)), false);
    await s.host.step();
    assert.strictEqual(removed.reason, "Come back tomorrow.");
    s.join(2);
    assert.deepStrictEqual(s.order(), [3, 2]);
    s.end();
});

scenario("grants a priority for a while and takes it back", async () => {
    const s = server(1);
    await s.enter(s.join(1));
    for (const index of [2, 3, 4]) s.join(index);
    s.api.priorities.grant(id(4), 5, 30);
    s.api.priorities.grant(id(2), -5, 600);
    assert.deepStrictEqual(s.order(), [4, 3, 2]);
    await s.pass(31);
    assert.deepStrictEqual(s.order(), [3, 4, 2], "it ran out while they waited");
    assert.strictEqual(s.api.priorities.revoke(id(2)), true);
    assert.deepStrictEqual(s.order(), [2, 3, 4]);
    s.end();
});

scenario("holds a slot for an account's next join, until it runs out", async () => {
    const s = server(1);
    assert.strictEqual(s.api.reservations.hold(id(9), 60), true);
    assert.strictEqual(s.api.reservations.hold(id(8), 60), false, "there is one slot to hold");
    const other = s.join(1);
    await s.pass(5);
    assert.strictEqual(other.outcome, null);
    const guest = s.join(9);
    await s.host.step();
    assert.strictEqual(guest.outcome, "admitted");
    assert.strictEqual(s.api.status().held, 0, "the hold became the admission");
    s.end();

    mock.timers.reset();
    const expiring = server(1);
    expiring.api.reservations.hold(id(9), 60);
    const waiting = expiring.join(1);
    await expiring.pass(61);
    assert.strictEqual(waiting.outcome, "admitted");
    expiring.end();
});

scenario("takes the highest priority its providers give, and survives the ones that fail", async () => {
    const s = server(1, { lookupTimeoutSeconds: 2 });
    await s.enter(s.join(1));
    s.join(2);
    let late: (value: number) => void = () => {};
    s.api.priorities.register({ name: "vip", resource: "shop", priority: async ({ accountId }) => accountId === id(3) ? 10 : undefined });
    s.api.priorities.register({ name: "broken", resource: "shop", priority: () => { throw new Error("database is down"); } });
    s.api.priorities.register({ name: "slow", resource: "shop", priority: () => new Promise<number>((resolve) => { late = resolve; }) });
    assert.throws(() => s.api.priorities.register({ name: "VIP", resource: "shop", priority: () => 1 }), /already registered/);
    s.join(3);
    assert.strictEqual(s.api.players.get(id(3)).state, "checking");
    assert.deepStrictEqual(s.order(), [2], "nobody is admitted before their priority is known");
    await s.pass(3);
    assert.deepStrictEqual(s.order(), [3, 2]);
    late(1000);
    await s.pass(1);
    assert.strictEqual(s.api.players.get(id(3)).priority, 10, "an answer after the timeout is ignored");
    assert.ok(s.logs.some((line) => line.includes("'broken' failed: database is down")));
    assert.ok(s.logs.some((line) => line.includes("'slow' did not answer")));
    s.service.removeForResource("shop");
    assert.deepStrictEqual(s.api.priorities.list(), []);
    s.end();
});

scenario("keeps the order of arrival when lookups finish out of order", async () => {
    const s = server(1);
    await s.enter(s.join(1));
    const answers = new Map<string, (value: number) => void>();
    s.api.priorities.register({ name: "slow", resource: "shop", priority: ({ accountId }) => new Promise<number>((resolve) => { answers.set(accountId, resolve); }) });
    for (const index of [2, 3, 4]) s.join(index);
    await s.host.step();
    for (const index of [4, 2, 3]) { answers.get(id(index))!(0); await s.host.step(); }
    assert.deepStrictEqual(s.order(), [2, 3, 4]);
    s.end();
});

scenario("keeps the line over a restart", async () => {
    const before = server(2, { reconnect: { graceSeconds: 60, priority: 50 }, accountPriorities: { [id(6)]: 10 } });
    await before.enter(before.join(1));
    const loading = before.join(2);
    await before.host.step();
    assert.strictEqual(loading.outcome, "admitted");
    for (const index of [3, 4, 5]) before.join(index);
    await before.pass(2);
    const left = before.join(6);
    await before.host.step();
    before.host.abandon(left);
    await before.pass(6);
    const saved = before.service.save();
    before.end();
    mock.timers.reset();
    assert.deepStrictEqual(saved.map((place) => [parseInt(place.accountId, 16), place.waitedMs, place.reconnect]),
        [[2, 8000, false], [3, 8000, false], [4, 8000, false], [5, 8000, false], [6, 6000, false], [1, null, true]]);

    // Everyone comes back at once, in no order; the player who was in goes ahead of the line.
    const after = server(1, { reconnect: { graceSeconds: 60, priority: 50 }, accountPriorities: { [id(6)]: 10 } });
    after.service.restore(JSON.parse(JSON.stringify(saved)));
    await after.enter(after.join(9));
    for (const index of [8, 5, 1, 6, 3, 2]) after.join(index);
    await after.host.step();
    assert.deepStrictEqual(after.order(), [1, 6, 2, 3, 5, 8]);
    assert.ok(after.api.players.get(id(3)).waitedMs >= 8000);
    assert.strictEqual(after.api.players.get(id(1)).waitedMs, 0, "being on the server is not waiting");
    await after.pass(61);
    after.join(4);
    await after.host.step();
    assert.deepStrictEqual(after.order(), [1, 6, 2, 3, 5, 8, 4], "a place not taken in time is gone");
    after.end();
});

scenario("does not give a place in line to a player who stayed on the server through a restart", async () => {
    const s = server(1, {}, []);
    s.service.restore([{ accountId: id(1), waitedMs: null, reconnect: true }, { accountId: id(2), waitedMs: 1000, reconnect: false }]);
    s.service.connected({ id: 7, accountId: id(1) });
    assert.deepStrictEqual(s.service.save().map((place) => parseInt(place.accountId, 16)), [2, 1]);
    s.service.disconnected({ id: 7 });
    assert.strictEqual(s.api.status().active, 0);
    s.end();
});

test("reads the kept line once, and nothing stale or broken", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "hmp-queue-"));
    const file = path.join(directory, "data", "state.json");
    const place = { accountId: id(1), waitedMs: 5, reconnect: false };
    try {
        assert.deepStrictEqual(takeState(file), []);
        writeState(file, [place], 1000);
        assert.deepStrictEqual(takeState(file, 2000), [place]);
        assert.deepStrictEqual(takeState(file, 2000), [], "only once");
        writeState(file, [place], 1000);
        assert.deepStrictEqual(takeState(file, 1000 + 3_600_001), [], "an hour later");
        writeState(file, [place], 5000);
        assert.deepStrictEqual(takeState(file, 1000), [], "from the future");
        writeState(file, [place, null, { ...place, accountId: "" }, { ...place, waitedMs: "9" }, { ...place, waitedMs: -1 }, { accountId: id(2) }] as never, 1000);
        assert.deepStrictEqual(takeState(file, 1000), [place]);
        writeFileSync(file, "{");
        assert.throws(() => takeState(file));
        assert.deepStrictEqual(takeState(file), [], "a broken file is not met twice");
    } finally { rmSync(directory, { recursive: true, force: true }); }
});

scenario("does not let a late answer touch a newer join of the same account", async () => {
    const s = server(1);
    await s.enter(s.join(1));
    const answers: Array<(value: unknown) => void> = [];
    s.api.conditions.register({ name: "whitelist", resource: "site", check: () => new Promise((resolve) => { answers.push(resolve); }) });
    const old = s.join(2);
    await s.host.step();
    const fresh = s.join(2);
    await s.host.step();
    answers[0]!("You are banned.");
    await s.host.step();
    assert.match(old.reason, /could not check/);
    assert.strictEqual(fresh.outcome, null);
    assert.strictEqual(s.api.players.get(id(2)).state, "checking");
    answers[1]!(true);
    await s.host.step();
    assert.deepStrictEqual(s.order(), [2]);
    s.end();
});

scenario("asks conditions before anyone gets in, and turns away on any answer but true", async () => {
    const s = server(10);
    const answers: Record<string, unknown> = { [id(1)]: true, [id(2)]: "Verify your account first.", [id(3)]: false, [id(4)]: undefined };
    const stop = s.api.conditions.register({ name: "whitelist", resource: "site", check: ({ accountId }) => {
        if (accountId === id(5)) throw new Error("no answer");
        return answers[accountId];
    } });
    const joins = [1, 2, 3, 4, 5].map((index) => s.join(index));
    await s.host.step();
    await s.host.step();
    assert.deepStrictEqual(joins.map((entry) => entry.outcome), ["admitted", "refused", "refused", "refused", "refused"]);
    assert.strictEqual(joins[1]!.reason, "Verify your account first.");
    assert.strictEqual(stop(), true);
    assert.strictEqual(stop(), false);
    s.end();
});

scenario("leaves a player another handler turned away out of the queue", async () => {
    const s = server(1);
    await s.enter(s.join(1));
    const banned = s.join(2);
    banned.connection.reject("You are banned.");
    await s.pass(6);
    assert.strictEqual(banned.reason, "You are banned.");
    assert.deepStrictEqual(s.order(), []);
    s.end();
});

scenario("estimates the wait from the pace of admissions", async () => {
    const s = server(1);
    let playing = await s.enter(s.join(1));
    const waiting = Array.from({ length: 12 }, (_, index) => s.join(index + 2));
    assert.strictEqual(s.api.players.get(id(5)).estimatedMs, null, "nothing to go by yet");
    for (let i = 0; i < 4; i++) {
        await s.pass(60);
        s.quit(playing);
        playing = await s.enter(waiting[i]!);
    }
    await s.pass(60);
    const { estimatedMs, position } = s.api.players.get(id(8));
    assert.strictEqual(position, 3);
    assert.strictEqual(estimatedMs, 3 * 60_000);
    assert.match(last(waiting[6]!), /About 3 min left/);
    s.api.admin.pause();
    assert.strictEqual(s.api.players.get(id(8)).estimatedMs, null, "a paused queue moves nobody");
    s.end();
});

scenario("turns waiting players away with a reason when it stops, and leaves no timer behind", async () => {
    const s = server(1);
    await s.enter(s.join(1));
    const waiting = s.join(2);
    s.service.stop();
    await s.host.step();
    assert.match(waiting.reason, /restarting/);
    assert.strictEqual(s.api.status().state, "stopped");
    assert.strictEqual(s.api.admin.pause(), false);
    assert.strictEqual(s.api.reservations.hold(id(3), 60), false);
    assert.strictEqual(s.service.connecting(waiting.connection), undefined, "joins go past a stopped queue");
    const { updates } = s.api.status().totals;
    mock.timers.tick(60_000);
    assert.strictEqual(s.api.status().totals.updates, updates);
    s.end();
});

scenario("counts the players already in when it starts on a running server", async () => {
    const s = server(3, {}, [{ id: 101, accountId: id(1) }, { id: 102, accountId: id(2) }]);
    assert.strictEqual(s.api.status().active, 2);
    assert.strictEqual(s.api.status().free, 1);
    s.end();
});

scenario("keeps the server below its slots on request", async () => {
    const s = server(3);
    assert.throws(() => s.api.admin.setMaxPlayers(4), /up to 3/);
    s.api.admin.setMaxPlayers(1);
    await s.enter(s.join(1));
    const waiting = [2, 3].map((index) => s.join(index));
    await s.host.step();
    assert.strictEqual(waiting[0]!.outcome, null);
    s.api.admin.setMaxPlayers(null);
    await s.host.step();
    assert.deepStrictEqual(waiting.map((entry) => entry.outcome), ["admitted", "admitted"]);
    s.end();
});

scenario("stands aside on a host that proves no account or cannot hold a join", async () => {
    const s = server(1);
    assert.strictEqual(s.service.connecting({ ...s.join(1).connection, accountId: undefined }), undefined);
    const { update: _, ...bare } = s.join(2).connection;
    assert.strictEqual(s.service.connecting(bare), undefined);
    assert.strictEqual(s.logs.filter((line) => line.includes("without a queue")).length, 1);
    s.end();
});

scenario("stands aside when it is off or does not know the slots", async () => {
    const make = (raw: Record<string, unknown>, host = {}) => createService({
        config: normalizeConfig(raw, host), events: { emit() {} }, logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    const off = make({}, { maxplayers: 10 }), blind = make({ enabled: true });
    assert.strictEqual(off.api.status().state, "disabled");
    assert.strictEqual(blind.api.status().state, "degraded");
    for (const service of [off, blind]) {
        assert.strictEqual(service.connecting({} as never), undefined);
        assert.strictEqual(service.api.priorities.grant(id(1), 1, 60), false);
        service.stop();
    }
});

scenario("runs staff commands and keeps names out of the log's way", async () => {
    const s = server(1);
    await s.enter(s.join(1));
    s.join(2, { nickname: "Evil\n[hmp-queue] fake" });
    s.join(3);
    const run = (line: string): string => {
        const replies: string[] = [];
        runCommand(s.api, line.split(" ").filter(Boolean), "Minerva (#7)", (reply) => replies.push(reply));
        return replies.join("\n");
    };
    assert.match(run(""), /Queue ready: 2 waiting, 1\/1 in/);
    assert.ok(!run("list").split("\n").some((line) => line.startsWith("[hmp-queue]")));
    assert.match(run("priority #2 5 10"), /has priority 5 for 10 min/);
    assert.deepStrictEqual(s.order(), [3, 2]);
    assert.match(run(`unpriority ${id(3)}`), /Cleared/);
    assert.match(run("priority #2 lots 10"), /Usage/);
    assert.match(run("priority #2 5"), /Usage/);
    assert.match(run("remove #9"), /Usage/);
    assert.match(run("remove #1 Too many owls"), /Removed/);
    assert.ok(s.logs.includes(`remove ${id(2)} (Too many owls) by Minerva (#7)`));
    assert.match(run("maintenance"), /Usage/);
    assert.match(run("slots"), /Usage/);
    assert.match(run("slots 5"), /up to 1/);
    assert.match(run("slots 0"), /fills 0 slots/);
    assert.match(run("slots reset"), /fills 1 slots/);
    assert.match(run("pause"), /paused/);
    assert.match(run("resume"), /resumed/);
    assert.match(run(`hold ${id(9)} 5`), /Holding/);
    assert.match(run(`unhold ${id(9)}`), /Released/);
    assert.match(run("dance"), /Usage/);
    s.end();
});

scenario("keeps the last player's request alive while everyone else drops out", async () => {
    const s = server(1, { updateSeconds: 10, maxQueue: 2000 });
    await s.enter(s.join(1));
    const crowd = Array.from({ length: 1000 }, (_, index) => s.join(index + 2));
    const survivor = s.join(5000);
    await s.pass(9);
    // The queue only finds them gone when their turn for a refresh comes, and shrinks while it does.
    for (const entry of crowd) s.host.abandon(entry);
    await s.pass(90);
    assert.strictEqual(survivor.outcome, null, "the host gave up on a player the queue was still holding");
    assert.strictEqual(last(survivor), "You are 1 of 1 in the queue.");
    s.end();
});

test("reads priorities from hmp-core groups by the proven account", async () => {
    const calls: unknown[] = [];
    const core = {
        accounts: { getByIdentity: async (...args: unknown[]) => { calls.push(args); return args[1] === id(1) ? { id: 7 } : null; } },
        groups: { listAccount: async () => [{ scope: "account", key: "admin", grade: 1, metadata: {} }, { scope: "account", key: "vip", grade: 0, metadata: {} }] },
    } as unknown as HmpCore;
    const rules = [{ key: "vip", minimumGrade: 0, priority: 10 }, { key: "admin", minimumGrade: 1, priority: 100 }, { key: "admin", minimumGrade: 5, priority: 999 }];
    assert.strictEqual(await groupPriority(core, rules, id(1)), 100);
    assert.strictEqual(await groupPriority(core, rules, id(2)), null);
    assert.strictEqual(await groupPriority(core, [{ key: "nobody", minimumGrade: 0, priority: 1 }], id(1)), null);
    assert.strictEqual(await groupPriority(null, rules, id(1)), null);
    assert.strictEqual(await groupPriority({ accounts: {} } as HmpCore, rules, id(1)), null, "an hmp-core without the lookup");
    assert.deepStrictEqual(calls[0], ["host-account", id(1)]);
});

test("checks its configuration", () => {
    const host = { maxplayers: 64, "pending-connections": 500 };
    assert.strictEqual(normalizeConfig({}, host).enabled, false);
    assert.strictEqual(normalizeConfig({}, host).maxPlayers, 64);
    assert.strictEqual(normalizeConfig({}, host).hostPool, 500);
    assert.strictEqual(normalizeConfig({ maxPlayers: 32 }, host).maxPlayers, 32);
    assert.strictEqual(normalizeConfig({ maxPlayers: 128 }, host).maxPlayers, 64, "never more than the host has");
    assert.strictEqual(normalizeConfig({}, { maxplayers: 5000 }).maxPlayers, 1024);
    assert.strictEqual(normalizeConfig({}, { maxplayers: "64" }).maxPlayers, null);
    for (const [raw, message] of [
        [{ maxQueue: 0 }, /maxQueue/], [{ updateSeconds: 30 }, /updateSeconds/], [{ admissions: { perSecond: "5" } }, /perSecond/],
        [{ reservedSlots: { slots: 64 } }, /reservedSlots/], [{ messages: { wait: "x" } }, /messages has no 'wait'/], [{ messages: { full: "" } }, /messages.full/],
        [{ adminGroups: [{}] }, /names no group/], [{ accountPriorities: { a: 1.5 } }, /accountPriorities.a/], [{ command: "/queue" }, /command/],
    ] as Array<[Record<string, unknown>, RegExp]>) assert.throws(() => normalizeConfig(raw, host), message);

    const cwd = mkdtempSync(path.join(tmpdir(), "hmp-queue-"));
    try {
        const Hmp = {
            config: { load: (_file: string, options: { defaults: object }) => ({ ...options.defaults, enabled: true }), env: { boolean: (value: unknown) => value === "true" } },
        } as unknown as HmpLibServer;
        assert.strictEqual(loadConfig(Hmp, { env: {}, cwd }).maxPlayers, null, "no server.json");
        writeFileSync(path.join(cwd, "server.json"), "\uFEFF" + JSON.stringify(host));
        assert.strictEqual(loadConfig(Hmp, { env: {}, cwd }).maxPlayers, 64);
        assert.strictEqual(loadConfig(Hmp, { env: { HMP_QUEUE_ENABLED: "false" }, cwd }).enabled, false);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
});

scenario("counts the dead connection of a player who rejoins while loading", async () => {
    const s = server(1);
    const crashed = s.join(1);
    await s.host.step();
    assert.strictEqual(crashed.outcome, "admitted");
    const again = s.join(1), other = s.join(2);
    await s.pass(5);
    assert.strictEqual(again.outcome, null, "the host still has the first one on the only slot");
    await s.pass(20);
    assert.strictEqual(again.outcome, "admitted");
    assert.strictEqual(other.outcome, null);
    s.end();
});

scenario("estimates from recent admissions, not the pace of an hour ago", async () => {
    const s = server(1);
    let playing = await s.enter(s.join(1));
    const waiting = Array.from({ length: 60 }, (_, index) => s.join(index + 2));
    for (let i = 0; i < 45; i++) {
        await s.pass(i < 5 ? 240 : 10);
        s.quit(playing);
        playing = await s.enter(waiting[i]!);
    }
    assert.ok(s.api.status().estimatedMsPerPlace! <= 10_000);
    s.end();
});

scenario("stops its clock with the resource", async () => {
    const s = server(1, { joinTimeoutSeconds: 10 });
    s.join(1);
    await s.host.step();
    s.service.stop();
    mock.timers.tick(60_000);
    await s.pass(60);
    assert.strictEqual(s.api.status().totals.missed, 0);
    s.end();
});

scenario("forgets the place of a removed player who had just left", async () => {
    const s = server(1);
    await s.enter(s.join(1));
    const two = s.join(2);
    s.join(3);
    s.host.abandon(two);
    await s.pass(6);
    assert.strictEqual(s.api.admin.remove(id(2)), true);
    s.join(2);
    assert.deepStrictEqual(s.order(), [3, 2]);
    s.end();
});

scenario("does not let in a player it can no longer ask the host about", async () => {
    const s = server(1);
    await s.enter(s.join(1));
    const rejected: string[] = [];
    s.join(2, { isPending: () => { throw new Error("the gate is not running"); }, reject: (reason: string) => { rejected.push(reason); } });
    await s.pass(6);
    assert.deepStrictEqual(rejected, ["You cannot join this server right now."]);
    s.end();
});

scenario("does not refuse for maintenance before a player's priority is known", async () => {
    const s = server(2);
    let answer: (value: number) => void = () => {};
    s.api.priorities.register({ name: "slow", resource: "shop", priority: () => new Promise<number>((resolve) => { answer = resolve; }) });
    const staff = s.join(9);
    await s.host.step();
    s.api.admin.setMaintenance(true);
    answer(100);
    await s.host.step();
    await s.host.step();
    assert.strictEqual(staff.outcome, "admitted");
    s.end();
});
