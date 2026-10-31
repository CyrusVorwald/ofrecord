import { Button } from "@ofrecord/ui/components/button";
import { useEffect, useRef, useState } from "react";
import { ReadDialog } from "@/components/layers";
import type { FinalFocus } from "@/lib/layer-focus";

type Values = [label: string, value: string][];

/**
 * A secret the server answers once (ADR 0014): each value in full, with Copy, and the one line that
 * says it is not shown again, as GitHub and Stripe show a new secret; then Done. The first Copy
 * takes focus as it shows, since copying is the one thing to do here (wave 7, slice C; KB-4).
 * Where it ends a dialog's own form (Install app, Add webhook), it takes the form's place.
 */
export function SecretOnce({
  title,
  values,
  onDone,
}: {
  title: string;
  values: Values;
  onDone: () => void;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-lg border p-4 text-sm">
      <h2 className="font-medium">{title}</h2>
      <SecretValues values={values} onDone={onDone} />
    </section>
  );
}

/**
 * A secret rotated from a page (an App's, a webhook's), shown once in a dialog over the page, as
 * Stripe's Roll key shows the new key in its own modal, so nothing on the page moves to make room
 * for it (final review S9). Done, Escape and Back close it; focus returns to what opened it.
 */
export function SecretDialog({
  values,
  onDone,
  finalFocus,
}: {
  /** The new secret, or null while none is shown. */
  values: Values | null;
  onDone: () => void;
  finalFocus?: FinalFocus | undefined;
}) {
  // The values stay drawn while the dialog closes, after the caller has let them go.
  const shown = useRef(values);
  if (values) shown.current = values;
  return (
    <ReadDialog
      open={values !== null}
      onOpenChange={(open) => !open && onDone()}
      title="The new secret"
      finalFocus={finalFocus}
    >
      <SecretValues values={shown.current ?? []} onDone={onDone} />
    </ReadDialog>
  );
}

/** The values, each with Copy, the line that they are not shown again, and Done. */
function SecretValues({ values, onDone }: { values: Values; onDone: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <p className="text-muted-foreground">Copy these now. They are not shown again.</p>
      <dl className="flex min-w-0 flex-col gap-3">
        {values.map(([label, value], i) => (
          <div key={label} className="flex min-w-0 flex-col gap-1">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 font-mono text-xs">
                {value}
              </code>
              <Button
                ref={i === 0 ? first : undefined}
                variant="outline"
                size="sm"
                touch
                aria-label={`Copy the ${label.toLowerCase()}`}
                onClick={() =>
                  navigator.clipboard
                    .writeText(value)
                    .then(() => setCopied(label))
                    .catch(() => {})
                }
              >
                {copied === label ? "Copied" : "Copy"}
              </Button>
            </dd>
          </div>
        ))}
      </dl>
      <div>
        <Button touch onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
