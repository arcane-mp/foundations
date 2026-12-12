import type {
    HmpInteractVector3,
    HmpInteractionCharacter,
    HmpInteractionCharacterProp,
    HmpInteractionDefinition,
    HmpInteractionEntity,
    HmpInteractionEntityKind,
    HmpInteractionOption,
    HmpInteractionProgress,
    HmpInteractionRequirements,
} from "../types";

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const WAND_STYLE = /^[A-Za-z0-9_]{1,64}$/;
const WAND_SOCKET = "WandSocket";
const ENTITY_KINDS: ReadonlyArray<HmpInteractionEntityKind> = ["player", "npc", "beast", "worldObject", "character"];
/** Centimetres over an entity's origin where the host's `Hud.showPromptOn` draws by default. */
const ENTITY_PROMPT_HEIGHT = 110;

function clean(value: unknown, maximum = 120): string {
    return Array.from(String(value ?? ""), (character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127 ? " " : character;
    }).join("").replace(/\s+/g, " ").trim().slice(0, maximum);
}

function finite(value: unknown, fallback: number, minimum: number, maximum: number): number {
    const number = Number(value);
    return Math.min(maximum, Math.max(minimum, Number.isFinite(number) ? number : fallback));
}

/** 0 never culls and any other distance keeps at least `minimum`; a negative or missing one keeps the host's default. */
function cullDistance(value: unknown, minimum: number): number | undefined {
    const number = Number(value);
    if (value === undefined || !Number.isFinite(number) || number < 0) return undefined;
    return number === 0 ? 0 : Math.min(200000, Math.max(minimum, number));
}

/** An asset path as the host takes one: from the root, up to 256 characters, never climbing out. */
function assetPath(value: unknown): string | undefined {
    const path = typeof value === "string" ? value.trim() : "";
    return path.startsWith("/") && path.length <= 256 && !path.includes("..") ? path : undefined;
}

/** A character's saved look, idle clip, wand and held prop, each shape-checked before the host sees it. */
function dress(raw: HmpInteractionCharacter, interactionId: string) {
    const invalid = (field: string) => new TypeError(`interaction '${interactionId}' has an invalid character ${field}`);
    let look: HmpInteractionCharacter["look"];
    if (typeof raw.look === "string" && raw.look.trim() && raw.look.length <= 65536) look = raw.look.trim();
    else if (raw.look && typeof raw.look === "object" && !Array.isArray(raw.look)) {
        // A copy, so a caller's later edits never reach the body.
        try {
            const text = JSON.stringify(raw.look);
            if (text.length <= 65536) look = Object.freeze(JSON.parse(text));
        } catch (_) { /* A cyclic look is refused below. */ }
    }
    if (raw.look !== undefined && raw.look !== null && look === undefined) throw invalid("look");
    const clip = raw.clip === undefined ? undefined : assetPath(raw.clip);
    if (raw.clip !== undefined && !clip) throw invalid("clip");
    const wand = raw.wand === undefined || raw.wand === false ? undefined : raw.wand;
    if (wand !== undefined && wand !== true && !(typeof wand === "string" && WAND_STYLE.test(wand))) throw invalid("wand");
    let prop: HmpInteractionCharacterProp | undefined;
    if (raw.prop !== undefined) {
        const path = raw.prop && typeof raw.prop === "object" ? assetPath(raw.prop.path) : undefined;
        const socket = raw.prop?.socket === undefined ? WAND_SOCKET : clean(raw.prop.socket, 65);
        if (!path || !socket || socket.length > 64) throw invalid("prop");
        // The wand fills that socket, and the body shows one mesh there.
        if (wand !== undefined && socket === WAND_SOCKET) throw new TypeError(`interaction '${interactionId}' character cannot hold a prop in ${WAND_SOCKET} with its wand`);
        const offset = raw.prop.offset;
        prop = Object.freeze({
            path,
            socket,
            offset: offset && typeof offset === "object" ? Object.freeze({
                pitch: finite(offset.pitch, 0, -360, 360),
                yaw: finite(offset.yaw, 0, -360, 360),
                roll: finite(offset.roll, 0, -360, 360),
                x: finite(offset.x, 0, -500, 500),
                y: finite(offset.y, 0, -500, 500),
                z: finite(offset.z, 0, -500, 500),
                scale: finite(offset.scale, 1, 0.01, 100),
            }) : undefined,
        });
    }
    return { look, clip, wand, prop };
}

function point(value: HmpInteractVector3 | undefined): HmpInteractVector3 | undefined {
    if (!value || ![value.x, value.y, value.z].every((entry) => Number.isFinite(Number(entry)))) return undefined;
    return Object.freeze({ x: Number(value.x), y: Number(value.y), z: Number(value.z) });
}

function id(value: unknown, name: string): string {
    const normalized = String(value ?? "").trim();
    if (!ID.test(normalized)) throw new TypeError(`${name} is invalid`);
    return normalized;
}

function requirements<P>(raw?: HmpInteractionRequirements<P>): HmpInteractionRequirements<P> | undefined {
    if (!raw) return undefined;
    const groups = (raw.groups || []).slice(0, 16).map((entry) => ({
        key: id(entry.key, "group key"),
        minimumGrade: Math.trunc(finite(entry.minimumGrade, 0, -100000, 100000)),
    }));
    const items = (raw.items || []).slice(0, 16).map((entry) => ({
        name: id(entry.name, "item name"),
        amount: Math.trunc(finite(entry.amount, 1, 1, 1000000)),
        metadata: entry.metadata && typeof entry.metadata === "object" && !Array.isArray(entry.metadata) ? { ...entry.metadata } : undefined,
    }));
    return Object.freeze({
        character: raw.character === true,
        groups: Object.freeze(groups),
        groupMode: raw.groupMode === "any" ? "any" : "all",
        items: Object.freeze(items),
        allow: typeof raw.allow === "function" ? raw.allow : undefined,
    });
}

function progress(raw?: HmpInteractionProgress): HmpInteractionProgress | undefined {
    if (!raw) return undefined;
    return Object.freeze({
        label: clean(raw.label, 100),
        duration: Math.trunc(finite(raw.duration, 1000, 100, 300000)),
        canCancel: raw.canCancel === true,
        cancelLabel: clean(raw.cancelLabel, 40) || undefined,
    });
}

function option<P>(raw: HmpInteractionOption<P>, seen: Set<string>): HmpInteractionOption<P> {
    if (!raw || typeof raw !== "object") throw new TypeError("interaction option is required");
    const optionId = id(raw.id, "interaction option id");
    if (seen.has(optionId)) throw new TypeError(`interaction option '${optionId}' is duplicated`);
    seen.add(optionId);
    if (typeof raw.handler !== "function") throw new TypeError(`interaction option '${optionId}' needs a handler`);
    return Object.freeze({
        id: optionId,
        label: clean(raw.label, 80) || optionId,
        description: clean(raw.description, 180) || undefined,
        icon: clean(raw.icon, 400) || undefined,
        requirements: requirements(raw.requirements),
        progress: progress(raw.progress),
        cooldownMs: raw.cooldownMs === undefined ? undefined : Math.trunc(finite(raw.cooldownMs, 0, 0, 3600000)),
        handler: raw.handler,
    });
}

/** The entity a moving interaction follows; refuses a kind or id the host could never resolve. */
function entity(raw: HmpInteractionEntity, interactionId: string): HmpInteractionEntity {
    const entityId = Number(raw?.id);
    if (!raw || typeof raw !== "object" || !ENTITY_KINDS.includes(raw.kind) || !Number.isSafeInteger(entityId) || entityId < 0) {
        throw new TypeError(`interaction '${interactionId}' has an invalid entity`);
    }
    return Object.freeze({ kind: raw.kind, id: entityId });
}

function normalizeInteraction<P>(raw: HmpInteractionDefinition<P>): HmpInteractionDefinition<P> {
    if (!raw || typeof raw !== "object") throw new TypeError("interaction definition is required");
    const interactionId = id(raw.id, "interaction id");
    const resource = id(raw.resource, "interaction resource");
    const follows = raw.entity === undefined || raw.entity === null ? undefined : entity(raw.entity, interactionId);
    // A world object carries its seat's rider along (ArcaneMP 1.17 `player.attachTo`).
    const ridden = follows?.kind === "worldObject" && Boolean(raw.seat);
    if (follows) {
        if (raw.position !== undefined) throw new TypeError(`interaction '${interactionId}' takes a position or an entity, not both`);
        // A prop, a character or an anchored seat stays where it was placed, so none of them can ride on a moving entity.
        for (const field of ["object", "character", "seat"] as const) {
            if (raw[field] && !(field === "seat" && ridden)) throw new TypeError(`interaction '${interactionId}' cannot follow an entity with ${field === "object" ? "a world object" : `a ${field}`}`);
        }
    }
    const position = follows ? undefined : raw.position;
    if (!follows && (!position || ![position.x, position.y, position.z].every((value) => Number.isFinite(Number(value))))) {
        throw new TypeError(`interaction '${interactionId}' needs a finite position`);
    }
    const radius = finite(raw.radius, 250, 25, 10000);
    const optionIds = new Set<string>();
    const options = (raw.options || []).slice(0, 24).map((entry) => option(entry, optionIds));
    if (!options.length && typeof raw.handler !== "function" && !raw.seat) throw new TypeError(`interaction '${interactionId}' needs a handler, options or a seat`);
    const object = raw.object ? {
        model: typeof raw.object.model === "string" ? clean(raw.object.model, 500) : raw.object.model,
        pitch: finite(raw.object.pitch, 0, -360000, 360000),
        yaw: finite(raw.object.yaw, 0, -360000, 360000),
        roll: finite(raw.object.roll, 0, -360000, 360000),
        scale: finite(raw.object.scale, 1, 0.01, 100),
        collision: raw.object.collision !== false,
        // Like promptDistance, kept at least the radius: the prop reaches and draws for a player before its prompt can.
        streamRange: raw.object.streamRange === undefined ? undefined : finite(raw.object.streamRange, 50000, Math.max(100, radius), 200000),
        drawDistance: cullDistance(raw.object.drawDistance, radius),
        animation: clean(raw.object.animation, 500) || undefined,
        material: clean(raw.object.material, 500) || undefined,
        startFx: clean(raw.object.startFx, 500) || undefined,
    } : undefined;
    if (object && !((typeof object.model === "string" && clean(object.model, 500)) || Number.isFinite(Number(object.model)))) {
        throw new TypeError(`interaction '${interactionId}' has an invalid world-object model`);
    }
    // A prop that moves leaves its zone, and one with a lifetime is gone before its registration.
    for (const field of ["motion", "ttl", "endFx", "shrinkOut"]) {
        if (raw.object && field in raw.object) throw new TypeError(`interaction '${interactionId}' world object cannot take ${field}; it lasts as long as the interaction`);
    }
    const character = raw.character ? {
        characterId: clean(raw.character.characterId, 64),
        yaw: finite(raw.character.yaw, 0, -360000, 360000),
        scale: finite(raw.character.scale, 1, 0.01, 100),
        label: clean(raw.character.label, 48) || undefined,
        ...dress(raw.character, interactionId),
    } : undefined;
    if (character && !/^[A-Za-z0-9_]+$/.test(character.characterId)) {
        throw new TypeError(`interaction '${interactionId}' has an invalid character id`);
    }
    const seat = raw.seat ? {
        position: point(raw.seat.position),
        yaw: raw.seat.yaw === undefined ? undefined : finite(raw.seat.yaw, 0, -360000, 360000),
        clip: clean(raw.seat.clip, 500) || undefined,
        exit: point(raw.seat.exit),
        // The host keeps a seated body from casting unless the seat says otherwise.
        seated: raw.seat.seated === false ? false : undefined,
    } : undefined;
    if (seat) {
        if (!seat.position || (raw.seat?.exit !== undefined && !seat.exit)) throw new TypeError(`interaction '${interactionId}' needs a finite seat position and exit`);
        if (options.length) throw new TypeError(`interaction '${interactionId}' cannot seat a menu of options`);
        if (ridden) {
            // The seat is an offset in the object's frame; the host stands a rider up where they are.
            if (seat.exit) throw new TypeError(`interaction '${interactionId}' cannot give a seat on a world object an exit`);
            if (Math.hypot(seat.position.x, seat.position.y, seat.position.z) > radius) throw new TypeError(`interaction '${interactionId}' must seat within its radius`);
            // The host throws on a pose that is not an asset path.
            if (raw.seat?.clip !== undefined && raw.seat.clip !== "" && !assetPath(raw.seat.clip)) throw new TypeError(`interaction '${interactionId}' has an invalid seat clip`);
        }
        // anchor places the player exactly, so a mistyped seat would carry them off rather than sit them down.
        for (const spot of [seat.position, seat.exit]) {
            if (spot && position && Math.hypot(spot.x - Number(position.x), spot.y - Number(position.y), spot.z - Number(position.z)) > radius) {
                throw new TypeError(`interaction '${interactionId}' must seat within its radius`);
            }
        }
    }
    return Object.freeze({
        id: interactionId,
        resource,
        label: clean(raw.label, 80) || interactionId,
        description: clean(raw.description, 180) || undefined,
        position: position ? Object.freeze({ x: Number(position.x), y: Number(position.y), z: Number(position.z) }) : undefined,
        entity: follows,
        radius,
        promptDistance: finite(raw.promptDistance, radius, 25, radius),
        // A character's prompt is a "press F here" cue at chest height; a bare zone keeps the taller default.
        promptOffsetZ: finite(raw.promptOffsetZ, follows ? ENTITY_PROMPT_HEIGHT : raw.character ? 40 : 100, -1000, 5000),
        priority: Math.trunc(finite(raw.priority, 0, -100000, 100000)),
        font: clean(raw.font, 64) || undefined,
        virtualWorld: raw.virtualWorld === undefined ? undefined : Math.trunc(finite(raw.virtualWorld, 0, 0, 2147483647)),
        areaId: clean(raw.areaId, 128) || undefined,
        regionId: clean(raw.regionId, 128) || undefined,
        cooldownMs: Math.trunc(finite(raw.cooldownMs, 500, 0, 3600000)),
        exclusive: raw.exclusive === true,
        requirements: requirements(raw.requirements),
        progress: progress(raw.progress),
        object: object ? Object.freeze(object) : undefined,
        character: character ? Object.freeze(character) : undefined,
        seat: seat ? Object.freeze(seat) as HmpInteractionDefinition<P>["seat"] : undefined,
        handler: typeof raw.handler === "function" ? raw.handler : undefined,
        options: Object.freeze(options),
    });
}

function publicZone<P>(definition: HmpInteractionDefinition<P>) {
    return {
        id: definition.id,
        label: definition.label,
        ...(definition.entity ? { entity: definition.entity } : { position: definition.position }),
        promptDistance: definition.promptDistance || definition.radius || 250,
        promptOffsetZ: definition.promptOffsetZ ?? 100,
        priority: definition.priority || 0,
        ...(definition.font ? { font: definition.font } : {}),
    };
}

export = { clean, normalizeInteraction, publicZone };
