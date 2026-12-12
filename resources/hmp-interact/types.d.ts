export interface HmpInteractVector3 {
    x: number;
    y: number;
    z: number;
}

export interface HmpInteractPlayer {
    id: number;
    nickname?: string;
    connected?: boolean;
    position: HmpInteractVector3;
    virtualWorld?: number;
    emit(eventName: string, payload?: unknown): void;
    location?(): HogwartsMpPlayerLocation | null;
    /** Rides a world object on every client until `detach`; `playerDetached` reports the end (ArcaneMP 1.17 or newer). */
    attachTo?(object: unknown, options?: { offset?: HmpInteractVector3; yaw?: number; pose?: string }): boolean;
    /** Takes the player off the object they ride; false when they rode nothing (ArcaneMP 1.17 or newer). */
    detach?(): boolean;
    /** The world object the player rides now, or null (ArcaneMP 1.17 or newer). */
    attachment?(): { object: { id: number } } | null;
    /** Whether the player is dead, from playerDied until they are back up; a dead player cannot ride. */
    isDead?(): boolean;
    /** The beast the player rides or sits on behind its rider, or null; a player on a beast cannot ride. */
    beastSeat?(): unknown | null;
}

export interface HmpInteractionGroupRequirement {
    key: string;
    minimumGrade?: number;
}

export interface HmpInteractionItemRequirement {
    name: string;
    amount?: number;
    metadata?: Record<string, unknown>;
}

export interface HmpInteractionProgress {
    label?: string;
    duration: number;
    canCancel?: boolean;
    cancelLabel?: string;
}

export interface HmpInteractionContext<P = HmpInteractPlayer> {
    player: P;
    character: { id: number; [key: string]: unknown } | null;
    interaction: HmpInteractionDefinition<P>;
    option: HmpInteractionOption<P> | null;
    distance: number;
}

export interface HmpInteractionRequirements<P = HmpInteractPlayer> {
    /** Require an active hmp-core character. */
    character?: boolean;
    groups?: ReadonlyArray<HmpInteractionGroupRequirement>;
    groupMode?: "all" | "any";
    items?: ReadonlyArray<HmpInteractionItemRequirement>;
    /** Return true to allow, false for the default denial, or a string denial message. */
    allow?(context: HmpInteractionContext<P>): boolean | string | Promise<boolean | string>;
}

export interface HmpInteractionOption<P = HmpInteractPlayer> {
    id: string;
    label: string;
    description?: string;
    icon?: string;
    requirements?: HmpInteractionRequirements<P>;
    progress?: HmpInteractionProgress;
    cooldownMs?: number;
    handler(context: HmpInteractionContext<P>): unknown | Promise<unknown>;
}

export interface HmpInteractionWorldObject {
    model: string | number;
    pitch?: number;
    yaw?: number;
    roll?: number;
    scale?: number;
    collision?: boolean;
    /** Interest radius in cm, raised to at least `radius`, up to 200000; the host's 50000 (500 m) when omitted. */
    streamRange?: number;
    /** Client cull distance in cm: 0 never culls, any other value is raised to at least `radius`. Omitted, a mesh never culls. */
    drawDistance?: number;
    /** A looped animation for a skeletal mesh, made for the mesh's own skeleton. */
    animation?: string;
    /** A material put on every slot of the mesh. */
    material?: string;
    /** An effect each client plays where the prop appears, when it streams in within half a second of creation. */
    startFx?: string;
}

/** A mesh a character holds, attached to a socket of its body. */
export interface HmpInteractionCharacterProp {
    /** Mesh asset path starting with "/", up to 256 characters. */
    path: string;
    /** The body socket, up to 64 characters; "WandSocket", the right hand, when omitted. */
    socket?: string;
    /** From the socket: angles in degrees (-360 to 360), x/y/z in cm (-500 to 500), scale 0.01 to 100 (default 1). */
    offset?: { pitch?: number; yaw?: number; roll?: number; x?: number; y?: number; z?: number; scale?: number };
}

export interface HmpInteractionCharacter {
    /** Human registry character id, e.g. "GerboldOllivander". Must pass `Character.isAllowed`. */
    characterId: string;
    yaw?: number;
    scale?: number;
    /** Nameplate drawn above the head. */
    label?: string;
    /** A saved look (`player.getLook()`, or its JSON text) the body wears instead of the id's own; a human id only. */
    look?: HogwartsMpLook | string;
    /** AnimSequence asset path the character loops as its idle; it must be for the human skeleton (the `Hu_` clips are). */
    clip?: string;
    /** `true` puts the plain base wand in its right hand; a string names a `DT_CustomWandStyle` row instead. */
    wand?: boolean | string;
    /** A mesh in its hand. Not in `WandSocket` while it holds a wand. */
    prop?: HmpInteractionCharacterProp;
}

/** On an interaction that follows a `worldObject`, the player rides the object (ArcaneMP 1.17 or newer). */
export interface HmpInteractionSeat {
    /**
     * Floor-level sit point in world centimetres, such as a seat mesh's `AnimStart` socket. Within `radius`.
     * On a world object: where the feet go, in centimetres in the object's own frame, within `radius` of its origin.
     */
    position: HmpInteractVector3;
    /** Facing while seated, in degrees; the current facing when omitted. On a world object, against the object. */
    yaw?: number;
    /** AnimSequence path held as the seated pose. */
    clip?: string;
    /** Floor-level point to stand up at, clear of a table; omitted, the player stands up in place. Within `radius`. Not on a world object. */
    exit?: HmpInteractVector3;
    /** `false` lets the seated player cast; by default spells and Protego are refused while seated (ArcaneMP 1.16 or newer). Not on a world object. */
    seated?: boolean;
}

/** The kinds of entity an interaction can follow, as the client's `Hud.showPromptOn` names them. */
export type HmpInteractionEntityKind = "player" | "npc" | "beast" | "worldObject" | "character";

/** A live, possibly moving entity an interaction follows instead of a fixed `position` (ArcaneMP 1.16 or newer). */
export interface HmpInteractionEntity {
    kind: HmpInteractionEntityKind;
    /** The entity's network id: the server handle's `id` (`player.id`, `npc.id`, `beast.id`...). */
    id: number;
}

export interface HmpInteractionDefinition<P = HmpInteractPlayer> {
    id: string;
    /** Owning resource, used for safe cleanup when it stops. */
    resource: string;
    label: string;
    description?: string;
    /** Fixed world position in centimetres. Required unless `entity` is set; never both. */
    position?: HmpInteractVector3;
    /**
     * Follow a live entity instead of a fixed position: the prompt rides over its body and the server
     * measures the radius from where the entity is when F is pressed. Not with `object` or `character`, and
     * a `seat` only on a `worldObject`, which the seated player rides (ArcaneMP 1.17 or newer).
     */
    entity?: HmpInteractionEntity;
    /** Server-side activation radius in centimetres. */
    radius?: number;
    /** Client prompt radius in centimetres; cannot exceed the activation radius. */
    promptDistance?: number;
    /** Vertical prompt offset in centimetres: from `position`, or above an `entity`'s origin (default 110). */
    promptOffsetZ?: number;
    /** A font family a client resource registered with `Fonts.register`, for a label the default prompt font cannot draw (e.g. Cyrillic); the prompt's own font when omitted, or not registered on that client; a host whose `Hud` prompts take no font ignores it. */
    font?: string;
    priority?: number;
    virtualWorld?: number;
    /** Game coordinate-space scope. Matching is case-insensitive. */
    areaId?: string;
    /** Optional game-authored region scope within areaId. */
    regionId?: string;
    cooldownMs?: number;
    /** Only one player may execute this interaction at once. */
    exclusive?: boolean;
    requirements?: HmpInteractionRequirements<P>;
    progress?: HmpInteractionProgress;
    /** Spawn a replicated Framework WorldObject owned by this interaction. */
    object?: HmpInteractionWorldObject;
    /** Spawn a replicated Framework Character (dressed, stationary human) at `position`, owned by this interaction. */
    character?: HmpInteractionCharacter;
    /** Seat the player once the handler succeeds; F stands them up. One player per seat; not with `options`. With a `worldObject` entity, they ride it. */
    seat?: HmpInteractionSeat;
    handler?(context: HmpInteractionContext<P>): unknown | Promise<unknown>;
    options?: ReadonlyArray<HmpInteractionOption<P>>;
}

export interface HmpInteractionClientZone {
    id: string;
    label: string;
    position: HmpInteractVector3;
    promptDistance: number;
    promptOffsetZ: number;
    priority: number;
    font?: string;
    /** Activation radius, sent only to a player with the closed-test zone outlines on. */
    radius?: number;
}

/** A zone that follows an entity; the client shows it only while the server reports it within `promptDistance`. */
export interface HmpInteractionClientEntityZone {
    id: string;
    label: string;
    entity: HmpInteractionEntity;
    promptDistance: number;
    /** Height above the entity's origin. */
    promptOffsetZ: number;
    priority: number;
    font?: string;
}

export interface HmpInteractStatus {
    state: "ready" | "stopped";
    interactions: number;
    activePlayers: number;
    lockedInteractions: number;
    revision: number;
    uptimeMs: number;
}

export interface HmpInteractServer<P = HmpInteractPlayer> {
    register(definition: HmpInteractionDefinition<P>): () => boolean;
    unregister(id: string, resource?: string): boolean;
    get(id: string): HmpInteractionDefinition<P> | null;
    list(resource?: string): HmpInteractionDefinition<P>[];
    trigger(player: P, id: string): Promise<boolean>;
    sync(player: P): boolean;
    status(): HmpInteractStatus;
}

export interface HmpInteractClient {
    setEnabled(enabled: boolean): boolean;
    status(): { enabled: boolean; ready: boolean; revision: number; interactions: number; active: string | null; outlines: boolean };
}
