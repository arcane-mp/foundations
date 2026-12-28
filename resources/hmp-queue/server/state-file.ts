import fs = require("node:fs");
import path = require("node:path");
import type { SavedPlace } from "./queue";

/** After this long offline, whoever was in line has given up on it. */
const MAXIMUM_AGE_MS = 60 * 60_000;

function writeState(file: string, places: SavedPlace[], savedAt = Date.now()): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Under another name first, so a server killed halfway leaves no half a file.
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ savedAt, places }));
    fs.renameSync(`${file}.tmp`, file);
}

/** The places of the last stop, once: the file is removed, so a later crash does not bring them back. */
function takeState(file: string, now = Date.now()): SavedPlace[] {
    if (!fs.existsSync(file)) return [];
    const text = fs.readFileSync(file, "utf8");
    fs.rmSync(file);
    const state = JSON.parse(text) as { savedAt?: unknown; places?: unknown } | null;
    const age = now - Number(state?.savedAt);
    if (!(age >= 0 && age <= MAXIMUM_AGE_MS) || !Array.isArray(state?.places)) return [];
    return (state.places as Array<Partial<SavedPlace> | null>).filter((place): place is SavedPlace => typeof place?.accountId === "string" && place.accountId !== ""
        && (place.waitedMs === null || (Number.isFinite(place.waitedMs) && place.waitedMs! >= 0)) && typeof place.reconnect === "boolean");
}

export { takeState, writeState };
