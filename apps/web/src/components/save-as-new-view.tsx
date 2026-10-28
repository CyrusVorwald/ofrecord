import { Button } from "@ofrecord/ui/components/button";
import { Field, FieldError, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { type ComponentProps, useId, useRef, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";

/**
 * Save as new view, in a records list's views bar and the case list's: the name asked beside its
 * control, a sheet on a phone, so Escape cancels and nothing in the bar is cut off or moved (wave
 * 7, inline-reveal phases 3 and 4); a name left empty is said at the field, the one problem the
 * browser knows before sending (IN-4). Open by its button, or by `open` where the palette asks.
 */
export function SaveAsNewView({
  onSave,
  open,
  onOpenChange,
  triggerProps,
}: {
  onSave: (name: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The button's own state, as offline's disabled and its reason. */
  triggerProps?: ComponentProps<typeof Button>;
}) {
  const [own, setOwn] = useState(false);
  const naming = open ?? own;
  const setNaming = onOpenChange ?? setOwn;
  const [unnamed, setUnnamed] = useState(false);
  const nameId = useId();
  const nameField = useRef<HTMLInputElement>(null);
  const save = () => {
    const name = nameField.current?.value.trim();
    if (!name) {
      setUnnamed(true);
      return nameField.current?.focus();
    }
    onSave(name);
    setNaming(false);
  };
  return (
    <AnchoredForm
      open={naming}
      onOpenChange={(next) => {
        setUnnamed(false);
        setNaming(next);
      }}
      trigger={
        <Button variant="ghost" size="sm" touch {...triggerProps}>
          Save as new view
        </Button>
      }
      title="Save as new view"
      act="Save view"
      pending={false}
      form={{ handleSubmit: save }}
    >
      <Field>
        <FieldLabel htmlFor={nameId}>Name</FieldLabel>
        <Input
          ref={nameField}
          id={nameId}
          name="name"
          className="max-md:h-11"
          aria-invalid={unnamed || undefined}
          aria-describedby={unnamed ? `${nameId}-problem` : undefined}
          onChange={() => setUnnamed(false)}
        />
        {unnamed && <FieldError id={`${nameId}-problem`}>Name the view to save it.</FieldError>}
      </Field>
    </AnchoredForm>
  );
}
