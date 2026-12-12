import type { HmpSpellCastingState } from "../types";

// The host's casting and aim holds (ArcaneMP 1.16 or newer); an older host has neither, and the lock is server-side only.
interface CastingHolds {
    setCastingEnabled?(enabled: boolean): void;
    setAimEnabled?(enabled: boolean): void;
}

// The game's own failed cast (ArcaneMP 1.16 or newer), and its per-spell cast refusal (ArcaneMP 1.17 or newer).
interface Fizzle {
    fizzle?(): boolean;
    blockCasts?(spells?: string[] | null, options?: { fizzle?: boolean }): void;
    unblockCasts?(): boolean;
}

interface CastingClientDependencies {
    player: CastingHolds | null;
    spells: Fizzle | null;
    log?(message: string): void;
}

function parse(raw: unknown): Record<string, unknown> {
    if (typeof raw === "string") {
        try { return JSON.parse(raw) as Record<string, unknown>; }
        catch (_) { return {}; }
    }
    return raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
}

// The server decides who may cast; this client only applies its word through the host's holds.
function createCastingClient(dependencies: CastingClientDependencies) {
    let state: HmpSpellCastingState = { casting: false, aim: false };
    let blocked: string[] = [];
    let stopped = false;

    function hold(name: "setCastingEnabled" | "setAimEnabled", locked: boolean): boolean {
        const host = dependencies.player;
        if (!host || typeof host[name] !== "function") return false;
        try { host[name](!locked); return true; }
        catch (error) {
            dependencies.log?.(`[hmp-spells] ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    function apply(raw: unknown): HmpSpellCastingState {
        if (stopped) return { ...state };
        const value = parse(raw);
        const next = { casting: value.casting === true, aim: value.casting === true && value.aim === true };
        if (next.casting !== state.casting) hold("setCastingEnabled", next.casting);
        if (next.aim !== state.aim) hold("setAimEnabled", next.aim);
        state = next;
        return { ...state };
    }

    // This resource holds one host block, so the server sends every spell its owners' blocks refuse.
    function applyBlocks(raw: unknown): string[] {
        if (stopped) return [...blocked];
        const value = parse(raw);
        const next = Array.isArray(value.spells)
            ? [...new Set(value.spells.filter((spell): spell is string => typeof spell === "string" && spell.length > 0 && spell.length <= 300))]
            : [];
        const host = dependencies.spells;
        if (host && typeof host.blockCasts === "function" && typeof host.unblockCasts === "function" && (next.length || blocked.length)) {
            try {
                if (next.length) host.blockCasts(next, { fizzle: value.fizzle === true });
                else host.unblockCasts();
            }
            catch (error) { dependencies.log?.(`[hmp-spells] blockCasts failed: ${error instanceof Error ? error.message : String(error)}`); }
        }
        blocked = next;
        return [...blocked];
    }

    function fizzle(): boolean {
        if (stopped || typeof dependencies.spells?.fizzle !== "function") return false;
        try { return dependencies.spells.fizzle() === true; }
        catch (_) { return false; }
    }

    // The host drops a stopping resource's holds too; giving them back first keeps a reload clean.
    function stop(): void {
        if (stopped) return;
        if (state.casting) hold("setCastingEnabled", false);
        if (state.aim) hold("setAimEnabled", false);
        if (blocked.length && typeof dependencies.spells?.unblockCasts === "function") {
            try { dependencies.spells.unblockCasts(); }
            catch (_) { /* the host drops it with the resource */ }
        }
        state = { casting: false, aim: false };
        blocked = [];
        stopped = true;
    }

    return Object.freeze({
        apply, applyBlocks, fizzle, stop,
        state: () => ({ ...state }),
        blocked: () => [...blocked],
        supported: () => typeof dependencies.player?.setCastingEnabled === "function",
    });
}

export = { createCastingClient };
