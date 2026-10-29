import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { copyLinkAction, RowMenu } from "@/components/row-menu";
import type { Action } from "@/lib/actions";

/**
 * A settings row that opens a page of its own, with its menu (wave 7, SET-X1), as Linear's settings
 * rows have one: Open, the row's own `actions`, and Copy link, from a right press, Shift with F10,
 * or the palette while it is the list's current row.
 */
export function LinkRowMenu({
  label,
  href,
  actions = [],
  children,
}: {
  label: string;
  /** The row's page, on this origin. */
  href: string;
  actions?: Action[];
  children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <RowMenu
      label={label}
      actions={[
        {
          id: "open",
          label: "Open",
          scope: "row",
          kind: "navigate",
          run: () => navigate({ to: href }),
        },
        ...actions,
        copyLinkAction(href, label),
      ]}
      render={<li />}
    >
      {children}
    </RowMenu>
  );
}
