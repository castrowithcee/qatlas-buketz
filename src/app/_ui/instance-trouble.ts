import { useEffect, useState } from "react";
import { INSTANCE_TROUBLE_PATH } from "@/lib/auth/routes";

/**
 * Whether the overview of the instance knows of a trouble. Asked after a page is shown and on return
 * to the tab, and only for an account that would get an answer.
 */
export function useInstanceTrouble(
  pathname: string,
  isAsked: boolean,
): boolean {
  const [isKnown, setKnown] = useState(false);
  useEffect(() => {
    if (!isAsked) return;
    let asked = 0;
    async function load() {
      const turn = ++asked;
      const response = await fetch(INSTANCE_TROUBLE_PATH).catch(() => null);
      const body = response?.ok
        ? await response.json().catch(() => null)
        : null;
      // Without a connection the last answer stands.
      if (response && turn === asked) setKnown(body?.trouble === true);
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      asked++;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pathname, isAsked]);
  return isAsked && isKnown;
}
