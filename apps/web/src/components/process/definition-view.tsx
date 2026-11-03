import type { DefinitionSentences, ProcessDefinition, Stage } from "@ofrecord/schemas";
import { type ReactNode, useId } from "react";
import { cardClass } from "@/components/card-stack";
import { stackOf } from "@/lib/process-draft";
import type { SentenceLinks } from "./name-links";

/**
 * `card` renders a requirement's card in place of its sentence, `header` a stage's heading, and
 * `milestone` a milestone's card; `after` ends each group, and `before` stands before the
 * milestones, which end the stack. A read-only sentence is drawn with `links` where given.
 */
export function DefinitionView({
  definition,
  sentences,
  level = 3,
  card,
  header,
  milestone,
  after,
  before,
  links,
}: {
  definition: ProcessDefinition;
  sentences: DefinitionSentences | undefined;
  level?: 2 | 3;
  card?: (id: string) => ReactNode;
  header?: (stage: Stage, headingId: string) => ReactNode;
  milestone?: (id: string) => ReactNode;
  after?: (stageId: string | null) => ReactNode;
  before?: ReactNode;
  links?: SentenceLinks | undefined;
}) {
  const groups = stackOf(definition);
  const staged = !!definition.stages?.length;
  const sentence = (id: string) => {
    const r = definition.requirements.find((x) => x.id === id);
    const text = sentences?.requirements[id] ?? r?.name;
    return r && text && links ? links(r, text) : text;
  };
  return (
    <div className="flex flex-col gap-6">
      {groups.map(({ stage, tiers }) => (
        <Group
          key={stage?.id ?? ""}
          level={level}
          title={stage?.name ?? (staged ? "No stage" : "Steps")}
          sentence={stage && sentences?.stages[stage.id]}
          header={stage && header ? (id) => header(stage, id) : undefined}
        >
          {tiers.length > 0 && (
            // One list of siblings, keyed by id, so a card that changes tier moves, not remounts.
            <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
              {tiers.flatMap((tier, i) => [
                i > 0 && (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: the rule between two tiers is that place, not a card
                    key={`tier-${i}`}
                    aria-hidden
                    className="hidden md:block md:basis-full"
                  />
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
      {before}
      <Group level={level} title="Milestones">
        {definition.milestones.length ? (
          <ul className="flex flex-col gap-2">
            {definition.milestones.map((m) =>
              milestone ? (
                <li key={m.id} className="flex flex-col">
                  {milestone(m.id)}
                </li>
              ) : (
                <li key={m.id} className={`${cardClass} px-3 py-2.5`}>
                  {sentences?.milestones[m.id] ?? m.name}
                </li>
              ),
            )}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No milestones</p>
        )}
      </Group>
      {!!definition.tables?.length && (
        <Group level={level} title="Rule tables" sentence={card && "Edited through the API."}>
          <ul className="flex flex-col gap-2">
            {definition.tables.map((t) => (
              <li key={t.id} className={`${cardClass} px-3 py-2.5`}>
                {sentences?.tables?.[t.id] ?? t.name}
              </li>
            ))}
          </ul>
        </Group>
      )}
    </div>
  );
}

/** A group of the stack under its heading, with its sentence muted under it, or under `header`. */
export function Group({
  title,
  sentence,
  level,
  header,
  children,
}: {
  title: string;
  sentence?: string | null | undefined;
  level: 2 | 3;
  header?: ((headingId: string) => ReactNode) | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      {header ? (
        header(id)
      ) : (
        <div className="flex flex-col gap-0.5">
          <Heading id={id} className="text-sm font-medium">
            {title}
          </Heading>
          {sentence && <p className="text-sm text-pretty text-muted-foreground">{sentence}</p>}
        </div>
      )}
      {children}
    </section>
  );
}
