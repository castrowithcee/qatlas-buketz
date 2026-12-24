"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** For a view that nothing tells of changes: it loads anew when its tab is looked at again. */
export function RefreshOnReturn() {
  const router = useRouter();
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [router]);
  return null;
}
