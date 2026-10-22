import { useSyncExternalStore } from "react";
import { calendarZone, onCalendarZone } from "@/lib/format";

/** The Organization calendar's zone, drawn again when `whoami` names another (review N3). */
export const useCalendarZone = (): string =>
  useSyncExternalStore(onCalendarZone, calendarZone, calendarZone);
