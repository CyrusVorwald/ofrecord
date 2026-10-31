import {
  codeHoldWords,
  joinNames,
  pendingOf,
  waitingOnPhrase,
  waitingOnShort,
} from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { causeSentence, type StoredCause } from "./no-one.ts";

/** What one open Requirement's rows say of whom it asks, as every list reads them. */
export interface Asked {
  actor_ids: readonly string[];
  roles: readonly string[];
  waiting_on_you: boolean;
  /** No one can act, by the engine's verdict, whatever the pools say. */
  unattended: boolean;
  cause: StoredCause | null;
  /** Its rule, and how many decided it, which join whom it waits on as the case page does. */
  satisfiedBy: Requirement["satisfiedBy"] | undefined;
  decided: number;
}

/**
 * Whom an open Requirement waits on, in full and short, and whether no one can act and why, as
 * the case list, the requirements list and the case page word it, from one builder (final review
 * I1): no one, by the engine's verdict, whatever the pools say; an ask held for its access code
 * waits on whoever sets it, as the case page's headline says; why no one can act only for whoever
 * manages assignments, who can fix it.
 */
export function waitingWords(
  q: Asked,
  env: {
    reader: string;
    actors: Record<string, string>;
    manages: boolean;
    /** While every person it asks waits for their access code: who sets it (wave 7). */
    held?: { setters: readonly string[] } | undefined;
  },
) {
  const { held } = env;
  const noOne = q.unattended;
  const asked = noOne ? [] : [...q.actor_ids].sort(byCodeUnit);
  const actorIds = held ? [...held.setters].sort(byCodeUnit) : asked;
  const waiting = {
    actorIds,
    role: !noOne && q.roles.length ? joinNames([...q.roles].sort(byCodeUnit), "or") : null,
    poolAsksReader: !noOne && q.waiting_on_you,
    reader: env.reader,
    actors: env.actors,
    pending: pendingOf(q.satisfiedBy, q.decided),
  };
  return {
    waiting_on_actor_ids: actorIds,
    waiting_on_you: held ? held.setters.includes(env.reader) : q.waiting_on_you,
    waiting_on: held
      ? `waiting on ${codeHoldWords({ held: asked, setters: [...held.setters], actors: env.actors, reader: env.reader })}`
      : waitingOnPhrase(waiting),
    waiting_on_short: waitingOnShort(waiting),
    no_one_able: noOne,
    no_one_able_reason: noOne && q.cause && env.manages ? causeSentence(q.cause, env.actors) : null,
  };
}

/**
 * Of a Case's open Requirements, those asking for an access code whose every person waits for it,
 * each with who sets it: the people the open task to set it asks (wave 7; engine `heldWords`).
 * `specOf` reads each one's spec, from its version or as it was added.
 */
export function heldAsks<Q extends { id: string; actor_ids: readonly string[] }>(
  open: readonly Q[],
  specOf: (q: Q) => Requirement | undefined,
  withoutCode: readonly string[],
): Map<string, { setters: string[] }> {
  const setters = new Map<string, string[]>();
  for (const q of open) {
    const target = specOf(q)?.completedBy?.setAccessCode;
    if (target) setters.set(target, [...(setters.get(target) ?? []), ...q.actor_ids]);
  }
  const out = new Map<string, { setters: string[] }>();
  for (const q of open) {
    const people = q.actor_ids;
    if (!specOf(q)?.requireAccessCode || !people.length) continue;
    if (!people.every((id) => withoutCode.includes(id))) continue;
    out.set(q.id, { setters: [...new Set(people.flatMap((id) => setters.get(id) ?? []))] });
  }
  return out;
}
