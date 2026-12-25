"use client";

import { useMemo } from "react";
import { useEntryAddress } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/use-entry-address";
import { readAppData } from "@/app/_ui/apps/api-data";
import { AppPageBlocks } from "@/app/_ui/apps/page";
import type { OpenAppPage, PublicApp } from "@/lib/apps";
import { publicAppDataPath } from "@/lib/auth/routes";

/** A page of a public app with the entries that everybody gets, only to be read. */
export function PublicPage({
  appId,
  page,
  fields,
  timeZone,
}: { appId: string; page: OpenAppPage } & Pick<
  PublicApp,
  "fields" | "timeZone"
>) {
  const data = useMemo(
    () => readAppData(`${publicAppDataPath(appId)}/pages/${page.id}`),
    [appId, page.id],
  );
  const address = useEntryAddress();
  return (
    <AppPageBlocks
      page={page}
      fields={fields}
      timeZone={timeZone}
      data={data}
      choice={address}
    />
  );
}
