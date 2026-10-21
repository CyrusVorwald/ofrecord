import type { ErrorComponentProps } from "@tanstack/react-router";
import { ErrorMessage, RouteLoadError } from "@/components/error-message";
import { useInShell } from "./command-palette";
import { PageHeader } from "./page-header";

/**
 * A page whose read failed, where no route names its own: in the shell, the page's header, so the
 * sidebar and the palette stay in reach, over the failure with Try again where it can help, the
 * page titled "Error" as Linear titles one; outside the shell, the failure alone.
 */
export function PageError({ error }: Pick<ErrorComponentProps, "error">) {
  if (!useInShell()) {
    return (
      <div className="p-4">
        <ErrorMessage error={error} />
      </div>
    );
  }
  return (
    <>
      <PageHeader crumbs={[{ label: "Error" }]} />
      <RouteLoadError what="This page" error={error} level={1} />
    </>
  );
}
