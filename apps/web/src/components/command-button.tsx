import { Button } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import type { ComponentProps } from "react";
import { useOnline } from "@/lib/online";
import { usePendingIndicator } from "@/lib/pending";

export const OFFLINE_REASON = "You are offline. Decisions need a connection.";

/**
 * A button that sends a command: "Sending", busy, and disabled at once, a spinner after 300 ms,
 * and disabled offline. It stays focusable while disabled, so focus is not lost when pressed.
 */
export function CommandButton({
  pending,
  disabled,
  children,
  ...props
}: ComponentProps<typeof Button> & { pending: boolean }) {
  const online = useOnline();
  const spinner = usePendingIndicator(pending);
  return (
    <Button
      {...props}
      disabled={disabled || pending || !online}
      focusableWhenDisabled
      aria-busy={pending || undefined}
    >
      {spinner && <Spinner aria-hidden />}
      {pending ? "Sending" : children}
    </Button>
  );
}
