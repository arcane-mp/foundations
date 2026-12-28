export interface Ordered {
    /** Higher goes first. */
    weight: number;
    /** Lower goes first among equal weights; unique. */
    sequence: number;
}

const CHUNK = 512;

const before = (a: Ordered, b: Ordered): boolean => a.weight > b.weight || (a.weight === b.weight && a.sequence < b.sequence);

function rankIn(chunk: ReadonlyArray<Ordered>, entry: Ordered): number {
    let low = 0;
    let high = chunk.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (before(chunk[middle]!, entry)) low = middle + 1;
        else high = middle;
    }
    return low;
}

/**
 * Entries in admission order, kept in sorted chunks: adding, removing and ranking one touch a single chunk plus the list
 * of chunks. A single sorted array is as fast up to about a thousand entries and falls behind from there. An entry's
 * `weight` and `sequence` must not change while it is in the list.
 */
class OrderedList<T extends Ordered> {
    private readonly chunks: T[][] = [];
    private count = 0;

    get size(): number { return this.count; }

    first(): T | undefined { return this.chunks[0]?.[0]; }

    /** The first chunk whose last entry does not go before `entry`, or the last chunk. */
    private chunkFor(entry: Ordered): number {
        let low = 0;
        let high = this.chunks.length - 1;
        while (low < high) {
            const middle = (low + high) >> 1;
            const chunk = this.chunks[middle]!;
            if (before(chunk[chunk.length - 1]!, entry)) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    add(entry: T): void {
        this.count++;
        if (!this.chunks.length) {
            this.chunks.push([entry]);
            return;
        }
        const index = this.chunkFor(entry);
        const chunk = this.chunks[index]!;
        const at = rankIn(chunk, entry);
        if (chunk.length < CHUNK) chunk.splice(at, 0, entry);
        // Joins mostly go to the very end; a full last chunk is left full rather than split.
        else if (at === chunk.length) this.chunks.splice(index + 1, 0, [entry]);
        else {
            chunk.splice(at, 0, entry);
            this.chunks.splice(index + 1, 0, chunk.splice(chunk.length >> 1));
        }
    }

    remove(entry: T): boolean {
        if (!this.chunks.length) return false;
        const index = this.chunkFor(entry);
        const chunk = this.chunks[index]!;
        const at = rankIn(chunk, entry);
        if (chunk[at] !== entry) return false;
        chunk.splice(at, 1);
        if (!chunk.length) this.chunks.splice(index, 1);
        this.count--;
        return true;
    }

    /** How many entries go before this one, which does not have to be in the list. */
    rank(entry: Ordered): number {
        if (!this.chunks.length) return 0;
        const index = this.chunkFor(entry);
        let ahead = rankIn(this.chunks[index]!, entry);
        for (let i = 0; i < index; i++) ahead += this.chunks[i]!.length;
        return ahead;
    }

    /** `limit` entries from the one at `offset` on. */
    slice(offset: number, limit: number): T[] {
        const output: T[] = [];
        let skip = offset;
        for (const chunk of this.chunks) {
            if (output.length >= limit) break;
            if (skip >= chunk.length) { skip -= chunk.length; continue; }
            output.push(...chunk.slice(skip, skip + limit - output.length));
            skip = 0;
        }
        return output;
    }
}

export { OrderedList };
