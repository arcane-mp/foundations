/** What the hand-off reads and calls: hmp-npcs' owner readback and setOwner for this resource's NPCs. */
export interface OwnerHandOff {
    /** The player whose client runs the NPC's AI (0 for none), or undefined when unknown. */
    ownerOf(id: number): number | undefined;
    /** False when the host refuses: a fighter out of its world or range, or a host before ArcaneMP 1.18. */
    setOwner(id: number, playerId: number): boolean;
}

/**
 * Moves the AI of each NPC whose owner is no longer a fighter still up to one who is, taking turns; a fighter the
 * host refuses passes to the next. A host before ArcaneMP 1.18 refuses every one, so the NPCs keep its own owner.
 * Returns how many moved.
 */
export function handOff(ids: Iterable<number>, up: readonly number[], npcs: OwnerHandOff): number {
    if (!up.length) return 0;
    const standing = new Set(up);
    let turn = 0;
    let moved = 0;
    for (const id of ids) {
        const owner = npcs.ownerOf(id);
        if (owner === undefined || standing.has(owner)) continue;
        for (let tries = 0; tries < up.length; tries += 1) {
            if (npcs.setOwner(id, up[turn++ % up.length])) {
                moved += 1;
                break;
            }
        }
    }
    return moved;
}
