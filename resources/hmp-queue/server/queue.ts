import { OrderedList } from "./ordered-list";
import type { Ordered } from "./ordered-list";

/** Admissions the waiting-time estimate looks back on. */
const HISTORY = 32;
const HISTORY_MS = 30 * 60_000;
const MINIMUM_HISTORY = 3;
/** Places kept for players who left, across everyone; the oldest goes first past it. */
const MAXIMUM_PLACES = 10_000;
const MAXIMUM_GRANTS = 10_000;
/** The host drops a connection that went silent after 10 seconds, and counts it until then. */
const LINGER_MS = 20_000;

export interface QueueSettings {
    maxPlayers: number;
    /** Slots only entries of at least `reservedPriority` may fill. */
    reservedSlots: number;
    reservedPriority: number;
    /** Waiting time worth one point of priority; 0 never lets waiting outrank a higher priority. */
    agingMs: number;
    /** How long a player who left finds their place, or `reconnectPriority`, again. */
    graceMs: number;
    reconnectPriority: number;
    /** How long an admitted player may take to connect before their slot is given on. */
    joinTimeoutMs: number;
    /** Admissions a second, `burst` at once; 0 for no limit. */
    perSecond: number;
    burst: number;
}

export interface Entry<T> extends Ordered {
    readonly key: string;
    readonly ticket: T;
    readonly joinedAt: number;
    /** What the priority sources said; a grant or a reconnect may put `priority` elsewhere. */
    base: number;
    /** What a reconnect is worth; -Infinity when this is none. */
    boost: number;
    priority: number;
    /** False while its priority is still being looked up: it holds its place and cannot be admitted. */
    ready: boolean;
    /** May fill the reserved slots. */
    entitled: boolean;
    /** Had to wait, rather than walking into a free slot. */
    waited: boolean;
    visitedAt: number;
}

interface Place { sequence: number; joinedAt: number; boost: number; until: number }
/** A place as it survives a restart; `waitedMs` is null for a player who was in, not in line. */
export interface SavedPlace { accountId: string; waitedMs: number | null; reconnect: boolean }
interface Grant { priority: number; until: number }
interface Admitted { sequence: number; joinedAt: number; boost: number; until: number }

export interface QueueOptions<T> {
    settings: QueueSettings;
    /** Monotonic milliseconds. */
    now: () => number;
    /** Whether an entry's player is still there. Asked right before their slot is given to them. */
    alive: (entry: Entry<T>) => boolean;
    /** The entry was given a slot. The queue's own state is already up to date. */
    admitted: (entry: Entry<T>) => void;
    /** The entry was found gone when its turn came. */
    gone: (entry: Entry<T>) => void;
}

/**
 * The queue itself: who waits, in what order, and who holds a slot. Knows nothing of the host. A slot is taken by a
 * player who is in, one who was admitted and is still loading, or an account a slot is held for.
 */
function createQueue<T>(options: QueueOptions<T>) {
    const { settings, now } = options;
    /** Everyone waiting, by account. Its order is the one `visit` goes round in, not the queue's. */
    const waiting = new Map<string, Entry<T>>();
    const entitled = new OrderedList<Entry<T>>();
    const regular = new OrderedList<Entry<T>>();
    // These three run out after a fixed time, so they stay in the order they run out in.
    const admitted = new Map<string, Admitted>();
    // Admissions whose account asked to join again: the first connection may still be on its slot.
    const superseded = new Map<number, { key: string; until: number }>();
    const places = new Map<string, Place>();
    const holds = new Map<string, number>();
    const grants = new Map<string, Grant>();
    const active = new Map<number, string>();
    const history: number[] = [];
    let earliestHold = Infinity;
    let earliestGrant = Infinity;
    let maxPlayers = settings.maxPlayers;
    let sequence = 0;
    let supersessions = 0;
    let paused = false;
    let tokens = settings.burst;
    let refilledAt = now();

    const listOf = (entry: Entry<T>) => entry.entitled ? entitled : regular;

    function rank(entry: Entry<T>): void {
        const held = holds.has(entry.key);
        entry.priority = grants.get(entry.key)?.priority ?? Math.max(entry.base, entry.boost);
        // A place in line only ever moves by this fixed sum, so waiting longer never needs a re-sort.
        entry.weight = held ? Infinity : settings.agingMs > 0 ? entry.priority * settings.agingMs - entry.joinedAt : entry.priority;
        entry.entitled = held || entry.priority >= settings.reservedPriority;
    }

    function rerank(key: string): void {
        const entry = waiting.get(key);
        if (!entry) return;
        if (!entry.ready) { rank(entry); return; }
        listOf(entry).remove(entry);
        rank(entry);
        listOf(entry).add(entry);
    }

    function detach(entry: Entry<T>): boolean {
        if (waiting.get(entry.key) !== entry) return false;
        waiting.delete(entry.key);
        if (entry.ready) listOf(entry).remove(entry);
        return true;
    }

    function keepPlace(key: string, place: Omit<Place, "until">): void {
        if (settings.graceMs <= 0) return;
        places.delete(key);
        places.set(key, { sequence: place.sequence, joinedAt: place.joinedAt, boost: place.boost, until: now() + settings.graceMs });
        if (places.size > MAXIMUM_PLACES) places.delete(places.keys().next().value!);
    }

    /** Slots nobody is in, loading into or promised. Negative when more are promised than there are. */
    const free = (): number => maxPlayers - active.size - admitted.size - superseded.size - holds.size;

    function takeToken(): boolean {
        if (settings.perSecond <= 0) return true;
        const at = now();
        tokens = Math.min(settings.burst, tokens + (at - refilledAt) / 1000 * settings.perSecond);
        refilledAt = at;
        // Refilling in small steps falls a rounding error short of a whole one.
        return tokens >= 1 - 1e-9;
    }

    function next(): Entry<T> | undefined {
        const slots = free();
        const first = entitled.first();
        const reserved = first && (slots > 0 || (holds.has(first.key) && slots + 1 > 0)) ? first : undefined;
        const other = slots > settings.reservedSlots ? regular.first() : undefined;
        if (!reserved || !other) return reserved || other;
        return reserved.weight > other.weight || (reserved.weight === other.weight && reserved.sequence < other.sequence) ? reserved : other;
    }

    /** Gives every free slot to whoever is next, as far as the pace allows. */
    function admit(): number {
        let count = 0;
        while (!paused) {
            const entry = next();
            if (!entry || !takeToken()) break;
            if (!options.alive(entry)) {
                leave(entry);
                options.gone(entry);
                continue;
            }
            // The host may have been asked about this player while the state moved on; look again rather than trust it.
            if (!detach(entry)) continue;
            const at = now();
            if (settings.perSecond > 0) tokens = Math.max(0, tokens - 1);
            holds.delete(entry.key);
            admitted.delete(entry.key);
            admitted.set(entry.key, { sequence: entry.sequence, joinedAt: entry.joinedAt, boost: entry.boost, until: at + settings.joinTimeoutMs });
            if (entry.waited) {
                history.push(at);
                if (history.length > HISTORY) history.shift();
            }
            count++;
            options.admitted(entry);
        }
        return count;
    }

    /**
     * Takes a place in line. The account's earlier place is taken over: that of a connection still waiting (returned as
     * `replaced`), of an admission that never connected, or one kept since they left.
     */
    function join(key: string, ticket: T): { entry: Entry<T>; replaced: Entry<T> | null; restored: boolean } {
        const at = now();
        const replaced = waiting.get(key) || null;
        if (replaced) detach(replaced);
        const kept = places.get(key);
        const place = replaced || admitted.get(key) || (kept && kept.until > at ? kept : null);
        places.delete(key);
        if (admitted.delete(key)) superseded.set(++supersessions, { key, until: at + LINGER_MS });
        const entry: Entry<T> = {
            key, ticket,
            sequence: place && place.sequence >= 0 ? place.sequence : ++sequence,
            joinedAt: place && place.sequence >= 0 ? place.joinedAt : at,
            base: 0, boost: place ? place.boost : -Infinity,
            priority: 0, weight: 0, ready: false, entitled: false, waited: false, visitedAt: at,
        };
        rank(entry);
        waiting.set(key, entry);
        return { entry, replaced, restored: Boolean(place) };
    }

    /** Tells an entry what its priority sources said, before `ready`. False when it left or was replaced meanwhile. */
    function rate(entry: Entry<T>, base: number): boolean {
        if (waiting.get(entry.key) !== entry || entry.ready) return false;
        entry.base = base;
        rank(entry);
        return true;
    }

    /** Makes an entry that was just rated eligible, which may admit it at once. */
    function ready(entry: Entry<T>): void {
        entry.ready = true;
        listOf(entry).add(entry);
        admit();
        entry.waited = waiting.get(entry.key) === entry;
    }

    /** Takes an entry out. Its place is kept for the grace period unless `forget`. */
    function leave(entry: Entry<T>, forget = false): boolean {
        if (!detach(entry)) return false;
        if (!forget) keepPlace(entry.key, entry);
        return true;
    }

    function connected(playerId: number, key: string): boolean {
        active.set(playerId, key);
        places.delete(key);
        if (admitted.delete(key)) return true;
        for (const [id, entry] of superseded) if (entry.key === key) return superseded.delete(id);
        return false;
    }

    function disconnected(playerId: number): boolean {
        const key = active.get(playerId);
        if (key === undefined) return false;
        active.delete(playerId);
        const back = waiting.get(key);
        // After a crash the new connection is often in line before the host gives up on the old one.
        if (back && settings.graceMs > 0 && back.boost < settings.reconnectPriority) {
            if (back.ready) listOf(back).remove(back);
            back.boost = settings.reconnectPriority;
            rank(back);
            if (back.ready) listOf(back).add(back);
        // Sequence -1: they come back at the reconnect priority, not to a place in line they no longer had.
        } else if (!back && key && !admitted.has(key)) keepPlace(key, { sequence: -1, joinedAt: 0, boost: settings.reconnectPriority });
        admit();
        return true;
    }

    /** Drops what has run out. Returns the accounts that were admitted and never connected. */
    function expire(): string[] {
        const at = now();
        const missed: string[] = [];
        for (const [key, entry] of admitted) {
            if (entry.until > at) break;
            admitted.delete(key);
            // They may only have been turned away by a full server; coming back, they are next again.
            keepPlace(key, entry);
            missed.push(key);
        }
        for (const [id, entry] of superseded) {
            if (entry.until > at) break;
            superseded.delete(id);
        }
        for (const [key, place] of places) {
            if (place.until > at) break;
            places.delete(key);
        }
        if (at >= earliestHold) {
            earliestHold = Infinity;
            for (const [key, until] of holds) {
                if (until <= at) { holds.delete(key); rerank(key); }
                else earliestHold = Math.min(earliestHold, until);
            }
        }
        if (at >= earliestGrant) {
            earliestGrant = Infinity;
            for (const [key, grant] of grants) {
                if (grant.until <= at) { grants.delete(key); rerank(key); }
                else earliestGrant = Math.min(earliestGrant, grant.until);
            }
        }
        return missed;
    }

    /** Every place worth keeping over a restart: those in line first, in the order they came, then the players who are in. */
    function save(): SavedPlace[] {
        const at = now();
        const line = new Map<string, Omit<Place, "until">>();
        for (const key of active.values()) if (key) line.set(key, { sequence: -1, joinedAt: 0, boost: settings.reconnectPriority });
        for (const from of [places, admitted, waiting]) for (const [key, place] of from) line.set(key, place);
        const order = (place: Omit<Place, "until">): number => place.sequence < 0 ? Number.MAX_SAFE_INTEGER : place.sequence;
        return [...line].sort(([, a], [, b]) => order(a) - order(b)).slice(0, MAXIMUM_PLACES)
            .map(([accountId, place]) => ({ accountId, waitedMs: place.sequence < 0 ? null : Math.round(at - place.joinedAt), reconnect: place.boost > -Infinity }));
    }

    /** Keeps the places of `save`, for the grace period from now on. */
    function restore(saved: SavedPlace[]): void {
        for (const { accountId, waitedMs, reconnect } of saved) {
            keepPlace(accountId, {
                sequence: waitedMs === null ? -1 : ++sequence, joinedAt: waitedMs === null ? 0 : now() - waitedMs,
                boost: reconnect ? settings.reconnectPriority : -Infinity,
            });
        }
    }

    /** Holds a slot for an account's next join. False when every slot is already held. */
    function hold(key: string, durationMs: number): boolean {
        if (!holds.has(key) && holds.size >= maxPlayers) return false;
        const until = now() + durationMs;
        holds.set(key, until);
        earliestHold = Math.min(earliestHold, until);
        rerank(key);
        admit();
        return true;
    }

    function releaseHold(key: string): boolean {
        if (!holds.delete(key)) return false;
        rerank(key);
        admit();
        return true;
    }

    /** Puts an account at `priority` for a while, over whatever its priority sources say. */
    function grant(key: string, priority: number, durationMs: number): boolean {
        if (!grants.has(key) && grants.size >= MAXIMUM_GRANTS) return false;
        const until = now() + durationMs;
        grants.set(key, { priority, until });
        earliestGrant = Math.min(earliestGrant, until);
        rerank(key);
        admit();
        return true;
    }

    function revoke(key: string): boolean {
        if (!grants.delete(key)) return false;
        rerank(key);
        admit();
        return true;
    }

    /** 1 for whoever is next; 0 while the entry's priority is still being looked up. */
    function position(entry: Entry<T>): number {
        return entry.ready && waiting.get(entry.key) === entry ? 1 + entitled.rank(entry) + regular.rank(entry) : 0;
    }

    /** Milliseconds until this position is likely admitted, from the pace of late; null while there is none to go by. */
    function estimate(at: number): number | null {
        const current = now();
        while (history.length && current - history[0]! > HISTORY_MS) history.shift();
        if (paused || at < 1 || history.length < MINIMUM_HISTORY) return null;
        return at * (current - history[0]!) / history.length;
    }

    /**
     * Goes round everyone waiting, longest unvisited first: `count` a call, and past that whoever was last visited more than
     * `maximumAge` ago. A share of the queue alone leaves its tail waiting when the queue empties out ahead of it.
     */
    function visit(count: number, maximumAge: number, visitor: (entry: Entry<T>) => void): void {
        const at = now();
        let left = Math.min(count, waiting.size);
        for (const [key, entry] of waiting) {
            if (left-- <= 0 && at - entry.visitedAt <= maximumAge) break;
            entry.visitedAt = at;
            waiting.delete(key);
            waiting.set(key, entry);
            visitor(entry);
        }
    }

    /** `limit` entries in admission order, from `offset` on. */
    function list(offset: number, limit: number): Entry<T>[] {
        const output: Entry<T>[] = [];
        // Where the two lists stand once `offset` entries are behind.
        let low = Math.max(0, offset - regular.size);
        let high = Math.min(offset, entitled.size);
        while (low < high) {
            const middle = (low + high) >> 1;
            const entry = entitled.slice(middle, 1)[0]!;
            if (middle + regular.rank(entry) < offset) low = middle + 1;
            else high = middle;
        }
        const left = entitled.slice(low, limit);
        const right = regular.slice(offset - low, limit);
        for (let i = 0, j = 0; output.length < limit && (i < left.length || j < right.length);) {
            const a = left[i], b = right[j];
            if (a && (!b || a.weight > b.weight || (a.weight === b.weight && a.sequence < b.sequence))) { output.push(a); i++; }
            else { output.push(b!); j++; }
        }
        return output;
    }

    return Object.freeze({
        join, rate, ready, leave, save, restore, connected, disconnected, admit, expire, hold, releaseHold, grant, revoke, position, estimate, visit, list, free,
        get: (key: string): Entry<T> | undefined => waiting.get(key),
        entries: (): Entry<T>[] => [...waiting.values()],
        isAdmitted: (key: string): boolean => admitted.has(key),
        hasPlace: (key: string): boolean => waiting.has(key) || admitted.has(key) || holds.has(key) || (places.get(key)?.until ?? -Infinity) > now(),
        /** Drops the place kept for an account that left. */
        forget: (key: string): boolean => places.delete(key),
        setPaused(value: boolean): void { paused = value; admit(); },
        setMaxPlayers(value: number): void { maxPlayers = value; admit(); },
        counts: () => ({
            maxPlayers, paused, waiting: waiting.size, ready: entitled.size + regular.size, active: active.size,
            admitted: admitted.size + superseded.size, held: holds.size, places: places.size, grants: grants.size,
        }),
    });
}

export type Queue<T> = ReturnType<typeof createQueue<T>>;
export { createQueue };
