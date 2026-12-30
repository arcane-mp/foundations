import type { HmpBlipNativeIconLabel, HmpBlipsClient } from "../types";
import type { ClientLogger, NativeClientBlips, NativeMapIcons } from "./internal";

interface ClientDependencies {
    native: NativeClientBlips;
    /** The game's own map icons; null on a host without `MapIcons`. */
    mapIcons?: NativeMapIcons | null;
    logger: ClientLogger;
    /** Sends the player's own map waypoint to the server. */
    emitServer?: (eventName: string, payload: string) => void;
    now?: () => number;
}

interface WireMarker {
    key: string;
    kind: "marker" | "circle";
    x: number;
    y: number;
    z: number;
    radius?: number;
    icon?: string;
    label?: string;
    showOnHud?: boolean;
    showDistance?: boolean;
}

/** How long the game may take to find the Charmed Compass a path, during which it reports no guidance yet. */
const GUIDE_START_MS = 10_000;

function objectPayload(payload: unknown): Record<string, unknown> | null {
    try {
        const parsed = typeof payload === "string" ? JSON.parse(payload) as unknown : payload;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    } catch (_) { return null; }
}

function createBlipsClient(dependencies: ClientDependencies): HmpBlipsClient & {
    set(payload: unknown): boolean;
    remove(payload: unknown): boolean;
    replay(payload: unknown): number;
    clear(): number;
    pulse(payload: unknown): boolean;
    setPlayers(payload: unknown): boolean;
    /** The route the server gave this player, or none for an empty key. */
    route(payload: unknown): boolean;
    /** A waypointChanged waypoint, or Blips.waypoint() at start: reported to the server. */
    reportWaypoint(waypoint: unknown): boolean;
    /** The server's `nativeIcons`, applied in place of whatever was applied before. */
    nativeIcons(payload: unknown): boolean;
    stop(): void;
} {
    const { native, logger } = dependencies;
    const mapIcons = dependencies.mapIcons || null;
    const now = dependencies.now || Date.now;
    const startedAt = now();
    const markerKeys = new Set<string>();
    let coloredPlayers = new Set<number>();
    let tracksAll = true;
    let appliedIcons = "";
    let iconCounts = { hidden: 0, labels: 0 };
    let warnedIcons = false;
    let stopped = false;
    /** The route the server gave; `drawn` once the game took it, which waits for its marker. */
    let route: { key: string; label: string; drawn: boolean } | null = null;
    /** The compass guidance asked for with it: when it was asked, and when it runs out. */
    let guide: { askedAt: number; until: number } | null = null;

    function drawRoute(): boolean {
        if (!route || route.drawn || !markerKeys.has(route.key)) return false;
        route.drawn = native.setRoute?.(route.key, route.label || undefined) === true;
        if (!route.drawn) { logger.warn(`Could not draw the route to '${route.key}'`); return false; }
        const seconds = guide ? Math.ceil((guide.until - now()) / 1000) : 0;
        if (seconds >= 1) native.startGuide?.({ duration: seconds });
        return true;
    }

    function dropRoute(): void {
        if (!route) return;
        if (guide) native.stopGuide?.();
        if (route.drawn) native.clearRoute?.();
        route = null;
        guide = null;
    }

    function setRoute(payload: unknown): boolean {
        if (stopped) return false;
        const value = objectPayload(payload);
        if (!value) return false;
        dropRoute();
        const key = String(value.key || "").trim();
        if (!key) return true;
        const seconds = Number(value.guide);
        route = { key, label: typeof value.label === "string" ? value.label : "", drawn: false };
        guide = seconds >= 1 ? { askedAt: now(), until: now() + seconds * 1000 } : null;
        return drawRoute();
    }

    // ArcaneMP 1.16 renamed the player blip size; an older host has only the deprecated name.
    function playerScale(scale: number): void {
        if (typeof native.setPlayerBlipScale === "function") native.setPlayerBlipScale(scale);
        else if (typeof native.setBlipScale === "function") native.setBlipScale(scale);
    }

    function marker(payload: unknown): WireMarker | null {
        const value = objectPayload(payload);
        if (!value) return null;
        const key = String(value.key || "").trim();
        const kind = value.kind === "circle" ? "circle" : value.kind === "marker" ? "marker" : null;
        const x = Number(value.x), y = Number(value.y), z = Number(value.z);
        if (!key || !kind || ![x, y, z].every(Number.isFinite)) return null;
        return {
            key,
            kind,
            x,
            y,
            z,
            radius: value.radius === undefined ? undefined : Number(value.radius),
            icon: typeof value.icon === "string" ? value.icon : "",
            label: typeof value.label === "string" ? value.label : "",
            showOnHud: value.showOnHud !== false,
            showDistance: value.showDistance !== false,
        };
    }

    function set(payload: unknown): boolean {
        if (stopped) return false;
        const value = marker(payload);
        if (!value) return false;
        const accepted = value.kind === "circle"
            ? Number.isFinite(value.radius) && native.setCircle(value.key, value.x, value.y, value.z, value.radius)
            : native.setMarker(value.key, value.x, value.y, value.z, value.icon || undefined, value.label || undefined, value.showOnHud, value.showDistance);
        if (accepted) {
            markerKeys.add(value.key);
            drawRoute();
        }
        else logger.warn(`Could not apply ${value.kind} '${value.key}'`);
        return accepted;
    }

    function remove(payload: unknown): boolean {
        const value = objectPayload(payload);
        const key = String(value?.key || "").trim();
        if (!key) return false;
        if (route?.key === key) dropRoute();
        markerKeys.delete(key);
        return native.remove(key);
    }

    function clear(): number {
        dropRoute();
        const count = markerKeys.size;
        markerKeys.clear();
        native.clear();
        return count;
    }

    function replay(payload: unknown): number {
        const value = objectPayload(payload);
        if (!value || !Array.isArray(value.blips)) return 0;
        const kept = objectPayload(value.route);
        // A replay takes every marker down and puts it up again. Guidance still running goes on for the time it had
        // left; one that already ended does not start again.
        const running = guide && (now() - guide.askedAt < GUIDE_START_MS || native.isGuideActive?.() === true) ? guide : null;
        const same = Boolean(kept && route && kept.key === route.key);
        clear();
        if (kept?.key) {
            route = { key: String(kept.key), label: typeof kept.label === "string" ? kept.label : "", drawn: false };
            guide = same ? running : null;
        }
        let applied = 0;
        for (const entry of value.blips) if (set(entry)) applied++;
        return applied;
    }

    function pulse(payload: unknown): boolean {
        const value = objectPayload(payload);
        const key = String(value?.key || "").trim();
        return Boolean(key && markerKeys.has(key) && native.pulseCircle(key, value?.pulse !== false));
    }

    function setPlayers(payload: unknown): boolean {
        const value = objectPayload(payload);
        if (!value) return false;
        const all = value.all !== false;
        const visible = Array.isArray(value.visible) ? value.visible.map(Number).filter(Number.isSafeInteger) : [];
        const colors = value.colors && typeof value.colors === "object" && !Array.isArray(value.colors) ? value.colors as Record<string, unknown> : {};
        native.setHouseTint(value.houseTint !== false);
        const scale = Number(value.scale);
        playerScale(Number.isFinite(scale) && scale > 0 ? scale : 1);
        native.hideBaseIcon(value.hideBaseIcon === true);
        if (all) native.trackAllPlayers(true); else native.setTrackedPlayers(visible);
        tracksAll = all;
        const nextColored = new Set<number>();
        for (const [rawId, rawColor] of Object.entries(colors)) {
            const id = Number(rawId);
            if (!Number.isSafeInteger(id) || !Array.isArray(rawColor) || rawColor.length < 3) continue;
            const color = rawColor.map(Number);
            if (!color.slice(0, 4).every(Number.isFinite)) continue;
            native.setPlayerColor(id, color[0], color[1], color[2], color[3] ?? 1);
            nextColored.add(id);
        }
        for (const id of coloredPlayers) if (!nextColored.has(id)) native.setPlayerColor(id);
        coloredPlayers = nextColored;
        return true;
    }

    function reportWaypoint(waypoint: unknown): boolean {
        if (stopped || !dependencies.emitServer) return false;
        const value = waypoint && typeof waypoint === "object" ? waypoint as Record<string, unknown> : null;
        const x = Number(value?.x), y = Number(value?.y), z = Number(value?.z);
        const placed = value && [x, y, z].every(Number.isFinite) ? { x, y, z, target: typeof value.target === "string" && value.target ? value.target : null } : null;
        dependencies.emitServer("hmp-blips:waypoint", JSON.stringify({ waypoint: placed }));
        return true;
    }

    function nativeIcons(payload: unknown): boolean {
        if (stopped) return false;
        const value = objectPayload(payload);
        if (!value) return false;
        const hide = Array.isArray(value.hide) ? value.hide.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "") : [];
        const rawLabels = value.labels && typeof value.labels === "object" && !Array.isArray(value.labels) ? value.labels as Record<string, unknown> : {};
        const labels: Array<[string, HmpBlipNativeIconLabel]> = [];
        for (const [id, raw] of Object.entries(rawLabels)) {
            const label = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
            if (!id.trim() || typeof label?.title !== "string" || !label.title) continue;
            labels.push([id, { title: label.title, description: typeof label.description === "string" ? label.description : undefined }]);
        }
        const key = JSON.stringify([hide, labels]);
        if (key === appliedIcons) return true;
        if (!mapIcons) {
            if ((hide.length || labels.length) && !warnedIcons) {
                logger.warn("nativeIcons needs HogwartsMP 1.11 or newer for MapIcons; the game's map icons stay as they are");
                warnedIcons = true;
            }
            return false;
        }
        mapIcons.reset();
        let hidden = 0, labelled = 0;
        for (const target of hide) {
            try { mapIcons.setHidden(target, true); hidden++; }
            catch (error) { logger.warn(`Could not hide native map icons '${target}'`, error); }
        }
        for (const [id, label] of labels) {
            try { mapIcons.setLabel(id, label.title, label.description); labelled++; }
            catch (error) { logger.warn(`Could not label native map icon '${id}'`, error); }
        }
        appliedIcons = key;
        iconCounts = { hidden, labels: labelled };
        return true;
    }

    function stop(): void {
        if (stopped) return;
        clear();
        if (mapIcons && appliedIcons) mapIcons.reset();
        appliedIcons = "";
        iconCounts = { hidden: 0, labels: 0 };
        for (const id of coloredPlayers) native.setPlayerColor(id);
        coloredPlayers.clear();
        native.trackAllPlayers(true);
        native.setHouseTint(true);
        playerScale(1);
        native.hideBaseIcon(false);
        tracksAll = true;
        stopped = true;
    }

    return {
        status: () => ({ state: stopped ? "stopped" : "ready", markers: markerKeys.size, coloredPlayers: coloredPlayers.size, trackAllPlayers: tracksAll, nativeIcons: { ...iconCounts }, uptimeMs: Math.max(0, now() - startedAt) }),
        set,
        remove,
        replay,
        clear,
        pulse,
        setPlayers,
        route: setRoute,
        reportWaypoint,
        nativeIcons,
        stop,
    };
}

export = { createBlipsClient };
