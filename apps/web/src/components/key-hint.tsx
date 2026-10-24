import { Kbd, KbdGroup } from "@ofrecord/ui/components/kbd";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ActionKey, keyParts, useKeyShown } from "@/lib/actions";

/**
 * An action's key as the page shows it, a sequence's keys one after another: G then W. Nothing for
 * a single-character key while the person has single keys off (KB-7), since it does nothing then.
 */
export function KeyHint({ bound, className }: { bound: ActionKey; className?: string }) {
  const shown = useKeyShown(bound);
  if (!shown) return null;
  const [first, ...rest] = keyParts(shown);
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
