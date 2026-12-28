import type { QueueSettings } from "./queue";

export interface Logger {
    debug(...args: unknown[]): unknown;
    info(...args: unknown[]): unknown;
    warn(...args: unknown[]): unknown;
    error(...args: unknown[]): unknown;
}

export interface QueueMessages {
    checking: string;
    waiting: string;
    estimate: string;
    paused: string;
    full: string;
    maintenance: string;
    refused: string;
    removed: string;
    stopped: string;
}

export interface QueueConfig {
    enabled: boolean;
    /** What was found in the config or server.json; null when neither names one. */
    maxPlayers: number | null;
    /** `pending-connections` of server.json; null when it does not name one. */
    hostPool: number | null;
    maxQueue: number;
    settings: Omit<QueueSettings, "maxPlayers">;
    /** Where places are kept over a restart; empty to forget them. */
    stateFile: string;
    updateSeconds: number;
    lookupTimeoutMs: number;
    maintenance: { enabled: boolean; minimumPriority: number };
    accountPriorities: ReadonlyMap<string, number>;
    groupPriorities: ReadonlyArray<{ key: string; minimumGrade: number; priority: number }>;
    adminGroups: ReadonlyArray<{ key: string; minimumGrade: number }>;
    enableCommands: boolean;
    command: string;
    messages: QueueMessages;
}

export type Connection = HogwartsMpPendingConnection;

export interface Player {
    id: number;
    accountId?: string;
    nickname?: string;
}
