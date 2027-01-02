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
const service = createNpcsService({
    config,
    native: NPC,
    moddedEnemies,
    emit: (eventName, payload) => {
        try {
            void Promise.resolve(Events.emit(eventName, payload)).catch((error: unknown) => logger.warn(`A ${eventName} listener failed`, error));
        } catch (error) {
            logger.warn(`A ${eventName} listener failed`, error);
        }
    },
    player: (id) => PlayerManager.getById(id),
});

Exports.register("catalog", service.catalog);
Exports.register("spawn", service.spawn);
Exports.register("destroy", service.destroy);
Exports.register("clear", service.clear);
Exports.register("get", service.get);
Exports.register("list", service.list);
Exports.register("status", service.status);
Exports.register("movement", service.movement);
Exports.register("setVirtualWorld", service.setVirtualWorld);
Exports.register("setOwner", service.setOwner);
Exports.register("setAutoExecute", service.setAutoExecute);
Exports.register("verifyClaim", service.verifyClaim);

Events.on("npcDied", (id: number) => service.died(id));
// A host without NPC paths never raises these.
Events.on("npcWaypoint", (npc: { id: number }, index: number, lap: number) => service.waypoint(Number(npc?.id), index, lap));
Events.on("npcMoveEnded", (npc: { id: number }, reason: HmpNpcMoveEndReason) => service.moveEnded(Number(npc?.id), reason));
// ArcaneMP 1.18 or newer: client-reported combat, relayed only for a managed NPC the claim can be true of.
Events.on("npcSpellHit", (casterId: number, npcId: number, spell: string, damage: number) => service.spellHit(Number(casterId), npcId, spell, damage));
Events.on("playerDamaged", (player: { id: number }, amount: number, npcId: number) => service.playerDamaged(Number(player?.id), amount, npcId));
Events.on("playerDied", (player: { id: number }, killerNpcId?: number | null) => service.playerDied(Number(player?.id), killerNpcId));
// The map of an NPC spawned while its owner loaded a world: learnt when the owner's location is known again.
Events.on("playerLocationChanged", (player: { id: number }) => service.located(Number(player?.id)));
Events.on("playerDisconnect", (player: { id: number }) => service.playerLeft(Number(player?.id)));
Events.on("resourceStop", (name?: string) => {
    if (!name || name === RESOURCE) service.stop();
    else service.cleanup(name);
});

const status = service.status();
if (config.moddedEnemies?.length && !moddedEnemies) {
    logger.warn(`moddedEnemies needs ArcaneMP 1.16 or newer; this host spawns only the verified catalog, leaving out ${config.moddedEnemies.length} modded enemies`);
}
logger.info(`NPC service ready: ${status.catalogSize} verified enemy definitions${status.moddedEnemies ? `, ${status.moddedEnemies} modded` : ""}`);
