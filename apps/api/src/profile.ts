import { systemClock } from "@ofrecord/adapter-local";
import type { Ports } from "@ofrecord/ports";

/**
 * The deployment profile selects adapters. This is the only module that imports adapter packages
 * (docs/deployment-profiles.md, ADR 0006). The remaining ports arrive with work package 4.
 */
export interface Profile {
  name: string;
  ports: Pick<Ports, "clock">;
}

export function loadProfile(name = process.env.OFRECORD_PROFILE ?? "dev"): Profile {
  switch (name) {
    case "dev":
      return { name, ports: { clock: systemClock } };
    default:
      throw new Error(`unknown deployment profile: ${name}`);
  }
}
