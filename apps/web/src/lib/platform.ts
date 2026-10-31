/** Apple platforms take Cmd where others take Ctrl, as every key the page shows and hears says. */
export const apple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
