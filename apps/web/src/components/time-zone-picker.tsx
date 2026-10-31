import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@ofrecord/ui/components/combobox";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { useMemo, useRef } from "react";
import { FieldProblem } from "@/components/field-problem";
import { type ZoneGroup, type ZoneOption, zoneGroups, zoneMatches } from "@/lib/time-zones";

/**
 * A time zone, chosen by typing, as Linear's and Google Calendar's pickers choose one: the browser's
 * zone and the common ones first under Suggested, each by its friendly name with the city and the
 * offset now, its IANA id as secondary text, and every zone found by any of those words. The value
 * is the IANA id.
 */
export function TimeZonePicker({
  id,
  label,
  value,
  onChange,
  disabled,
  problem,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (zone: string) => void;
  disabled?: boolean;
  problem?: string | undefined;
  className?: string;
}) {
  const groups = useMemo(() => zoneGroups(value), [value]);
  const chosen = groups.flatMap((g) => g.items).find((o) => o.value === value) ?? null;
  // Whether the list is open: Escape with it closed belongs to the layer around the field, such as
  // the calendar's dialog, which Base UI's combobox would otherwise keep (interaction standard NV-2).
  const listed = useRef(false);
  return (
    <Field data-invalid={problem ? true : undefined} className={className}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Combobox
        items={groups}
        value={chosen}
        disabled={disabled}
        autoHighlight
        onOpenChange={(open: boolean) => {
          listed.current = open;
        }}
        onValueChange={(next: ZoneOption | null) => next && onChange(next.value)}
        itemToStringLabel={(o: ZoneOption) => o.label}
        isItemEqualToValue={(a: ZoneOption, b: ZoneOption) => a.value === b.value}
        filter={(o: ZoneOption, query: string) => query === chosen?.label || zoneMatches(o, query)}
      >
        <ComboboxInput
          id={id}
          label={label}
          disabled={disabled}
          // The field opens the list on a press; a second, unnamed control beside it would not help.
          showTrigger={false}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !listed.current) event.preventBaseUIHandler();
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-error` : undefined}
          className="w-full max-md:h-11"
        />
        <ComboboxContent>
          <ComboboxEmpty>No time zone matches.</ComboboxEmpty>
          <ComboboxList aria-label={label}>
            {(g: ZoneGroup) => (
              <ComboboxGroup key={g.group} items={g.items}>
                <ComboboxLabel>{g.group}</ComboboxLabel>
                <ComboboxCollection>
                  {(o: ZoneOption) => (
                    <ComboboxItem key={o.value} value={o} className="max-md:min-h-11">
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{o.label}</span>
                        <span className="truncate text-xs text-muted-foreground">{o.value}</span>
                      </span>
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <FieldProblem id={id} problem={problem} />
    </Field>
  );
}
