import type { HmpQueue } from "../types";

const PAGE_SIZE = 10;
const USAGE = "status | list [page] | remove <account|#place> [reason] | priority <account|#place> <number> <minutes> | unpriority <account> | hold <account> <minutes> | unhold <account> | pause | resume | maintenance <on|off> [message] | slots <number|reset>";

const minutes = (milliseconds: number): string => `${Math.max(0, Math.round(milliseconds / 60_000))} min`;

/** Runs one `/queue` line for a staff member or the server console; `by` names them in the log. */
function runCommand(queue: HmpQueue, args: ReadonlyArray<string>, by: string, reply: (line: string) => unknown): void {
    const action = String(args[0] || "status").toLowerCase();
    /** An account ID, or `#3` for whoever is third in line. */
    const target = (): string | null => {
        const value = String(args[1] || "");
        if (!value.startsWith("#")) return value || null;
        const place = Number(value.slice(1));
        return Number.isSafeInteger(place) && place > 0 ? queue.players.list({ offset: place - 1, limit: 1 })[0]?.accountId || null : null;
    };
    const usage = (): unknown => reply(`Usage: ${USAGE}`);
    const number = (value: string | undefined): number => value === undefined || !value.trim() ? NaN : Number(value);
    const rest = (from: number): string => args.slice(from).join(" ");

    if (action === "status") {
        const status = queue.status();
        const modes = [status.state, status.paused ? "paused" : "", status.maintenance ? "maintenance" : ""].filter(Boolean).join(", ");
        reply(`Queue ${modes}: ${status.waiting} waiting, ${status.active}/${status.maxPlayers} in, ${status.admitted} loading, ${status.held} held.`);
        if (status.estimatedMsPerPlace !== null) reply(`About ${Math.round(status.estimatedMsPerPlace / 1000)} s a place; ${minutes(status.totals.averageWaitMs)} average wait.`);
        return;
    }
    if (action === "list") {
        const page = Math.max(1, Math.trunc(Number(args[1])) || 1);
        const offset = (page - 1) * PAGE_SIZE;
        const entries = queue.players.list({ offset, limit: PAGE_SIZE });
        if (!entries.length) { reply(page > 1 ? "Nobody on that page." : "Nobody is waiting."); return; }
        for (const entry of entries) reply(`#${entry.position} ${entry.nickname || "unnamed"} ${entry.accountId} priority ${entry.priority}, ${minutes(entry.waitedMs)}`);
        return;
    }
    if (action === "pause" || action === "resume") {
        reply(queue.admin[action](by) ? `Queue ${action}d.` : `The queue is not ${action === "pause" ? "running" : "paused"}.`);
        return;
    }
    if (action === "maintenance") {
        const mode = String(args[1] || "").toLowerCase();
        if (mode !== "on" && mode !== "off") { usage(); return; }
        reply(queue.admin.setMaintenance(mode === "on", rest(2), by) ? `Maintenance ${mode}.` : `Maintenance is already ${mode}, or the queue is not running.`);
        return;
    }
    if (action === "slots") {
        const reset = String(args[1] || "").toLowerCase() === "reset";
        const wanted = number(args[1]);
        if (!reset && (!Number.isSafeInteger(wanted) || wanted < 0)) { usage(); return; }
        try { reply(queue.admin.setMaxPlayers(reset ? null : wanted, by) ? `The queue now fills ${queue.status().maxPlayers} slots.` : "The queue is not running."); }
        catch (error) { reply(error instanceof Error ? error.message : String(error)); }
        return;
    }
    if (!["remove", "priority", "unpriority", "hold", "unhold"].includes(action)) { usage(); return; }
    const accountId = target();
    if (!accountId) { usage(); return; }
    if (action === "remove") reply(queue.admin.remove(accountId, rest(2), by) ? `Removed ${accountId}.` : "They are not in the queue.");
    else if (action === "unpriority") reply(queue.priorities.revoke(accountId, by) ? `Cleared the priority of ${accountId}.` : "They have no temporary priority.");
    else if (action === "unhold") reply(queue.reservations.release(accountId, by) ? `Released the slot of ${accountId}.` : "No slot is held for them.");
    else {
        const priority = action === "priority" ? number(args[2]) : 0;
        const forMinutes = number(args[action === "priority" ? 3 : 2]);
        if (!Number.isSafeInteger(priority) || !(forMinutes > 0)) { usage(); return; }
        try {
            const done = action === "hold" ? queue.reservations.hold(accountId, forMinutes * 60, by) : queue.priorities.grant(accountId, priority, forMinutes * 60, by);
            reply(!done ? "The queue could not do that; see its status." : action === "hold" ? `Holding a slot for ${accountId}.` : `${accountId} has priority ${priority} for ${forMinutes} min.`);
        } catch (error) { reply(error instanceof Error ? error.message : String(error)); }
    }
}

export { runCommand, USAGE };
