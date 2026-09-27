import { z } from "zod";

/** Why a command was refused, in plain language (docs/api-surface.md: refusals return 422 with the reason). */
export const Refusal = z.object({ code: z.string(), message: z.string() }).meta({ id: "Refusal" });
export type Refusal = z.infer<typeof Refusal>;
