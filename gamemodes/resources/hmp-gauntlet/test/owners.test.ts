import assert = require("node:assert");
import { handOff } from "../server/owners";

// Enemies 1-4 run on fighters 7 (down), 8 (up), 0 (nobody) and 9 (left); 8 and 10 are still up.
const owners = new Map<number, number | undefined>([[1, 7], [2, 8], [3, 0], [4, 9], [5, undefined]]);
const calls: Array<[number, number]> = [];
const refused = new Set<number>();
const npcs = {
    ownerOf: (id: number) => owners.get(id),
    setOwner: (id: number, playerId: number) => {
        calls.push([id, playerId]);
        if (refused.has(playerId)) return false;
        owners.set(id, playerId);
        return true;
    },
};
assert.strictEqual(handOff([1, 2, 3, 4, 5], [8, 10], npcs), 3);
assert.deepStrictEqual(calls, [[1, 8], [3, 10], [4, 8]], "fighters still up keep theirs; an unknown owner is left alone");

// A fighter the host refuses (out of range or world) passes to the next.
calls.length = 0;
owners.set(1, 7);
refused.add(8);
assert.strictEqual(handOff([1], [8, 10], npcs), 1);
assert.deepStrictEqual(calls, [[1, 8], [1, 10]]);

// A host before ArcaneMP 1.18 refuses every one: each is tried once, and the NPC keeps its owner.
calls.length = 0;
owners.set(1, 7);
refused.add(10);
assert.strictEqual(handOff([1], [8, 10], npcs), 0);
assert.deepStrictEqual(calls, [[1, 8], [1, 10]]);
assert.strictEqual(owners.get(1), 7);
assert.strictEqual(handOff([1], [], npcs), 0, "nobody up, nobody to take it");

console.log("hmp-gauntlet owner hand-off tests passed");
