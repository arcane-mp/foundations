import serviceModule = require("./service");
import voiceModule = require("./voice");
import type { HmpLibClient } from "../../hmp-lib/types";
import type { NativeClientAudio } from "./internal";
import type { NativeVoice } from "./voice";

declare const Audio: NativeClientAudio;
declare const Voice: NativeVoice | undefined;

const { createAudioClient } = serviceModule;
const { createVoiceVolume } = voiceModule;
const Hmp = Imports.get<HmpLibClient>("hmp-lib");
const logger = Hmp.logger.create("hmp-audio");
const audio = createAudioClient({ native: Audio });
// A host without voice chat, web views or key bindings has nothing to turn up.
const voiceVolume = typeof Voice !== "undefined" && typeof Web !== "undefined" && typeof Key !== "undefined"
    ? createVoiceVolume({
        voice: Voice,
        web: Web,
        keys: Key,
        // The Controls page arrived in ArcaneMP 1.18; an older host binds the server's keys with Key.bind, as before.
        shortcuts: typeof Keybinds === "undefined" ? null : Hmp.input.shortcuts,
        emitServer: (eventName, payload) => Events.emitServer(eventName, payload),
        after: (handler, ms) => setTimeout(handler, ms),
        cancel: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
        warn: (message) => logger.warn(message),
        debug: (message) => logger.info(message),
    })
    : null;
if (!voiceVolume) logger.warn(`Voice volume keys are off: this host has no ${[["Voice", typeof Voice], ["Web", typeof Web], ["Key", typeof Key]].filter(([, type]) => type === "undefined").map(([name]) => name).join(", ")}`);

function readJson(payload: unknown): Record<string, unknown> {
    if (payload && typeof payload === "object") return payload as Record<string, unknown>;
    try { return JSON.parse(String(payload)) || {}; } catch { return {}; }
}

Events.on("hmp-audio:voice-volume", (payload: unknown) => {
    if (voiceVolume && !voiceVolume.apply(readJson(payload).volume)) logger.warn("Rejected a malformed voice volume");
});
Events.on("hmp-audio:voice-keys", (payload: unknown) => {
    const keys = readJson(payload);
    if (!voiceVolume) return;
    const result = voiceVolume.configure({ upKey: String(keys.upKey || ""), downKey: String(keys.downKey || ""), step: Number(keys.step), label: String(keys.label || "") });
    if (result === "bound") logger.info(`Voice volume on ${keys.upKey} (up) and ${keys.downKey} (down), ${keys.step} % a press`);
    else if (result === null) logger.warn("Rejected malformed voice volume keys");
});

for (const name of ["sounds", "catalog", "banks", "status"] as const) Exports.register(name, audio[name]);

Events.on("hmp-audio:catalog", (payload: unknown) => {
    if (!audio.applyCatalog(payload)) logger.warn("Rejected malformed server audio catalog");
});
Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-audio") {
        audio.stop();
        voiceVolume?.stop();
    } else audio.cleanup(name);
});
Events.emitServer("hmp-audio:ready", "{}");

logger.info("Client audio coordinator ready");
