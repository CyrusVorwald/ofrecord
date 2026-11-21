import { isPortError } from "@ofrecord/ports";
import { invalid, notFound, refused, type ServiceError, unavailable } from "../errors.ts";
import type { OperationContext } from "../registry/definition.ts";

/**
 * Document sources as the service speaks of them (docs/documents.md, Sources): a provider by name,
 * and a source's port errors as refusals and plain answers. The polling for changes is beside this,
 * in source-check.ts.
 */
export function sourceNamed(ctx: Pick<OperationContext, "ports">, provider: string) {
  const source = ctx.ports.documentSources[provider];
  if (!source) throw notFound("There is no document source by that name.");
  return source;
}

export function translateSource(error: unknown): ServiceError {
  if (isPortError(error, "not_found"))
    return refused({ code: "source-missing", message: "That item is not in the source." });
  if (isPortError(error, "version_changed"))
    return refused({
      code: "source-changed",
      message: "The item changed since that version. Pick it again.",
    });
  if (isPortError(error, "invalid_item")) return invalid("That item id is not valid.");
  if (isPortError(error, "invalid_input")) return invalid("That page size or cursor is not valid.");
  if (isPortError(error))
    return unavailable("The document source is not available.", error.retryAfterMs);
  throw error;
}
