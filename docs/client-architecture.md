# Client architecture

The web app is built to feel like the fastest collaboration tools: reads resolve from a local cache, routes preload on intent, lists render per row, and every action is reachable from the keyboard. The one place it departs from those tools is deliberate and follows ADR 0003: commands that change a Case's legal state are never applied before the server confirms them.

## Read path

- TanStack Query is the cache of record. Route loaders call `ensureQueryData`; components read with `useSuspenseQuery`. `defaultPreload: 'intent'` and `defaultPreloadStaleTime: 0` on the Router let Query's `staleTime` govern freshness, so navigation to a preloaded route is instant.
- Freshness comes from the server, not timers. The client holds one server-sent event stream; each event names the entity and id that changed, and the client invalidates those queries. Nothing polls.
- Every list the UI reads goes through the collection facade in `apps/web/src/lib/collections.ts`: a per-table endpoint, list and row query options, an upsert of a server-confirmed row into every loaded list, and invalidation. Rows carry `id` and `version`. The Case page reads the evaluation from `get-case`, a projection rebuilt per command; it is the one read that is not a table row.

## Write paths

| Class | Examples | Mechanism |
|---|---|---|
| Soft | Comments, drafts, View preferences, pre-decision Attribute edits | `useMutation` with `onMutate` cache patch and rollback on error; a TanStack DB Query-backed collection where one entity appears in several live views |
| Command | decide, reconfirm, waive, add or remove a Requirement, reopen, close, migrate | `useCommand()` in `apps/web/src/lib/command.ts`, posting to the Case's Project path: the idempotency key is minted once when the command is armed and reused on every attempt; judgement commands send `expected_version`, the Case's last history sequence; the control shows pending; on success the canonical Case from the response is written to the cache and dependents are invalidated; a 409 replaces the cached Case with the server's `current`; never `onMutate`, never client-side undo |

Pending state rules: the affordance appears at once on the control that issued the command; a spinner only after roughly 300 ms; never an intermediate value; the repeat action is disabled while pending; a 409 shows the server's current state and asks again rather than merging.

## Keeping Phase 3 additive

Phase 3 adds read-path replication (ADR 0003). These rules, in force from Phase 1, make that a configuration change rather than a rewrite:

- Ids are UUIDv7 and generated on the client.
- Every Case row carries `version`; command responses carry `xid`, the Postgres transaction id, so a replicated collection can wait for it.
- Read endpoints return per-table row shapes, not bespoke view objects.
- The UI reads only through the `Collection<T>` facade.
- The `events` table is the change feed the stream announces; a replication layer replaces the transport, not the source.
- Row visibility is a predicate the sync proxy can reuse (row-level security, ADR 0008).

## Server

One Node process in production: Hono owns the port, serves the built web app's static assets, mounts the TanStack Start server entry for page requests, and exposes the API, the event stream, and the server-rendered email pages. In development the web app runs under Vite and proxies `/api`, `/auth`, `/email`, and `/storage` to Hono.
