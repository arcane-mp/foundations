import type { HmpInteractClient, HmpInteractionClientEntityZone, HmpInteractionClientZone, HmpInteractionEntityKind } from "../types";

interface ClientEvents {
    on(eventName: string, listener: (payload?: unknown) => unknown): void;
    emitServer(eventName: string, payload?: unknown): unknown;
}

interface ClientInput {
    shortcuts: {
        register(definition: {
            resource: string; id: string; key: string; label?: string; category?: string; state?: "down" | "up" | "both"; priority?: number;
            when?: () => boolean; handler(key: string, state: "down" | "up"): unknown;
        }): () => boolean;
        /**
         * The shortcut as registered now, its physical key included after a rebind; `bound` is false while the player
         * has its Controls row on no key Key.bind can name.
         */
        get?(id: string, resource?: string): { key: string; bound?: boolean } | null;
    };
}

interface ClientHud {
    showPrompt(key: string, label: string, x: number, y: number, z: number, font?: string): void;
    /** ArcaneMP 1.16 or newer; without it a moving interaction never prompts on this client. */
    showPromptOn?(entityKind: HmpInteractionEntityKind, networkId: number, key: string, label: string, heightCm?: number, font?: string): boolean;
    hidePrompt(): void;
}

const ENTITY_KINDS: ReadonlyArray<string> = ["player", "npc", "beast", "worldObject", "character"];

interface ClientPlayer {
    getPosition(): { x: number; y: number; z: number } | null;
    anchor?(at: { x: number; y: number; z: number; yaw?: number; camera?: boolean; seated?: boolean }): boolean;
    releaseAnchor?(exit?: { x: number; y: number; z: number }): boolean;
    playClip?(clipPath?: string, options?: { loop?: boolean; hold?: boolean }): boolean;
}

interface Seat {
    id: string;
    clip?: string;
    exit?: { x: number; y: number; z: number };
    /** The server carries the player on the interaction's world object; the host holds the pose, not this client. */
    ridden?: boolean;
}

interface ClientGame {
    areControlsLocked(): boolean;
    notify?(message: string): void;
    /** ArcaneMP 1.16 or newer: takes a key from the game while this resource holds it. */
    setKeySwallowed?(key: string, swallowed: boolean): void;
}

interface ShapeColor { r: number; g: number; b: number; a?: number }

interface ClientShapes {
    create(key: string, shape: { type: "ring"; center: { x: number; y: number; z: number }; radius: number; thickness?: number; color?: ShapeColor }): boolean;
    destroy(key: string): boolean;
    destroyAll(): number;
}

/** Closed-test outline colours: where F works, and where its prompt shows when that is nearer. */
const RADIUS_COLOR: ShapeColor = Object.freeze({ r: 1, g: 0.72, b: 0.18, a: 0.9 });
const PROMPT_COLOR: ShapeColor = Object.freeze({ r: 0.3, g: 0.75, b: 1, a: 0.9 });

interface TimerApi {
    setInterval(handler: () => void, milliseconds: number): ReturnType<typeof setInterval>;
    clearInterval(timer: ReturnType<typeof setInterval>): void;
}

function parse(raw: unknown): Record<string, unknown> {
    if (typeof raw === "string") {
        try { return JSON.parse(raw) as Record<string, unknown>; }
        catch (_) { return {}; }
    }
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

function point(raw: unknown): { x: number; y: number; z: number } | undefined {
    const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const coordinates = [value.x, value.y, value.z].map(Number);
    return coordinates.every(Number.isFinite) ? { x: coordinates[0], y: coordinates[1], z: coordinates[2] } : undefined;
}

/** A moving interaction from the snapshot: an entity to follow in place of a position. */
function entityZone(raw: unknown): HmpInteractionClientEntityZone | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const value = raw as Record<string, unknown>;
    const entity = value.entity && typeof value.entity === "object" ? value.entity as Record<string, unknown> : null;
    const id = String(value.id || "");
    const label = String(value.label || "").slice(0, 80);
    const entityId = Number(entity?.id);
    const promptDistance = Number(value.promptDistance);
    if (!id || !label || !entity || !ENTITY_KINDS.includes(String(entity.kind)) || !Number.isSafeInteger(entityId) || entityId < 0) return null;
    if (!Number.isFinite(promptDistance) || promptDistance <= 0) return null;
    return {
        id,
        label,
        entity: { kind: String(entity.kind) as HmpInteractionEntityKind, id: entityId },
        promptDistance,
        promptOffsetZ: Number.isFinite(Number(value.promptOffsetZ)) ? Number(value.promptOffsetZ) : 110,
        priority: Number.isFinite(Number(value.priority)) ? Number(value.priority) : 0,
        ...font(value),
    };
}

/** The registered family a zone's prompt draws in; absent when the server sent none. */
function font(value: Record<string, unknown>): { font?: string } {
    return typeof value.font === "string" && value.font ? { font: value.font.slice(0, 64) } : {};
}

function zone(raw: unknown): HmpInteractionClientZone | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const value = raw as Record<string, unknown>;
    const position = value.position as Record<string, unknown> | undefined;
    const id = String(value.id || "");
    const label = String(value.label || "").slice(0, 80);
    const coordinates = [position?.x, position?.y, position?.z].map(Number);
    const promptDistance = Number(value.promptDistance);
    const radius = Number(value.radius);
    if (!id || !label || !coordinates.every(Number.isFinite) || !Number.isFinite(promptDistance) || promptDistance <= 0) return null;
    return {
        id,
        label,
        position: { x: coordinates[0], y: coordinates[1], z: coordinates[2] },
        promptDistance,
        promptOffsetZ: Number.isFinite(Number(value.promptOffsetZ)) ? Number(value.promptOffsetZ) : 100,
        priority: Number.isFinite(Number(value.priority)) ? Number(value.priority) : 0,
        ...(Number.isFinite(radius) && radius > 0 ? { radius } : {}),
        ...font(value),
    };
}

function createInteractClient(options: {
    events: ClientEvents;
    input: ClientInput;
    hud: ClientHud;
    localPlayer: ClientPlayer;
    game: ClientGame;
    /** The host's Shapes; absent on a host without it, where outlines only warn. */
    shapes?: ClientShapes;
    /** The keyboard layout's glyph for a key (Key.getLabel, used with the Controls page); the key in capitals without it. */
    keyLabel?(key: string): string;
    timers?: TimerApi;
    now?: () => number;
}): HmpInteractClient & {
    receiveSnapshot(payload: unknown): boolean;
    receiveNear(payload: unknown): boolean;
    scan(): HmpInteractionClientZone | HmpInteractionClientEntityZone | null;
    stop(): boolean;
} {
    const timers = options.timers || { setInterval, clearInterval };
    const now = options.now || Date.now;
    const zones = new Map<string, HmpInteractionClientZone>();
    /** Moving interactions, shown only while the server reports them near; none on a host without `showPromptOn`. */
    const entityZones = new Map<string, HmpInteractionClientEntityZone>();
    /** Moving interaction id -> the server's last measured distance, for those within their prompt distance. */
    const near = new Map<string, number>();
    const follows = typeof options.hud.showPromptOn === "function";
    let enabled = true;
    let ready = false;
    let revision = -1;
    let active: HmpInteractionClientZone | HmpInteractionClientEntityZone | null = null;
    let promptSignature = "";
    let lastPressAt = 0;
    let stopped = false;
    let seat: Seat | null = null;
    let outlines = false;
    let warnedShapes = false;
    /** The server's `swallowKey`: whether F is taken from the game while a prompt here offers it. */
    let swallowWanted = true;
    /** The prompt while seated, in the server's words when it sends any. */
    let standUpLabel = "Stand up";
    /** The physical key this resource holds from the game now, or null. */
    let swallowed: string | null = null;
    /** Shape key -> what it was drawn as, so a resent snapshot redraws only what changed. */
    const drawn = new Map<string, string>();

    /**
     * The key the interact shortcut sits on now: "f" unless the server owner or, on the Controls page, the player
     * rebound it; null while the player has its row on no key Key.bind can name.
     */
    function interactKey(): string | null {
        try {
            const shortcut = options.input.shortcuts.get?.("interact", "hmp-interact");
            return shortcut?.bound === false ? null : String(shortcut?.key || "f");
        } catch (_) { return "f"; }
    }

    /**
     * The prompt's glyph for that key; "F" until it is rebound. Without a key to name, the prompt still shows, since a
     * key only the Controls page knows may still fire the row, but with "?" rather than a key that does nothing.
     */
    function keyGlyph(): string {
        const key = interactKey();
        if (!key) return "?";
        try { return String(options.keyLabel?.(key) || key.toUpperCase()); }
        catch (_) { return key.toUpperCase(); }
    }

    /**
     * Takes the interact key from the game only while this resource offers an action on it, so one press never
     * also sits on a chair or opens a door; with no prompt here the game's own F works as before. A row on no key
     * Key.bind can name takes nothing, so the game keeps its F.
     */
    function swallow(wanted: boolean): void {
        const setKeySwallowed = options.game.setKeySwallowed;
        if (typeof setKeySwallowed !== "function") return;
        const key = wanted && swallowWanted && !stopped ? interactKey() : null;
        if (key === swallowed) return;
        try {
            if (swallowed) setKeySwallowed.call(options.game, swallowed, false);
            swallowed = null;
            if (key) { setKeySwallowed.call(options.game, key, true); swallowed = key; }
        } catch (_) { /* the host refused the key; the game keeps it */ }
    }

    function hide(): void {
        const ownedPrompt = promptSignature !== "";
        active = null;
        promptSignature = "";
        swallow(false);
        if (ownedPrompt) options.hud.hidePrompt();
    }

    type Candidate = { zone: HmpInteractionClientZone | HmpInteractionClientEntityZone; distance: number };

    /** Zones within their prompt distance, best first: higher priority, then nearer, then the stable id. */
    function candidates(): Candidate[] {
        const position = options.localPlayer.getPosition();
        const found: Candidate[] = [];
        if (position) {
            for (const candidate of zones.values()) {
                const measured = Math.hypot(position.x - candidate.position.x, position.y - candidate.position.y, position.z - candidate.position.z);
                if (measured <= candidate.promptDistance) found.push({ zone: candidate, distance: measured });
            }
        }
        // The server measures a moving entity; this client has no position for an NPC or a beast.
        for (const [id, measured] of near) {
            const candidate = entityZones.get(id);
            if (candidate) found.push({ zone: candidate, distance: measured });
        }
        return found.sort((left, right) => right.zone.priority - left.zone.priority
            || left.distance - right.distance
            || (left.zone.id < right.zone.id ? -1 : left.zone.id > right.zone.id ? 1 : 0));
    }

    /** Shows the prompt for a zone unless it already shows; false when a followed entity has no body here. */
    function show(current: HmpInteractionClientZone | HmpInteractionClientEntityZone, label: string): boolean {
        if ("entity" in current) {
            const glyph = keyGlyph();
            const signature = `${current.id}\0${glyph}\0${label}\0${current.entity.kind}\0${current.entity.id}\0${current.promptOffsetZ}\0${current.font || ""}`;
            if (signature === promptSignature) return true;
            let shown = false;
            // A host without the font parameter ignores the extra argument and keeps its own font.
            const { kind, id } = current.entity;
            try {
                shown = (current.font
                    ? options.hud.showPromptOn?.(kind, id, glyph, label, current.promptOffsetZ, current.font)
                    : options.hud.showPromptOn?.(kind, id, glyph, label, current.promptOffsetZ)) === true;
            }
            catch (_) { /* the body left between the server's report and this frame */ }
            if (!shown) return false;
            promptSignature = signature;
            return true;
        }
        const glyph = keyGlyph();
        const signature = `${current.id}\0${glyph}\0${label}\0${current.position.x}\0${current.position.y}\0${current.position.z}\0${current.promptOffsetZ}\0${current.font || ""}`;
        if (signature !== promptSignature) {
            promptSignature = signature;
            const z = current.position.z + current.promptOffsetZ;
            if (current.font) options.hud.showPrompt(glyph, label, current.position.x, current.position.y, z, current.font);
            else options.hud.showPrompt(glyph, label, current.position.x, current.position.y, z);
        }
        return true;
    }

    function scan(): HmpInteractionClientZone | HmpInteractionClientEntityZone | null {
        if (!enabled || stopped || options.game.areControlsLocked()) { hide(); return null; }
        // A seated player's F stands them up, whichever zone is nearest.
        const seated = seat && (seat.ridden ? entityZones.get(seat.id) : zones.get(seat.id));
        if (seated) {
            active = seated;
            show(seated, standUpLabel);
            swallow(true);
            return active;
        }
        for (const candidate of candidates()) {
            if (!show(candidate.zone, candidate.zone.label)) continue;
            active = candidate.zone;
            swallow(true);
            return active;
        }
        hide();
        return null;
    }

    /** The server seated the player after a seat interaction ran; a client that cannot sit hands the seat back. */
    function sit(payload: unknown): boolean {
        const value = parse(payload);
        const id = String(value.id || "");
        if (!stopped && id && value.ridden === true) {
            seat = { id, ridden: true };
            scan();
            return true;
        }
        const at = point(value.position);
        if (stopped || !id || !at) return false;
        const yaw = typeof value.yaw === "number" && Number.isFinite(value.yaw) ? { yaw: value.yaw } : {};
        let seated = false;
        const anchor = options.localPlayer.anchor;
        if (typeof anchor === "function") {
            // ArcaneMP 1.16 refuses a seated body's spells and Protego, as the game's own seats do. An older host
            // that refuses the option seats them without it.
            const casting = value.seated === false ? {} : { seated: true };
            try { seated = anchor.call(options.localPlayer, { ...at, ...yaw, camera: true, ...casting }) === true; }
            catch (_) {
                try { seated = "seated" in casting && anchor.call(options.localPlayer, { ...at, ...yaw, camera: true }) === true; }
                catch (_) { /* no local pawn while loading */ }
            }
        }
        if (!seated) {
            options.events.emitServer("hmp-interact:stand", JSON.stringify({ id }));
            return false;
        }
        const clip = typeof value.clip === "string" && value.clip ? value.clip : undefined;
        seat = { id, clip, exit: point(value.exit) };
        if (clip) {
            try { options.localPlayer.playClip?.(clip, { loop: false, hold: true }); }
            catch (_) { /* the seat holds without its pose */ }
        }
        scan();
        return true;
    }

    /** Ends the seat this resource holds, whoever released the anchor. */
    function seatEnded(): void {
        const current = seat;
        // A ride holds no anchor; the server reports its end.
        if (!current || current.ridden) return;
        seat = null;
        if (current.clip) {
            try { options.localPlayer.playClip?.(""); }
            catch (_) { /* no local pawn */ }
        }
        options.events.emitServer("hmp-interact:stand", JSON.stringify({ id: current.id }));
        scan();
    }

    function standUp(): void {
        const current = seat;
        if (!current) return;
        if (current.ridden) {
            // Only a request: the server takes the rider off and answers with hmp-interact:unseat.
            options.events.emitServer("hmp-interact:stand", JSON.stringify({ id: current.id }));
            return;
        }
        try {
            if (current.exit) options.localPlayer.releaseAnchor?.(current.exit);
            else options.localPlayer.releaseAnchor?.();
        } catch (_) { /* the host already released it */ }
        seatEnded();
    }

    /** The server freed the player's seat on a world object: they stood up, or the host ended the ride. */
    function unseat(payload: unknown): boolean {
        const id = String(parse(payload).id || "");
        if (!seat || seat.id !== id) return false;
        seat = null;
        scan();
        return true;
    }

    /** Rings each streamed zone's radius, and its prompt distance when nearer, while the server says outlines are on. */
    function outline(): void {
        const shapes = options.shapes;
        if (!outlines || stopped) {
            if (drawn.size && shapes) {
                try { shapes.destroyAll(); }
                catch (_) { /* the host drops a stopped resource's shapes itself */ }
            }
            drawn.clear();
            warnedShapes = false;
            return;
        }
        if (!shapes) {
            if (!warnedShapes) options.game.notify?.("[interact] zone outlines need a HogwartsMP host with Shapes");
            warnedShapes = true;
            return;
        }
        const wanted = new Map<string, { center: HmpInteractionClientZone["position"]; radius: number; color: ShapeColor }>();
        for (const candidate of zones.values()) {
            const radius = candidate.radius ?? candidate.promptDistance;
            wanted.set(`radius:${candidate.id}`, { center: candidate.position, radius, color: RADIUS_COLOR });
            if (candidate.promptDistance < radius) wanted.set(`prompt:${candidate.id}`, { center: candidate.position, radius: candidate.promptDistance, color: PROMPT_COLOR });
        }
        for (const key of [...drawn.keys()]) {
            if (wanted.has(key)) continue;
            try { shapes.destroy(key); }
            catch (_) { /* already gone */ }
            drawn.delete(key);
        }
        for (const [key, ring] of wanted) {
            const signature = `${ring.center.x}\0${ring.center.y}\0${ring.center.z}\0${ring.radius}`;
            if (drawn.get(key) === signature) continue;
            try { shapes.create(key, { type: "ring", center: ring.center, radius: ring.radius, thickness: 6, color: ring.color }); }
            catch (_) { break; /* the host's per-client shape cap: the rest stay undrawn */ }
            drawn.set(key, signature);
        }
    }

    function receiveSnapshot(payload: unknown): boolean {
        const value = parse(payload);
        const nextRevision = Number(value.revision);
        if (!Number.isSafeInteger(nextRevision) || nextRevision < revision || !Array.isArray(value.interactions)) return false;
        const next = new Map<string, HmpInteractionClientZone>();
        const nextEntities = new Map<string, HmpInteractionClientEntityZone>();
        for (const raw of value.interactions.slice(0, 5000)) {
            const followed = raw && typeof raw === "object" && "entity" in raw ? entityZone(raw) : null;
            if (followed) { if (follows) nextEntities.set(followed.id, followed); continue; }
            const normalized = zone(raw);
            if (normalized) next.set(normalized.id, normalized);
        }
        zones.clear();
        for (const [id, interaction] of next) zones.set(id, interaction);
        entityZones.clear();
        for (const [id, interaction] of nextEntities) entityZones.set(id, interaction);
        for (const id of [...near.keys()]) if (!entityZones.has(id)) near.delete(id);
        revision = nextRevision;
        ready = true;
        swallowWanted = value.swallowKey !== false;
        standUpLabel = typeof value.standUp === "string" && value.standUp ? value.standUp : "Stand up";
        // The seat's interaction went away, or the player left its world or area.
        if (seat && !(seat.ridden ? entityZones.has(seat.id) : zones.has(seat.id))) {
            standUp();
            // A ride this client no longer lists has no prompt to stand up with.
            seat = null;
        }
        outlines = value.outlines === true;
        outline();
        scan();
        return true;
    }

    /** The server's list of moving interactions within this player's prompt distance, sent as it changes. */
    function receiveNear(payload: unknown): boolean {
        const value = parse(payload);
        if (stopped || !follows || !Array.isArray(value.near)) return false;
        near.clear();
        for (const raw of value.near.slice(0, 5000)) {
            const entry = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
            const id = String(entry.id || "");
            const measured = Number(entry.distance);
            if (id && entityZones.has(id) && Number.isFinite(measured) && measured >= 0) near.set(id, measured);
        }
        // The followed body may have streamed out and back in, which drops the host's prompt: show it again.
        if (active && "entity" in active) promptSignature = "";
        scan();
        return true;
    }

    function onInteract(): void {
        if (!enabled || stopped || options.game.areControlsLocked()) return;
        const current = scan();
        const time = now();
        if (!current || time - lastPressAt < 250) return;
        lastPressAt = time;
        if (seat) standUp();
        else options.events.emitServer("hmp-interact:trigger", JSON.stringify({ id: current.id, revision }));
    }

    function setEnabled(value: boolean): boolean {
        enabled = value === true;
        if (!enabled) { standUp(); hide(); }
        else scan();
        return enabled;
    }

    function stop(): boolean {
        if (stopped) return false;
        stopped = true;
        standUp();
        outline();
        timers.clearInterval(timer);
        removeShortcut();
        hide();
        zones.clear();
        entityZones.clear();
        near.clear();
        return true;
    }

    const removeShortcut = options.input.shortcuts.register({
        resource: "hmp-interact", id: "interact", key: "f", label: "Interact", category: "Interaction", state: "down", priority: 0,
        when: () => enabled && !stopped && !options.game.areControlsLocked() && Boolean(scan()),
        handler: () => onInteract(),
    });
    options.events.on("hmp-interact:snapshot", receiveSnapshot);
    options.events.on("hmp-interact:near", receiveNear);
    options.events.on("hmp-interact:seat", sit);
    // Death, a kneel, a teleport, a server hold or a map load end the anchor without this resource.
    options.events.on("anchorReleased", seatEnded);
    options.events.on("hmp-interact:unseat", unseat);
    const timer = timers.setInterval(scan, 100);
    options.events.emitServer("hmp-interact:ready", "{}");

    return Object.freeze({
        setEnabled,
        status: () => ({ enabled, ready, revision, interactions: zones.size + entityZones.size, active: active?.id || null, outlines }),
        receiveSnapshot,
        receiveNear,
        scan,
        stop,
    });
}

export = { createInteractClient };
