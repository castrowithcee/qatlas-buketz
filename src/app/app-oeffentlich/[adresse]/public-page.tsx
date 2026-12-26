"use client";

import { useEffect, useMemo, useState, type ContextType } from "react";
import { useEntryAddress } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/use-entry-address";
import { publicAppData } from "@/app/_ui/apps/api-data";
import { ArrivedLink } from "@/app/_ui/apps/data";
import { AppPageBlocks } from "@/app/_ui/apps/page";
import { LINK_GONE } from "@/app/_ui/entry-form/public-entry-form";
import { Notice } from "@/app/_ui/form";
import type { OpenAppPage, PublicApp } from "@/lib/apps";
import { readEditLink } from "@/lib/auth/routes";

/** What a link to change what was sent has brought. It is taken out of the address at once and is in no history. */
function useArrivedLink() {
  const [arrived, setArrived] = useState<ContextType<typeof ArrivedLink>>(null);
  useEffect(() => {
    const take = () => {
      const { hash, pathname, search } = window.location;
      const link = readEditLink(hash);
      if (!link) return;
      window.history.replaceState(window.history.state, "", pathname + search);
      setArrived(link);
    };
    take();
    // The link opened once more in this tab does not load the page again.
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);
  return arrived;
}

/** A page of a public app with the entries that everybody gets, and its forms. */
export function PublicPage({
  app: { id, address },
  page,
  fields,
  timeZone,
}: {
  app: Pick<PublicApp, "id" | "address">;
  page: OpenAppPage;
} & Pick<PublicApp, "fields" | "timeZone">) {
  const data = useMemo(
    () => publicAppData({ id, address }, page.id),
    [id, address, page.id],
  );
  const choice = useEntryAddress();
  const arrived = useArrivedLink();
  const isLost =
    arrived !== null &&
    !page.blocks.some(
      (block) => block.type === "form" && block.id === arrived.blockId,
    );
  return (
    <ArrivedLink value={arrived}>
      {isLost && <Notice tone="error">{LINK_GONE}</Notice>}
      <AppPageBlocks {...{ page, fields, timeZone, data, choice }} />
    </ArrivedLink>
  );
}
