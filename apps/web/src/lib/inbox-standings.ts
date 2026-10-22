import { createContext, useContext } from "react";
import type { InboxStandings } from "./inbox";

/**
 * Where each asking notice the Inbox shows stands now (wave 7, IW-1), from the pages read: kept
 * beside the rows, not in them, since the change feed sends a row as it was noticed, while where
 * its ask stands changes with the case.
 */
export const StandingsContext = createContext<InboxStandings>({});

export const useStandings = () => useContext(StandingsContext);
