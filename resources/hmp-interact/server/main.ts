import configModule = require("./config");
import serviceModule = require("./service");
import type { HmpInteractPlayer, HmpInteractionEntityKind } from "../types";
import type { InteractEntities } from "./internal";

const { loadConfig } = configModule;
const { createInteractService } = serviceModule;
const Hmp = Imports.get("hmp-lib");
const core = Imports.get("hmp-core");
const inventory = Imports.get("hmp-inventory");
const ui = Imports.get("hmp-ui");
const logger = Hmp.logger.create("hmp-interact");
const config = loadConfig(Hmp);

interface LiveEntity { readonly id: number; readonly position: HogwartsMpVector3; readonly virtualWorld?: number }
type EntityManager = { getAll(): ReadonlyArray<LiveEntity> } | undefined;

/** The host's manager for each kind; any one missing leaves that kind unresolved. */
function manager(kind: Exclude<HmpInteractionEntityKind, "player">): EntityManager {
    if (kind === "npc") return typeof NPCManager === "undefined" ? undefined : NPCManager;
    if (kind === "beast") return typeof BeastManager === "undefined" ? undefined : BeastManager;
    if (kind === "worldObject") return typeof WorldObjectManager === "undefined" ? undefined : WorldObjectManager;
    return typeof CharacterManager === "undefined" ? undefined : CharacterManager;
}

const entities: InteractEntities = {
    resolve(kind, id) {
        const found: LiveEntity | null | undefined = kind === "player"
            ? (typeof PlayerManager.getById === "function" ? PlayerManager.getById(id) : PlayerManager.getAll().find((player) => player.id === id))
            : manager(kind)?.getAll().find((entity) => entity.id === id);
        return found ? { position: found.position, virtualWorld: found.virtualWorld, handle: found } : null;
    },
};
const interact = createInteractService<HmpInteractPlayer>({
    core,
    inventory,
    ui,
    players: () => PlayerManager.getAll(),
    events: Events,
    worldObjects: typeof WorldObject === "undefined" ? undefined : WorldObject,
    characters: typeof Character === "undefined" ? undefined : Character,
    entities,
    entityPrompts: config.entityPrompts,
    entityScanMs: config.entityScanMs,
    swallowKey: config.swallowKey,
    messages: config.messages,
    timers: { setInterval, clearInterval: (timer) => clearInterval(timer as ReturnType<typeof setInterval>) },
    logger,
});

for (const name of ["register", "unregister", "get", "list", "trigger", "sync", "status"] as const) Exports.register(name, interact[name]);

const readies = Hmp.rateLimit.create<number>({ limit: 3, windowMs: 10_000 });

function payloadId(raw: unknown): string {
    let payload: unknown = raw;
    if (typeof raw === "string") {
        if (raw.length > 512) return "";
        try { payload = JSON.parse(raw); }
        catch (_) { return ""; }
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "";
    const id = (payload as Record<string, unknown>).id;
    return typeof id === "string" && id.trim().length > 0 && id.length <= 64 ? id.trim() : "";
}

Events.onClient("hmp-interact:ready", (player) => {
    if (readies.allow(Number(player.id))) interact.sync(player);
});
Events.onClient("hmp-interact:trigger", (player, raw: unknown) => {
    const id = payloadId(raw);
    if (!id) return;
    interact.trigger(player, id).catch((error) => logger.error("interaction trigger failed", error));
});
Events.onClient("hmp-interact:stand", (player, raw: unknown) => {
    const id = payloadId(raw);
    if (!id) return;
    interact.stand(player, id);
});
// ArcaneMP 1.17 or newer; an older host never raises it, and never seats a rider.
Events.on("playerDetached", (player: HmpInteractPlayer, object: { id: number } | null) => interact.detached(player, Number(object?.id)));
Events.on("playerConnect", (player: HmpInteractPlayer) => interact.sync(player));
Events.on("playerDisconnect", (player: HmpInteractPlayer) => {
    readies.reset(Number(player.id));
    interact.disconnect(player);
});
Events.on("playerLocationChanged", (player: HmpInteractPlayer) => interact.relocated(player));
Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-interact") {
        readies.clear();
        interact.stop();
    } else interact.unregisterResource(name);
});

if (config.enableCommands) {
    const commands = Hmp.command.createRouter({ prefix: "[interact]", logger });
    commands.register(config.command, {
        usage: `/${config.command} outlines [on|off]`,
        description: "Outline the interaction zones around you, on your screen only.",
    }, ({ player, args, reply, usage }) => {
        if (String(args[0] || "").toLowerCase() !== "outlines") { reply(usage); return; }
        const choice = String(args[1] || "").toLowerCase();
        const enabled = interact.setOutlines(player, choice === "on" ? true : choice === "off" ? false : undefined);
        reply(enabled ? "Outlining interaction zones: amber where F works, blue where its prompt shows." : "Zone outlines off.");
    });
    Events.on("chatCommand", commands.handle);
}

logger.info("interaction registry ready");
