"use client";

import { useMemo } from "react";
import { useEntryAddress } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/use-entry-address";
import { apiAppData } from "@/app/_ui/apps/api-data";
import { AppPageBlocks } from "@/app/_ui/apps/page";
import type { AppPerson, OpenApp, OpenAppPage } from "@/lib/apps";

/** A page of the published app with the entries that the server shows the account. The address names the chosen one. */
export function OpenedPage({
  appId,
  page,
  fields,
  account: { id, name },
}: {
  appId: string;
  page: OpenAppPage;
  fields: OpenApp["fields"];
  account: AppPerson;
}) {
  const data = useMemo(
    () => apiAppData(appId, page.id, { id, name }),
    [appId, page.id, id, name],
  );
  const address = useEntryAddress();
  return (
    <AppPageBlocks page={page} fields={fields} data={data} choice={address} />
  );
}
