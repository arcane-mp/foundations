import type { HmpLibClient } from "../../hmp-lib/types";

// Who may hurt whom, and the loser's kneel, are the server's pair override and the native PvP pipeline;
// this client presents the countdown, the opponent's meter and the result, and holds dodge when told to.
// ArcaneMP 1.18 or newer offers the clash push key on the game's Controls page, through hmp-lib's shortcuts; an older
// host binds the server's key with Key.bind for each clash.
const controlsPage = typeof Keybinds !== "undefined" && Keybinds !== null && typeof Keybinds.define === "function";
const Input = controlsPage ? Imports.get<HmpLibClient>("hmp-lib").input : null;
let countdownTimer: ReturnType<typeof setInterval> | null = null;
// A host before LocalPlayer.setDodgeEnabled lets duelists dodge whatever the duel's rule says.
const canHoldDodge = typeof LocalPlayer !== "undefined" && typeof LocalPlayer.setDodgeEnabled === "function";
let dodgeHeld = false;
let warnedDodge = false;

function setDodge(enabled: boolean): void {
    if (!canHoldDodge) {
        if (!enabled && !warnedDodge) {
            console.warn("[hmp-duels] the dodge rule needs HogwartsMP 1.11 or newer for LocalPlayer.setDodgeEnabled; duelists can still dodge");
            warnedDodge = true;
        }
        return;
    }
    if (dodgeHeld === !enabled) return;
    LocalPlayer.setDodgeEnabled!(enabled);
    dodgeHeld = !enabled;
}

function reset(): void {
    if (countdownTimer) clearInterval(countdownTimer); countdownTimer = null;
    try { Pvp.showMeter(null); } catch (_) { /* no HUD while loading */ }
    if (dodgeHeld) setDodge(true);
}

function parse(raw: unknown): Record<string, unknown> {
    if (typeof raw === "string") { try { return JSON.parse(raw) as Record<string, unknown>; } catch (_) { return {}; } }
    return raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
}

reset();
// The server's own timer, not these numbers, makes the pair hostile.
Events.on("hmp-duels:countdown", (raw: unknown) => {
    const payload = parse(raw);
    Pvp.showMeter(Number(payload.opponentId) || 0);
    let remaining = Math.max(1, Number(payload.seconds) || 3);
    Game.notify(`Duel against ${String(payload.opponentName || "opponent")} begins in ${remaining}…`);
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => { remaining--; if (remaining <= 0) { clearInterval(countdownTimer!); countdownTimer = null; } else Game.notify(String(remaining)); }, 1000);
});
Events.on("hmp-duels:start", (raw: unknown) => {
    Pvp.showMeter(Number(parse(raw).opponentId) || 0);
    if (countdownTimer) clearInterval(countdownTimer); countdownTimer = null;
    Game.notify("Duel!");
});
// A loser is already kneeling: the finishing hit's own defeat, which stands them back up by itself, or the server
// does when its rules hold kneels.
Events.on("hmp-duels:end", (raw: unknown) => {
    const payload = parse(raw); const result = String(payload.result || "cancelled");
    const opponent = String(payload.opponentName || "your opponent");
    reset();
    if (result === "lose") Game.notify(`Defeated — ${opponent} wins`);
    else Game.notify(result === "win" ? `Victory over ${opponent}!` : `Duel ended: ${String(payload.reason || result)}`);
});
// The ranking answers after the duel's end, once its rating change is stored.
Events.on("hmp-duels:rated", (raw: unknown) => {
    const note = String(parse(raw).note || "");
    if (note) Game.notify(note);
});
// The server holds it from the countdown until the duel ends, however it ends.
Events.on("hmp-duels:dodge", (raw: unknown) => { setDodge(parse(raw).enabled !== false); });

// Wand clash: the beams, clips and sound are the game's own wand link, and the server referees it. This client only
// sends presses of the push key, which the server rate-limits again, and holds its input while the server stuns it.
// On the Controls page the key is a row whose default is the server's pushKey, offered only while clashes are on.
const PUSH = { resource: "hmp-duels", id: "clash-push" };
let clashKey: string | null = null;
let clashing = false;
let removePush: (() => boolean) | null = null;
let lastPush = 0;
let pushGapMs = 75;
let stunned = false;
let stunTimer: ReturnType<typeof setTimeout> | null = null;

function pushClash(): void {
    const now = Date.now();
    if (now - lastPush < pushGapMs) return;
    lastPush = now;
    Events.emitServer("hmp-duels:clash:push");
}

/** Puts the push row on the Controls page with the server's key as its default, moves that default, or ("") takes it off. */
function offerPush(key: string): void {
    if (!Input) return;
    try {
        if (!key) { removePush?.(); removePush = null; return; }
        if (removePush) { Input.shortcuts.rebind(PUSH.id, key, PUSH.resource); return; }
        removePush = Input.shortcuts.register({
            ...PUSH, key, label: "Push in a wand clash", category: "Duels", state: "down", priority: 100,
            when: () => clashing, handler: pushClash,
        });
    } catch (error) { console.warn(`[hmp-duels] could not bind the clash key '${key}': ${String(error)}`); }
}

function unbindClash(): void {
    clashing = false;
    if (!clashKey) return;
    try { Key.unbind(clashKey, "down", pushClash); } catch (_) { /* already gone */ }
    clashKey = null;
}

function setStunned(on: boolean, seconds = 0): void {
    if (stunTimer) clearTimeout(stunTimer); stunTimer = null;
    // The game keeps one flag per resource: give back only the hold this resource took.
    if (on && !stunned) { try { LocalPlayer.stopPlayerInput(); stunned = true; } catch (_) { /* no pawn; the server hold still pins them */ } }
    else if (!on && stunned) { try { LocalPlayer.restorePlayerInput(); } catch (_) { /* no pawn */ } stunned = false; }
    // The server ends the stun; this only covers a message that never arrives.
    if (on) stunTimer = setTimeout(() => setStunned(false), Math.max(1, seconds) * 1000 + 1000);
}

Events.on("hmp-duels:clash:start", (raw: unknown) => {
    const payload = parse(raw);
    pushGapMs = Math.max(30, Number(payload.minPushIntervalMs) || 75);
    if (!Input) {
        const key = String(payload.key || "e");
        unbindClash();
        try { if (Key.bind(key, "down", pushClash) !== false) clashKey = key; }
        catch (error) { console.warn(`[hmp-duels] could not bind the clash key '${key}': ${String(error)}`); }
        return;
    }
    const key = String(payload.key || "e").toLowerCase();
    offerPush(key);
    clashing = true;
    // A rebind on the Controls page raises no event: the strip learns the key the player actually presses now, or that
    // the row sits on none it can name.
    const bound = Input.shortcuts.get(PUSH.id, PUSH.resource);
    if (bound?.bound === false) Events.emitServer("hmp-duels:clash:key", JSON.stringify({ bound: false }));
    else if (bound?.key && bound.key !== key) Events.emitServer("hmp-duels:clash:key", JSON.stringify({ key: bound.key }));
});
// The server's pushKey, sent when this client is ready, or "" while clashes are off on the server.
Events.on("hmp-duels:clash:config", (raw: unknown) => { offerPush(String(parse(raw).key || "").trim().toLowerCase()); });
// hmp-ui's contest strip, driven by the server, shows the names, the clash point, the key and the result.
Events.on("hmp-duels:clash:end", () => { unbindClash(); });
Events.on("hmp-duels:clash:stun", (raw: unknown) => {
    const seconds = Number(parse(raw).seconds) || 0;
    setStunned(seconds > 0, seconds);
});
Events.on("resourceStop", (name?: string) => { if (!name || name === "hmp-duels") { reset(); unbindClash(); setStunned(false); Input?.cleanup(PUSH.resource); } });
if (Input) Events.emitServer("hmp-duels:ready");
console.info("[hmp-duels] native duel coordinator ready");
