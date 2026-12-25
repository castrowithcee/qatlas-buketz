"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { useEntryAddress } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/use-entry-address";
import { apiAppData, readAppData } from "@/app/_ui/apps/api-data";
import { AppPageBlocks } from "@/app/_ui/apps/page";
import type { AppPerson, OpenApp, OpenAppPage } from "@/lib/apps";
import { appSeenAsDataPath, WITHOUT_ACCOUNT_ID } from "@/lib/auth/routes";

type Shown = { appId: string; page: OpenAppPage } & Pick<
  OpenApp,
  "fields" | "timeZone"
>;

/** A page of the published app with the entries that the server shows the account. The address names the chosen one. */
export function OpenedPage({
  appId,
  page,
  fields,
  timeZone,
  account: { id, name },
  canEdit,
}: Shown & { account: AppPerson; canEdit: boolean }) {
  const data = useMemo(
    () => apiAppData(appId, page.id, { id, name }, canEdit),
    [appId, page.id, id, name, canEdit],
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

/** Once for several calls in a row. */
function soon(work: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(work, 300);
  };
}

/** The same with the entries that a person gets, only to be read. */
export function OpenedPageAs({
  workspaceId,
  appId,
  page,
  fields,
  timeZone,
  person: { id, name },
}: Shown & { workspaceId: string; person: AppPerson }) {
  const router = useRouter();
  const data = useMemo(() => {
    const path = `${appSeenAsDataPath(workspaceId, appId, id)}/pages/${page.id}`;
    return {
      // It can be over by then, which only the page itself can tell.
      ...readAppData(
        path,
        soon(() => router.refresh()),
      ),
      editableNote: `Für ${name} änderbar`,
      lockedNote:
        id === WITHOUT_ACCOUNT_ID
          ? "Ohne Konto lässt sich dieses Formular absenden. Hier siehst du nur, wie es aussieht."
          : `In der Ansicht als ${name} wird nur gelesen.`,
    };
  }, [workspaceId, appId, page.id, id, name, router]);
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
