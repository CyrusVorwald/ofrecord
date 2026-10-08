import { CHECK_REASON_MAX } from "@ofrecord/schemas/limits";
import { CHECK_REASON_FIELD_LABEL, checkOverrideReasonLabels } from "@ofrecord/schemas/lists";
import { TextareaField } from "@/components/fields";
import { RadioChoice } from "@/components/radio-choice";
import type { HeldSubmit, Reason } from "@/lib/held";

const kinds = Object.entries(checkOverrideReasonLabels) as [NonNullable<Reason["kind"]>, string][];

/**
 * Each Check that holds a submit, in place (docs/client-architecture.md, Checks (A)): its name, the
 * server's sentence and prompt, the three reasons, and the field for more, a problem there said at
 * once. The refusal's own message is `ErrorMessage`'s, beside it.
 */
export function HeldChecks({
  id,
  submit: { held, reasons, setReason },
  problems,
}: {
  id: string;
  submit: HeldSubmit;
  /** A problem at a reason's text, by the held run. */
  problems: Record<string, string>;
}) {
  return held.map((h) => {
    const reason = reasons[h.check_id];
    const at = `${id}-${h.check_id}`;
    return (
      <fieldset
        key={h.check_id}
        aria-labelledby={`${at}-name`}
        className="flex flex-col gap-3 rounded-lg border p-4 text-sm"
      >
        {/* A Return's ask is named by its sentence, said once. */}
        <p id={`${at}-name`} className="font-medium">
          {h.ask_id ? h.sentence : h.check_name}
        </p>
        {!h.ask_id && <p className="text-pretty">{h.sentence}</p>}
        {h.prompt && <p className="text-pretty text-muted-foreground">{h.prompt}</p>}
        <div className="flex flex-col gap-2">
          {kinds.map(([kind, label]) => (
            <RadioChoice
              key={kind}
              id={`${at}-${kind}`}
              name={`${at}-kind`}
              label={label}
              checked={reason?.kind === kind}
              onChange={() => setReason(h.check_id, { kind })}
            />
          ))}
        </div>
        <TextareaField
          id={`${at}-reason`}
          label={CHECK_REASON_FIELD_LABEL}
          problem={problems[h.check_run_id]}
          value={reason?.text ?? ""}
          onChange={(event) => setReason(h.check_id, { text: event.target.value })}
          maxLength={CHECK_REASON_MAX}
          rows={2}
          alert
        />
      </fieldset>
    );
  });
}
