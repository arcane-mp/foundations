import type { HmpSpellCooldownOptions, HmpSpellPlayer } from "../types";

interface CooldownEntry {
    resource: string;
    spell: string;
    lock: string | null;
    startedAt: number;
    until: number;
}

interface CooldownDependencies<P extends HmpSpellPlayer> {
    now: () => number;
    /** The spell's lock, so a lock id and a name of the same spell match. */
    resolveLock(spell: string): string | null;
    /** The player's active character id, or null without one. */
    character(player: P): number | null;
    /** The character's stored cooldowns; without it they last while hmp-spells runs. */
    store?: {
        read(characterId: number): Promise<unknown>;
        write(characterId: number, value: unknown): Promise<unknown>;
    };
    warn?(message: string): void;
}

// A cast reported this soon after its cooldown began may have left before the client heard of it.
const COOLDOWN_GRACE_MS = 500;
const MAX_SECONDS = 3600;

function cleanResource(value: unknown): string {
    const result = String(value ?? "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9:_.-]{0,99}$/.test(result)) throw new TypeError("cooldown resource is invalid");
    return result;
}

function cleanSpell(value: unknown): string {
    const spell = String(value ?? "").trim();
    if (!spell || spell.length > 64) throw new TypeError("spell must be a name of 1-64 characters");
    return spell;
}

// Cooldowns set here, by character (by player without one), by owner resource and spell. The host holds one per
// spell, which is the client's to keep and which a rejoin forgets; this copy refuses casts and is sent again.
function createCooldowns<P extends HmpSpellPlayer>(dependencies: CooldownDependencies<P>) {
    const { now } = dependencies;
    const table = new Map<string, Map<string, CooldownEntry>>();
    const loaded = new Map<number, Promise<void>>();
    const writes = new Map<number, Promise<unknown>>();
    // Characters whose stored cooldowns were read, and the ones ended on a character before its read landed.
    const read = new Set<number>();
    const ended = new Map<number, Set<string>>();
    let stopped = false;

    const keyOf = (resource: string, spell: string) => `${resource}\n${spell.toLowerCase()}`;

    function ownerOf(player: P): string {
        const character = dependencies.character(player);
        return character !== null ? `character:${character}` : `player:${Number(player.id)}`;
    }

    // An end before the stored ones are read must not let the read bring it back.
    function noteEnded(player: P, key: string): void {
        const character = dependencies.character(player);
        if (character === null || read.has(character)) return;
        const keys = ended.get(character) ?? new Set<string>();
        keys.add(key);
        ended.set(character, keys);
    }

    function prune(at: number): void {
        for (const [owner, held] of table) {
            for (const [key, entry] of held) if (entry.until <= at) held.delete(key);
            if (!held.size) table.delete(owner);
        }
    }

    function load(characterId: number): Promise<void> {
        const store = dependencies.store;
        if (!store) return Promise.resolve();
        let pending = loaded.get(characterId);
        if (pending) return pending;
        pending = store.read(characterId).then((raw) => {
            const stored = raw && typeof raw === "object" && Array.isArray((raw as { cooldowns?: unknown }).cooldowns)
                ? (raw as { cooldowns: unknown[] }).cooldowns : [];
            const at = now();
            const owner = `character:${characterId}`;
            const held = table.get(owner) ?? new Map<string, CooldownEntry>();
            const gone = ended.get(characterId);
            ended.delete(characterId);
            read.add(characterId);
            for (const value of stored) {
                const entry = value as { resource?: unknown; spell?: unknown; until?: unknown };
                let resource: string, spell: string;
                try { resource = cleanResource(entry?.resource); spell = cleanSpell(entry?.spell); }
                catch (_) { continue; }
                const until = Math.min(Number(entry.until), at + MAX_SECONDS * 1000);
                if (!Number.isFinite(until) || until <= at) continue;
                const key = keyOf(resource, spell);
                // One set or ended since the read began wins.
                if (!held.has(key) && !gone?.has(key)) held.set(key, { resource, spell, lock: dependencies.resolveLock(spell), startedAt: 0, until });
            }
            if (held.size) table.set(owner, held);
        }).catch((error: unknown) => {
            loaded.delete(characterId);
            dependencies.warn?.(`Could not read the spell cooldowns of character ${characterId}: ${error instanceof Error ? error.message : String(error)}`);
        });
        loaded.set(characterId, pending);
        return pending;
    }

    // Absolute expiries, after the stored ones are read, so a write never drops what is still to load.
    function persist(characterId: number | null): void {
        const store = dependencies.store;
        if (!store || characterId === null) return;
        const next = (writes.get(characterId) ?? Promise.resolve()).then(() => stopped ? undefined : load(characterId)).then(() => {
            // Without the stored ones, a write would drop them: a failed read skips it, and the next set tries again.
            if (stopped || !read.has(characterId)) return undefined;
            const at = now();
            const cooldowns = [...(table.get(`character:${characterId}`)?.values() ?? [])]
                .filter((entry) => entry.until > at)
                .map((entry) => ({ resource: entry.resource, spell: entry.spell, until: entry.until }));
            return store.write(characterId, { version: 1, cooldowns });
        }).catch((error: unknown) => {
            dependencies.warn?.(`Could not store the spell cooldowns of character ${characterId}: ${error instanceof Error ? error.message : String(error)}`);
        });
        writes.set(characterId, next);
    }

    // The longest any owner but `except` still holds on this spell, in seconds.
    function remaining(held: Map<string, CooldownEntry> | undefined, spell: string, at: number, except?: string): number {
        let longest = 0;
        for (const entry of held?.values() ?? []) {
            if (entry.resource !== except && entry.spell.toLowerCase() === spell.toLowerCase()) longest = Math.max(longest, entry.until - at);
        }
        return Math.min(MAX_SECONDS, Math.max(0, longest) / 1000);
    }

    function host(player: P, spell: string, seconds: number): boolean {
        if (typeof player.setSpellCooldown !== "function") return false;
        try { player.setSpellCooldown(spell, seconds); return true; }
        catch (_) { return false; } // gone already
    }

    function set(player: P, rawSpell: string, rawSeconds: number, options: HmpSpellCooldownOptions): boolean {
        if (stopped) throw new Error("hmp-spells is stopped");
        const resource = cleanResource(options?.resource);
        const spell = cleanSpell(rawSpell);
        const seconds = Number(rawSeconds);
        if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_SECONDS) throw new TypeError(`seconds must be from 0 to ${MAX_SECONDS}`);
        const at = now();
        prune(at);
        const owner = ownerOf(player);
        const held = table.get(owner) ?? new Map<string, CooldownEntry>();
        if (seconds > 0) held.set(keyOf(resource, spell), { resource, spell, lock: dependencies.resolveLock(spell), startedAt: at, until: at + seconds * 1000 });
        else { held.delete(keyOf(resource, spell)); noteEnded(player, keyOf(resource, spell)); }
        if (held.size) table.set(owner, held);
        else table.delete(owner);
        persist(dependencies.character(player));
        // The host holds one per spell: never shorter than another owner's.
        return host(player, spell, Math.max(seconds, remaining(held, spell, at, resource)));
    }

    // Ends this resource's cooldowns and, on the client, the game's own on `spells`; another owner's stand. A server
    // entry goes only once the host has taken the clear, as the client would still refuse the cast.
    function clear(player: P, rawResource: string, spells: ReadonlyArray<string>): number {
        if (stopped) throw new Error("hmp-spells is stopped");
        const resource = cleanResource(rawResource);
        const at = now();
        prune(at);
        const owner = ownerOf(player);
        const held = table.get(owner);
        const names = new Map<string, string>();
        for (const spell of spells) if (spell && spell.length <= 64) names.set(spell.toLowerCase(), spell);
        for (const entry of held?.values() ?? []) if (entry.resource === resource) names.set(entry.spell.toLowerCase(), entry.spell);
        let told = 0;
        for (const spell of names.values()) {
            if (!host(player, spell, remaining(held, spell, at, resource))) continue;
            told++;
            held?.delete(keyOf(resource, spell));
            noteEnded(player, keyOf(resource, spell));
        }
        if (held && !held.size) table.delete(owner);
        if (told) persist(dependencies.character(player));
        return told;
    }

    // `grace` false: no cast is on its way, as for one the server is about to send.
    function coolingDown(player: P, spell: string, name: string, grace = true): boolean {
        const held = table.get(ownerOf(player));
        if (!held) return false;
        const at = now();
        // By name or id, or by lock: "Spell_Wingardium" and "Wingardium" are one spell.
        const keys = [spell, name].filter(Boolean).map((key) => key.toLowerCase());
        const locks = [spell, name].map((key) => key ? dependencies.resolveLock(key) : null).filter(Boolean);
        return [...held.values()].some((entry) => at < entry.until && (!grace || at - entry.startedAt >= COOLDOWN_GRACE_MS)
            && (keys.includes(entry.spell.toLowerCase()) || (!!entry.lock && locks.includes(entry.lock))));
    }

    // The character's stored cooldowns, read once; the server refuses by them from then on.
    async function loadFor(player: P): Promise<void> {
        const character = dependencies.character(player);
        if (character !== null && !stopped) await load(character);
    }

    // What is left of each spell's longest cooldown, sent to a client that has forgotten it.
    async function sync(player: P): Promise<number> {
        await loadFor(player);
        if (stopped) return 0;
        const at = now();
        const held = table.get(ownerOf(player));
        const spells = new Map<string, string>();
        for (const entry of held?.values() ?? []) if (entry.until > at) spells.set(entry.spell.toLowerCase(), entry.spell);
        let sent = 0;
        for (const spell of spells.values()) if (host(player, spell, remaining(held, spell, at))) sent++;
        return sent;
    }

    // A character left the player: its spells' cooldowns end on the client, which keeps one table for whoever plays,
    // down to what the player's owner now holds. The server's entries stay with the character.
    function release(player: P, characterId: number): number {
        if (stopped || !Number.isSafeInteger(characterId)) return 0;
        const at = now();
        const spells = new Map<string, string>();
        for (const entry of table.get(`character:${characterId}`)?.values() ?? []) if (entry.until > at) spells.set(entry.spell.toLowerCase(), entry.spell);
        const owner = ownerOf(player);
        const current = owner === `character:${characterId}` ? undefined : table.get(owner);
        let sent = 0;
        for (const spell of spells.values()) if (host(player, spell, remaining(current, spell, at))) sent++;
        return sent;
    }

    return Object.freeze({
        set, clear, coolingDown, load: loadFor, sync, release,
        // A character's cooldowns outlive a rejoin; a player's without one do not.
        forget: (player: P) => { table.delete(`player:${Number(player.id)}`); },
        stop: () => { stopped = true; table.clear(); loaded.clear(); read.clear(); ended.clear(); },
    });
}

export = { createCooldowns, COOLDOWN_GRACE_MS };
