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
    setTimer?(handler: () => void, ms: number): unknown;
    clearTimer?(timer: unknown): void;
    now?(): number;
}

// How long a lock waits for Nox to put Lumos out before it holds casting anyway.
const NOX_HOLD_DELAY_MS = 300;
// How long after its own Nox a Lumos or Nox cast is taken for that Nox: not lit, and not reported to the server.
const NOX_WINDOW_MS = 1500;

function parse(raw: unknown): Record<string, unknown> {
    if (typeof raw === "string") {
        try { return JSON.parse(raw) as Record<string, unknown>; }
        catch (_) { return {}; }
    }
    return raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
}

// The server decides who may cast; this client only applies its word through the host's holds.
function createCastingClient(dependencies: CastingClientDependencies) {
    // What the server holds, and what this client has applied; they differ only while Nox goes out.
    let state: HmpSpellCastingState = { casting: false, aim: false };
    let held: HmpSpellCastingState = { casting: false, aim: false };
    let deferred: unknown = null;
    let blocked: string[] = [];
    // Lumos is a toggle the host reports on and off; nothing else says whether it is lit.
    let lumosLit = false;
    let noxAt = -Infinity;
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

    const now = () => (dependencies.now ?? Date.now)();

    function castGameSpell(spell: string): boolean {
        const host = dependencies.spells;
        if (!host || typeof host.castRecord !== "function") return false;
        // Nox may report as a cast of its own or of Lumos; either is taken for it a moment from now.
        if (spell.toLowerCase() === "nox") noxAt = now();
        try { return host.castRecord(spell, 0)?.accepted === true; }
        catch (error) {
            dependencies.log?.(`[hmp-spells] castRecord ${spell} failed: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    const isLumos = (path: unknown) => /\/Spells\/Lumos\//i.test(String(path ?? ""));
    const isNox = (path: unknown) => /^nox$|\/Spells\/Nox\//i.test(String(path ?? ""));
    // A cast lights Lumos, unless it is this client's own Nox reporting; false when it is, so it isn't relayed.
    function noteCast(path: unknown): boolean {
        if ((isLumos(path) || isNox(path)) && now() - noxAt < NOX_WINDOW_MS) return false;
        if (isLumos(path)) lumosLit = true;
        return true;
    }

    function cancelDeferred(): void {
        if (deferred === null) return;
        if (dependencies.clearTimer) dependencies.clearTimer(deferred);
        else clearTimeout(deferred as ReturnType<typeof setTimeout>);
        deferred = null;
    }

    function commit(): void {
        cancelDeferred();
        if (state.casting !== held.casting) hold("setCastingEnabled", state.casting);
        if (state.aim !== held.aim) hold("setAimEnabled", state.aim);
        held = { ...state };
    }

    // Lumos going out ends the wait for Nox.
    function noteStop(path: unknown): void {
        if (!isLumos(path)) return;
        lumosLit = false;
        if (deferred !== null) commit();
    }

    function apply(raw: unknown): HmpSpellCastingState {
        if (stopped) return { ...state };
        const value = parse(raw);
        const next = { casting: value.casting === true, aim: value.casting === true && value.aim === true };
        const putOut = next.casting && !state.casting && value.nox === true && lumosLit;
        state = next;
        // A lock leaves a lit toggle on: Nox goes first, and the hold waits for Lumos to go out, or a moment, so it
        // can't cut Nox short.
        if (putOut && deferred === null && castGameSpell("Nox")) {
            deferred = (dependencies.setTimer ?? setTimeout)(() => { deferred = null; commit(); }, NOX_HOLD_DELAY_MS);
        }
        else if (deferred === null) commit();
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
        cancelDeferred();
        if (held.casting) hold("setCastingEnabled", false);
        if (held.aim) hold("setAimEnabled", false);
        if (blocked.length && typeof dependencies.spells?.unblockCasts === "function") {
            try { dependencies.spells.unblockCasts(); }
            catch (_) { /* the host drops it with the resource */ }
        }
        state = { casting: false, aim: false };
        held = { casting: false, aim: false };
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
