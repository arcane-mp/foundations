import configModule = require("./config");
import serviceModule = require("./service");
import voiceModule = require("./voice");
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpCore } from "../../hmp-core/types";
import type { HmpAudioPlayer } from "../types";
import type { NativeServerAudio } from "./internal";

declare const Audio: NativeServerAudio<HmpAudioPlayer>;

const { loadConfig } = configModule;
const { createAudioService } = serviceModule;
const { createVoiceVolumeStore } = voiceModule;
const Hmp = Imports.get<HmpLibServer<HmpAudioPlayer>>("hmp-lib");
const logger = Hmp.logger.create("hmp-audio");
const config = loadConfig(Hmp);
let audio: ReturnType<typeof createAudioService<HmpAudioPlayer>>;
const readyLimit = Hmp.rateLimit.create<number>({ limit: 3, windowMs: 10_000 });
let stopped = false;

function catalogPayload(): string {
    return JSON.stringify({ aliases: Object.fromEntries(audio.catalog.list().map((entry) => [entry.alias, entry.event])) });
}

function safeEmit(player: HmpAudioPlayer, eventName: string, payload: string): boolean {
    if (typeof player?.emit !== "function") return false;
    try { player.emit(eventName, payload); return true; }
    catch { return false; }
}

function syncCatalog(player: HmpAudioPlayer, payload = catalogPayload()): void {
    safeEmit(player, "hmp-audio:catalog", payload);
}

function broadcastCatalog(): void {
    if (stopped) return;
    const payload = catalogPayload();
    for (const player of PlayerManager.getAll()) syncCatalog(player, payload);
}

audio = createAudioService({ native: Audio, config, events: Events, onCatalogChange: broadcastCatalog });
for (const name of ["sounds", "catalog", "banks", "dialogue", "status"] as const) Exports.register(name, audio[name]);
if (Object.keys(config.dialogue).length && !audio.dialogue.current()) logger.warn("dialogue needs a HogwartsMP host with Audio.setDialoguePolicy; this host ignores it");

// Voice chat volume (the two volume keys on the client). The game keeps none, so it is stored per account in
// hmp-core metadata. hmp-core starts after hmp-audio, so it is looked up when a player needs it.
const VOICE_VOLUME_KEY = "hmp-audio.voiceVolume";
const VOICE_SAVE_INTERVAL_MS = 5_000;

function core(): HmpCore<HmpAudioPlayer> | null {
    try { return Imports.get<HmpCore<HmpAudioPlayer>>("hmp-core"); } catch { return null; }
}

function accountIdOf(player: HmpAudioPlayer): number | null {
    try {
        const account = core()?.accounts.getByPlayer(player);
        return account && Number.isSafeInteger(account.id) ? account.id : null;
    } catch {
        return null;
    }
}

const voiceVolumes = createVoiceVolumeStore({
    store: () => {
        const api = core();
        return api ? {
            get: (accountId) => api.metadata.getAccount<number>(accountId, VOICE_VOLUME_KEY),
            set: (accountId, volume) => api.metadata.setAccount(accountId, VOICE_VOLUME_KEY, volume),
        } : null;
    },
    now: () => Date.now(),
    after: (handler, ms) => setTimeout(handler, ms),
    cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    minIntervalMs: VOICE_SAVE_INTERVAL_MS,
    warn: (message) => logger.warn(message),
});

async function sendVoiceVolume(player: HmpAudioPlayer): Promise<void> {
    const accountId = accountIdOf(player);
    if (stopped || accountId === null || typeof player?.emit !== "function") return;
    const volume = await voiceVolumes.read(accountId);
    if (stopped || volume === null || accountIdOf(player) !== accountId) return;
    safeEmit(player, "hmp-audio:voice-volume", JSON.stringify({ volume }));
}

Events.onClient("hmp-audio:voice-volume", (player: HmpAudioPlayer, raw: unknown) => {
    if (stopped || !config.voiceVolume.enabled) return;
    let payload: unknown = raw;
    if (typeof raw === "string") { try { payload = JSON.parse(raw) as unknown; } catch { payload = null; } }
    const volume = payload && typeof payload === "object" ? (payload as { volume?: unknown }).volume : null;
    const accountId = accountIdOf(player);
    if (accountId !== null) voiceVolumes.save(accountId, volume);
});

// The keys and the volume go out on every step of a join: a client script's ready signal can arrive before
// the player can be sent anything. The client skips keys it already has, and the volume is read from the
// metadata once per account and kept. With voiceVolume.enabled false nothing goes out, so no key is bound.
function sendVoice(player: HmpAudioPlayer): void {
    if (stopped || !config.voiceVolume.enabled || typeof player?.emit !== "function") return;
    if (!safeEmit(player, "hmp-audio:voice-keys", JSON.stringify(config.voiceVolume))) return;
    sendVoiceVolume(player).catch((error: unknown) => logger.warn(`Could not read a voice volume: ${error instanceof Error ? error.message : String(error)}`));
}

Events.on("hmp:character:loaded", (payload: { session?: { player?: HmpAudioPlayer } } | undefined) => {
    if (payload?.session?.player) sendVoice(payload.session.player);
});
Events.on("loadingFinished", sendVoice);

Events.onClient("hmp-audio:ready", (player: HmpAudioPlayer) => {
    if (stopped || !readyLimit.allow(Number(player.id))) return;
    syncCatalog(player);
    sendVoice(player);
});

async function isAdmin(player: HmpAudioPlayer): Promise<boolean> {
    const api = core();
    if (!api || typeof api.groups?.staff !== "function") return false;
    const id = player.id;
    try {
        return await api.groups.staff(player, config.adminGroups);
    } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
        if (code !== "HMP_CORE_SESSION_MISSING") {
            logger.warn(`Could not verify audio command permission for #${id}: ${error instanceof Error ? error.message : String(error)}`);
        }
        return false;
    }
}

function resolveCommandEvent(event: string): string | null {
    try { return audio.catalog.resolve(event); } catch { return null; }
}

Events.on("playerConnect", (player: HmpAudioPlayer) => {
    if (!stopped) syncCatalog(player);
});
Events.on("playerDisconnect", (player: HmpAudioPlayer) => {
    readyLimit.reset(Number(player.id));
    audio.sounds.release({ resource: "hmp-audio", id: `command-${player.id}` });
});
Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-audio") {
        stopped = true;
        readyLimit.clear();
        try { audio.stop(); }
        finally { voiceVolumes.stop(); }
    } else audio.cleanup(name);
});

if (config.enableCommands) {
    const commands = Hmp.command.createRouter({ prefix: "[audio]", logger });
    commands.register(config.command, {
        aliases: ["sounds"],
        usage: `/${config.command} <list [search]|play <event> [range]|local <event>|stop <handle>|status>`,
        description: "Inspect and test Foundations audio.",
        guard: async ({ player }) => (await isAdmin(player)) || "You do not have permission to use audio commands.",
    }, ({ player, args, invokedAs, reply, usage }) => {
        const action = String(args.shift() || (invokedAs === "sounds" ? "list" : "status")).toLowerCase();
        const owner = { resource: "hmp-audio", id: `command-${player.id}` };
        if (action === "status") {
            const status = audio.status();
            reply(`${status.activeSounds} tracked sound(s), ${status.aliases} alias(es), ${status.banks} leased bank(s)`);
            return;
        }
        if (action === "list") {
            const entries = audio.catalog.list(args.join(" ")).slice(0, 30);
            reply(entries.map((entry) => `${entry.alias}=${entry.event}`).join(", ") || "No matching aliases.");
            return;
        }
        if (action === "play") {
            const event = args[0];
            if (!event || !player.position) return reply(usage);
            if (config.defaultRange <= 0) {
                reply("Positional /audio play requires a positive defaultRange; use /audio local instead.");
                return;
            }
            let range = config.defaultRange;
            if (args[1] !== undefined) {
                const requested = Number(args[1]);
                if (!Number.isFinite(requested) || requested <= 0) {
                    reply("Range must be a positive number of centimetres (range 0 is not allowed from the chat command).");
                    return;
                }
                range = Math.min(requested, config.defaultRange);
            }
            const resolved = resolveCommandEvent(event);
            if (!resolved) {
                reply("Event name must be a non-empty string up to 200 characters.");
                return;
            }
            audio.sounds.release(owner);
            const handle = audio.sounds.playAt(owner, resolved, player.position, { range });
            reply(handle ? `Playing '${resolved}' at your position as ${handle}.` : `The engine refused '${resolved}'.`);
            return;
        }
        if (action === "local") {
            const event = args[0];
            if (!event) return reply(usage);
            const resolved = resolveCommandEvent(event);
            if (!resolved) {
                reply("Event name must be a non-empty string up to 200 characters.");
                return;
            }
            audio.sounds.release(owner);
            const handle = audio.sounds.playForPlayer(owner, player, resolved);
            reply(handle ? `Playing '${resolved}' privately as ${handle}.` : `The engine refused '${resolved}'.`);
            return;
        }
        if (action === "stop") {
            reply(audio.sounds.stop(owner, args[0] || "") ? "Stopped." : "That handle is not active or is not yours.");
            return;
        }
        reply(usage);
    });
    Events.on("chatCommand", commands.handle);
}

logger.info(`Audio ready with ${audio.catalogCount()} alias(es)`);
