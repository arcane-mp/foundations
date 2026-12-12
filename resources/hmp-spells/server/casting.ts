import type { HmpSpellCastBlockInfo, HmpSpellCastBlockOptions, HmpSpellCastingLockInfo, HmpSpellCastingLockOptions, HmpSpellCastingState, HmpSpellPlayer } from "../types";

interface CastingLock {
    resource: string;
    id: string;
    aim: boolean;
    reason: string;
    since: number;
}

interface CastBlock {
    resource: string;
    id: string;
    spells: string[];
    reason: string;
    since: number;
}

interface CastingDependencies<P extends HmpSpellPlayer> {
    /** False switches the whole lock off: nothing is held and every lock call is refused. */
    enabled: boolean;
    /** Tells one client what it holds now; the client applies it through the host's own holds. */
    send(player: P, state: HmpSpellCastingState): void;
    /** Tells one client every spell its blocks refuse now, through the host's Spells.blockCasts. */
    sendBlocks?(player: P, spells: string[]): void;
    now?: () => number;
}

const MAX_BLOCKED_SPELLS = 128;

// A spell as the host's blockCasts and localSpellCast name it: a record's path (Package.Object or the package
// alone), its object name, or a defined spell's id. Any shared form is the same spell, case ignored.
function spellForms(value: string): string[] {
    const full = value.trim().toLowerCase();
    const leaf = full.slice(full.lastIndexOf("/") + 1);
    return [...new Set([full, ...leaf.split(".")])].filter(Boolean);
}

function cleanSpells(raw: unknown): string[] {
    if (!Array.isArray(raw) || !raw.length || raw.length > MAX_BLOCKED_SPELLS) throw new TypeError(`cast block spells must be 1-${MAX_BLOCKED_SPELLS} spell names`);
    const spells = new Map<string, string>();
    for (const entry of raw) {
        const spell = typeof entry === "string" ? entry.trim() : "";
        if (!/^[A-Za-z0-9_/.-]{1,300}$/.test(spell)) throw new TypeError(`cast block spell '${String(entry)}' is invalid`);
        if (!spells.has(spell.toLowerCase())) spells.set(spell.toLowerCase(), spell);
    }
    return [...spells.values()];
}

const UNLOCKED: HmpSpellCastingState = Object.freeze({ casting: false, aim: false });

function cleanKey(value: unknown, label: string): string {
    const result = String(value ?? "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9:_.-]{0,99}$/.test(result)) throw new TypeError(`${label} is invalid`);
    return result;
}

// Every lock has an owner key (resource + id), so one resource releasing its own lock never lifts another's.
function createCastingLocks<P extends HmpSpellPlayer>(dependencies: CastingDependencies<P>) {
    const now = dependencies.now || Date.now;
    const locks = new Map<number, Map<string, CastingLock>>();
    const players = new Map<number, P>();
    const sent = new Map<number, string>();
    const blocks = new Map<number, Map<string, CastBlock>>();
    const sentBlocks = new Map<number, string>();
    let stopped = false;

    function stateOf(id: number): HmpSpellCastingState {
        const held = locks.get(id);
        if (!held || !held.size) return UNLOCKED;
        return { casting: true, aim: [...held.values()].some((lock) => lock.aim) };
    }

    function push(player: P, force = false): void {
        const id = Number(player.id);
        const state = stateOf(id);
        const encoded = `${state.casting}:${state.aim}`;
        if (!force && (sent.get(id) ?? "false:false") === encoded) return;
        sent.set(id, encoded);
        dependencies.send(player, state);
    }

    function blockedSpells(id: number): string[] {
        const spells = new Map<string, string>();
        for (const entry of blocks.get(id)?.values() ?? []) for (const spell of entry.spells) if (!spells.has(spell.toLowerCase())) spells.set(spell.toLowerCase(), spell);
        return [...spells.values()];
    }

    function pushBlocks(player: P, force = false): void {
        if (!dependencies.sendBlocks) return;
        const id = Number(player.id);
        const spells = blockedSpells(id);
        const encoded = spells.map((spell) => spell.toLowerCase()).sort().join("\n");
        if (!force && (sentBlocks.get(id) ?? "") === encoded) return;
        sentBlocks.set(id, encoded);
        dependencies.sendBlocks(player, spells);
    }

    function lock(player: P, options: HmpSpellCastingLockOptions): boolean {
        if (stopped || !dependencies.enabled || !player) return false;
        const resource = cleanKey(options?.resource, "casting lock resource");
        const id = cleanKey(options?.id ?? "default", "casting lock id");
        const key = `${resource}:${id}`;
        const playerId = Number(player.id);
        const held = locks.get(playerId) ?? new Map<string, CastingLock>();
        const previous = held.get(key);
        const next: CastingLock = {
            resource, id, aim: options.aim !== false,
            reason: String(options.reason ?? "").slice(0, 300), since: previous?.since ?? now(),
        };
        if (previous && previous.aim === next.aim && previous.reason === next.reason) return false;
        held.set(key, next);
        locks.set(playerId, held);
        players.set(playerId, player);
        push(player);
        return true;
    }

    function unlock(player: P, resource: string, id = "default"): boolean {
        if (!player) return false;
        const playerId = Number(player.id);
        const held = locks.get(playerId);
        if (!held?.delete(`${cleanKey(resource, "casting lock resource")}:${cleanKey(id, "casting lock id")}`)) return false;
        if (!held.size) locks.delete(playerId);
        push(player);
        return true;
    }

    // One owner's spells refused on top of any lock; its next block for the same key replaces it.
    function block(player: P, options: HmpSpellCastBlockOptions): boolean {
        if (stopped || !dependencies.enabled || !player) return false;
        const resource = cleanKey(options?.resource, "cast block resource");
        const id = cleanKey(options?.id ?? "default", "cast block id");
        const spells = cleanSpells(options?.spells);
        const key = `${resource}:${id}`;
        const playerId = Number(player.id);
        const held = blocks.get(playerId) ?? new Map<string, CastBlock>();
        const previous = held.get(key);
        const next: CastBlock = { resource, id, spells, reason: String(options.reason ?? "").slice(0, 300), since: previous?.since ?? now() };
        if (previous && previous.reason === next.reason && previous.spells.join("\n") === next.spells.join("\n")) return false;
        held.set(key, next);
        blocks.set(playerId, held);
        players.set(playerId, player);
        pushBlocks(player);
        return true;
    }

    function unblock(player: P, resource: string, id = "default"): boolean {
        if (!player) return false;
        const playerId = Number(player.id);
        const held = blocks.get(playerId);
        if (!held?.delete(`${cleanKey(resource, "cast block resource")}:${cleanKey(id, "cast block id")}`)) return false;
        if (!held.size) blocks.delete(playerId);
        pushBlocks(player);
        return true;
    }

    function isBlocked(player: P, spell: string): boolean {
        const reported = spellForms(String(spell ?? ""));
        if (!reported.length) return false;
        for (const entry of blocks.get(Number(player?.id))?.values() ?? []) {
            if (entry.spells.some((blocked) => spellForms(blocked).some((form) => reported.includes(form)))) return true;
        }
        return false;
    }

    // Every lock and block a resource holds, on every player: its resourceStop.
    function clear(resource: string): number {
        const owner = String(resource ?? "").trim().toLowerCase();
        let count = 0;
        for (const [playerId, held] of locks) {
            for (const [key, entry] of held) if (entry.resource === owner) { held.delete(key); count++; }
            if (!held.size) locks.delete(playerId);
            const player = players.get(playerId);
            if (player) push(player);
        }
        for (const [playerId, held] of blocks) {
            for (const [key, entry] of held) if (entry.resource === owner) { held.delete(key); count++; }
            if (!held.size) blocks.delete(playerId);
            const player = players.get(playerId);
            if (player) pushBlocks(player);
        }
        return count;
    }

    const list = (player: P): HmpSpellCastingLockInfo[] => [...(locks.get(Number(player?.id))?.values() ?? [])]
        .map((entry) => ({ resource: entry.resource, id: entry.id, aim: entry.aim, reason: entry.reason, since: new Date(entry.since).toISOString() }));
    const listBlocks = (player: P): HmpSpellCastBlockInfo[] => [...(blocks.get(Number(player?.id))?.values() ?? [])]
        .map((entry) => ({ resource: entry.resource, id: entry.id, spells: [...entry.spells], reason: entry.reason, since: new Date(entry.since).toISOString() }));

    // A client that (re)started its resource holds nothing; tell it what the server still holds.
    function sync(player: P): void {
        if (stopped || !player) return;
        players.set(Number(player.id), player);
        sent.delete(Number(player.id));
        sentBlocks.delete(Number(player.id));
        if (stateOf(Number(player.id)).casting) push(player, true);
        if (blocks.has(Number(player.id))) pushBlocks(player, true);
    }

    // The host drops a disconnected client's holds itself.
    function forget(player: P): void {
        const id = Number(player?.id);
        locks.delete(id);
        blocks.delete(id);
        players.delete(id);
        sent.delete(id);
        sentBlocks.delete(id);
    }

    // The host drops every hold of a stopping resource on its clients; nothing to send.
    function stop(): void {
        stopped = true;
        locks.clear();
        blocks.clear();
        players.clear();
        sent.clear();
        sentBlocks.clear();
    }

    return Object.freeze({
        lock, unlock, block, unblock, clear, list, blocks: listBlocks, isBlocked, sync, forget, stop,
        isLocked: (player: P) => stateOf(Number(player?.id)).casting,
        state: (player: P) => ({ ...stateOf(Number(player?.id)) }),
        enabled: () => dependencies.enabled && !stopped,
        count: () => [...locks.values()].reduce((total, held) => total + held.size, 0),
    });
}

export = { createCastingLocks };
