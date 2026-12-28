import assert = require("node:assert");
import { mock, test } from "node:test";
import { normalizeConfig } from "../server/config";
import { OrderedList } from "../server/ordered-list";
import { createQueue } from "../server/queue";
import { createService } from "../server/service";
import { fakeHost } from "./host";
import { createReference } from "./reference";
import type { Entry, QueueSettings } from "../server/queue";
import type { Request } from "./host";

/** Raise for a longer run: `HMP_QUEUE_STEPS=2000000 npx tsx test/model.test.ts`. */
const STEPS = Number(process.env.HMP_QUEUE_STEPS) || 60_000;
const SEEDS = Number(process.env.HMP_QUEUE_SEEDS) || 12;

function random(seed: number) {
    let state = seed >>> 0;
    const next = (): number => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
    return { next, below: (limit: number) => Math.floor(next() * limit), pick: <T>(values: ReadonlyArray<T>): T => values[Math.floor(next() * values.length)]! };
}

const counted = new Map<string, number>();

function compare(seed: number, steps: number): void {
    const { below, pick, next } = random(seed);
    const settings: QueueSettings = {
        maxPlayers: 1 + below(12), reservedSlots: below(3), reservedPriority: 5, agingMs: pick([0, 0, 5000, 30_000]), graceMs: pick([0, 20_000, 60_000]),
        reconnectPriority: pick([0, 3, 6]), joinTimeoutMs: 15_000, perSecond: pick([0, 0, 1, 4]), burst: 1 + below(4),
    };
    let clock = 0, serials = 0, playerIds = 0;
    const dead = new Set<number>();
    const log: string[] = [];
    let admitted: Array<Entry<number>> = [];
    const live = new Map<number, Entry<number>>();
    /** Entries that left or were replaced; whoever still holds one must not get anywhere with it. */
    const stale: Array<Entry<number>> = [];
    const retire = (entry: Entry<number>): void => { live.delete(entry.ticket); stale.push(entry); if (stale.length > 10) stale.shift(); };
    const players: Array<{ id: number; key: string }> = [];
    const keys = Array.from({ length: 8 + below(40) }, (_, index) => `a${index}`);
    const queue = createQueue<number>({
        settings, now: () => clock, alive: (entry) => !dead.has(entry.ticket),
        admitted(entry) {
            const counts = queue.counts();
            assert.ok(counts.active + counts.admitted <= counts.maxPlayers, "a slot was given out twice");
            assert.ok(live.delete(entry.ticket), "an entry was admitted twice, or after it left");
            assert.strictEqual(queue.get(entry.key), undefined);
            admitted.push(entry);
            log.push(`admit ${entry.ticket}`);
        },
        gone(entry) { live.delete(entry.ticket); log.push(`gone ${entry.ticket}`); },
    });
    const model = createReference(settings, () => clock, (serial) => !dead.has(serial));

    const actions: Array<[weight: number, name: string, run: () => void]> = [
        [24, "join", () => {
            const key = pick(keys), serial = ++serials;
            const { entry, replaced } = queue.join(key, serial);
            if (replaced) retire(replaced);
            live.set(serial, entry);
            model.join(key, serial);
            if (next() < 0.7) { const base = below(8) - 1; if (queue.rate(entry, base)) queue.ready(entry); model.ready(serial, base); }
        }],
        // A lookup's answer, for an entry that may have left or been replaced by now.
        [10, "delayed callback", () => {
            const entry = pick([...live.values(), ...admitted, ...stale]);
            if (!entry) return;
            const base = below(8);
            if (queue.rate(entry, base)) queue.ready(entry);
            model.ready(entry.ticket, base);
        }],
        [6, "leave", () => { const entry = pick([...live.values(), ...stale]); if (!entry) return; const forget = next() < 0.2; queue.leave(entry, forget); if (live.has(entry.ticket)) retire(entry); model.leave(entry.ticket, forget); }],
        [4, "die unnoticed", () => { const entry = pick([...live.values()]); if (entry) dead.add(entry.ticket); }],
        [16, "connect", () => {
            const entry = pick(admitted);
            if (!entry) return;
            admitted = admitted.filter((other) => other !== entry);
            if (next() < 0.1) return; // Lost while loading.
            const player = { id: ++playerIds, key: entry.key };
            players.push(player);
            queue.connected(player.id, player.key);
            model.connected(player.id, player.key);
        }],
        [14, "disconnect", () => { const player = pick(players); if (!player) return; players.splice(players.indexOf(player), 1); queue.disconnected(player.id); model.disconnected(player.id); }],
        [14, "time", () => {
            clock += pick([1, 250, 1000, 1000, 7000]);
            if (next() < 0.7) { queue.expire(); model.expire(); }
            queue.admit(); model.admit();
        }],
        [3, "grant", () => { const key = pick(keys), priority = below(12) - 3, ms = 1 + below(40_000); queue.grant(key, priority, ms); model.grant(key, priority, ms); }],
        [1, "revoke", () => { const key = pick(keys); queue.revoke(key); model.revoke(key); }],
        [2, "hold", () => { const key = pick(keys), ms = 1 + below(30_000); queue.hold(key, ms); model.hold(key, ms); }],
        [1, "release hold", () => { const key = pick(keys); queue.releaseHold(key); model.releaseHold(key); }],
        [2, "capacity", () => { const slots = below(14); queue.setMaxPlayers(slots); model.setMaxPlayers(slots); }],
        [2, "pause", () => { const paused = next() < 0.4; queue.setPaused(paused); model.setPaused(paused); }],
        [1, "visit", () => queue.visit(1 + below(5), pick([0, 5000, Infinity]), (entry) => assert.strictEqual(queue.get(entry.key), entry))],
    ];
    const total = actions.reduce((sum, [weight]) => sum + weight, 0);
    for (let step = 0; step < steps; step++) {
        let roll = next() * total;
        const action = actions.find(([weight]) => (roll -= weight) < 0) || actions[0]!;
        action[2]();
        counted.set(action[1], (counted.get(action[1]) || 0) + 1);
        try {
            assert.deepStrictEqual(log, model.log);
            log.length = 0;
            model.log.length = 0;
            const line = queue.list(0, 1000);
            assert.deepStrictEqual(line.map((entry) => entry.ticket), model.line());
            const { waiting, active, admitted: loading, held, places, grants } = queue.counts();
            assert.deepStrictEqual({ waiting, active, admitted: loading, held, places, grants }, model.counts());
            assert.strictEqual(queue.free(), model.free());
            if (line.length) {
                const at = below(line.length);
                assert.strictEqual(queue.position(line[at]!), at + 1);
                assert.deepStrictEqual(queue.list(at, 3), line.slice(at, at + 3));
            }
            assert.strictEqual(new Set(queue.entries().map((entry) => entry.key)).size, waiting);
        } catch (error) {
            throw new Error(`seed ${seed}, step ${step}, after '${action[1]}': ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}

test(`matches the reference queue over ${STEPS} random steps`, () => {
    for (let seed = 1; seed <= SEEDS; seed++) compare(seed, Math.ceil(STEPS / SEEDS));
    console.log(`# ${[...counted].map(([name, count]) => `${name} ${count}`).join(", ")}`);
});

test("keeps thousands of entries in order across chunks", () => {
    const { below, next } = random(7);
    const list = new OrderedList<{ weight: number; sequence: number }>();
    let plain: Array<{ weight: number; sequence: number }> = [];
    for (let sequence = 0; sequence < 6000; sequence++) {
        const entry = { weight: below(4), sequence };
        list.add(entry);
        plain.push(entry);
    }
    plain.sort((a, b) => b.weight - a.weight || a.sequence - b.sequence);
    const check = (): void => {
        assert.strictEqual(list.size, plain.length);
        assert.strictEqual(list.first(), plain[0]);
        assert.deepStrictEqual(list.slice(0, plain.length), plain);
        for (let i = 0; i < 200 && plain.length; i++) { const at = below(plain.length); assert.strictEqual(list.rank(plain[at]!), at); }
    };
    check();
    assert.strictEqual(list.remove({ weight: 2, sequence: 3.5 }), false, "an entry that is not in the list");
    check();
    while (plain.length) {
        plain = plain.filter((entry) => next() < 0.6 || !list.remove(entry));
        if (plain.length < 20) { for (const entry of plain) assert.strictEqual(list.remove(entry), true); plain = []; }
        check();
    }
    assert.strictEqual(list.remove({ weight: 1, sequence: 1 }), false);
});

test("drops kept places as they run out, also when one was kept again", () => {
    let clock = 0;
    const queue = createQueue<number>({
        settings: {
            maxPlayers: 5, reservedSlots: 0, reservedPriority: 100, agingMs: 0, graceMs: 10_000, reconnectPriority: 50,
            joinTimeoutMs: 15_000, perSecond: 0, burst: 1,
        },
        now: () => clock, alive: () => true, admitted() {}, gone() {},
    });
    // The first account is on the server twice, as after a crash.
    for (const [id, key] of [[1, "a"], [2, "b"], [3, "a"]] as const) queue.connected(id, key);
    for (const id of [1, 2, 3]) { queue.disconnected(id); clock += 4000; }
    assert.strictEqual(queue.counts().places, 2);
    clock = 14_000;
    queue.expire();
    assert.strictEqual(queue.counts().places, 1, "the second account's place outlived its time");
    assert.ok(queue.hasPlace("a"));
    clock = 18_000;
    queue.expire();
    assert.strictEqual(queue.counts().places, 0);
});

test("answers every join once and never sends the host more players than it has room for", async () => {
    const steps = Math.ceil(STEPS / 20 / 4);
    for (let seed = 101; seed <= 104; seed++) {
        const { below, pick, next } = random(seed);
        const slots = 2 + below(6);
        let clock = 0;
        const answers: Array<() => void> = [];
        const requests: Request[] = [];
        const latest = new Map<string, Request>();
        const create = () => {
            const service = createService({
                config: normalizeConfig({
                    enabled: true, admissions: { perSecond: pick([0, 2]) }, joinTimeoutSeconds: 60, maxQueue: 30, reconnect: { graceSeconds: 20 },
                    reservedSlots: { slots: below(2), minimumPriority: 5 }, lookupTimeoutSeconds: 3,
                }, { maxplayers: slots }),
                logger: { debug() {}, info() {}, warn() {}, error() {} }, events: { emit: () => next() < 0.05 ? Promise.reject(new Error("listener")) : undefined }, now: () => clock,
            });
            service.api.priorities.register({ name: "slow", resource: "test", priority: () => {
                const kind = below(6);
                if (kind === 0) throw new Error("down");
                if (kind < 3) return below(8);
                return new Promise((resolve, reject) => { const value = below(8); answers.push(() => { if (kind === 3) reject(new Error("down")); else resolve(value); }); });
            } });
            service.api.conditions.register({ name: "door", resource: "test", check: () => below(12) > 0 || "No." });
            return service;
        };
        mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
        try {
            let service = create();
            const host = fakeHost({ maxPlayers: slots, now: () => clock, loadMs: 50_000, connecting: (connection) => service.connecting(connection) });
            service.start([]);
            // A restart forgets who is loading, which only the host can then refuse.
            let restarted = -Infinity;
            for (let step = 0; step < steps; step++) {
                const roll = below(100);
                if (roll < 30) {
                    const accountId = `a${below(25)}`;
                    // Half of those who come back never closed their game.
                    const again = next() < 0.5 ? latest.get(accountId) : undefined;
                    const entry = host.request(accountId, {}, again && [...host.players.values()].includes(again) ? undefined : again);
                    latest.set(accountId, entry);
                    requests.push(entry);
                }
                else if (roll < 38) { const entry = pick([...host.waiting.keys(), ...host.loading.keys()]); if (entry) host.abandon(entry); }
                else if (roll < 55) { const entry = pick([...host.loading.keys()]); const player = entry && host.join(entry); if (player) service.connected(player); }
                else if (roll < 70) { const player = pick([...host.players.keys()]); if (player) service.disconnected(host.leave(player)); }
                else if (roll < 85) answers.splice(below(answers.length || 1), 1)[0]?.();
                else if (roll < 88) service.api.admin.setMaintenance(next() < 0.3);
                else if (roll < 91) next() < 0.4 ? service.api.admin.pause() : service.api.admin.resume();
                else if (roll < 92) {
                    service.stop();
                    service = create();
                    service.start([...host.players].map(([id, entry]) => ({ id, accountId: entry.accountId })));
                    restarted = clock;
                } else { clock += 1000; mock.timers.tick(1000); }
                await host.step();
                const { active, waiting } = service.api.status();
                assert.strictEqual(active, host.players.size, `seed ${seed}, step ${step}`);
                assert.ok(waiting <= 30 + 25);
                if (clock - restarted > 120_000 || restarted === -Infinity) {
                    assert.deepStrictEqual(requests.filter((entry) => entry.outcome === "full"), [], `seed ${seed}, step ${step}: the host was sent one too many`);
                }
                assert.deepStrictEqual(requests.filter((entry) => entry.outcome === "timedOut"), [], `seed ${seed}, step ${step}: a request was left without a status line`);
                for (let i = requests.length - 1; i >= 0; i--) if (requests[i]!.outcome) requests.splice(i, 1);
                const accounts = [...host.waiting.keys()].filter((entry) => entry.connection.isPending!()).map((entry) => entry.accountId);
                assert.strictEqual(new Set(accounts).size, accounts.length, `seed ${seed}, step ${step}: an account waits twice`);
            }
            // With everyone gone and no more joins, nothing is left behind.
            service.api.admin.setMaintenance(false);
            service.api.admin.resume();
            for (const entry of [...host.waiting.keys(), ...host.loading.keys()]) host.abandon(entry);
            for (const player of [...host.players.keys()]) service.disconnected(host.leave(player));
            for (const answer of answers.splice(0)) answer();
            for (let i = 0; i < 90; i++) { clock += 1000; mock.timers.tick(1000); await host.step(); }
            const { active, admitted, held, waiting, free } = service.api.status();
            assert.deepStrictEqual({ active, admitted, held, waiting, free }, { active: 0, admitted: 0, held: 0, waiting: 0, free: slots });
            service.stop();
        } finally { mock.timers.reset(); }
    }
});
