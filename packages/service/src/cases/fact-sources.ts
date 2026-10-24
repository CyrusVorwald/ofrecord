import { canonical, factSourceSentence } from "@ofrecord/engine";
import { intakeOf } from "../checks/sources.ts";
import type { OperationContext } from "../registry/definition.ts";

/**
 * Where each fact of a case came from when its starter took it from a file and it has not changed
 * since (wave 7; docs/interaction-standard.md, EF-3), by the fact's Attribute: the engine's words,
 * "from the quote, accepted by Riley Requester".
 */
export async function factSources(
  ctx: Pick<OperationContext, "tx">,
  loaded: {
    row: { intake_form_response_id: string | null; started_by_actor_id: string };
    values: Record<string, unknown>;
    state: { names: { actors: Record<string, string> } };
  },
): Promise<Map<string, string>> {
  const { response, schema } = await intakeOf(ctx.tx, loaded.row.intake_form_response_id);
  const sources = response?.value_sources;
  if (!response || !sources) return new Map();
  const starter = loaded.state.names.actors[loaded.row.started_by_actor_id] ?? "the requester";
  return new Map(
    Object.entries(sources).flatMap(([slug, s]) => {
      const attribute = schema.fields.find((f) => f.slug === slug)?.attribute;
      const now = attribute ? loaded.values[attribute] : undefined;
      if (!attribute || canonical([now]) !== canonical([response.values[slug]])) return [];
      return [[attribute, factSourceSentence(s.document ?? "file", starter)] as const];
    }),
  );
}
