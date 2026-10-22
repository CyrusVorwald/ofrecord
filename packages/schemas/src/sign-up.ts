import { z } from "zod";
import { named } from "./inputs.ts";

/**
 * The sign-up form (DECISIONS.md, Self-serve sign-up for the commercial cloud profile): the new
 * Organization's name and the person's own, the one check of what the page posts, which answers
 * every problem at once beside its field. The address the person signed in with is the identity
 * provider's, never typed here.
 */
export const SignUpForm = z.strictObject({
  organization_name: named("name for the organization", 80),
  display_name: named("name for yourself", 80),
});
export type SignUpForm = z.infer<typeof SignUpForm>;
