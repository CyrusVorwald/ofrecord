import type { Ports } from "@ofrecord/ports";
import { describe, expect, it } from "vitest";
import { captureUnavailable, type MeetingSettingsInForce } from "./settings.ts";

/**
 * Capture for a government customer waits on legal holds (ADR 0018, section 8; wave 6, slice F):
 * any deployment shape but dev and SaaS, or an Organization set up as a government body.
 */
describe("capture for a government customer", () => {
  const inForce = (government_entity: boolean) =>
    ({ capture_off_by: null, government_entity }) as MeetingSettingsInForce;
  const ports = { transcription: {} } as Ports;
  const defaults = (deployment_shape: string, legal_holds: boolean) => ({
    native_meetings: true,
    deployment_shape,
    legal_holds,
  });
  const needsHolds =
    "Capture is off until legal holds work in this deployment, as records law requires for a government organization.";

  it("stays off in a government shape, or for a government body on SaaS, until holds work", () => {
    expect(captureUnavailable(inForce(false), ports, defaults("federal-civilian", false))).toEqual({
      code: "capture-unavailable",
      message: needsHolds,
    });
    expect(captureUnavailable(inForce(true), ports, defaults("saas", false))?.message).toBe(
      needsHolds,
    );
    expect(captureUnavailable(inForce(false), ports, defaults("saas", false))).toBeNull();
  });

  it("opens once holds work, and the pause still comes first", () => {
    expect(captureUnavailable(inForce(true), ports, defaults("saas", true))).toBeNull();
    expect(
      captureUnavailable(inForce(true), ports, {
        ...defaults("il5", false),
        native_meetings: false,
      })?.message,
    ).toContain("paused");
  });
});
