/**
 * Whether permissions `held` in a Project let their holder share a View with it, change a shared
 * one as its owner, or pin a shared View as a tab: write access, or managing its definitions.
 * The service checks it, and the client asks it before offering the control. No zod, so the
 * client's first load may import it.
 */
export const sharesViews = (held: ReadonlySet<string>) =>
  held.has("project.write") || held.has("project.definitions.manage");
