import { useEffect, useSyncExternalStore } from "react";

import { getKeeperStatus, startKeeper, subscribeKeeper } from "./controller.ts";
import type { KeeperStatus } from "./types.ts";

/** Starts the keeper while the calling component is mounted (mount it once, in the app) and returns its status */
export function useKeeper(): KeeperStatus {
  useEffect(() => startKeeper(), []);
  return useKeeperStatus();
}

/** The keeper's status, without starting it: for any component that wants to show what the keeper is doing */
export function useKeeperStatus(): KeeperStatus {
  return useSyncExternalStore(subscribeKeeper, getKeeperStatus, getKeeperStatus);
}
