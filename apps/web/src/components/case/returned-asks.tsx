import type { ReturnedAsks as Asked, CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import type { ValueField } from "@/lib/intake";
import { factId, useFactFields } from "./case-facts";

/**
 * Each ask's sentence, in the Return's order, and under it the reason given to submit past it. An
 * ask about a field the reader may change offers "Change" and the field's name, which opens that
 * fact's own field where the value is shown (wave 7, CMP-2; final review S9).
 */
function Sentences({
  detail,
  asks,
  changeable = false,
}: {
  detail: CaseDetail;
  asks: Asked["asks"];
  /** On the requirement the Return reopened, whose asks the requester answers. */
  changeable?: boolean;
}) {
  const facts = useFactFields(detail);
  const mayChange = (slug: string) =>
    changeable && (facts.onRecord.has(slug) ? facts.mayRecord : facts.mayCase);
  return (
    <ul className="flex flex-col gap-0.5">
      {asks.map((a) => {
        const field =
          a.attribute && mayChange(a.attribute) ? facts.fields.get(a.attribute) : undefined;
        return (
          <li key={a.id} className="flex flex-col gap-1 text-pretty">
            {a.sentence}
            {a.override && (
              <span className="wrap-anywhere text-muted-foreground">{a.override.sentence}</span>
            )}
            {field && a.standing !== "done" && <ChangeHere field={field} ask={a.id} />}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * "Change Vendor": the value's own field, opened where the value is shown, as pressing the value
 * opens it (CT-1: one value changes in place, at the value), in the step's facts below, else the
 * case's; the page brings it into view, and nothing is inserted under the ask (final review S9).
 */
function ChangeHere({ field, ask }: { field: ValueField; ask: string }) {
  const change = () => {
    const value = (["requirement", "heading", "details"] as const)
      .map((place) => document.getElementById(factId(place, field.slug)))
      .find((el) => el !== null && el.getClientRects().length > 0);
    if (!value) return;
    value.scrollIntoView({ block: "nearest" });
    value.click();
  };
  return (
    <Button
      id={`change-${ask}-${field.slug}`}
      variant="outline"
      size="sm"
      touch
      className="w-fit"
      onClick={change}
    >
      Change {field.label}
    </Button>
  );
}

/**
 * A Return's asks on a requirement (docs/client-architecture.md, Checks (A)), as the read words
 * them: on the requirement it reopened, a message, who sent it back, the reason as they wrote it,
 * and where each ask stands; on the requirement that returned it, once submitted again, each
 * requirement it reopened by name, the tally, and the asks not done.
 */
export function ReturnedAsks({
  detail,
  requirementId,
}: {
  detail: CaseDetail;
  requirementId: string;
}) {
  const reopened = detail.returned_asks[requirementId];
  const resubmitted = Object.entries(detail.returned_asks).filter(
    ([, r]) => r.by_requirement_id === requirementId && r.tally !== null,
  );
  const name = (id: string) => detail.evaluation.requirements.find((r) => r.id === id)?.name ?? id;
  return (
    <>
      {reopened && (
        <div className="flex flex-col gap-2 text-sm">
          <p className="text-pretty">{reopened.lead}</p>
          {reopened.reason && (
            <blockquote className="border-l-2 pl-3 text-pretty whitespace-pre-line wrap-anywhere">
              {reopened.reason}
            </blockquote>
          )}
          <Sentences detail={detail} asks={reopened.asks} changeable />
        </div>
      )}
      {resubmitted.map(([id, r]) => (
        <div key={id} className="flex flex-col gap-1 text-sm">
          <p className="font-medium">{name(id)}</p>
          <p className="text-pretty">{r.tally}</p>
          <Sentences detail={detail} asks={r.asks.filter((a) => a.standing !== "done")} />
        </div>
      ))}
    </>
  );
}
