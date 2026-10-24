import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";

/** How long a part named by the address may take to arrive: its own read, after the page's. */
const WAIT_MS = 3000;

/**
 * Opens the page at the part its address names (`#slack`), once that part is in the page, and puts
 * focus on it, so a link to a section lands where the person acts, as Linear's settings links land
 * on their row (wave 7, slice C; interaction standard NV-5, KB-4). A part that reads its own data
 * arrives after the page, so it is waited for, at most `WAIT_MS`; a name that never arrives leaves
 * the page as it opened.
 */
export function useOpenAtHash(): void {
  const hash = useLocation({ select: (location) => location.hash });
  useEffect(() => {
    if (!hash) return;
    const land = () => {
      const target = document.getElementById(hash);
      if (!target) return false;
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.scrollIntoView?.({ block: "start" });
      target.focus({ preventScroll: true });
      return true;
    };
    if (land()) return;
    const watch = new MutationObserver(() => {
      if (land()) stop();
    });
    const timer = window.setTimeout(() => stop(), WAIT_MS);
    function stop() {
      watch.disconnect();
      window.clearTimeout(timer);
    }
    watch.observe(document.body, { childList: true, subtree: true });
    return stop;
  }, [hash]);
}
