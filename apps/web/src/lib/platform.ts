/** The platform the browser reports: its client hints' where it has them ("macOS"), else the older field. */
const platform = (): string => {
  if (typeof navigator === "undefined") return "";
  const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return hinted?.platform || navigator.platform;
};

/** Apple platforms take Cmd where others take Ctrl, as every key the page shows and hears says. */
export const apple = /mac|iphone|ipad/i.test(platform());
