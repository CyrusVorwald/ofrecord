import { createFileRoute } from "@tanstack/react-router";
import { objectRoute } from "@/components/objects/object-page";

/** An object's records, page by page, with New record for who may. */
export const Route = createFileRoute("/_app/projects/$projectSlug/objects/$objectSlug/")(
  objectRoute("records"),
);
