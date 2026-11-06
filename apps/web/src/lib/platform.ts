/**
 * The platform the browser reports: `navigator.platform`, which names the device's own system,
 * else its client hints ("macOS") where that field is empty. The field comes first because an
 * emulated device sets the hints from the device's user agent while the field still names the
 * system whose keyboard is pressed, so the page and a test's Ctrl or Cmd agree.
 */
const platform = (): string => {
  if (typeof navigator === "undefined") return "";
  const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return navigator.platform || hinted?.platform || "";
};

/** Apple platforms take Cmd where others take Ctrl, as every key the page shows and hears says. */
export const apple = /mac|iphone|ipad|ipod/i.test(platform());
