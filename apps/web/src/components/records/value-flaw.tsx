import { valueFlaw } from "@ofrecord/schemas/value-flaws";
import { CircleAlertIcon } from "lucide-react";

/**
 * A quiet mark on a value kept from before email and phone values were checked (records-lists
 * 5.2): a glyph and the word, "Not an email address", under the value on the record's page; in a
 * list's cell, where the row is one line, the glyph with the word as its name, which the record's
 * page spells out on a phone (VS-5).
 */
export function ValueFlaw({
  type,
  value,
  compact = false,
}: {
  type: string;
  value: unknown;
  compact?: boolean;
}) {
  const flaw = valueFlaw(type, value);
  if (!flaw) return null;
  if (compact)
    return (
      <span title={flaw} className="inline-flex shrink-0 align-middle text-muted-foreground">
        <CircleAlertIcon aria-hidden className="size-3.5" />
        <span className="sr-only">{flaw}</span>
      </span>
    );
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {flaw}
    </span>
  );
}
