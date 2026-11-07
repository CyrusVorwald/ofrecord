import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { useId, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { TextField, useProblems } from "@/components/fields";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";

type Code = CaseDetail["access_codes"][number];

/** Letters and digits no one mistakes for another: no 0, O, 1, I, or L. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** A random eight-character code from the clear alphabet, which a setter may take or change. */
export function generatedCode(
  random: (n: number) => Uint32Array = (n) => crypto.getRandomValues(new Uint32Array(n)),
): string {
  return Array.from(random(8), (v) => ALPHABET[v % ALPHABET.length]).join("");
}

/**
 * Where a case the reader just started opens when it asks someone for an access code the reader
 * may set and none is set: the requirement that asks them, whose field then opens, so the code is
 * set as the case starts and their email never waits (wave 7). Undefined otherwise.
 */
export function codeToSet(detail: CaseDetail): string | undefined {
  const person = detail.access_codes.find((c) => c.may_set && c.state === "unset")?.actor_id;
  if (!person) return undefined;
  return detail.evaluation.requirements.find(
    (r) => r.waitingOn.includes(person) || r.eligible.includes(person),
  )?.id;
}

/** Where a person's code stands, in one line. */
const standing = (code: Code): string =>
  code.state === "locked"
    ? `${code.name} entered a wrong access code 5 times, so it is locked. Set a new one to let them in.`
    : code.state === "set"
      ? `${code.name}'s access code was set${code.set_by_name ? ` by ${code.set_by_name}` : ""}${code.set_at ? ` on ${formatDate(code.set_at)}` : ""}.`
      : code.waiting
        ? `${code.name} needs an access code. Their email waits for it.`
        : `${code.name} needs an access code before they can open this.`;

/**
 * The access codes of the people invited for a party a requirement asks (wave 7; DECISIONS.md,
 * outside participants get an access-code level of identity proof), as DocuSign's sender sets one
 * per recipient: where each stands, and for whoever may set it, Set code, one field in a popover on
 * its button (a sheet on a phone), confirmed by the server, and the reminder to give it another
 * way, since OfRecord never emails it.
 * The code typed is never shown again.
 */
export function AccessCodes({
  detail,
  actorIds,
  openFirst = false,
  onClosed,
}: {
  detail: CaseDetail;
  /** The people this requirement asks, so only their codes show here. */
  actorIds: readonly string[];
  /**
   * Opens the first code still to set, a new one filled in and focused, for a reader who may set
   * it: the task to set it, or a case just started (wave 7).
   */
  openFirst?: boolean;
  /** A code's popover closed, by its act or otherwise. */
  onClosed?: (() => void) | undefined;
}) {
  const codes = detail.access_codes.filter((c) => actorIds.includes(c.actor_id));
  if (!codes.length) return null;
  const first = openFirst ? codes.find((c) => c.may_set && c.state !== "set")?.actor_id : undefined;
  return (
    <ul aria-label="Access codes" className="flex flex-col gap-3">
      {codes.map((code) => (
        <AccessCodeRow
          key={code.actor_id}
          code={code}
          detail={detail}
          opened={code.actor_id === first}
          onClosed={onClosed}
        />
      ))}
    </ul>
  );
}

function AccessCodeRow({
  code,
  detail,
  opened,
  onClosed,
}: {
  code: Code;
  detail: CaseDetail;
  opened: boolean;
  onClosed?: (() => void) | undefined;
}) {
  const id = useId();
  const [open, setOpen] = useState(opened);
  const [typed, setTyped] = useState(() => (opened ? generatedCode() : ""));
  const set = useWrite("set-access-code", { invalidates: [keys.case(detail.case.id)] });
  const { problems, unshown } = useProblems(set.error, [["code", `${id}-code`]]);
  const form = {
    handleSubmit: () =>
      set
        .mutateAsync({
          project_id: detail.case.project_id,
          case_id: detail.case.id,
          actor_id: code.actor_id,
          code: typed,
        })
        .then(() => {
          setTyped("");
          setOpen(false);
          onClosed?.();
        }),
    reset: () => setTyped(""),
  };
  return (
    <li className="flex flex-col items-start gap-2 text-sm">
      <p className="text-pretty">{standing(code)}</p>
      {set.isSuccess && !open && (
        <p role="status" className="text-pretty text-muted-foreground">
          Access code set. Give it to {code.name} by phone or in person. OfRecord never emails it.
        </p>
      )}
      {code.may_set && (
        <AnchoredForm
          open={open}
          onOpenChange={(next) => {
            // Each opening fills in a new code; Escape keeps the one typed until then.
            if (next && !typed) setTyped(generatedCode());
            setOpen(next);
            if (!next) onClosed?.();
          }}
          trigger={
            <Button variant="outline" size="sm" touch>
              {code.state === "unset" ? "Set code" : "Set a new code"}
            </Button>
          }
          title={`Access code for ${code.name}`}
          form={form}
          act="Set code"
          pending={set.isPending}
          error={unshown}
          initialFocus={() => document.getElementById(`${id}-code`)}
        >
          <TextField
            id={`${id}-code`}
            name="code"
            label="Access code"
            description={`A new one is filled in; change it if you like, 6 to 32 letters and digits. Give it to ${code.name} by phone or in person. OfRecord never emails it.`}
            problem={problems.code}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            touch
            className="self-start"
            onClick={() => setTyped(generatedCode())}
          >
            Generate
          </Button>
        </AnchoredForm>
      )}
    </li>
  );
}
