/**
 * The platform the browser reports: its client hints where it has them ("macOS"), else the older
 * `navigator.platform`. The hints come first because a browser may freeze or blank the older field
 * (quality web-4, B-16).
 */
const platform = (): string => {
  if (typeof navigator === "undefined") return "";
  const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return hinted?.platform || navigator.platform || "";
};

/** Apple platforms take Cmd where others take Ctrl, as every key the page shows and hears says. */
export const apple = /mac|iphone|ipad/i.test(platform());
