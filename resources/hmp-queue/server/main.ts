import { runCommand, USAGE } from "./commands";
import { loadConfig } from "./config";
import { groupPriority } from "./group-priority";
import { createService } from "./service";
import { takeState, writeState } from "./state-file";
import type { HmpCore } from "../../hmp-core/types";
import type { HmpLibServer } from "../../hmp-lib/types";
import type { Player } from "./internal";

const Hmp = Imports.get<HmpLibServer>("hmp-lib");
const logger = Hmp.logger.create("hmp-queue");
const config = loadConfig(Hmp);
const service = createService({ config, logger, events: Events });
const { api } = service;

for (const name of ["status", "players", "priorities", "conditions", "reservations", "admin"] as const) Exports.register(name, api[name]);

// hmp-core is optional, and starts and stops on its own; it is looked up when it is needed.
function core(): HmpCore | null {
    try { return Imports.get<HmpCore>("hmp-core"); } catch (_) { return null; }
}

if (api.status().state === "ready") {
    if (config.stateFile) {
        try { service.restore(takeState(config.stateFile)); }
        catch (error) { logger.warn(`Could not read ${config.stateFile}; the line starts empty: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (config.groupPriorities.length) {
        api.priorities.register({ name: "hmp-core-groups", resource: "hmp-queue", priority: ({ accountId }) => groupPriority(core(), config.groupPriorities, accountId) });
    }
    // Without a playerConnecting handler the host lets everyone in at once, so a queue that is off registers none.
    Events.on("playerConnecting", (connection) => service.connecting(connection));
    Events.on("playerConnect", (player: Player) => service.connected(player));
    Events.on("playerDisconnect", (player: Player) => service.disconnected(player));
    service.start(PlayerManager.getAll());
}

Events.on("resourceStop", (name?: string) => {
    if (name && name !== "hmp-queue") { service.removeForResource(name); return; }
    if (config.stateFile && api.status().state === "ready") {
        try { writeState(config.stateFile, service.save()); }
        catch (error) { logger.warn(`Could not keep the line in ${config.stateFile}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    service.stop();
});

if (config.enableCommands) {
    const commands = Hmp.command.createRouter({ prefix: "[queue]", logger });
    commands.register(config.command, {
        usage: `/${config.command} <${USAGE}>`,
        description: "Inspect and run the join queue.",
        guard: async ({ player }) => {
            const groups = core()?.groups;
            const allowed = groups && typeof groups.staff === "function" ? await groups.staff(player, config.adminGroups).catch(() => false) : false;
            return allowed || "You do not have permission to use queue commands.";
        },
    }, ({ player, args, reply }) => runCommand(api, args, Hmp.player.format(player), reply));
    Events.on("chatCommand", (player, message, command, args) => commands.handle(player, message, command, args));
    // The console is the operator's own, and the way in while maintenance keeps staff out.
    Events.on("consoleCommand", (command: string, args: string[]) => {
        if (String(command).toLowerCase() === config.command) runCommand(api, Array.isArray(args) ? args.map(String) : [], "the console", (line) => logger.info(line));
    });
}

const status = api.status();
if (status.state === "disabled") logger.info("The join queue is off; players join as the host lets them");
else if (status.state === "degraded") logger.error(`The join queue cannot run and players join without it: ${status.lastError}`);
else {
    logger.info(`Join queue ready for ${status.maxPlayers} slots, ${status.active} in use`);
    const pool = config.hostPool ?? 32;
    if (pool < config.maxQueue) {
        logger.warn(`The host holds at most ${pool} waiting joins; set "pending-connections" in server.json to at least maxQueue (${config.maxQueue}) for the queue to grow that long`);
    }
}
