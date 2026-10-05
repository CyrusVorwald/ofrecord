import { createFileRoute } from "@tanstack/react-router";
import { objectRoute } from "@/components/objects/object-page";

/** An object's attributes, in the order they were made, edited in place by who may. */
export const Route = createFileRoute("/_app/projects/$projectSlug/objects/$objectSlug/attributes")(
  objectRoute("attributes"),
);
