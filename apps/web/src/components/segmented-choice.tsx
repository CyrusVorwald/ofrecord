import { cn } from "@ofrecord/ui/lib/utils";
import { useId } from "react";

/**
 * One choice of a few, drawn as a segmented control: native radios under a legend that names the
 * choice, read to a screen reader alone, so the arrow keys move the choice and a screen reader says
 * which is chosen and of how many; 44 px tall under a coarse pointer, and the row's width on a phone.
 */
export function SegmentedChoice<T extends string>({
  legend,
  choices,
  value,
  onChange,
  disabled = false,
  describedBy,
  className,
}: {
  legend: string;
  choices: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  describedBy?: string | undefined;
  className?: string;
}) {
  const name = useId();
  return (
    <fieldset
      aria-describedby={describedBy}
      className={cn("flex shrink-0 rounded-md bg-muted p-0.5 md:inline-flex", className)}
    >
      <legend className="sr-only">{legend}</legend>
      {choices.map((choice) => (
        <label
          key={choice.value}
          className="flex flex-1 cursor-pointer items-center justify-center rounded-sm px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground has-checked:bg-background has-checked:text-foreground has-checked:shadow-xs has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-50 pointer-coarse:min-h-11 md:h-7 md:flex-none"
        >
          <input
            type="radio"
            name={name}
            value={choice.value}
            checked={value === choice.value}
            disabled={disabled}
            onChange={() => onChange(choice.value)}
            className="sr-only"
          />
          {choice.label}
        </label>
      ))}
    </fieldset>
  );
}
