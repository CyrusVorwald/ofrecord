import type { DefinitionSentences, ProcessDefinition } from "@ofrecord/schemas";
import { type ReactNode, useId } from "react";
import { stackOf } from "@/lib/process-draft";

/** A card of the stack, one part of the definition: side by side from `md` with the rest of its tier. */
export const cardClass =
  "min-w-0 rounded-lg border bg-card text-sm text-pretty md:min-w-64 md:flex-1";

/** A milestone's card, by its id, which a finding about it focuses. */
export const milestoneCardId = (id: string) => `milestone-card-${id}`;

/** `card` renders a requirement's card in place of its sentence; `after` ends each group. */
export function DefinitionView({
  definition,
  sentences,
  level = 3,
  card,
  after,
}: {
  definition: ProcessDefinition;
  sentences: DefinitionSentences | undefined;
  level?: 2 | 3;
  card?: (id: string) => ReactNode;
  after?: (stageId: string | null) => ReactNode;
}) {
  const groups = stackOf(definition);
  const staged = !!definition.stages?.length;
  const names = new Map(definition.requirements.map((r) => [r.id, r.name]));
  const sentence = (id: string) => sentences?.requirements[id] ?? names.get(id);
  return (
    <div className="flex flex-col gap-6">
      {groups.map(({ stage, tiers }) => (
        <Group
          key={stage?.id ?? ""}
          level={level}
          title={stage?.name ?? (staged ? "No stage" : "Requirements")}
          sentence={stage && sentences?.stages[stage.id]}
        >
          {tiers.length > 0 && (
            // One list of siblings, keyed by id, so a card that changes tier moves, not remounts.
            <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
              {tiers.flatMap((tier, i) => [
                i > 0 && (
                  <div key={`tier-${i}`} aria-hidden className="hidden md:block md:basis-full" />
                ),
                ...tier.map((id) =>
                  card ? (
                    card(id)
                  ) : (
                    <p key={id} className={`${cardClass} px-3 py-2.5`}>
                      {sentence(id)}
                    </p>
                  ),
                ),
              ])}
            </div>
          )}
          {after?.(stage?.id ?? null)}
        </Group>
      ))}
      {staged && groups[0]?.stage && after?.(null)}
      <Group level={level} title="Milestones">
        {definition.milestones.length ? (
          <ul className="flex flex-col gap-2">
            {definition.milestones.map((m) => (
              <li
                key={m.id}
                id={milestoneCardId(m.id)}
                tabIndex={-1}
                className={`${cardClass} px-3 py-2.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50`}
              >
                {sentences?.milestones[m.id] ?? m.name}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No milestones</p>
        )}
      </Group>
    </div>
  );
}

/** A group of the stack under its heading, with its sentence muted under it. */
function Group({
  title,
  sentence,
  level,
  children,
}: {
  title: string;
  sentence?: string | null | undefined;
  level: 2 | 3;
  children: ReactNode;
}) {
  const id = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <Heading id={id} className="text-sm font-medium">
          {title}
        </Heading>
        {sentence && <p className="text-sm text-pretty text-muted-foreground">{sentence}</p>}
      </div>
      {children}
    </section>
  );
}
