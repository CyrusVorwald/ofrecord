import { Button } from "@ofrecord/ui/components/button";
import { useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ReadDialog } from "@/components/layers";
import { useKept } from "@/hooks/use-kept";
import { copyText } from "@/lib/copy-link";
import type { FinalFocus } from "@/lib/layer-focus";

type Values = [label: string, value: string][];

/**
 * A secret the server answers once (ADR 0014), shown in a dialog over the page, as Stripe's Roll
 * key shows the new key in its own modal, so nothing on the page moves for it (final review S9):
 * each value in full, with Copy, the line that it is not shown again, then Done. Only Done closes
 * it while nothing was copied: Escape, Back or a press outside asks first, "Close without
 * copying?", Keep it open the default (review M3); once a value was copied they close it. The
 * first Copy takes focus as it shows (KB-4); focus returns to what opened it.
 */
export function SecretDialog({
  title = "The new secret",
  values,
  onDone,
  finalFocus,
}: {
  title?: string | undefined;
  /** The new secret, or null while none is shown. */
  values: Values | null;
  onDone: () => void;
  finalFocus?: FinalFocus | undefined;
}) {
  // The values stay drawn while the dialog closes, after the caller has let them go.
  const shown = useKept(values, values !== null);
  const [copied, setCopied] = useState(false);
  const [asking, setAsking] = useState(false);
  const done = () => {
    setAsking(false);
    setCopied(false);
    onDone();
  };
  return (
    <>
      <ReadDialog
        open={values !== null}
        onOpenChange={(open) => {
          if (open) return;
          if (copied) return done();
          // Refused: the question asks first, and the dialog keeps its history entry under it, so
          // Keep it open leaves it as it was and the next Back asks again (re-check M3).
          setAsking(true);
          return false;
        }}
        title={title}
        finalFocus={finalFocus}
      >
        <SecretValues values={shown ?? []} onCopied={() => setCopied(true)} onDone={done} />
      </ReadDialog>
      <ConfirmDialog
        open={asking}
        title="Close without copying?"
        text="You won't be able to see this secret again."
        action="Close"
        cancelLabel="Keep it open"
        onConfirm={done}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}

/**
 * The values, each with Copy, the line that they are not shown again, and Done. A copy says so in
 * a toast and in the button's own name; a refused one says so under its value, which it selects
 * for the reader to copy by hand (D-18).
 */
function SecretValues({
  values,
  onCopied,
  onDone,
}: {
  values: Values;
  onCopied: () => void;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ label: string; problem: string } | null>(null);
  const id = useId();
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <p className="text-muted-foreground">Copy these now. They are not shown again.</p>
      <dl className="flex min-w-0 flex-col gap-3">
        {values.map(([label, value], i) => {
          const named = label.toLowerCase();
          const code = `${id}-value-${i}`;
          return (
            <div key={label} className="flex min-w-0 flex-col gap-1">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="flex min-w-0 flex-col gap-1">
                <span className="flex min-w-0 items-center gap-2">
                  <code
                    id={code}
                    className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 font-mono text-xs"
                  >
                    {value}
                  </code>
                  <Button
                    ref={i === 0 ? first : undefined}
                    variant="outline"
                    size="sm"
                    touch
                    onClick={() => {
                      setRefused(null);
                      void copyText(value, `Copied the ${named}.`, {
                        refused: `The ${named} could not be copied. Select it and copy it.`,
                        onRefused: (problem) => {
                          setRefused({ label, problem });
                          const shown = document.getElementById(code);
                          if (shown) window.getSelection()?.selectAllChildren(shown);
                        },
                      }).then((done) => {
                        if (!done) return;
                        setCopied(label);
                        onCopied();
                      });
                    }}
                  >
                    {copied === label ? "Copied" : "Copy"}
                    <span className="sr-only"> the {named}</span>
                  </Button>
                </span>
                {refused?.label === label && (
                  <p role="alert" className="text-destructive">
                    {refused.problem}
                  </p>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <div>
        <Button touch onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
