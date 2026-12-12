import { loadConfig } from "./config";
import { createNpcsService } from "./service";
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpNpcMoveEndReason } from "../types";
import type { NativeNpcs } from "./internal";

declare const NPC: NativeNpcs;

const RESOURCE = "hmp-npcs";
const Hmp = Imports.get<HmpLibServer>("hmp-lib");
const logger = Hmp.logger.create(RESOURCE);
const config = loadConfig(Hmp);
/** True when the host's release, as ExecutionEnvironment.modVersion names it, is at least major.minor. */
function hostAtLeast(version: unknown, major: number, minor: number): boolean {
    const match = /^(\d+)\.(\d+)/.exec(String(version ?? "").trim());
    if (!match) return false;
    return Number(match[1]) > major || (Number(match[1]) === major && Number(match[2]) >= minor);
}

// NPC.create takes a mod's enemy class from ArcaneMP 1.16. The contract has no member to test for that, so the
// host's own release decides; an unknown or older release keeps the verified catalog only.
const moddedEnemies = typeof ExecutionEnvironment !== "undefined" && hostAtLeast(ExecutionEnvironment.modVersion, 1, 16);
const service = createNpcsService({ config, native: NPC, moddedEnemies, emit: (eventName, payload) => { void Promise.resolve(Events.emit(eventName, payload)).catch((error: unknown) => logger.warn(`A ${eventName} listener failed`, error)); } });

Exports.register("catalog", service.catalog);
Exports.register("spawn", service.spawn);
Exports.register("destroy", service.destroy);
Exports.register("clear", service.clear);
Exports.register("get", service.get);
Exports.register("list", service.list);
Exports.register("status", service.status);
Exports.register("movement", service.movement);
Exports.register("setVirtualWorld", service.setVirtualWorld);

Events.on("npcDied", (id: number) => service.died(id));
// A host without NPC paths never raises these.
Events.on("npcWaypoint", (npc: { id: number }, index: number, lap: number) => service.waypoint(Number(npc?.id), index, lap));
Events.on("npcMoveEnded", (npc: { id: number }, reason: HmpNpcMoveEndReason) => service.moveEnded(Number(npc?.id), reason));
Events.on("resourceStop", (name?: string) => {
    if (!name || name === RESOURCE) service.stop();
    else service.clear(name);
});

const status = service.status();
if (config.moddedEnemies?.length && !moddedEnemies) {
    logger.warn(`moddedEnemies needs ArcaneMP 1.16 or newer; this host spawns only the verified catalog, leaving out ${config.moddedEnemies.length} modded enemies`);
}
logger.info(`NPC service ready: ${status.catalogSize} verified enemy definitions${status.moddedEnemies ? `, ${status.moddedEnemies} modded` : ""}`);
