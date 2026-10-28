import { valueFlaw } from "@ofrecord/schemas/value-flaws";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import { CircleAlertIcon } from "lucide-react";

/**
 * A quiet mark on a value kept from before email and phone values were checked (records-lists
 * 5.2): a glyph and the word, "Not an email address", under the value on the record's page; in a
 * list's cell, where the row is one line, the glyph as a button named by the word, which a hover or
 * a press shows beside it (VS-5, PH-5).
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
      // A button, so a touch reaches the word as a hover does (review N6); its press opens the
      // word beside it and does not open the row.
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              title={flaw}
              aria-label={flaw}
              onClick={(event) => event.stopPropagation()}
              className="inline-flex shrink-0 rounded-sm align-middle text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:p-1"
            />
          }
        >
          <CircleAlertIcon aria-hidden className="size-3.5" />
        </PopoverTrigger>
        <PopoverContent side="top" aria-label={flaw} className="w-auto px-3 py-2 text-sm">
          {flaw}
        </PopoverContent>
      </Popover>
    );
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {flaw}
    </span>
  );
}
