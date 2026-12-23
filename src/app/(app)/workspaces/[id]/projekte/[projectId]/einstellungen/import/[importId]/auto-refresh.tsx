"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export const REFRESH_MS = 2_000;

/** Reads the page again while the worker is busy. Imports are not in the change stream. */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      // Without a connection the request would fail and take the whole page with it.
      if (document.visibilityState === "visible" && navigator.onLine) {
        router.refresh();
      }
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
