import { Button } from "@ofrecord/ui/components/button";
import { useEffect, useRef, useState } from "react";

/**
 * A secret the server answers once (ADR 0014): each value in full, with Copy, and the one line that
 * says it is not shown again, as GitHub and Stripe show a new secret; then Done. The first Copy
 * takes focus as it shows, since copying is the one thing to do here (wave 7, slice C; KB-4).
 */
export function SecretOnce({
  title,
  values,
  onDone,
}: {
  title: string;
  values: [label: string, value: string][];
  onDone: () => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-lg border p-4 text-sm">
      <h2 className="font-medium">{title}</h2>
      <p className="text-muted-foreground">Copy these now. They are not shown again.</p>
      <dl className="flex flex-col gap-3">
        {values.map(([label, value], i) => (
          <div key={label} className="flex flex-col gap-1">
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
    </section>
  );
}
