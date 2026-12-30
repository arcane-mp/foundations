export interface NativeClientBlips {
    setMarker(key: string, x: number, y: number, z: number, icon?: string, label?: string, showOnHud?: boolean, showDistance?: boolean): boolean;
    setCircle(key: string, x: number, y: number, z: number, radiusMetres?: number): boolean;
    remove(key: string): boolean;
    clear(): void;
    pulseCircle(key: string, pulse?: boolean): boolean;
    setPlayerColor(networkId: number, r?: number, g?: number, b?: number, a?: number): void;
    setTrackedPlayers(networkIds: number[]): void;
    trackAllPlayers(enabled?: boolean): void;
    setHouseTint(enabled?: boolean): boolean;
    /** ArcaneMP 1.16's name for the player blip size; missing on an older host. */
    setPlayerBlipScale?(scale: number): void;
    /** The player blip size before ArcaneMP 1.16, which deprecated it for setPlayerBlipScale. */
    setBlipScale?(scale: number): void;
    hideBaseIcon(hide?: boolean): void;
    setRoute?(target: string, label?: string): boolean;
    clearRoute?(): boolean;
    /** The Charmed Compass along the route; missing on a host before ArcaneMP 1.19.2. */
    startGuide?(options?: { duration?: number }): boolean;
    stopGuide?(): boolean;
    isGuideActive?(): boolean;
    /** Missing on a host without map waypoint reads. */
    waypoint?(): HogwartsMpWaypoint | null;
}

export type NativeMapIcons = typeof MapIcons;

export interface ClientLogger {
    info(...args: unknown[]): unknown;
    warn(...args: unknown[]): unknown;
}
