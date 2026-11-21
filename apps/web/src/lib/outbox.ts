import { onlineManager } from "@tanstack/react-query";
import { ApiError, isTransient } from "./api";
import { uuidv7 } from "./ids";

// What this tab typed on its way to the server, one slot per place (docs/client-architecture.md,
// Write paths, the Soft row): a person's unsent words (`lib/unsent.ts`) and a page's text
// (`components/pages/use-page-writing.ts`). As Slack's draft sync and Linear's queue send them: one
// send at a time and only the newest, each body under a key of its own, a body whose answer never
// came sent again under that key before anything newer, held while offline and tried again on a
// backoff while online, and sent as the page unloads.

/** A body as it was sent: its key, and what the caller pinned to it then (a page's base). */
export interface Entry<B, P> {
  body: B;
  key: string;
  pinned: P;
}

/** What a slot sends with, and who hears its answers; set again by each caller that shows it. */
export interface SlotOptions<B, P, A> {
  /** Sends one entry, with `keepalive` as the page unloads. */
  send(entry: Entry<B, P>, options: { keepalive?: true }): Promise<A>;
  /** What a body takes from the caller's state as it is first sent, kept for every send of it. */
  pin(): P;
  /** Hears each send as it starts, but those as the page unloads. */
  sent?(entry: Entry<B, P>): void;
  /** Hears each answer, live or replayed. */
  answered?(answer: A, entry: Entry<B, P>): void;
  /** Hears a refusal, which is not sent again. */
  refused?(error: unknown, entry: Entry<B, P>): void;
  /** Hears each failed attempt that will be tried again, and null once one lands. */
  failing?(error: unknown): void;
  /**
   * Each body is pinned to what the one before it answered (a page's base), so a newer one sent
   * before an unanswered one has landed may be refused: the browser asks before the tab closes.
   */
  ordered?: true;
  /** Whether something else still needs the slot once it is idle; `again` is called when not. */
  holds?(again: () => void): boolean;
  /** Hears the slot leave the outbox, so the caller forgets what it kept beside it. */
  left?(): void;
}

/** One place's slot. */
export interface Slot<B, P, A> {
  readonly id: string;
  options: SlotOptions<B, P, A>;
  /** The newest body, not yet sent, and what the caller pinned to it, if it did. */
  next: { body: B; pinned?: P | undefined } | undefined;
  /** The pause after typing, before `next` goes. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The body sent last and not answered: on its way, or failed and to be tried again. */
  out: (Entry<B, P> & { doubt: boolean }) | undefined;
  sending: boolean;
  /** The wait before a failed body is tried again, and how many tries it has had. */
  retry: ReturnType<typeof setTimeout> | undefined;
  tries: number;
  /** The last answer, and when it came. */
  last: A | undefined;
  answeredAt: number;
  /** The callers showing the place now. */
  users: number;
  waiters: ((answer: A | null) => void)[];
}

/** Below the browser's 64 KiB for every request sent as the page unloads. */
export const KEEPALIVE_MAX = 60 * 1024;
/** The waits before a failed body is tried again while online, then every 30 seconds. */
const BACKOFF_MS = [1000, 2000, 4000, 8000, 16_000];
const BACKOFF_LAST_MS = 30_000;

// biome-ignore lint/suspicious/noExplicitAny: one map holds every caller's slot, each typed by its caller
type AnySlot = Slot<any, any, any>;
const slots = new Map<string, AnySlot>();

/** The slot of `id`, made if new, sending with `options` from now on. */
export function slotOf<B, P, A>(id: string, options: SlotOptions<B, P, A>): Slot<B, P, A> {
  let slot = slots.get(id) as Slot<B, P, A> | undefined;
  if (!slot) {
    slot = {
      id,
      options,
      next: undefined,
      timer: undefined,
      out: undefined,
      sending: false,
      retry: undefined,
      tries: 0,
      last: undefined,
      answeredAt: 0,
      users: 0,
      waiters: [],
    };
    slots.set(id, slot);
  }
  slot.options = options;
  return slot;
}

/** The slot of `id` if the outbox holds one, never made. */
export const slotIfAny = <B, P, A>(id: string) => slots.get(id) as Slot<B, P, A> | undefined;

/** Something typed here and not yet answered: waiting, on its way, or failed and to be tried again. */
export const busy = (slot: AnySlot): boolean =>
  slot.timer !== undefined || slot.next !== undefined || slot.out !== undefined || slot.sending;

/** The newest body typed at the place and not yet answered, or undefined. */
export const newest = <B, P, A>(slot: Slot<B, P, A>): B | undefined =>
  slot.next ? slot.next.body : slot.out?.body;

/**
 * Whether the server may have taken a body whose answer never came: the connection dropped, the
 * same key is still being run, or a gateway answered for the app. The app's own failure (a 500
 * with its error body) is not: it released the key and rolled its transaction back.
 */
const inDoubt = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 0 ||
    error.code === "in_flight" ||
    ((error.status === 502 || error.status === 504) && error.code === "unreadable"));

const listeners = new Set<() => void>();
let wasBusy = false;
/** Tells the listeners when the outbox turns from idle to busy, or back. */
function notify() {
  const now = outboxBusy();
  if (now === wasBusy) return;
  wasBusy = now;
  for (const listener of listeners) listener();
}

/** Answers the callers waiting on the slot's attempt. */
function answer(slot: AnySlot, value: unknown) {
  for (const waiter of slot.waiters.splice(0)) waiter(value);
}

/** Once nothing more goes without a pause or a retry, the waiting callers hear how it ended. */
function settle(slot: AnySlot) {
  if (slot.waiters.length === 0 || slot.sending || slot.timer !== undefined) return;
  answer(slot, busy(slot) ? null : (slot.last ?? null));
}

/** The longest `Retry-After` the outbox waits, as a job's (jobs/retry.ts): an hour. */
const MAX_RETRY_AFTER_MS = 3_600_000;

/** Tries the slot again after its backoff, or the server's `Retry-After` when that is longer. */
function backoff(slot: AnySlot, error: unknown) {
  clearTimeout(slot.retry);
  slot.retry = undefined;
  if (!onlineManager.isOnline()) return;
  const named =
    error instanceof ApiError ? Math.min(error.retryAfterMs ?? 0, MAX_RETRY_AFTER_MS) : 0;
  const wait = Math.max(BACKOFF_MS[slot.tries] ?? BACKOFF_LAST_MS, named);
  slot.tries += 1;
  slot.retry = setTimeout(() => {
    slot.retry = undefined;
    pump(slot);
  }, wait);
}

function send(slot: AnySlot, entry: Entry<unknown, unknown>) {
  slot.sending = true;
  slot.options.sent?.(entry);
  slot.options.send(entry, {}).then(
    (answered: unknown) => {
      slot.sending = false;
      if (slot.out?.key === entry.key) slot.out = undefined;
      slot.tries = 0;
      slot.last = answered;
      slot.answeredAt = Date.now();
      slot.options.answered?.(answered, entry);
      slot.options.failing?.(null);
      pump(slot);
      settle(slot);
      release(slot);
      notify();
    },
    (error: unknown) => {
      slot.sending = false;
      if (inDoubt(error) || isTransient(error)) {
        if (slot.out?.key === entry.key) slot.out.doubt = inDoubt(error);
        slot.options.failing?.(error);
        backoff(slot, error);
        answer(slot, null);
      } else {
        // A refusal is not sent again; anything newer still goes, unless the caller dropped it.
        if (slot.out?.key === entry.key) slot.out = undefined;
        slot.tries = 0;
        answer(slot, null);
        slot.options.refused?.(error, entry);
        pump(slot);
        release(slot);
      }
      notify();
    },
  );
}

/** What the newest body goes pinned to: what its caller gave, or what the slot takes now. */
const pinnedOf = (slot: AnySlot) => slot.next?.pinned ?? slot.options.pin();

/** Whether the body last sent goes again before anything newer: its answer may still come. */
const resendable = (slot: AnySlot) => slot.out !== undefined && (slot.out.doubt || !slot.next);

/**
 * Sends what the slot holds, one at a time: a body whose answer never came first, under its own
 * key and with what it was pinned to; then the newest, under a new key and pinned now.
 */
function pump(slot: AnySlot) {
  if (slot.sending || !onlineManager.isOnline()) return;
  clearTimeout(slot.retry);
  slot.retry = undefined;
  if (resendable(slot) && slot.out) return send(slot, slot.out);
  if (!slot.next || slot.timer !== undefined) return;
  const entry = { body: slot.next.body, key: uuidv7(), pinned: pinnedOf(slot) };
  slot.next = undefined;
  slot.out = { ...entry, doubt: false };
  send(slot, entry);
}

/**
 * The newest body at a place, sent after `delay` or at once; `pinned`, when given, in place of
 * what the slot's `pin` would take as it is sent (a page's text put back on the revision it was
 * written on).
 */
export function change<B, P, A>(slot: Slot<B, P, A>, body: B, delay: number, pinned?: P) {
  clearTimeout(slot.timer);
  slot.timer = undefined;
  slot.next = { body, pinned };
  if (delay > 0)
    slot.timer = setTimeout(() => {
      slot.timer = undefined;
      pump(slot);
      settle(slot);
      notify();
    }, delay);
  else pump(slot);
  notify();
}

/** Sends at once what the pause after typing holds, or what waits to be tried again. */
export function flush(slot: AnySlot) {
  clearTimeout(slot.timer);
  slot.timer = undefined;
  slot.tries = 0;
  pump(slot);
  notify();
}

/** Forgets the newest body, not yet sent, as a caller does once it keeps it some other way. */
export function drop(slot: AnySlot) {
  clearTimeout(slot.timer);
  slot.timer = undefined;
  slot.next = undefined;
  settle(slot);
  notify();
}

/**
 * The last answer once the slot is idle, everything typed before the call answered; null at the
 * first attempt that fails or is refused, in doubt or not, never waiting for a retry, and at once
 * while what is typed cannot go (offline). So a caller that must act on the newest text (Freeze)
 * always hears. Typing after the call starts a pause it waits for too, so it may answer for text
 * newer than the call; Freeze blurs the editor as it is pressed, so nothing is typed meanwhile.
 */
export function settled<B, P, A>(slot: Slot<B, P, A>): Promise<A | null> {
  if (!busy(slot)) return Promise.resolve(slot.last ?? null);
  if (!slot.sending && slot.timer === undefined) return Promise.resolve(null);
  return new Promise((resolve) => slot.waiters.push(resolve));
}

/** Lets the slot leave the outbox once no caller shows it, nothing waits, and nothing holds it. */
export function release(slot: AnySlot) {
  if (slot.users > 0 || busy(slot) || slots.get(slot.id) !== slot) return;
  if (slot.options.holds?.(() => release(slot))) return;
  slots.delete(slot.id);
  slot.options.left?.();
}

/** Whether anything typed in this tab has not yet reached the server. */
export const outboxBusy = (): boolean => [...slots.values()].some(busy);

/** Calls `listener` when the outbox turns from idle to busy, or back. */
export function subscribeOutboxBusy(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const bytes = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).length;

/**
 * Whether the page unloading now would lose something typed (the leave guard asks, at
 * `beforeunload` alone): offline, anything busy; online, a slot whose bodies are too large to send
 * as the page goes, or an ordered slot holding a body still in doubt and a newer one, which may be
 * refused once the first lands.
 */
export function outboxWouldLose(): boolean {
  const online = onlineManager.isOnline();
  for (const slot of slots.values()) {
    if (!busy(slot)) continue;
    if (!online) return true;
    if (slot.options.ordered && slot.out && slot.next) return true;
    if (bytes(slot.out?.body ?? null) + bytes(slot.next?.body ?? null) > KEEPALIVE_MAX) return true;
  }
  return false;
}

/**
 * Forgets every slot and its timers, for a test or story that starts afresh in the same page,
 * where the outbox, a module's, would otherwise carry an earlier one's text into it.
 */
export function clearOutbox() {
  for (const slot of slots.values()) {
    clearTimeout(slot.timer);
    clearTimeout(slot.retry);
  }
  slots.clear();
  notify();
}

/** The places the outbox holds: those shown now, and those whose words are still on their way. */
export const outboxPlaces = (): number => slots.size;

/** Sends `entry` as the page unloads, under its key, with nothing heard back. */
const sendAway = (slot: AnySlot, entry: Entry<unknown, unknown>) =>
  slot.options.send(entry, { keepalive: true }).catch(() => undefined);

if (typeof window !== "undefined") {
  onlineManager.subscribe((online) => {
    for (const slot of slots.values()) {
      if (online) {
        slot.tries = 0;
        pump(slot);
      } else {
        clearTimeout(slot.retry);
        slot.retry = undefined;
      }
    }
  });
  // A page the browser kept in its back-forward cache comes back with what pagehide sent still out:
  // each slot sends again what is unanswered, so it turns idle and the leave guard stops listening.
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    for (const slot of slots.values()) pump(slot);
    notify();
  });
  // The page unloading sends what is not yet sent, as a held write is (writes.ts), and sends again
  // what is on its way unanswered: the browser drops an ordinary request as the page goes. In an
  // ordered slot a body in doubt goes first under its own key, then the newest, which lands only
  // if the first never did (best effort; the leave guard asked first); any other slot sends only
  // its newest. The same key makes a copy that arrives as well take effect once. These share the
  // browser's keepalive budget (about 64 KiB) with the held writes `writes.ts` sends here.
  window.addEventListener("pagehide", () => {
    for (const slot of slots.values()) {
      if (!busy(slot)) continue;
      clearTimeout(slot.timer);
      slot.timer = undefined;
      clearTimeout(slot.retry);
      slot.retry = undefined;
      // An ordered slot's newest lands only on what the body before it answered, so that body goes
      // first; any other slot sends its newest alone, as one body, against the shared budget.
      if (slot.out && (!slot.next || (slot.options.ordered && (slot.out.doubt || slot.sending)))) {
        slot.out.doubt = true;
        void sendAway(slot, slot.out);
        // The newest goes too, but stays the newest, unkeyed: should the page come back from the
        // back-forward cache, it is sent again only once the body in doubt is answered, on the
        // base that answer gives, never refused for the base it had as the page went.
        if (slot.next) {
          void sendAway(slot, { body: slot.next.body, key: uuidv7(), pinned: pinnedOf(slot) });
          continue;
        }
      }
      if (slot.next) {
        const entry = { body: slot.next.body, key: uuidv7(), pinned: pinnedOf(slot) };
        slot.next = undefined;
        slot.out = { ...entry, doubt: true };
        void sendAway(slot, entry);
      }
    }
  });
}
