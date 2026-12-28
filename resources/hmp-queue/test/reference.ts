import type { QueueSettings } from "../server/queue";

interface Row { key: string; serial: number; sequence: number; joinedAt: number; base: number; boost: number; ready: boolean }

/**
 * The queue's rules written the plain way, to check server/queue.ts against: one array, sorted and searched afresh every
 * time it is asked anything. Shares no code with it.
 */
export function createReference(settings: QueueSettings, now: () => number, alive: (serial: number) => boolean) {
    let rows: Row[] = [];
    let loading: Array<{ key: string; sequence: number; joinedAt: number; boost: number; until: number }> = [];
    let ghosts: Array<{ key: string; until: number }> = [];
    let kept: Array<{ key: string; sequence: number; joinedAt: number; boost: number; until: number }> = [];
    let holds: Array<{ key: string; until: number }> = [];
    let grants: Array<{ key: string; until: number; priority: number }> = [];
    let players: Array<{ id: number; key: string }> = [];
    let slots = settings.maxPlayers, paused = false, arrivals = 0;
    let tokens = settings.burst, filled = now();
    const log: string[] = [];

    const held = (key: string) => holds.some((hold) => hold.key === key);
    const priority = (row: Row) => grants.find((grant) => grant.key === row.key)?.priority ?? Math.max(row.base, row.boost);
    const score = (row: Row) => held(row.key) ? Infinity : settings.agingMs ? priority(row) * settings.agingMs - row.joinedAt : priority(row);
    const line = () => rows.filter((row) => row.ready).sort((a, b) => score(a) === score(b) ? a.sequence - b.sequence : score(a) > score(b) ? -1 : 1);
    const free = () => slots - players.length - loading.length - ghosts.length - holds.length;
    const keep = (place: { key: string; sequence: number; joinedAt: number; boost: number }) => {
        if (!settings.graceMs) return;
        kept = [...kept.filter((entry) => entry.key !== place.key), { key: place.key, sequence: place.sequence, joinedAt: place.joinedAt, boost: place.boost, until: now() + settings.graceMs }];
    };

    function admit(): void {
        for (;;) {
            if (paused) return;
            const row = line().find((entry) => {
                if (held(entry.key)) return free() >= 0;
                return priority(entry) >= settings.reservedPriority ? free() > 0 : free() > settings.reservedSlots;
            });
            if (!row) return;
            if (settings.perSecond) {
                tokens = Math.min(settings.burst, tokens + (now() - filled) * settings.perSecond / 1000);
                filled = now();
                if (tokens < 1 - 1e-9) return;
            }
            rows = rows.filter((entry) => entry !== row);
            if (!alive(row.serial)) { keep(row); log.push(`gone ${row.serial}`); continue; }
            if (settings.perSecond) tokens = Math.max(0, tokens - 1);
            holds = holds.filter((hold) => hold.key !== row.key);
            loading.push({ key: row.key, sequence: row.sequence, joinedAt: row.joinedAt, boost: row.boost, until: now() + settings.joinTimeoutMs });
            log.push(`admit ${row.serial}`);
        }
    }

    return {
        log, admit, free,
        join(key: string, serial: number): void {
            const place = rows.find((row) => row.key === key) || loading.find((entry) => entry.key === key) || kept.find((entry) => entry.key === key && entry.until > now());
            rows = rows.filter((row) => row.key !== key);
            ghosts.push(...loading.filter((entry) => entry.key === key).map(() => ({ key, until: now() + 20_000 })));
            loading = loading.filter((entry) => entry.key !== key);
            kept = kept.filter((entry) => entry.key !== key);
            const again = place && place.sequence >= 0;
            rows.push({ key, serial, sequence: again ? place.sequence : ++arrivals, joinedAt: again ? place.joinedAt : now(), base: 0, boost: place ? place.boost : -Infinity, ready: false });
        },
        ready(serial: number, base: number): void {
            const row = rows.find((entry) => entry.serial === serial);
            if (!row || row.ready) return;
            row.base = base;
            row.ready = true;
            admit();
        },
        leave(serial: number, forget: boolean): void {
            const row = rows.find((entry) => entry.serial === serial);
            if (!row) return;
            rows = rows.filter((entry) => entry !== row);
            if (!forget) keep(row);
        },
        connected(id: number, key: string): void {
            players.push({ id, key });
            const ghost = loading.some((entry) => entry.key === key) ? undefined : ghosts.find((entry) => entry.key === key);
            ghosts = ghosts.filter((entry) => entry !== ghost);
            loading = loading.filter((entry) => entry.key !== key);
            kept = kept.filter((entry) => entry.key !== key);
        },
        disconnected(id: number): void {
            const player = players.find((entry) => entry.id === id);
            if (!player) return;
            players = players.filter((entry) => entry !== player);
            const back = rows.find((row) => row.key === player.key);
            if (back) { if (settings.graceMs) back.boost = Math.max(back.boost, settings.reconnectPriority); }
            else if (!loading.some((entry) => entry.key === player.key)) keep({ key: player.key, sequence: -1, joinedAt: 0, boost: settings.reconnectPriority });
            admit();
        },
        expire(): void {
            for (const entry of loading.filter((row) => row.until <= now())) keep(entry);
            loading = loading.filter((entry) => entry.until > now());
            ghosts = ghosts.filter((entry) => entry.until > now());
            kept = kept.filter((entry) => entry.until > now());
            holds = holds.filter((entry) => entry.until > now());
            grants = grants.filter((entry) => entry.until > now());
        },
        hold(key: string, durationMs: number): void {
            if (!held(key) && holds.length >= slots) return;
            holds = [...holds.filter((entry) => entry.key !== key), { key, until: now() + durationMs }];
            admit();
        },
        releaseHold(key: string): void {
            if (!held(key)) return;
            holds = holds.filter((entry) => entry.key !== key);
            admit();
        },
        grant(key: string, value: number, durationMs: number): void {
            grants = [...grants.filter((entry) => entry.key !== key), { key, priority: value, until: now() + durationMs }];
            admit();
        },
        revoke(key: string): void {
            if (!grants.some((entry) => entry.key === key)) return;
            grants = grants.filter((entry) => entry.key !== key);
            admit();
        },
        setPaused(value: boolean): void { paused = value; admit(); },
        setMaxPlayers(value: number): void { slots = value; admit(); },
        line: () => line().map((row) => row.serial),
        counts: () => ({ waiting: rows.length, active: players.length, admitted: loading.length + ghosts.length, held: holds.length, places: kept.length, grants: grants.length }),
    };
}
