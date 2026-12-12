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
    /** The game's own spells by record path; short names and "Nox" from ArcaneMP 1.18. */
    castRecord?(recordPath: string, aimMode?: number): { accepted: boolean };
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
    // Lumos is a toggle the host reports on and off; nothing else says whether it is lit.
    let lumosLit = false;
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

    function castGameSpell(spell: string): boolean {
        const host = dependencies.spells;
        if (!host || typeof host.castRecord !== "function") return false;
        try { return host.castRecord(spell, 0)?.accepted === true; }
        catch (error) {
            dependencies.log?.(`[hmp-spells] castRecord ${spell} failed: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    const isLumos = (path: unknown) => /\/Spells\/Lumos\//i.test(String(path ?? ""));
    const noteCast = (path: unknown): void => { if (isLumos(path)) lumosLit = true; };
    const noteStop = (path: unknown): void => { if (isLumos(path)) lumosLit = false; };

    function apply(raw: unknown): HmpSpellCastingState {
        if (stopped) return { ...state };
        const value = parse(raw);
        const next = { casting: value.casting === true, aim: value.casting === true && value.aim === true };
        // Put out first: a lock leaves a lit toggle on, and the cast must start before the hold does.
        if (next.casting && !state.casting && value.nox === true && lumosLit) castGameSpell("Nox");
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

    // The server's own cast of a game spell; a cast crossing a new lock on its way is refused here too, but Nox.
    function castRecord(raw: unknown): boolean {
        if (stopped) return false;
        const spell = String(parse(raw).spell || "");
        if (!spell || spell.length > 300 || (state.casting && spell.toLowerCase() !== "nox")) return false;
        return castGameSpell(spell);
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
        apply, applyBlocks, castRecord, noteCast, noteStop, fizzle, stop,
        state: () => ({ ...state }),
        blocked: () => [...blocked],
        supported: () => typeof dependencies.player?.setCastingEnabled === "function",
    });
}

export = { createCastingClient };
