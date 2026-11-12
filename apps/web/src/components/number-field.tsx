import type { ComponentProps } from "react";
import { TextField } from "@/components/fields";

// Its own module, not fields.tsx: fields.tsx loads on the heaviest route, which draws no number
// field, and the size budget has little room (quality web-14, D-11).

/**
 * A labelled number input whose value is a number or none: emptied, it is empty, never 0, so a
 * number cleared to retype stays clear and an optional one is left out. With `fraction`, a share
 * from 0 to 1 by twentieths, with the decimal keypad; otherwise any step unless the caller gives
 * one.
 */
export function NumberField({
  value,
  onValue,
  fraction,
  ...field
}: Omit<ComponentProps<typeof TextField>, "value" | "onChange" | "type"> & {
  value: number | undefined;
  onValue: (value: number | undefined) => void;
  fraction?: boolean;
}) {
  return (
    <TextField
      type="number"
      {...(fraction
        ? { min: 0, max: 1, step: 0.05, inputMode: "decimal" as const }
        : { step: "any" })}
      {...field}
      value={value ?? ""}
      onChange={(event) =>
        onValue(event.target.value === "" ? undefined : Number(event.target.value))
      }
    />
  );
}
