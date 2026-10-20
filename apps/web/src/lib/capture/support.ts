/**
 * What this browser can capture (docs/client-architecture.md, Meetings): the microphone in every
 * browser that offers `getUserMedia`, and a meeting tab's audio only in a Chromium browser on a
 * computer, the one kind whose `getDisplayMedia` shares a tab's sound. Said plainly where it cannot.
 */
export interface CaptureSupport {
  microphone: boolean;
  tabAudio: boolean;
  /** The plain sentence the capture bar shows when the browser falls short; null when it does not. */
  limit: string | null;
}

interface Navigatorish {
  userAgent: string;
  userAgentData?: { brands?: { brand: string }[]; mobile?: boolean } | undefined;
  mediaDevices?: { getUserMedia?: unknown; getDisplayMedia?: unknown } | undefined;
}

const chromium = (n: Navigatorish) =>
  n.userAgentData?.brands?.some((b) => b.brand === "Chromium") ??
  (/Chrome\/|CriOS\//.test(n.userAgent) && !/Firefox\//.test(n.userAgent));

const mobile = (n: Navigatorish) =>
  n.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/.test(n.userAgent);

export function captureSupport(n: Navigatorish): CaptureSupport {
  const microphone = typeof n.mediaDevices?.getUserMedia === "function";
  if (!microphone)
    return { microphone, tabAudio: false, limit: "This browser cannot capture audio." };
  const tabAudio =
    typeof n.mediaDevices?.getDisplayMedia === "function" && chromium(n) && !mobile(n);
  return {
    microphone,
    tabAudio,
    limit: tabAudio
      ? null
      : "This browser captures your microphone only. To capture the others in an online meeting, use Chrome or Edge on a computer, and share the meeting's tab.",
  };
}
