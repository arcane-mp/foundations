import assert = require("node:assert");
import serviceModule = require("../server/service");
const { createPvpService } = serviceModule;

let installed: ((hit: any) => any) | null = null;
const warnings: string[] = [];
const modes: Array<{ enabled: boolean; playerId?: number }> = [];
const service = createPvpService({ defaultDecision: "deny", initialLethalMode: false, install: (fn) => { installed = fn; }, clearPolicy: () => { installed = null; }, vitals: () => null, applyMode: (enabled, playerId) => { modes.push({ enabled, playerId }); }, warn: (message) => warnings.push(message) });
const zone = service.policy.register({ id: "zone", resource: "hmp-zones", priority: 100, decide: (hit) => hit.casterId === 9 ? true : undefined });
const duel = service.policy.register({ id: "duel", resource: "hmp-duels", priority: 1000, decide: (hit) => hit.casterId === 1 && hit.victimId === 2 ? { minHp: 1 } : undefined });
assert.deepStrictEqual(installed!({ casterId: 1, victimId: 2, spellId: 1, spell: "x", damage: 10, duration: 0 }), { minHp: 1 });
assert.strictEqual(installed!({ casterId: 9, victimId: 8, spellId: 1, spell: "x", damage: 10, duration: 0 }), true);
assert.strictEqual(installed!({ casterId: 3, victimId: 4, spellId: 1, spell: "x", damage: 10, duration: 0 }), false);
assert.strictEqual(service.mode.setLethal(true, { resource: "test", reason: "test" }), true);
assert.strictEqual(service.mode.isLethal(), true);
assert.strictEqual(installed!({ casterId: 3, victimId: 4, spellId: 1, spell: "x", damage: 10, duration: 0 }), true);
assert.deepStrictEqual(installed!({ casterId: 1, victimId: 2, spellId: 1, spell: "x", damage: 999, duration: 0 }), { minHp: 1 });
assert.strictEqual(service.mode.sync({ id: 7, emit: () => undefined }), true);
assert.deepStrictEqual(modes, [{ enabled: false, playerId: undefined }, { enabled: true, playerId: undefined }, { enabled: true, playerId: 7 }]);
service.policy.register({ id: "broken", resource: "test", priority: 2000, decide: () => { throw new Error("boom"); } });
assert.strictEqual(installed!({ casterId: 1, victimId: 2, spellId: 1, spell: "x", damage: 10, duration: 0 }), false);
assert.strictEqual(warnings.length, 1);
assert.strictEqual(service.policy.clear("test"), 1);
assert.strictEqual(duel(), true); assert.strictEqual(zone(), true);
assert.strictEqual(service.status().evaluated, 6);
service.stop(); assert.strictEqual(installed, null);

const lifecycleWarnings: string[] = [];
const lifecycleChanges: Array<{ enabled: boolean; resource: string }> = [];
const lifecycleSteps: string[] = [];
let failApply = false;
let failClear = false;
let reenterDuringApply: (() => void) | null = null;
const lifecycle = createPvpService({
    defaultDecision: "deny",
    initialLethalMode: false,
    install: () => undefined,
    clearPolicy: () => {
        lifecycleSteps.push("clearPolicy");
        if (failClear) throw new Error("clear failed");
    },
    vitals: () => null,
    applyMode: (enabled) => {
        lifecycleSteps.push(`applyMode:${enabled}`);
        const callback = reenterDuringApply;
        reenterDuringApply = null;
        callback?.();
        if (failApply) throw new Error("configure failed");
    },
    modeChanged: (enabled, context) => {
        lifecycleChanges.push({ enabled, resource: context.resource });
    },
    warn: (message) => lifecycleWarnings.push(message),
});

const oldDispose = lifecycle.policy.register({ id: "rule", resource: "owner", priority: 10, decide: () => true });
assert.strictEqual(lifecycle.policy.unregister("rule", "owner"), true);
const replacementDispose = lifecycle.policy.register({ id: "rule", resource: "owner", priority: 20, decide: () => false });
assert.strictEqual(oldDispose(), false);
assert.strictEqual(lifecycle.policy.get(" rule ", " OWNER ")?.priority, 20);
assert.strictEqual(lifecycle.policy.list(" owner ").length, 1);
assert.deepStrictEqual(lifecycle.policy.list("   "), []);
assert.strictEqual(lifecycle.policy.clear(" owner "), 1);
assert.strictEqual(replacementDispose(), false);

lifecycle.policy.register({ id: "bar:baz", resource: "foo", priority: 1, decide: () => true });
assert.strictEqual(lifecycle.policy.get("baz", "foo:bar"), null);
assert.strictEqual(lifecycle.policy.unregister("baz", "foo:bar"), false);
lifecycle.policy.register({ id: "baz", resource: "foo:bar", priority: 2, decide: () => false });
assert.throws(
    () => lifecycle.policy.register({ id: "baz", resource: "foo:bar", priority: 3, decide: () => true }),
    /'foo:bar:baz'/,
);
assert.strictEqual(lifecycle.policy.list().length, 2);

failApply = true;
assert.throws(() => lifecycle.mode.setLethal(true, { resource: "test" }), /configure failed/);
assert.strictEqual(lifecycle.mode.isLethal(), false);
assert.strictEqual(lifecycleChanges.length, 0);
failApply = false;

reenterDuringApply = () => {
    assert.strictEqual(lifecycle.mode.setLethal(true, { resource: "inner" }), false);
};
assert.strictEqual(lifecycle.mode.setLethal(true, { resource: "outer" }), true);
assert.deepStrictEqual(lifecycleChanges, [{ enabled: true, resource: "outer" }]);

reenterDuringApply = () => {
    assert.strictEqual(lifecycle.mode.setLethal(true, { resource: "inner-on" }), true);
    assert.strictEqual(lifecycle.mode.setLethal(false, { resource: "inner-off" }), true);
};
assert.strictEqual(lifecycle.mode.setLethal(false, { resource: "outer-off" }), true);
assert.strictEqual(lifecycle.mode.isLethal(), false);
assert.deepStrictEqual(lifecycleChanges.map((entry) => entry.resource), ["outer", "inner-on", "inner-off"]);
assert.strictEqual(lifecycle.mode.setLethal(true, { resource: "final" }), true);

lifecycleSteps.length = 0;
lifecycleChanges.length = 0;
lifecycleWarnings.length = 0;
failApply = true;
failClear = true;
lifecycle.stop();
assert.strictEqual(lifecycle.status().state, "stopped");
assert.strictEqual(lifecycle.mode.isLethal(), false);
assert.strictEqual(lifecycle.status().rules, 0);
assert.deepStrictEqual(lifecycleSteps, ["applyMode:false", "clearPolicy"]);
assert.deepStrictEqual(lifecycleChanges, [{ enabled: false, resource: "resourceStop" }]);
assert.ok(lifecycleWarnings.some((message) => message.includes("host lethal rules may remain open")));
assert.ok(lifecycleWarnings.some((message) => message.includes("Could not clear PvP policy")));
failApply = false;
failClear = false;
lifecycle.stop();
assert.strictEqual(lifecycleChanges.length, 1);

const delayedSteps: string[] = [];
const delayedChanges: boolean[] = [];
const delayed = createPvpService({
    defaultDecision: "allow",
    initialLethalMode: false,
    install: () => undefined,
    clearPolicy: () => { delayedSteps.push("clearPolicy"); },
    vitals: () => null,
    applyMode: (enabled) => { delayedSteps.push(`applyMode:${enabled}`); },
    modeChanged: (enabled) => { delayedChanges.push(enabled); },
});
delayedSteps.length = 0;
delayed.stop();
assert.deepStrictEqual(delayedSteps, ["applyMode:false", "clearPolicy"]);
assert.deepStrictEqual(delayedChanges, []);

let reentrantStopped!: ReturnType<typeof createPvpService>;
reentrantStopped = createPvpService({
    defaultDecision: "allow",
    initialLethalMode: true,
    install: () => undefined,
    clearPolicy: () => undefined,
    vitals: () => null,
    applyMode: (enabled) => {
        if (!enabled) {
            reentrantStopped.stop();
            throw new Error("late apply failure");
        }
    },
});
assert.throws(() => reentrantStopped.mode.setLethal(false, { resource: "test" }), /late apply failure/);
assert.strictEqual(reentrantStopped.status().state, "stopped");
assert.strictEqual(reentrantStopped.mode.isLethal(), false);

const mismatchChanges: boolean[] = [];
const mismatch = createPvpService({
    defaultDecision: "allow",
    initialLethalMode: false,
    install: () => undefined,
    clearPolicy: () => undefined,
    vitals: () => null,
    applyMode: () => false,
    modeChanged: (enabled) => { mismatchChanges.push(enabled); },
});
assert.strictEqual(mismatch.mode.setLethal(true, { resource: "test" }), false);
assert.strictEqual(mismatch.mode.isLethal(), false);
assert.deepStrictEqual(mismatchChanges, []);

let startupCleared = false;
assert.throws(() => createPvpService({
    defaultDecision: "allow",
    initialLethalMode: true,
    install: () => undefined,
    clearPolicy: () => { startupCleared = true; },
    vitals: () => null,
    applyMode: () => { throw new Error("startup failed"); },
}), /startup failed/);
assert.strictEqual(startupCleared, true);

console.log("hmp-pvp tests passed");
