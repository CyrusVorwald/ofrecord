import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import type { ComponentProps } from "react";

/** A radio button and its label, the label the touch size under a coarse pointer. */
export function RadioChoice({
  label,
  ...input
}: { label: string } & Pick<ComponentProps<"input">, "id" | "name" | "checked" | "onChange">) {
  return (
    <Field orientation="horizontal">
      <input type="radio" {...input} className="size-4 accent-primary pointer-coarse:size-5" />
      <FieldLabel htmlFor={input.id} className="font-normal pointer-coarse:min-h-11">
        {label}
      </FieldLabel>
    </Field>
  );
}
