import { useSyncExternalStore } from "react";
import { onReaderTime, readerTimeKey } from "@/lib/format";

/**
 * How the reader reads times, which a component that shows one reads so it draws again the moment
 * the reader changes their format or zone, not at its next render (review N5).
 */
export const useReaderTime = (): string =>
  useSyncExternalStore(onReaderTime, readerTimeKey, readerTimeKey);
