import fs = require("node:fs");
import path = require("node:path");
import type { HmpLibServer } from "../../hmp-lib/types";
import type { QueueConfig, QueueMessages } from "./internal";

/** The most players an ArcaneMP host runs with, whatever `maxplayers` says. */
const HOST_MAXIMUM = 1024;
const PRIORITY_LIMIT = 1_000_000;

const MESSAGES: QueueMessages = {
    checking: "Checking your place in the queue...",
    waiting: "You are {position} of {total} in the queue.",
    estimate: "About {minutes} min left.",
    paused: "The queue is paused. You are {position} of {total}.",
    full: "The queue is full. Try again later.",
    maintenance: "The server is under maintenance. Try again later.",
    refused: "You cannot join this server right now.",
    removed: "You were removed from the queue.",
    stopped: "The queue is restarting. Join again to continue.",
};

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw => value && typeof value === "object" && !Array.isArray(value) ? value as Raw : {};

function whole(value: unknown, name: string, fallback: number, minimum: number, maximum: number): number {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
        throw new TypeError(`hmp-queue ${name} must be a whole number from ${minimum} to ${maximum}`);
    }
    return value;
}

const priority = (value: unknown, name: string, fallback: number): number => whole(value, name, fallback, -PRIORITY_LIMIT, PRIORITY_LIMIT);

function groups(value: unknown, name: string): Array<{ raw: Raw; key: string; minimumGrade: number }> {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new TypeError(`hmp-queue ${name} must be a list`);
    return value.map((entry, index) => {
        const raw = record(entry);
        const key = String(raw.key ?? "").trim();
        if (!key) throw new TypeError(`hmp-queue ${name}[${index}] names no group`);
        return { raw, key, minimumGrade: whole(raw.minimumGrade, `${name}[${index}].minimumGrade`, 0, 0, 1_000_000) };
    });
}

function normalizeConfig(raw: Raw, server: Raw = {}): QueueConfig {
    const reserved = record(raw.reservedSlots);
    const reconnect = record(raw.reconnect);
    const admissions = record(raw.admissions);
    const maintenance = record(raw.maintenance);
    const configured = whole(raw.maxPlayers, "maxPlayers", 0, 0, HOST_MAXIMUM);
    const host = Number.isSafeInteger(server.maxplayers) && Number(server.maxplayers) > 0 ? Math.min(HOST_MAXIMUM, Number(server.maxplayers)) : null;
    // A queue that hands out more slots than the host has would have the host turn players away at the front of the line.
    const maxPlayers = configured && host ? Math.min(configured, host) : configured || host;
    const pool = server["pending-connections"];
    const messages = { ...MESSAGES };
    for (const [key, value] of Object.entries(record(raw.messages))) {
        if (!(key in MESSAGES)) throw new TypeError(`hmp-queue messages has no '${key}'`);
        if (typeof value !== "string" || !value.trim()) throw new TypeError(`hmp-queue messages.${key} must be text`);
        messages[key as keyof QueueMessages] = value;
    }
    const slots = whole(reserved.slots, "reservedSlots.slots", 0, 0, HOST_MAXIMUM);
    if (maxPlayers && slots >= maxPlayers) throw new TypeError(`hmp-queue reservedSlots.slots must be below the ${maxPlayers} slots there are`);
    const command = String(raw.command ?? "queue").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(command)) throw new TypeError(`hmp-queue command '${command}' is not a command name`);
    return {
        enabled: raw.enabled === true,
        maxPlayers,
        hostPool: Number.isSafeInteger(pool) && Number(pool) > 0 ? Number(pool) : null,
        maxQueue: whole(raw.maxQueue, "maxQueue", 1000, 1, 65_535),
        settings: {
            reservedSlots: slots,
            reservedPriority: priority(reserved.minimumPriority, "reservedSlots.minimumPriority", 100),
            agingMs: whole(raw.agingSeconds, "agingSeconds", 0, 0, 86_400) * 1000,
            graceMs: whole(reconnect.graceSeconds, "reconnect.graceSeconds", 120, 0, 3600) * 1000,
            reconnectPriority: priority(reconnect.priority, "reconnect.priority", 50),
            joinTimeoutMs: whole(raw.joinTimeoutSeconds, "joinTimeoutSeconds", 300, 10, 3600) * 1000,
            perSecond: whole(admissions.perSecond, "admissions.perSecond", 5, 0, 1000),
            burst: whole(admissions.burst, "admissions.burst", 10, 1, HOST_MAXIMUM),
        },
        stateFile: String(raw.stateFile ?? "").trim(),
        // The host turns a request away 30 seconds after its last status line, so a visit is never far off.
        updateSeconds: whole(raw.updateSeconds, "updateSeconds", 5, 1, 10),
        lookupTimeoutMs: whole(raw.lookupTimeoutSeconds, "lookupTimeoutSeconds", 5, 1, 20) * 1000,
        maintenance: {
            enabled: maintenance.enabled === true,
            minimumPriority: priority(maintenance.minimumPriority, "maintenance.minimumPriority", 100),
        },
        accountPriorities: new Map(Object.entries(record(raw.accountPriorities))
            .map(([account, value]) => [account.trim().toLowerCase(), priority(value, `accountPriorities.${account}`, 0)])),
        groupPriorities: groups(raw.groupPriorities, "groupPriorities")
            .map(({ raw: entry, key, minimumGrade }, index) => ({ key, minimumGrade, priority: priority(entry.priority, `groupPriorities[${index}].priority`, 0) })),
        adminGroups: groups(raw.adminGroups, "adminGroups").map(({ key, minimumGrade }) => ({ key, minimumGrade })),
        enableCommands: raw.enableCommands !== false,
        command,
        messages,
    };
}

function loadConfig(Hmp: HmpLibServer, options: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): QueueConfig {
    const env = options.env || process.env;
    const cwd = options.cwd || process.cwd();
    const raw = Hmp.config.load<Raw>(env.HMP_QUEUE_CONFIG || "data/hmp-queue.json", {
        cwd,
        defaults: { enabled: false, adminGroups: [{ key: "admin", minimumGrade: 1 }] },
    });
    if (env.HMP_QUEUE_ENABLED !== undefined) raw.enabled = Hmp.config.env.boolean(env.HMP_QUEUE_ENABLED, false);
    let server: Raw = {};
    if (raw.enabled === true) {
        // The host tells scripts neither its slots nor its pool, but both are in the file it was started with.
        try { server = record(JSON.parse(fs.readFileSync(path.resolve(cwd, String(raw.serverConfig || "server.json")), "utf8").replace(/^\uFEFF/, ""))); }
        catch (_) { /* maxPlayers has to be set then */ }
    }
    return normalizeConfig(raw, server);
}

export { loadConfig, normalizeConfig, MESSAGES, PRIORITY_LIMIT };
