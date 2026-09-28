import { useSuspenseQuery } from "@tanstack/react-query";
import type { Output } from "./api";
import { defineCollection } from "./collections";

export const projects = defineCollection("projects", "list-projects");
export type Project = Output<"list-projects">["items"][number];
export const projectList = projects.listOptions({ limit: 200 });
export const cases = defineCollection("cases", "list-cases");
export const actors = defineCollection("actors", "list-actors");
/** A case's history, which nests under the case since its input names it. */
export const history = defineCollection("history", "get-case-history");

/** The Organization's Actor directory, read whole; reads name Actors by bare id (DECISIONS.md). */
export const actorDirectory = actors.listOptions({ limit: 200 });

export function useActorName(id: string): string | null {
  const { data } = useSuspenseQuery({
    ...actorDirectory,
    select: (page) => page.items.find((actor) => actor.id === id)?.display_name ?? null,
  });
  return data;
}
