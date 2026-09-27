import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * The server pages' stylesheet, built from the design tokens into styles/pages.gen.css and read
 * once at start-up. Every page carries it in one `<style>` element, and the page policy allows
 * that element by the SHA-256 of its exact text (CSP Level 3 hash source), so no other style runs.
 */
export const pageCss = readFileSync(new URL("./styles/pages.gen.css", import.meta.url), "utf8");

export const pageStyleSource = `'sha256-${createHash("sha256").update(pageCss, "utf8").digest("base64")}'`;
