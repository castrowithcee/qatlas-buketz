"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { workspaceCatalogsPath, type CatalogArea } from "@/lib/auth/routes";

/** The sections that had an anchor on the one page all catalogs once were. */
const ANCHORS: Record<string, CatalogArea> = {
  "#labels": "etiketten",
  "#page-types": "seitentypen",
  "#synonyme": "synonyme",
};

/**
 * Leads on to an area. In the browser because only it knows the anchor, and in place of this
 * address so that going back skips it.
 */
export function ToArea({ workspaceId }: { workspaceId: string }) {
  const router = useRouter();
  useEffect(() => {
    const { hash } = window.location;
    const area = ANCHORS[hash];
    router.replace(
      area
        ? workspaceCatalogsPath(workspaceId, area)
        : workspaceCatalogsPath(workspaceId, "status") + hash,
    );
  }, [router, workspaceId]);
  return null;
}
