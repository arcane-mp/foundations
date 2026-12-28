import type { Connection } from "../server/internal";

export type Outcome = "admitted" | "full" | "refused" | "timedOut" | "left";

export interface Request {
    connection: Connection;
    accountId: string;
    outcome: Outcome | null;
    reason: string;
    lines: string[];
    /** The running game it comes from, which asks again under the same one. */
    game: number;
}

/**
 * The host's side of a join, after the Framework's ConnectionGate: a request waits until the handler settles, a reject
 * wins over that, 30 seconds without a status line turn it away, and letting one in still needs a free slot. An admitted
 * player loads for a while before `playerConnect`. Decisions are applied by `step`, as the host applies them once a tick.
 *
 * A connection object names the game, not the request: after the same game asked again, the object of its first request
 * answers for the second.
 */
export function fakeHost(options: { maxPlayers: number; now: () => number; loadMs?: number; connecting: (connection: Connection) => unknown }) {
    const waiting = new Map<Request, { settled: "no" | "yes" | "failed"; refusal: string | null; deadline: number }>();
    /** Players loading in, and when the host drops those that never will. */
    const loading = new Map<Request, number>();
    const players = new Map<number, Request>();
    const latest = new Map<number, Request>();
    let nextId = 1;
    let nextGame = 1;

    /** `again` is an earlier request of the same running game, which is over by now. */
    function request(accountId: string, extra: Partial<Connection> = {}, again?: Request): Request {
        if (again) abandon(again);
        const game = again ? again.game : nextGame++;
        // One game runs per account: its earlier connection has gone silent, and times out.
        for (const [other, until] of loading) if (other.accountId === accountId) loading.set(other, Math.min(until, options.now() + 10_000));
        const state = { settled: "no" as "no" | "yes" | "failed", refusal: null as string | null, deadline: options.now() + 30_000 };
        const current = () => {
            const asked = latest.get(game)!, found = waiting.get(asked);
            return found && found.refusal === null ? { asked, found } : null;
        };
        const connection: Connection = {
            accountId, nickname: `Player ${accountId}`, steamId: "", epicId: "", discordId: "", hardwareId: "", ticket: "", ip: "203.0.113.7",
            reject(reason = "The server refused the connection.") { const now = current(); if (now) now.found.refusal = reason; },
            update(message) { const now = current(); if (now) { now.found.deadline = options.now() + 30_000; now.asked.lines.push(message); } },
            isPending: () => current() !== null,
            ...extra,
        };
        const entry: Request = { connection, accountId, outcome: null, reason: "", lines: [], game };
        waiting.set(entry, state);
        latest.set(game, entry);
        Promise.resolve(options.connecting(connection)).then(() => { state.settled = "yes"; }, () => { state.settled = "failed"; });
        return entry;
    }

    function decide(entry: Request, outcome: Outcome, reason = ""): void {
        waiting.delete(entry);
        entry.outcome = outcome;
        entry.reason = reason;
    }

    async function step(): Promise<void> {
        await new Promise((resolve) => setImmediate(resolve));
        for (const [entry, until] of loading) if (options.now() >= until) loading.delete(entry);
        for (const [entry, state] of [...waiting]) {
            if (state.refusal !== null) decide(entry, "refused", state.refusal);
            else if (state.settled === "failed") decide(entry, "refused", "The server could not check your connection. Try again later.");
            else if (state.settled === "yes") {
                if (players.size + loading.size >= options.maxPlayers) decide(entry, "full", "The server is full.");
                else { decide(entry, "admitted"); loading.set(entry, options.now() + (options.loadMs ?? Infinity)); }
            } else if (options.now() >= state.deadline) decide(entry, "timedOut");
        }
    }

    /** The player gives up while waiting, or while loading. */
    function abandon(entry: Request): void {
        if (waiting.has(entry)) decide(entry, "left");
        loading.delete(entry);
    }

    return {
        request, step, waiting, loading, players, abandon,
        /** The player finished loading; the caller raises `playerConnect` with what this returns. */
        join(entry: Request): { id: number; accountId: string } | null {
            if (!loading.delete(entry)) return null;
            const player = { id: nextId++, accountId: entry.accountId };
            players.set(player.id, entry);
            return player;
        },
        leave(id: number): { id: number } { players.delete(id); return { id }; },
    };
}
