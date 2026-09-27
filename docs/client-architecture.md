# Client architecture

The web app is built to feel like the fastest collaboration tools: reads resolve from a local cache, routes preload on intent, lists render per row, and every action is reachable from the keyboard. The one place it departs from those tools is deliberate and follows ADR 0003: commands that change a Case's legal state are never applied before the server confirms them.

## Read path

- TanStack Query is the cache of record. Route loaders call `ensureQueryData`; components read with `useSuspenseQuery`. `defaultPreload: 'intent'` and `defaultPreloadStaleTime: 0` on the Router let Query's `staleTime` govern freshness, so navigation to a preloaded route is instant.
- Freshness comes from the server, not timers. The client holds one server-sent event stream; each event names the entity and id that changed, and the client invalidates those queries. Nothing polls.
- Every list the UI reads goes through the collection facade in `apps/web/src/lib/collections.ts`: a per-table endpoint, list and row query options, an upsert of a server-confirmed row into every loaded list, and invalidation. Rows carry `id` and `version`. The Case page reads `get-case`, the one Case representation (the row, its title and facts, the evaluation, open Assignments, Evidence items, and Decisions), which every command also answers; it is the one read that is not a table row. A command's CaseDetail replaces the Case's entry; lists holding that Case are invalidated, not patched, since a list row's summary is not in the command's answer. Views carry no events, so the View list refreshes when the Case list is opened.

## Write paths

| Class | Examples | Mechanism |
|---|---|---|
| Soft | Comments, drafts, View preferences, pre-decision Attribute edits | `useMutation` with `onMutate` cache patch and rollback on error; each soft write mints an `Idempotency-Key` with the mutation and reuses it on retry, so a retry after a commit replays the first answer; a TanStack DB Query-backed collection where one entity appears in several live views |
| Command | decide, reconfirm, waive, add or remove a Requirement, reopen, close, migrate | `useCommand()` in `apps/web/src/lib/command.ts`, posting to the Case's Project path: the idempotency key is minted once when the command is armed and reused on every attempt; judgement commands send `expected_version`, the Case's last history sequence; the control shows pending; on success the canonical Case from the response is written to the cache and dependents are invalidated; a 409 replaces the cached Case with the server's `current`; never `onMutate`, never client-side undo |

Checks (assisted submission): `run-checks` is a write in the registry, since it records runs, but the page never applies it optimistically. Its answer is shown only once the server returns it, sent 400 ms after the last change to a field a Check reads, with an answer for inputs that have since changed dropped by comparing input hashes. It patches no cache and changes no Case. A submit held by a Check goes through `useCommand()` like any command, and the reason to submit past it travels in the command. Offline, no Check runs and the page says so.

Pending state rules: the affordance appears at once on the control that issued the command; a spinner only after roughly 300 ms; never an intermediate value; the repeat action is disabled while pending; a 409 shows the server's current state and asks again rather than merging.

## Keeping Phase 3 additive

Phase 3 adds read-path replication (ADR 0003). These rules, in force from Phase 1, make that a configuration change rather than a rewrite:

- Ids are UUIDv7. Soft creates take a client-minted id (`create-comment`, `create-view`), whenever the client minted it; lists of those rows order by what the server records, not by the id. Commands and rows the server numbers take no client id.
- Every Case row carries `version`; command responses carry `xid`, the Postgres transaction id, so a replicated collection can wait for it.
- A read returns a table's row with its own columns unchanged, extended only by read-only fields the client never writes back (names beside ids, a list row's summary, an Evidence item's standing), so principle 1 holds without a request per row and a replicated row plus a derived read can supply them in Phase 3.
- The UI reads only through the `Collection<T>` facade.
- The `events` table is the change feed the stream announces; a replication layer replaces the transport, not the source.
- Row visibility is a predicate the sync proxy can reuse (row-level security, ADR 0008).

## Design system

The design tokens are defined once, in `packages/ui/src/styles/theme.css`, and the web app's stylesheet imports it; use the token colours (`bg-primary`, `text-muted-foreground`, `border-input`), never a palette colour. Components are shadcn's, from `@ofrecord/ui/components/*`; their class strings live in `packages/ui/src/classes`, which the server's own pages share. Beside shadcn's colours the palette has `success` and `warning`, each with its `-foreground`, with alert and badge variants. A control a person taps on a phone takes the `touch` size, 44 px: `size="touch"` on a Button or a NativeSelect, `data-size="touch"` on an Input. Status is shown inline on the control or the section it concerns, not in toasts: a refusal next to the form that caused it, a saved state on the thing saved. An explanation is shown as the read returns it; it already calls the reader "you".

## Server

One Node process in production: Hono owns the port, serves the built web app's static assets, mounts the TanStack Start server entry for page requests, and exposes the API, the event stream, and the server-rendered email pages. In development the web app runs under Vite and proxies `/api`, `/auth`, `/email`, and `/storage` to Hono.

Every web app response carries a Content Security Policy that names only the app's own origin, with `blob:` and `data:` for images, `data:` for fonts, and `blob:` for workers (`apps/api/src/web-app.ts`). HTML carries a fresh nonce per response, which the server passes to the Start entry in `x-ofrecord-csp-nonce` (`NONCE_HEADER` in `@ofrecord/schemas`); the router puts it on every inline script, and a nonce the client sent is replaced. Hashed assets under `/assets` are cached for a year, other static files revalidate, and HTML is never stored. A page request without a session is sent to `/auth/sign-in` with its path as `return_to`. The app contacts no outside origin; a profile whose object store serves signed URLs from its own host adds that origin to `connect-src`.
