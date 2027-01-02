import serviceModule = require("./service");
import type { HmpCore } from "../../hmp-core/types";
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpPvpHit } from "../types";

const { createPvpService } = serviceModule;
const Hmp = Imports.get<HmpLibServer<HogwartsMpPlayer>>("hmp-lib");
const core = Imports.get<HmpCore<HogwartsMpPlayer>>("hmp-core");
const logger = Hmp.logger.create("hmp-pvp");

interface Config {
    defaultDecision: "allow" | "deny";
    lethalMode: boolean;
    enableCommands: boolean;
    command: string;
    adminGroups: Array<{ key: string; minimumGrade?: number }>;
}

const configured = Hmp.config.load<Config & Record<string, unknown>>(
    process.env.HMP_PVP_CONFIG || "data/hmp-pvp.json",
    {
        defaults: {
            defaultDecision: "allow",
            lethalMode: false,
            enableCommands: true,
            command: "pvp",
            adminGroups: [{ key: "admin", minimumGrade: 1 }],
        },
    },
);

if (configured.defaultDecision !== "allow" && configured.defaultDecision !== "deny") {
    throw new TypeError("hmp-pvp defaultDecision must be allow or deny");
}
if (!Array.isArray(configured.adminGroups)) {
    throw new TypeError("hmp-pvp adminGroups must be an array");
}

const command = String(configured.command || "pvp").trim().toLowerCase();
if (!/^[a-z0-9_-]{1,40}$/.test(command)) {
    throw new TypeError("hmp-pvp command is invalid");
}

// The host owns who may hurt whom and resolves it for every client, late joiners included: lethal mode is its
// rules' `who: "everyone"`. Clients only hear the flag.
function applyMode(enabled: boolean, playerId?: number): boolean {
    let effective = enabled;
    if (playerId === undefined) {
        const who = Pvp.getRules().who;
        if (enabled && who !== "everyone") Pvp.configure({ who: "everyone" });
        else if (!enabled && who === "everyone") Pvp.configure({ who: "none" });
        effective = Pvp.getRules().who === "everyone";
    }
    const recipients = playerId === undefined
        ? PlayerManager.getAll()
        : [PlayerManager.getById(playerId)].filter((player): player is HogwartsMpPlayer => Boolean(player));
    const payload = JSON.stringify({ enabled: effective });
    for (const player of recipients) {
        try { player.emit("hmp-pvp:mode", payload); }
        catch (error) { logger.warn("Could not send PvP mode to a player", error); }
    }
    return effective;
}

function sessionKeyOf(player: HogwartsMpPlayer | number): unknown {
    const session = core.sessions?.get?.(player) as { sessionId?: unknown; connectedAt?: unknown } | null | undefined;
    return session?.sessionId ?? session?.connectedAt ?? null;
}

function characterIdOf(player: HogwartsMpPlayer | number): unknown {
    return core.characters?.active?.(player)?.id ?? null;
}

const pvp = createPvpService({
    defaultDecision: configured.defaultDecision,
    initialLethalMode: configured.lethalMode === true,
    install: (policy) => {
        Pvp.setPolicy((hit) => policy(hit as HmpPvpHit));
    },
    clearPolicy: () => {
        Pvp.setPolicy(null);
    },
    vitals: (id) => Pvp.getVitals(id),
    applyMode,
    modeChanged: (enabled, context) => {
        try {
            void Promise.resolve(Events.emit("hmp:pvp:lethal-mode-changed", { enabled, ...context })).catch((error: unknown) => logger.warn("A lethal-mode listener failed", error));
        } catch (error) {
            logger.warn("A lethal-mode listener failed", error);
        }
    },
    warn: (message) => logger.warn(message),
});

Exports.register("policy", pvp.policy);
Exports.register("mode", pvp.mode);
Exports.register("vitals", pvp.vitals);
Exports.register("status", pvp.status);

Events.on("hmp:session:ready", (session: unknown) => {
    const player = session && typeof session === "object" && "player" in session
        ? (session.player as HogwartsMpPlayer)
        : null;
    if (player && pvp.mode.isLethal()) pvp.mode.sync(player);
});
// Staff tools and other resources may change the rules directly; the mode follows them.
Events.on("pvpRulesChanged", () => {
    if (pvp.status().state === "stopped") return;
    const live = Pvp.getRules();
    if (!live || typeof live !== "object") return;
    pvp.mode.setLethal(live.who === "everyone", {
        resource: "pvpRulesChanged",
        reason: "host PvP rules changed",
    });
});
Events.on("pvp:lethalMode", (enabled: unknown) => {
    if (pvp.status().state === "stopped") return;
    pvp.mode.setLethal(enabled === true, {
        resource: "pvp:lethalMode",
        reason: "compatibility event",
    });
});
Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-pvp") {
        pvp.stop();
    } else {
        pvp.cleanup(name);
    }
});

async function isAdmin(player: HogwartsMpPlayer): Promise<boolean> {
    return core.groups.staff(player, configured.adminGroups);
}

function announce(message: string): void {
    for (const player of PlayerManager.getAll()) {
        try { player.sendChat?.(`[pvp] ${message}`); }
        catch (error) { logger.warn("Could not send a PvP announcement to a player", error); }
    }
}

if (configured.enableCommands !== false) {
    Events.on(
        "chatCommand",
        (player: HogwartsMpPlayer, _message: unknown, rawCommand: unknown, rawArgs: unknown) => {
            if (pvp.status().state === "stopped") return;
            const invoked = String(rawCommand || "").toLowerCase();
            if (invoked !== command && invoked !== "pvpstatus") return;

            const args = Array.isArray(rawArgs) ? rawArgs.map(String) : [];
            const reply = (message: string) => { try { player.sendChat?.(`[pvp] ${message}`); } catch (_) { /* left */ } };

            void (async () => {
                const action = invoked === "pvpstatus"
                    ? "status"
                    : String(args[0] || "status").toLowerCase();

                if (action === "status") {
                    const status = pvp.status();
                    reply(
                        `${status.lethalMode ? "LETHAL" : "lethal off"}; default ${status.defaultDecision}; `
                        + `${status.rules} rule(s), ${status.allowed} allowed / `
                        + `${status.denied} denied / ${status.errors} errors`,
                    );
                    return;
                }

                const playerId = Number(player.id);
                const sessionKey = sessionKeyOf(playerId);
                const characterId = characterIdOf(playerId);
                const allowed = await isAdmin(player);
                if (
                    pvp.status().state === "stopped"
                    || !PlayerManager.getById(playerId)
                    || sessionKeyOf(playerId) !== sessionKey
                    || characterIdOf(playerId) !== characterId
                ) {
                    return;
                }
                if (!allowed) {
                    reply("You do not have permission to change PvP mode.");
                    return;
                }

                if (action === "lethal") {
                    const setting = args.length < 2 ? "on" : String(args[1]).trim().toLowerCase();
                    if (args.length > 2 || (setting !== "on" && setting !== "off")) {
                        reply(`Usage: /${command} <status|lethal on|lethal off>`);
                        return;
                    }
                    const enabled = setting === "on";
                    const changed = pvp.mode.setLethal(enabled, {
                        resource: "hmp-pvp:command",
                        actor: player,
                        reason: "staff command",
                    });
                    if (pvp.mode.isLethal() !== enabled) {
                        reply(`Host PvP rules kept lethal mode ${pvp.mode.isLethal() ? "on" : "off"}.`);
                        return;
                    }
                    if (!changed) {
                        reply(`Lethal mode is already ${enabled ? "on" : "off"}.`);
                        return;
                    }
                    announce(
                        `open-world LETHAL PvP ${enabled
                            ? "ON — everyone is targetable and lethal spells can cause real death"
                            : "off — consent-only rules restored"}`,
                    );
                    return;
                }

                reply(`Usage: /${command} <status|lethal on|lethal off>`);
            })().catch((error) => {
                reply(error instanceof Error ? error.message : String(error));
            });
        },
    );
}

logger.info(
    `PvP policy broker ready; ${pvp.mode.isLethal()
        ? "LETHAL mode"
        : `default ${configured.defaultDecision}`}`,
);
