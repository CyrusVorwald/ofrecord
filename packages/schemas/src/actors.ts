import { z } from "zod";
import { authorities, identificationMethods } from "./lists.ts";

/** The Authority enum as the API answers it. */
export const authorityEnum = z.enum(authorities);

/** How a Decision's person was identified, as the API answers it. */
export const identificationMethodEnum = z.enum(identificationMethods);
