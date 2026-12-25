import assert = require("node:assert/strict");
import gameSaveModule = require("../server/gamesave");
import type { GameSaveRow, Player, ProgressionRepository } from "../server/internal";

const { createGameSave } = gameSaveModule;
type Call = [kind: "row", owner: string, name: string, value: string | null] | [kind: "beacon", name: string, complete: boolean];

function makePlayer(id: number, native = true): Player & { calls: Call[] } {
    const calls: Call[] = [];
    const player = { id, nickname: `Player ${id}`, emit() {}, calls } as unknown as Player & { calls: Call[] };
    if (native) {
        player.setSaveData = (owner: string, name: string, value: string | null) => { calls.push(["row", owner, name, value]); };
        player.setBeaconComplete = (name: string, complete = true) => { calls.push(["beacon", name, complete]); };
    }
    return player;
}

function harness(options: { enabled?: boolean; limit?: number } = {}) {
    const rows = new Map<number, Map<string, GameSaveRow>>();
    const beacons = new Map<number, Set<string>>();
    const active = new Map<Player, number | null>();
    const warnings: string[] = [];
    let clock = 1000;
    let writes = 0;
    let failing = false;
    let gate: Promise<void> | null = null;
    const limit = options.limit ?? 100;
    const rowsOf = (id: number) => { if (!rows.has(id)) rows.set(id, new Map()); return rows.get(id)!; };
    const beaconsOf = (id: number) => { if (!beacons.has(id)) beacons.set(id, new Set()); return beacons.get(id)!; };
    const repository: Pick<ProgressionRepository, "saveRows" | "writeSaveRow" | "beacons" | "completeBeacon"> = {
        saveRows: async (id, most) => [...rowsOf(id).values()].slice(0, most),
        writeSaveRow: async (id, row, most) => {
            writes++;
            if (failing) throw new Error("connection lost");
            const key = `${row.owner}\n${row.name}`;
            if (!rowsOf(id).has(key) && rowsOf(id).size >= most) return false;
            rowsOf(id).set(key, { ...row });
            return true;
        },
        beacons: async (id, most) => [...beaconsOf(id)].sort().slice(0, most),
        completeBeacon: async (id, name, most) => {
            writes++;
            if (gate) await gate;
            if (failing) throw new Error("connection lost");
            if (!beaconsOf(id).has(name) && beaconsOf(id).size >= most) return false;
            beaconsOf(id).add(name);
            return true;
        },
    };
    const core = { characters: { active: (player: Player) => { const id = active.get(player); return id ? { id, accountId: 1, slot: 1, name: `Character ${id}` } : null; } } };
    const service = createGameSave({
        repository, core: core as never, enabled: options.enabled === true, limit, ready: async () => {},
        logger: { info() {}, warn(message: string) { warnings.push(message); }, error() {} } as never,
        now: () => clock,
    });
    return { service, rowsOf, beaconsOf, active, warnings, writes: () => writes, advance(milliseconds: number) { clock += milliseconds; }, fail(value: boolean) { failing = value; }, hold(value: Promise<void> | null) { gate = value; } };
}

const stored = (map: Map<string, GameSaveRow>) => [...map.values()].map((row) => `${row.owner}/${row.name}=${row.value}`).sort();

async function keepsWhatTheDatabaseMissed(): Promise<void> {
    const { service, rowsOf, beaconsOf, active, warnings, fail } = harness({ enabled: true });
    const player = makePlayer(7);
    active.set(player, 42);
    await service.characterLoaded(player);
    fail(true);
    service.saveDataWritten(player, "Player", "CabinetActivated_A", "1");
    service.saveDataWritten(player, "Player", "CabinetActivated_A", "2");
    service.beaconCompleted(player, "MerlinTrial_01");
    await service.idle();
    assert.deepEqual(stored(rowsOf(42)), []);
    assert.equal(warnings.length, 3);
    fail(false);
    service.saveDataWritten(player, "Player", "CabinetActivated_B", "1");
    await service.idle();
    assert.deepEqual(stored(rowsOf(42)), ["Player/CabinetActivated_A=2", "Player/CabinetActivated_B=1"]);
    assert.deepEqual([...beaconsOf(42)], ["MerlinTrial_01"]);

    fail(true);
    service.beaconCompleted(player, "MerlinTrial_02");
    await service.idle();
    fail(false);
    service.disconnect(player);
    const back = makePlayer(8);
    active.set(back, 42);
    await service.characterLoaded(back);
    assert.ok(back.calls.some((call) => call[0] === "beacon" && call[1] === "MerlinTrial_02" && call[2] === true));
}

async function waitsOnlyForItsOwnWrites(): Promise<void> {
    const { service, active, hold } = harness({ enabled: true });
    const leaving = makePlayer(7);
    const other = makePlayer(8);
    active.set(leaving, 42);
    active.set(other, 43);
    let release!: () => void;
    hold(new Promise<void>((resolve) => { release = resolve; }));
    service.beaconCompleted(leaving, "MerlinTrial_01");
    service.disconnect(leaving);
    await service.characterLoaded(other);
    const back = makePlayer(9);
    active.set(back, 42);
    const loading = service.characterLoaded(back);
    release();
    await loading;
    assert.deepEqual(back.calls, [["beacon", "MerlinTrial_01", true]]);
}

async function keepsAndRestores(): Promise<void> {
    const { service, rowsOf, beaconsOf, active } = harness({ enabled: true });
    const player = makePlayer(7);
    rowsOf(42).set("Player\nArithmancyDoorOpened_A", { owner: "Player", name: "ArithmancyDoorOpened_A", value: "1" });
    beaconsOf(42).add("MerlinTrial_01");

    active.set(player, 42);
    await service.characterLoaded(player);
    assert.deepEqual(player.calls, [["row", "Player", "ArithmancyDoorOpened_A", "1"], ["beacon", "MerlinTrial_01", true]], "a loaded character's rows and beacons are given back");

    service.saveDataWritten(player, "Player", "CabinetActivated_B", "1");
    service.beaconCompleted(player, "MerlinTrial_02");
    service.saveDataWritten(player, "Player", "Bad\nName", "1");
    service.saveDataWritten(player, "Player", " Padded", "1");
    service.saveDataWritten(player, "Player", "X".repeat(129), "1");
    service.saveDataWritten(player, "Player", "Value", "\u0007");
    service.saveDataWritten(player, "Player", "Value", "x".repeat(256));
    service.saveDataWritten(player, 5, "Value", "1");
    service.beaconCompleted(player, null);
    await service.idle();
    assert.deepEqual(stored(rowsOf(42)), ["Player/ArithmancyDoorOpened_A=1", "Player/CabinetActivated_B=1"], "a malformed report is not kept");
    assert.deepEqual([...beaconsOf(42)].sort(), ["MerlinTrial_01", "MerlinTrial_02"]);

    // Switching characters stops holding the earlier one's rows and beacons, and never hands them to the next.
    player.calls.length = 0;
    rowsOf(43).set("Player\nAdmittanceDoorOpened", { owner: "Player", name: "AdmittanceDoorOpened", value: "1" });
    active.set(player, 43);
    await service.characterLoaded(player);
    assert.deepEqual(player.calls, [
        ["row", "Player", "ArithmancyDoorOpened_A", null],
        ["beacon", "MerlinTrial_01", false],
        ["row", "Player", "AdmittanceDoorOpened", "1"],
    ]);
    service.beaconCompleted(player, "MerlinTrial_01");
    service.beaconCompleted(player, "MerlinTrial_02");
    service.saveDataWritten(player, "Player", "CabinetActivated_B", "1");
    service.beaconCompleted(player, "MerlinTrial_03");
    await service.idle();
    assert.deepEqual([...beaconsOf(43)], ["MerlinTrial_03"], "what the earlier character's game reported again is not this one's");
    assert.deepEqual(stored(rowsOf(43)), ["Player/AdmittanceDoorOpened=1"]);

    // Nothing selected: nothing kept, and the report stays foreign to the next character in this connection.
    active.set(player, null);
    service.beaconCompleted(player, "MerlinTrial_04");
    active.set(player, 43);
    service.beaconCompleted(player, "MerlinTrial_04");
    await service.idle();
    assert.deepEqual([...beaconsOf(43)], ["MerlinTrial_03"]);

    // A load overtaken by another selection gives nothing back.
    player.calls.length = 0;
    const overtaken = service.characterLoaded(player);
    active.set(player, 44);
    await overtaken;
    assert.deepEqual(player.calls, []);

    // A new connection starts clean.
    service.disconnect(player);
    active.set(player, 43);
    service.beaconCompleted(player, "MerlinTrial_01");
    await service.idle();
    assert.deepEqual([...beaconsOf(43)].sort(), ["MerlinTrial_01", "MerlinTrial_03"]);
}

async function bounded(): Promise<void> {
    const { service, rowsOf, beaconsOf, active, warnings, writes } = harness({ enabled: true, limit: 3 });
    const player = makePlayer(7);
    active.set(player, 42);
    for (let index = 0; index < 5; index++) service.beaconCompleted(player, `Beacon_${index}`);
    service.saveDataWritten(player, "Player", "Row", "1");
    service.saveDataWritten(player, "Player", "Row", "1");
    service.saveDataWritten(player, "Player", "Row", "2");
    await service.idle();
    assert.equal(beaconsOf(42).size, 3, "the per-character cap holds");
    assert.deepEqual(stored(rowsOf(42)), ["Player/Row=2"], "a changed value is kept, a repeated one costs nothing");
    assert.equal(writes(), 7);
    assert.equal(warnings.filter((message) => message.includes("gameSaveLimit")).length, 1, "a full character is reported once");

    // A flood is rate-limited per connection, and what one connection tracks is bounded.
    const flood = makePlayer(8);
    const { service: limited, beaconsOf: limitedBeacons, active: limitedActive, warnings: limitedWarnings, advance: limitedAdvance } = harness({ enabled: true, limit: 1000 });
    limitedActive.set(flood, 50);
    for (let index = 0; index < 400; index++) limited.beaconCompleted(flood, `Flood_${index}`);
    await limited.idle();
    assert.equal(limitedBeacons(50).size, 256, "a burst beyond 256 reports is dropped");
    assert.equal(limitedWarnings.filter((message) => message.includes("faster than")).length, 1);
    limitedAdvance(1000);
    for (let index = 400; index < 420; index++) limited.beaconCompleted(flood, `Flood_${index}`);
    await limited.idle();
    assert.equal(limitedBeacons(50).size, 264, "eight more each second");
}

async function olderHostAndDisabled(): Promise<void> {
    const older = harness({ enabled: true });
    const first = makePlayer(1, false);
    const second = makePlayer(2, false);
    older.beaconsOf(42).add("MerlinTrial_01");
    older.active.set(first, 42);
    older.active.set(second, 43);
    await older.service.characterLoaded(first);
    await older.service.characterLoaded(second);
    assert.equal(older.warnings.filter((message) => message.includes("ArcaneMP 1.18")).length, 1, "an older host is reported once");

    const off = harness();
    const player = makePlayer(7);
    off.beaconsOf(42).add("MerlinTrial_01");
    off.active.set(player, 42);
    await off.service.characterLoaded(player);
    off.service.beaconCompleted(player, "MerlinTrial_02");
    off.service.saveDataWritten(player, "Player", "Row", "1");
    await off.service.idle();
    assert.deepEqual(player.calls, [], "off by default: nothing is given back");
    assert.deepEqual([...off.beaconsOf(42)], ["MerlinTrial_01"], "and nothing the client claims is kept");
    assert.equal(off.writes(), 0);
    assert.deepEqual(off.warnings, []);

    const disconnected = makePlayer(9);
    disconnected.setSaveData = () => { throw new Error("Player is not connected"); };
    disconnected.setBeaconComplete = () => { throw new Error("Player is not connected"); };
    const on = harness({ enabled: true });
    on.beaconsOf(42).add("MerlinTrial_01");
    on.active.set(disconnected, 42);
    await on.service.characterLoaded(disconnected);
    assert.ok(on.warnings.some((message) => message.includes("Could not give back 1")), "a refused restore is logged, not thrown");
}

async function restoresFirst(): Promise<void> {
    const { service, rowsOf, active } = harness({ enabled: true });
    const player = makePlayer(7);
    rowsOf(42).set("Player\nCabinetActivated_A", { owner: "Player", name: "CabinetActivated_A", value: "1" });
    active.set(player, 42);
    const loading = service.characterLoaded(player);
    service.saveDataWritten(player, "Player", "CabinetActivated_A", "0");
    service.saveDataWritten(player, "Player", "Early", "1");
    await loading;
    await service.idle();
    assert.deepEqual(stored(rowsOf(42)), ["Player/CabinetActivated_A=1"], "what the game reports before its kept rows are back is dropped");
    service.saveDataWritten(player, "Player", "Early", "1");
    await service.idle();
    assert.deepEqual(stored(rowsOf(42)), ["Player/CabinetActivated_A=1", "Player/Early=1"], "and a dropped report holds nothing back");
}

async function beforeSelection(): Promise<void> {
    const { service, rowsOf, active } = harness({ enabled: true });
    const player = makePlayer(7);
    service.saveDataWritten(player, "Player", "MothFrame_A", "0");
    active.set(player, 42);
    await service.characterLoaded(player);
    service.saveDataWritten(player, "Player", "MothFrame_A", "0");
    await service.idle();
    assert.deepEqual(stored(rowsOf(42)), [], "a value the game had before any character is not this one's");
    service.saveDataWritten(player, "Player", "MothFrame_A", "1");
    await service.idle();
    assert.deepEqual(stored(rowsOf(42)), ["Player/MothFrame_A=1"], "a change the selected character's game makes is");
}

async function run(): Promise<void> {
    await keepsWhatTheDatabaseMissed();
    await waitsOnlyForItsOwnWrites();
    await keepsAndRestores();
    await bounded();
    await restoresFirst();
    await beforeSelection();
    await olderHostAndDisabled();
    console.log("hmp-progression game save tests passed");
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
