import { defineConfig } from "vite";
import { shared } from "../vite.shared.ts";

/** The components without TanStack Start, whose plugin serves a whole app. */
export default defineConfig(shared);
