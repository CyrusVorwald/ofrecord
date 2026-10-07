import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import type { ComponentProps } from "react";

/** A radio button and its label, the label the touch size on a phone. */
export function RadioChoice({
  label,
  ...input
}: { label: string } & Pick<ComponentProps<"input">, "id" | "name" | "checked" | "onChange">) {
  return (
    <Field orientation="horizontal">
      <input type="radio" {...input} className="size-4 accent-primary max-md:size-5" />
      <FieldLabel htmlFor={input.id} className="font-normal max-md:min-h-11">
        {label}
      </FieldLabel>
    </Field>
  );
}
