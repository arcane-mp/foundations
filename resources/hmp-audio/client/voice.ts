// Voice chat volume on the player's own client. Voice chat plays outside the game's sound engine, so the
// game's volume settings never reach it; Voice.setVolume does (1 is normal, 4 the most).
//
// Two keys from the server's config (voiceVolume.upKey and downKey, Page Up and Page Down by default) turn
// the voices up or down by voiceVolume.step percent. On ArcaneMP 1.18 or newer they are rows of the game's
// Controls page, through hmp-lib's shortcuts, and the config's keys are their defaults. A small panel shows the percentage at the top left for
// a moment, without taking focus: the player keeps moving and no cursor shows. The server keeps the choice
// for the player's account.
import sharedVoice = require("../shared/voice");

const { roundVoiceVolume, VOICE_VOLUME_MAX } = sharedVoice;

export { VOICE_VOLUME_MAX };
export const VOICE_PANEL_URL = "fw://resources/hmp-audio/dist/voice.html";
const PANEL_MS = 1500;

export interface NativeVoice {
    setVolume(volume: number): unknown;
    getVolume?(): number;
}

export interface VoiceWeb {
    createView(url: string, options?: { focus?: boolean }): number;
    destroyView(view: number): boolean;
    on(view: number, eventName: string, listener: (payload?: unknown) => unknown): void;
    emit(view: number, eventName: string, payload?: unknown): boolean;
}

export interface VoiceKeys {
    bind(key: string, state: "down", handler: () => void): boolean;
    unbind(key: string, state: "down", handler: () => void): boolean;
}

/** hmp-lib's shortcuts: a labelled one is a Controls row the player can rebind. */
export interface VoiceShortcuts {
    register(definition: { resource: string; id: string; key: string; label?: string; category?: string; state?: "down"; handler(): unknown }): () => boolean;
}

export interface VoiceVolumeOptions {
    voice: NativeVoice | null;
    web: VoiceWeb;
    /** The host's Key, which binds the server's keys before the Controls page. */
    keys: VoiceKeys;
    /** hmp-lib's shortcuts on ArcaneMP 1.18 or newer, where the keys are Controls rows; null before. */
    shortcuts?: VoiceShortcuts | null;
    emitServer(eventName: string, payload: string): void;
    after(handler: () => void, ms: number): unknown;
    cancel(timer: unknown): void;
    warn?(message: string): void;
    debug?(message: string): void;
}

export interface VoiceVolumeKeys {
    upKey: string;
    downKey: string;
    /** Percent per press. */
    step: number;
    /** The panel's label. */
    label?: string;
}

/** One press up (positive) or down (negative) moves the volume by `step` percent. */
export function stepVoiceVolume(current: number, direction: number, step: number): number {
    return roundVoiceVolume(current + Math.sign(direction) * (step / 100)) ?? current;
}

export function createVoiceVolume(options: VoiceVolumeOptions) {
    let volume = 1;
    let view = -1;
    let ready = false;
    let hideTimer: unknown = null;
    let changed = false;
    let bound: VoiceVolumeKeys | null = null;
    let unregister: Array<() => boolean> = [];
    const up = () => press(1);
    const down = () => press(-1);

    // The gain the host holds now: another resource may have changed it, so presses start from there.
    function readVolume(): void {
        try {
            const current = roundVoiceVolume(options.voice?.getVolume?.());
            if (current !== null) volume = current;
        } catch {}
    }

    function apply(value: unknown): boolean {
        const next = roundVoiceVolume(value);
        if (next === null || !options.voice) return false;
        try {
            options.voice.setVolume(next);
        } catch {
            readVolume();
            return false;
        }
        volume = next;
        return true;
    }

    function show(): void {
        if (view !== -1 && ready) options.web.emit(view, "voice:show", { volume, max: VOICE_VOLUME_MAX, label: bound?.label || "Voices" });
    }

    function hide(): void {
        hideTimer = null;
        if (view !== -1) {
            try { options.web.destroyView(view); } catch {}
            view = -1;
            ready = false;
        }
        if (changed) options.emitServer("hmp-audio:voice-volume", JSON.stringify({ volume }));
        changed = false;
    }

    function press(direction: number): void {
        if (!bound) return;
        readVolume();
        if (!apply(stepVoiceVolume(volume, direction, bound.step))) return;
        options.debug?.(`Voice volume ${Math.round(volume * 100)} %`);
        changed = true;
        if (view === -1) {
            ready = false;
            view = options.web.createView(VOICE_PANEL_URL, { focus: false });
            options.web.on(view, "voice:ready", () => {
                ready = true;
                show();
            });
        }
        show();
        if (hideTimer !== null) options.cancel(hideTimer);
        hideTimer = options.after(hide, PANEL_MS);
    }

    function unbind(): void {
        if (!bound) return;
        if (options.shortcuts) {
            for (const remove of unregister) { try { remove(); } catch {} }
            unregister = [];
        } else {
            try { options.keys.unbind(bound.upKey, "down", up); } catch {}
            try { options.keys.unbind(bound.downKey, "down", down); } catch {}
        }
        bound = null;
    }

    /**
     * Binds the server's keys; a key the host does not know is warned about and left unbound. The server
     * sends the keys on every step of a join, so keys already bound are kept as they are. A player's own
     * key from the Controls page outlasts a new default.
     */
    function configure(keys: VoiceVolumeKeys): "bound" | "kept" | null {
        const step = Number(keys?.step);
        if (!keys || !keys.upKey || !keys.downKey || typeof keys.upKey !== "string" || typeof keys.downKey !== "string" || !(step >= 1 && step <= 100)) return null;
        const label = typeof keys.label === "string" && keys.label ? keys.label : "Voices";
        if (bound && bound.upKey === keys.upKey && bound.downKey === keys.downKey && bound.step === step && bound.label === label) return "kept";
        unbind();
        bound = { upKey: keys.upKey, downKey: keys.downKey, step, label };
        for (const [id, key, label, handler] of [["voice-up", bound.upKey, "Turn voices up", up], ["voice-down", bound.downKey, "Turn voices down", down]] as const) {
            try {
                if (options.shortcuts) unregister.push(options.shortcuts.register({ resource: "hmp-audio", id, key, label, category: "Voice chat", state: "down", handler }));
                else options.keys.bind(key, "down", handler);
            } catch (error) {
                options.warn?.(`Could not bind the voice volume key '${key}': ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return "bound";
    }

    function stop(): void {
        unbind();
        if (hideTimer !== null) options.cancel(hideTimer);
        hide();
    }

    readVolume();

    return {
        apply,
        configure,
        press,
        stop,
        volume: () => volume,
        isShown: () => view !== -1,
    };
}
