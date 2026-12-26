"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition, type ReactNode } from "react";
import { IsRefreshing } from "./live-place";

/** For a view that nothing tells of changes: it loads anew when its tab is looked at again. */
export function RefreshOnReturn({ children }: { children?: ReactNode }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const isRefreshing = useRef(false);
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      isRefreshing.current = true;
      startRefresh(() => router.refresh());
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [router]);
  useEffect(() => {
    if (!refreshing) isRefreshing.current = false;
  }, [refreshing]);
  return <IsRefreshing value={isRefreshing}>{children}</IsRefreshing>;
}
