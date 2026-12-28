import { PRIORITY_LIMIT } from "./config";
import { createQueue } from "./queue";
import type { Entry } from "./queue";
import type { Connection, Logger, Player, QueueConfig } from "./internal";
import type {
    HmpQueue, HmpQueueCondition, HmpQueueConnection, HmpQueuePlayer, HmpQueuePriorityProvider, HmpQueueRegistration, HmpQueueStatus,
} from "../types";

/** How often the queue looks at the clock. Joins and departures are acted on at once. */
const TICK_MS = 1000;
/** An unchanged status line is sent again on the first visit after this long, well inside the 30 seconds the host waits for one. */
const KEEPALIVE_MS = 8_000;
const PAGE = 200;
const NAME = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
const NOTHING = Symbol("no answer");

/** One connection asking to join, from `playerConnecting` until the host has its answer. */
interface Join {
    connection: Connection;
    accountId: string;
    nickname: string;
    answer: () => void;
    fail: (error: Error) => void;
    line: string;
    sentAt: number;
}

export interface ServiceOptions {
    config: QueueConfig;
    logger: Logger;
    events: { emit(name: string, payload: unknown): unknown };
    /** Monotonic milliseconds. */
    now?: () => number;
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const text = (value: unknown, maximum = 128): string => typeof value === "string" ? value.slice(0, maximum) : "";
/** Names and reasons go into log lines; a player picks theirs. */
const printable = (value: string): string => value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");
const fill = (template: string, values: Record<string, unknown>): string => template.replace(/\{(\w+)\}/g, (match, key: string) => key in values ? String(values[key]) : match);

function createService(options: ServiceOptions) {
    const { config, logger, events } = options;
    const now = options.now || (() => performance.now());
    const messages = { ...config.messages };
    const providers = new Map<string, HmpQueuePriorityProvider>();
    const conditions = new Map<string, HmpQueueCondition>();
    const accountOf = new Map<number, string>();
    const totals = { joined: 0, admitted: 0, connected: 0, left: 0, refused: 0, replaced: 0, missed: 0, updates: 0, peakWaiting: 0 };
    const degraded = config.enabled && !config.maxPlayers ? "maxPlayers is not set and server.json names no maxplayers" : "";
    const running = config.enabled && !degraded;
    let state: HmpQueueStatus["state"] = !config.enabled ? "disabled" : degraded ? "degraded" : "ready";
    let paused = false;
    let maintenance = config.maintenance.enabled;
    let waitedMs = 0;
    let waitedCount = 0;
    let warnedHost = false;
    let timer: ReturnType<typeof setInterval> | null = null;

    const queue = createQueue<Join>({
        settings: { ...config.settings, maxPlayers: config.maxPlayers || 1 },
        now,
        alive: (entry) => pending(entry.ticket),
        admitted(entry) {
            const waited = now() - entry.joinedAt;
            totals.admitted++;
            if (entry.waited) { waitedMs += waited; waitedCount++; }
            entry.ticket.answer();
            emit("hmp:queue:admitted", { accountId: entry.key, nickname: entry.ticket.nickname, waitedMs: Math.round(waited) });
        },
        gone: (entry) => vanished(entry),
    });

    function emit(name: string, payload: unknown): void {
        try {
            void Promise.resolve(events.emit(name, payload)).catch((error: unknown) => { logger.warn(`A ${name} listener failed: ${messageOf(error)}`); });
        } catch (error) { logger.warn(`A ${name} listener failed: ${messageOf(error)}`); }
    }

    function pending(join: Join): boolean {
        try { return join.connection.isPending!() === true; } catch (_) { return false; }
    }

    function send(join: Join, line: string): void {
        const at = now();
        if (line === join.line && at - join.sentAt < KEEPALIVE_MS) return;
        join.line = line;
        join.sentAt = at;
        totals.updates++;
        try { join.connection.update!(line); } catch (_) { /* found gone on the next visit */ }
    }

    function departed(entry: Entry<Join>, reason: "left" | "refused" | "removed" | "replaced"): void {
        totals[reason === "removed" ? "refused" : reason]++;
        // Releases the handler; the host already knows, or has just been told, that this one is not let in.
        entry.ticket.answer();
        emit("hmp:queue:left", { accountId: entry.key, nickname: entry.ticket.nickname, reason, waitedMs: Math.round(now() - entry.joinedAt) });
    }

    function turnAway(join: Join, reason: string): void {
        // Before the handler is released: a request nobody rejected is let in.
        try { join.connection.reject(reason); } catch (_) { /* gone */ }
    }

    /** For an entry that is no longer pending. Turned away all the same: the answer that follows would let them in. */
    function vanished(entry: Entry<Join>): void {
        turnAway(entry.ticket, messages.refused);
        departed(entry, "left");
    }

    function refuse(entry: Entry<Join>, reason: string, why: "refused" | "removed" = "refused"): boolean {
        if (!queue.leave(entry, true)) return false;
        turnAway(entry.ticket, reason);
        departed(entry, why);
        return true;
    }

    function describe(entry: Entry<Join>): void {
        const position = queue.position(entry);
        if (!position) return send(entry.ticket, messages.checking);
        const values = { position, total: queue.counts().ready };
        if (paused) return send(entry.ticket, fill(messages.paused, values));
        const estimate = queue.estimate(position);
        const line = fill(messages.waiting, values);
        send(entry.ticket, estimate === null ? line : `${line} ${fill(messages.estimate, { minutes: Math.max(1, Math.ceil(estimate / 60_000)) })}`);
    }

    /** What a provider or condition said, or NOTHING when it threw or took too long. */
    async function ask(kind: string, name: string, run: () => unknown): Promise<unknown> {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            const late = new Promise<typeof NOTHING>((resolve) => { timeout = setTimeout(() => resolve(NOTHING), config.lookupTimeoutMs); });
            const result = await Promise.race([Promise.resolve(run()), late]);
            if (result === NOTHING) logger.warn(`The ${kind} '${name}' did not answer in ${config.lookupTimeoutMs / 1000} seconds`);
            return result;
        } catch (error) {
            logger.warn(`The ${kind} '${name}' failed: ${messageOf(error)}`);
            return NOTHING;
        } finally { clearTimeout(timeout); }
    }

    async function lookUp(entry: Entry<Join>, base: number): Promise<void> {
        const { connection } = entry.ticket;
        const details: HmpQueueConnection = Object.freeze({
            accountId: entry.key, nickname: entry.ticket.nickname, ticket: text(connection.ticket, 2048), steamId: text(connection.steamId),
            epicId: text(connection.epicId), discordId: text(connection.discordId), hardwareId: text(connection.hardwareId), ip: text(connection.ip),
        });
        const [verdicts, priorities] = await Promise.all([
            Promise.all([...conditions.values()].map((condition) => ask("condition", condition.name, () => condition.check(details)))),
            Promise.all([...providers.values()].map((provider) => ask("priority provider", provider.name, () => provider.priority(details)))),
        ]);
        // Both ways on do nothing for an entry that left or was replaced while the answers were out.
        const refusals = verdicts.filter((verdict) => verdict !== true);
        if (refusals.length) {
            refuse(entry, refusals.find((verdict): verdict is string => typeof verdict === "string" && Boolean(verdict.trim())) || messages.refused);
            return;
        }
        const answers = priorities.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
            .map((value) => Math.max(-PRIORITY_LIMIT, Math.min(PRIORITY_LIMIT, Math.trunc(value))));
        settle(entry, Math.max(base, ...answers));
    }

    function settle(entry: Entry<Join>, priority: number): void {
        if (!queue.rate(entry, priority)) return;
        if (maintenance && entry.priority < config.maintenance.minimumPriority) { refuse(entry, messages.maintenance); return; }
        queue.ready(entry);
        // Nothing more to say to someone who walked straight in.
        if (queue.get(entry.key) !== entry) return;
        describe(entry);
        emit("hmp:queue:waiting", { accountId: entry.key, nickname: entry.ticket.nickname, position: queue.position(entry) });
    }

    /** The host's `playerConnecting`: the returned Promise holds the player until they are admitted or turned away. */
    function connecting(connection: Connection): Promise<void> | undefined {
        if (!running || state !== "ready") return undefined;
        const accountId = text(connection?.accountId).trim().toLowerCase();
        if (!accountId || typeof connection.update !== "function" || typeof connection.isPending !== "function") {
            if (!warnedHost) logger.warn("This host proves no accountId or cannot hold a join; players are let in without a queue");
            warnedHost = true;
            return undefined;
        }
        return new Promise((resolve, reject) => {
            const join: Join = { connection, accountId, nickname: printable(text(connection.nickname, 64)), answer: resolve, fail: reject, line: "", sentAt: 0 };
            if (queue.counts().waiting >= config.maxQueue && !queue.hasPlace(accountId)) {
                totals.refused++;
                turnAway(join, messages.full);
                resolve();
                return;
            }
            const { entry, replaced } = queue.join(accountId, join);
            totals.joined++;
            totals.peakWaiting = Math.max(totals.peakWaiting, queue.counts().waiting);
            if (replaced) {
                // Not with reject(): when the same running game asks again, the host's object for its first request
                // answers for the second as well. A handler that fails ends only the request it was called for.
                replaced.ticket.fail(new Error("Replaced by a later join of the same account"));
                departed(replaced, "replaced");
            }
            const base = config.accountPriorities.get(accountId) ?? 0;
            if (!providers.size && !conditions.size) { settle(entry, base); return; }
            send(join, messages.checking);
            lookUp(entry, base).catch((error: unknown) => {
                logger.error(`Could not place ${join.nickname || accountId} in the queue: ${messageOf(error)}`);
                refuse(entry, messages.refused);
            });
        });
    }

    function connected(player: Player): void {
        if (!running) return;
        const id = Number(player?.id);
        if (!Number.isFinite(id)) return;
        let accountId = "";
        try { accountId = text(player.accountId).trim().toLowerCase(); } catch (_) { /* counted all the same */ }
        if (queue.connected(id, accountId)) totals.connected++;
    }

    function disconnected(player: Player): void {
        if (running) queue.disconnected(Number(player?.id));
    }

    function tick(): void {
        for (const accountId of queue.expire()) {
            totals.missed++;
            emit("hmp:queue:left", { accountId, nickname: "", reason: "missed" });
        }
        queue.admit();
        // An even share each tick, so everyone is visited once in `updateSeconds` and no tick visits them all.
        const roundMs = config.updateSeconds * 1000;
        const { waiting } = queue.counts();
        if (waiting) queue.visit(Math.ceil(waiting * TICK_MS / roundMs), roundMs, visit);
    }

    function visit(entry: Entry<Join>): void {
        // The host has no event for a player who gives up while waiting.
        if (pending(entry.ticket)) describe(entry);
        else if (queue.leave(entry)) vanished(entry);
    }

    function audit(action: string, by: unknown, accountId = "", detail = ""): void {
        const who = printable(text(by)) || "a resource";
        const what = printable(detail);
        logger.info(`${action}${accountId ? ` ${accountId}` : ""}${what ? ` (${what})` : ""} by ${who}`);
        emit("hmp:queue:admin", { action, by: who, accountId, detail: what });
    }

    const usable = (): boolean => running && state === "ready";
    const account = (value: unknown): string => {
        const accountId = text(value).trim().toLowerCase();
        if (!accountId || accountId !== printable(accountId)) throw new TypeError("accountId must be the host's account ID");
        return accountId;
    };
    const duration = (value: unknown): number => {
        const seconds = Number(value);
        if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 30 * 86_400) throw new TypeError("seconds must be above 0 and at most 30 days");
        return seconds * 1000;
    };

    function registry<T extends { name: string; resource: string }>(kind: string, entries: Map<string, T>, method: "priority" | "check") {
        return Object.freeze({
            register(definition: T): () => boolean {
                const name = String(definition?.name ?? "").trim().toLowerCase();
                if (!NAME.test(name)) throw new TypeError(`${kind} name must be 1-64 lowercase letters, numbers, dots, colons, underscores or hyphens`);
                const run = (definition as unknown as Record<string, unknown>)[method];
                if (typeof run !== "function") throw new TypeError(`${kind} ${method} must be a function`);
                if (entries.has(name)) throw new Error(`The ${kind} '${name}' is already registered`);
                const entry = Object.freeze({ name, resource: String(definition.resource || "unknown"), [method]: run }) as unknown as T;
                entries.set(name, entry);
                return () => entries.get(name) === entry && entries.delete(name);
            },
            unregister: (name: string): boolean => entries.delete(String(name ?? "").trim().toLowerCase()),
            list: (): HmpQueueRegistration[] => [...entries.values()].map(({ name, resource }) => ({ name, resource })),
        });
    }

    function view(entry: Entry<Join>, position = queue.position(entry)): HmpQueuePlayer {
        const estimate = queue.estimate(position);
        return {
            accountId: entry.key, nickname: entry.ticket.nickname, state: entry.ready ? "waiting" : "checking", position,
            priority: entry.priority, waitedMs: Math.round(now() - entry.joinedAt), estimatedMs: estimate === null ? null : Math.round(estimate),
        };
    }

    const players = Object.freeze({
        get(value: string): HmpQueuePlayer {
            const accountId = account(value);
            const entry = queue.get(accountId);
            if (entry) return view(entry);
            return { accountId, nickname: "", state: queue.isAdmitted(accountId) ? "admitted" : "none", position: 0, priority: 0, waitedMs: 0, estimatedMs: null };
        },
        list(page: { offset?: number; limit?: number } = {}): HmpQueuePlayer[] {
            const offset = Math.max(0, Math.trunc(Number(page?.offset) || 0));
            const limit = Math.max(1, Math.min(PAGE, Math.trunc(Number(page?.limit) || PAGE)));
            return queue.list(offset, limit).map((entry, index) => view(entry, offset + index + 1));
        },
    });

    const priorities = Object.freeze({
        ...registry("priority provider", providers, "priority"),
        grant(value: string, priority: number, seconds: number, by?: string): boolean {
            const accountId = account(value);
            const durationMs = duration(seconds);
            if (!Number.isSafeInteger(priority) || Math.abs(priority) > PRIORITY_LIMIT) throw new TypeError(`priority must be a whole number up to ${PRIORITY_LIMIT}`);
            if (!usable() || !queue.grant(accountId, priority, durationMs)) return false;
            audit("priority", by, accountId, `${priority} for ${Math.round(durationMs / 1000)} s`);
            return true;
        },
        revoke(value: string, by?: string): boolean {
            const accountId = account(value);
            if (!queue.revoke(accountId)) return false;
            audit("priority-revoke", by, accountId);
            return true;
        },
    });

    const reservations = Object.freeze({
        hold(value: string, seconds: number, by?: string): boolean {
            const accountId = account(value);
            const durationMs = duration(seconds);
            if (!usable() || !queue.hold(accountId, durationMs)) return false;
            audit("hold", by, accountId, `${Math.round(durationMs / 1000)} s`);
            return true;
        },
        release(value: string, by?: string): boolean {
            const accountId = account(value);
            if (!queue.releaseHold(accountId)) return false;
            audit("hold-release", by, accountId);
            return true;
        },
    });

    function setPaused(value: boolean, by?: string): boolean {
        if (!usable() || paused === value) return false;
        paused = value;
        audit(value ? "pause" : "resume", by);
        queue.setPaused(value);
        return true;
    }

    const admin = Object.freeze({
        remove(value: string, reason?: string, by?: string): boolean {
            const accountId = account(value);
            const entry = queue.get(accountId);
            const removed = entry ? refuse(entry, text(reason, 400).trim() || messages.removed, "removed") : false;
            // Whoever left a moment ago does not come back to the place they are being removed from.
            const forgotten = queue.forget(accountId);
            if (removed || forgotten) audit("remove", by, accountId, text(reason, 400));
            return removed || forgotten;
        },
        pause: (by?: string): boolean => setPaused(true, by),
        resume: (by?: string): boolean => setPaused(false, by),
        setMaintenance(enabled: boolean, message?: string, by?: string): boolean {
            if (!usable()) return false;
            const line = text(message, 400).trim();
            if (line) messages.maintenance = line;
            const changed = maintenance !== (enabled === true);
            maintenance = enabled === true;
            if (changed) audit(maintenance ? "maintenance-on" : "maintenance-off", by, "", line);
            if (changed && maintenance) {
                for (const entry of queue.entries()) {
                    if (entry.ready && entry.priority < config.maintenance.minimumPriority) refuse(entry, messages.maintenance);
                }
            }
            return changed;
        },
        setMaxPlayers(value: number | null, by?: string): boolean {
            const limit = config.maxPlayers || 0;
            const wanted = value === null ? limit : value;
            if (!Number.isSafeInteger(wanted) || wanted < 0 || wanted > limit) throw new TypeError(`maxPlayers must be a whole number up to ${limit}`);
            if (!usable()) return false;
            audit("max-players", by, "", String(wanted));
            queue.setMaxPlayers(wanted);
            return true;
        },
    });

    function status(): HmpQueueStatus {
        const counts = queue.counts();
        const perPlace = queue.estimate(1);
        return {
            state, lastError: degraded, paused, maintenance,
            maxPlayers: running ? counts.maxPlayers : 0, active: counts.active, admitted: counts.admitted, held: counts.held, waiting: counts.waiting,
            free: running ? Math.max(0, queue.free()) : 0,
            estimatedMsPerPlace: perPlace === null ? null : Math.round(perPlace),
            totals: { ...totals, averageWaitMs: waitedCount ? Math.round(waitedMs / waitedCount) : 0 },
        };
    }

    /** Counts the players already in and starts the clock. */
    function start(current: Player[]): void {
        if (!running || timer) return;
        for (const player of current) connected(player);
        timer = setInterval(tick, TICK_MS);
    }

    function removeForResource(resource: string): void {
        for (const entries of [providers, conditions]) {
            for (const [name, entry] of entries as Map<string, { resource: string }>) if (entry.resource === resource) entries.delete(name);
        }
    }

    /** Turns everyone away with a reason: their Promises end with this resource, and the host would only say it failed. */
    function stop(): void {
        if (timer) clearInterval(timer);
        timer = null;
        if (state === "stopped") return;
        state = "stopped";
        for (const entry of queue.entries()) {
            if (!queue.leave(entry, true)) continue;
            turnAway(entry.ticket, messages.stopped);
            entry.ticket.answer();
        }
        providers.clear();
        conditions.clear();
    }

    const api: HmpQueue = Object.freeze({
        status, players, priorities,
        conditions: Object.freeze(registry("condition", conditions, "check")),
        reservations, admin,
    });
    return Object.freeze({ api, connecting, connected, disconnected, start, stop, tick, removeForResource, save: queue.save, restore: queue.restore });
}

export type QueueService = ReturnType<typeof createService>;
export { createService };
