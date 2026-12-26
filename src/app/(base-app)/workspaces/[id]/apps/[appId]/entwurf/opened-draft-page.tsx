"use client";

import { useMemo } from "react";
import { useEntryAddress } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/use-entry-address";
import { draftAppData } from "@/app/_ui/app-editor/draft-data";
import { AppPageBlocks } from "@/app/_ui/apps/page";
import type { OpenApp, OpenAppPage } from "@/lib/apps";

export function OpenedDraftPage({
  workspaceId,
  appId,
  page,
  fields,
  timeZone,
}: {
  workspaceId: string;
  appId: string;
  page: OpenAppPage;
} & Pick<OpenApp, "fields" | "timeZone">) {
  const data = useMemo(
    () =>
      draftAppData(
        workspaceId,
        appId,
        page.id,
        "In der App änderbar. Im Entwurf wird nur gelesen.",
        "Im Entwurf wird nichts gesendet oder ausgelöst.",
      ),
    [workspaceId, appId, page.id],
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
