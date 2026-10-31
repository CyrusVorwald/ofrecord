import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";

// What a process's tab routes share apart from the page, so each route file writes its options as
// a literal the router's splitter splits (quality web.md G-2), as an object's routes share theirs
// (components/objects/object-route.tsx).

/** A process's page while it loads, and when no process has its slug. */
export const processStates = () =>
  projectPageStates(useDefinitionCrumbs, "This process does not exist");
