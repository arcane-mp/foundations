# hmp-queue

`hmp-queue` is an optional, server-only join queue. When the server is full, players wait on their connecting
screen with their place in line instead of being turned away, and get in as slots free up. It is off until
`enabled` is `true`; off, it registers no join handler and players join exactly as they do without it.

It uses the host's own `playerConnecting` event. A waiting player holds no player slot, has downloaded nothing and
is not counted as online. The host proves `connection.accountId` before the event is raised, and everything here is
keyed on it: never on the name, the address or another client-reported identifier.

It needs only `hmp-lib`. `hmp-core` is used when it is running, for staff commands and group priorities. There is no
database table: a queue is about connections, and none of those outlive the server.

## Setting it up

1. Copy `examples/config/data/hmp-queue.json` to the server's `data` directory and set `enabled` to `true`, or start
   the server with `HMP_QUEUE_ENABLED=true`. `HMP_QUEUE_CONFIG` names another file.
2. Make room for waiting players in `server.json`. **The host holds 32 waiting joins by default**, and 4 from one IP
   address, and turns the rest away before any script hears of them:

   ```json
   {
     "maxplayers": 256,
     "pending-connections": 500,
     "pending-connections-per-address": 4
   }
   ```

   Each place reserves memory when the server starts. The queue logs a warning at start when the host's number is
   below its own `maxQueue`. A host too old to know these keys ignores them and stays at 32; one that knows them puts
   both in the `server.json` it writes when it is started without one. Accounts are free to make, so the number per
   address is also what keeps one person from filling the line.
3. Restart the server. The log says `Join queue ready for 256 slots`.

The queue has to know how many slots there are, and the host does not tell scripts. It reads `maxplayers` from
`server.json` in the server's working directory. If you start the server with `--config`, name that file in
`serverConfig` or set `maxPlayers`. When it finds neither, it logs an error and lets players join without a queue.
ArcaneMP `1.20.0` and earlier run with at most 512 players whatever `maxplayers` says, so set no more there.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Whether joins go through the queue. |
| `maxPlayers` | `0` | Slots to fill; `0` takes `maxplayers` from `server.json`. Never more than that. |
| `serverConfig` | `"server.json"` | The host's configuration file. |
| `maxQueue` | `1000` | Most players waiting; the next one is turned away. |
| `reservedSlots` | `{ "slots": 0, "minimumPriority": 100 }` | The last `slots` free slots only go to players of at least that priority. |
| `accountPriorities` | `{}` | Priorities by host account ID, such as `{ "3f…": 100 }`. |
| `groupPriorities` | `[]` | Priorities by `hmp-core` account group: `{ "key", "minimumGrade", "priority" }`. |
| `agingSeconds` | `0` | Waiting time worth one point of priority, so nobody waits forever behind others. `0` turns it off. |
| `reconnect` | `{ "graceSeconds": 120, "priority": 50 }` | How long a player who left keeps their place, and the priority of one who dropped out of the game. |
| `admissions` | `{ "perSecond": 5, "burst": 10 }` | How fast free slots are given out. `perSecond: 0` has no limit. |
| `joinTimeoutSeconds` | `300` | How long an admitted player may take to download and load before their slot is given on. |
| `updateSeconds` | `5` | How often a waiting player's line is refreshed, 1 to 10. |
| `stateFile` | `""` | A file, such as `data/hmp-queue-state.json`, that keeps the line over a restart. Empty, a restart clears it. |
| `lookupTimeoutSeconds` | `5` | How long a priority provider or condition may take to answer. |
| `maintenance` | `{ "enabled": false, "minimumPriority": 100 }` | Turns away everyone below that priority, even with slots free or one held for them. |
| `enableCommands`, `command` | `true`, `"queue"` | The staff command. |
| `adminGroups` | `[{ "key": "admin", "minimumGrade": 1 }]` | `hmp-core` groups that may use it. |
| `messages` | | Any of the lines below, to translate or reword. |

A wrong value stops the resource at start with the name of the key.

`messages` takes `checking`, `waiting`, `estimate`, `paused`, `full`, `maintenance`, `refused`, `removed`
and `stopped`. `waiting` and `paused` fill in `{position}` and `{total}`, `estimate` fills in `{minutes}`. The host
cuts a status line at 256 bytes and a reason at 512.

## How it decides

**Order.** Higher priority first, then first come, first served. A player's priority is the highest of
`accountPriorities`, the priority providers (`groupPriorities` is one) and their reconnect; a temporary priority set
by staff or a resource replaces all of those until it runs out. The place in line counts from when they asked to join,
not from when a lookup finished. With `agingSeconds: 60`, a player of priority 0 who has waited ten minutes stands
level with one of priority 10 who has just joined.

**Slots.** A slot is taken by a player who is in, by one who was admitted and is still loading, or by an account it is
held for. One free slot admits one player.

**A join, step by step.**

| State | Until |
| --- | --- |
| `checking` | conditions and priority providers have answered, or `lookupTimeoutSeconds` passed |
| `waiting` | it is their turn, they give up, or they are turned away |
| `admitted` | `playerConnect`, or `joinTimeoutSeconds` passed and the slot is given on |

**Leaving and coming back.** A player who gives up, or whom the host turned away after all, finds their place again for
`graceSeconds`. A player who drops out of the game comes back with the `reconnect` priority, also when their new
connection is in line before the host has given up on the old one. A new connection of an account already waiting takes
over its place, and the older one is turned away. The host writes that down as a failed `playerConnecting` handler.

**Restarts.** Stopping the resource turns waiting players away with the `stopped` line, since their joins cannot be
handed on. It counts the players already in when it starts again. Until then, and whenever it is not running, players
join as the host lets them. The line is empty after a restart unless `stateFile` is set. With it, everyone who was in
line finds their place again for `graceSeconds` after the start, and players who were on the server come back with the
`reconnect` priority. It is written when the resource stops, so a crash loses the line, and is ignored after an hour.

## Commands

Staff in an `adminGroups` group, on an account the host proved, use `/queue` in chat. The server console takes the same
lines without the slash. An account is a host account ID, or `#3` for whoever is third in line.

```text
/queue status
/queue list [page]
/queue remove <account|#place> [reason]
/queue priority <account|#place> <number> <minutes>
/queue unpriority <account>
/queue hold <account> <minutes>
/queue unhold <account>
/queue pause
/queue resume
/queue maintenance <on|off> [message]
/queue slots <number|reset>
```

`remove` is no ban: the player may join again, at the end of the line. Every change is logged with who made it and
raised as `hmp:queue:admin`, which `hmp-webhooks` can post (`routes.queue`).

Changes made with commands last until the resource stops.

## For other resources

A resource that only wants to turn someone away needs no queue: `connection.reject()` in its own `playerConnecting`
handler works alongside it, and the player leaves the line. If it decides later, such as after a database lookup, and
there was room, the queue has already counted the player as loading, and that slot stays taken for
`joinTimeoutSeconds`. Register such a check as a condition instead: those are asked before a slot is given out.

```ts
import type { HmpQueue } from "../../hmp-queue/types";

const Queue = Imports.get<HmpQueue>("hmp-queue");

Queue.priorities.register({
    name: "supporters",
    resource: "my-shop",
    priority: async ({ accountId }) => (await shop.isSupporter(accountId)) ? 20 : null,
});

// Keep a slot for someone about to come back.
Queue.reservations.hold(player.accountId, 120, "my-minigame");
```

| Export | |
| --- | --- |
| `status()` | State, slots, players waiting and totals since the start. |
| `players.get(accountId)`, `players.list({ offset, limit })` | Where someone stands; the line in order, at most 200 at a time. |
| `priorities.register(provider)`, `unregister`, `list` | Asked once for each join. The highest answer counts; one that throws or is late counts for nothing. |
| `priorities.grant(accountId, priority, seconds, by)`, `revoke` | A temporary priority, effective at once. |
| `conditions.register(condition)`, `unregister`, `list` | `check` answers `true`, or a reason to turn the player away. Anything else turns them away too. |
| `reservations.hold(accountId, seconds, by)`, `release` | A slot kept for an account's next join, ahead of the line. |
| `admin` | What the commands do. It checks no permission, so check the player before you call it. |

Providers and conditions are given a copy of the join's details, of which only `accountId` is proven, and are dropped
when the resource they name stops. What the exports return are copies too.

| Event | Payload |
| --- | --- |
| `hmp:queue:waiting` | `{ accountId, nickname, position }` |
| `hmp:queue:admitted` | `{ accountId, nickname, waitedMs }` |
| `hmp:queue:left` | `{ accountId, nickname, reason, waitedMs }`; `reason` is `left`, `refused`, `removed`, `replaced`, or `missed` for an admitted player who never connected, which comes with an empty `nickname` and no `waitedMs` |
| `hmp:queue:admin` | `{ action, by, accountId, detail }` |

## What the host does not tell it

- **That a waiting player gave up.** There is no event, so the queue asks (`connection.isPending()`) on every refresh
  and right before it admits someone. A place can look taken for up to `updateSeconds`.
- **That an admitted player gave up while loading.** Their slot stays taken until they join again or
  `joinTimeoutSeconds` passes. Lower it if your resources download quickly. Set too low, a slow download can lose its
  slot, and the host then turns someone away as full; they find their place again when they rejoin.
- **Who is loading when the resource starts on a running server.** Until they are in, the host may turn away as many
  players as there are of them.
- **A join ticket is kept for 15 minutes.** `hmp-core` forgets one it accepted after that, so `tickets.get(player)` is
  `null` for a player who waited longer. The join itself is not affected.

The estimate comes from the last 32 players who had to wait, within half an hour, and is left out until there are three.

## Development

```text
npm run test --workspace hmp-queue
npm run typecheck --workspace hmp-queue
npm run build --workspace hmp-queue
npm run smoke --workspace hmp-queue
```

`test/model.test.ts` runs random joins, departures, timeouts, late answers and restarts against a second, plain
implementation of the rules (`test/reference.ts`) and a stand-in for the host's gate (`test/host.ts`). For a longer
run, set `HMP_QUEUE_STEPS` and `HMP_QUEUE_SEEDS`. A failure names its seed and step.
