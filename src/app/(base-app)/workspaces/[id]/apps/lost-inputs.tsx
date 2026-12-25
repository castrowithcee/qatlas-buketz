"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { appInputsKey } from "@/app/_ui/apps/inputs";
import { OfferedTexts, takeOwnTexts, type OwnText } from "@/app/_ui/own-text";
import { unsentBelow } from "@/app/_ui/use-save";
import { API_V1_PREFIX } from "@/lib/auth/routes";

const APP = /^\/workspaces\/[^/]+\/apps\/([^/]+)/;

/** What this tab still holds for an app that got lost while something was entered there. */
export function LostAppInputs({ accountId }: { accountId: string }) {
  const appId = APP.exec(usePathname())?.[1];
  const [texts, setTexts] = useState<OwnText[]>([]);
  useEffect(() => {
    if (!appId) return;
    const key = appInputsKey(accountId, appId);
    if (unsentBelow(key).length === 0) return;
    let isLeft = false;
    // Only a page of it may be missing, or the workspace in the address be another one.
    fetch(`${API_V1_PREFIX}apps/${appId}`).then(
      ({ status }) => {
        if (!isLeft && status === 404) setTexts(takeOwnTexts(key));
      },
      // Without an answer everything stays for the next load.
      () => {},
    );
    return () => {
      isLeft = true;
    };
  }, [accountId, appId]);
  return <OfferedTexts texts={texts} />;
}
