"use client";

import { useEffect } from "react";
import { currentPushDevice } from "./push-device";

/** Checks once per account that opens the app whether the subscription of the browser is its own. */
export function PushSync({ accountId }: { accountId: string }) {
  useEffect(() => {
    void currentPushDevice();
  }, [accountId]);
  return null;
}
