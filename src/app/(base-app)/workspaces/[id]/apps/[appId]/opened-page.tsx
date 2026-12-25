"use client";

import { useMemo } from "react";
import { apiAppData } from "@/app/_ui/apps/api-data";
import { AppPageBlocks } from "@/app/_ui/apps/page";
import type { OpenApp, OpenAppPage } from "@/lib/apps";

/** A page of the published app with the entries that the server shows the account. */
export function OpenedPage({
  appId,
  page,
  fields,
}: {
  appId: string;
  page: OpenAppPage;
  fields: OpenApp["fields"];
}) {
  const data = useMemo(() => apiAppData(appId, page.id), [appId, page.id]);
  return <AppPageBlocks page={page} fields={fields} data={data} />;
}
