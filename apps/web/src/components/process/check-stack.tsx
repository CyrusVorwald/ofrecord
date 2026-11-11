import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { useSuspenseQuery } from "@tanstack/react-query";
import { AddButton } from "@/components/add-button";
import { cardFocus, fieldId, useCardStack } from "@/components/card-stack";
import { addCheck, checksAt, mintCheckId, type Place } from "@/lib/check-draft";
import type { Problem, Target } from "@/lib/process-check";
import { documentTypeList, type FormRow } from "@/lib/tables";
import { INTAKE_CARD } from "./card-ids";
import { CheckCard, checkCardId } from "./check-card";
import { Group } from "./definition-view";
import type { Editing } from "./part-card";

/**
 * The Checks held at `place` (docs/client/checks.md, Checks): a stack of cards of their own,
 * with Add check after the last.
 */
export function CheckStack({
  place,
  label,
  editing,
}: {
  place: Place;
  label: string;
  editing: Editing;
}) {
  const { definition, change } = editing;
  const checks = checksAt(definition, place);
  const order = checks.map((c) => checkCardId(place, c.id));
  const stack = useCardStack(order, editing.focusOn, editing.checkOpen);
  const addId = `add-check-${place.section}-${place.id}`;
  const add = () => {
    const id = mintCheckId(definition, editing.saved);
    change((def) => addCheck(def, place, id), {
      said: "Added a check",
      redoFocus: cardFocus(checkCardId(place, id)),
    });
    stack.open(checkCardId(place, id));
  };
  return (
    <FieldSet className="gap-2 md:col-span-2">
      <FieldLegend variant="label">{label}</FieldLegend>
      {checks.map((check) => (
        <CheckCard
          key={check.id}
          check={check}
          place={place}
          editing={editing}
          stack={stack}
          order={order}
          addId={addId}
        />
      ))}
      <AddButton id={addId} onClick={add}>
        Add check
      </AddButton>
    </FieldSet>
  );
}

/** Opens what a finding or a problem is about: its part's card, then its Check's, focus on `field`. */
export function reachTarget(target: Target, editing: Editing, field = "name") {
  const card = target.check === undefined ? target.id : checkCardId(target, target.check);
  if (target.section !== "forms" && target.section !== "documentTypes") editing.open(target.id);
  // A form's Checks are in the intake card, opened first (AU-7).
  if (target.section === "forms") editing.open(INTAKE_CARD);
  if (target.check !== undefined) editing.checkOpen[1](card);
  editing.focusOn(fieldId(card, field));
}

/** The press that reaches a problem's field, in its card or the process's; none where none draws it. */
export const problemAction = (p: Problem, editing: Editing) =>
  p.target
    ? () => reachTarget(p.target as Target, editing, p.field)
    : p.field
      ? () => {
          // The intake form is chosen in its card, opened first (AU-7).
          if (p.field === "intake") editing.open(INTAKE_CARD);
          editing.focusOn(`process-${p.field}`);
        }
      : undefined;

/**
 * The line that says once no Check runs, as the check answers it; then the Checks of the intake
 * form, after its select, and of any other form the draft holds Checks for, which the process
 * never asks for, so the report's warning can be acted on.
 */
export function FormChecks({
  editing,
  forms,
  unavailable,
}: {
  editing: Editing;
  forms: FormRow[];
  unavailable: string | null | undefined;
}) {
  const { intake, forms: held = [] } = editing.definition;
  const others = held.map((f) => f.form).filter((slug) => slug !== intake);
  const nameOf = (slug: string) => forms.find((f) => f.slug === slug)?.name ?? slug;
  return (
    <>
      {unavailable && <p className="text-muted-foreground">{unavailable}</p>}
      {intake && (
        <CheckStack
          place={{ section: "forms", id: intake }}
          label="Checks on the intake form"
          editing={editing}
        />
      )}
      {others.map((slug) => (
        <CheckStack
          key={slug}
          place={{ section: "forms", id: slug }}
          label={`Checks on ${nameOf(slug)}`}
          editing={editing}
        />
      ))}
    </>
  );
}

/**
 * Each document type the requirements ask for, then any other the draft holds Checks for, with
 * its Checks, under Documents, before the milestones.
 */
export function DocumentChecks({ editing }: { editing: Editing }) {
  const { requirements, documentTypes = [] } = editing.definition;
  const names = useSuspenseQuery(documentTypeList).data.items;
  const slugs = [
    ...new Set([
      ...requirements.flatMap((r) => (r.requires?.documents ?? []).map((d) => d.type)),
      ...documentTypes.map((t) => t.type),
    ]),
  ].filter(Boolean);
  if (!slugs.length) return null;
  return (
    <Group level={2} title="Documents">
      {slugs.map((slug) => (
        <CheckStack
          key={slug}
          place={{ section: "documentTypes", id: slug }}
          label={names.find((t) => t.slug === slug)?.name ?? slug}
          editing={editing}
        />
      ))}
    </Group>
  );
}
