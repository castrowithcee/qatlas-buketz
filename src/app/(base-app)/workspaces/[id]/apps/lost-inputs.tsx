"use client";

import { useEffect, useState } from "react";
import { appInputsKey, appsWithInputs } from "@/app/_ui/apps/inputs";
import { OfferedTexts, takeOwnTexts, type OwnText } from "@/app/_ui/own-text";
import { API_V1_PREFIX } from "@/lib/auth/routes";

/**
 * What this tab still holds for an app that got lost while something was entered there. Looked up by the inputs, since an
 * address does not tell which app it was. It looks again with every `round`, but not at 0.
 */
export function useLostAppInputs(accountId: string, round: number) {
  const [texts, setTexts] = useState<OwnText[]>([]);
  useEffect(() => {
    if (round === 0) return;
    let isLeft = false;
    for (const appId of appsWithInputs(accountId)) {
      // Only a page of it may be missing, or the workspace in the address be another one.
      fetch(`${API_V1_PREFIX}apps/${appId}`).then(
        ({ status }) => {
          if (isLeft || status !== 404) return;
          const lost = takeOwnTexts(appInputsKey(accountId, appId));
          setTexts((others) => [...others, ...lost]);
        },
        // Without an answer everything stays for the next load.
        () => {},
      );
    }
    return () => {
      isLeft = true;
    };
  }, [accountId, round]);
  return texts;
}

export const LostAppInputs = ({ accountId }: { accountId: string }) => (
  <OfferedTexts texts={useLostAppInputs(accountId, 1)} />
);
