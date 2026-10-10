import { Kbd, KbdGroup } from "@ofrecord/ui/components/kbd";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ActionKey, keyParts } from "@/lib/actions";

/** An action's key as the page shows it, a sequence's keys one after another: G then W. */
export function KeyHint({ bound, className }: { bound: ActionKey; className?: string }) {
  const [first, ...rest] = keyParts(bound);
  return (
    <KbdGroup aria-hidden className={cn("font-sans text-xs text-muted-foreground", className)}>
      <Kbd>{first}</Kbd>
      {rest.map((part) => (
        <span key={part} className="contents">
          then <Kbd>{part}</Kbd>
        </span>
      ))}
    </KbdGroup>
  );
}
