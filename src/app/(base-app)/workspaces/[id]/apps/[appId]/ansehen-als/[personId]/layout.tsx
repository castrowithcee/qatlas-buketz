import type { ReactNode } from "react";
import { findPeopleAction } from "@/app/_ui/people-actions";
import { PeopleProvider } from "@/app/_ui/people-search";
import { baseAppsPath, baseAppSeenAsPath } from "@/lib/auth/routes";
import { AppFrame } from "../../app-frame";
import { requireAppAs } from "../../opened";
import { SeenAsNote } from "../../seen-as";

/** The app with the eyes of a person. No access barrier: every page checks itself. */
export default async function AppAsLayout({
  params,
  children,
}: {
  params: Promise<{ id: string; appId: string; personId: string }>;
  children: ReactNode;
}) {
  const { id, appId, personId } = await params;
  const { app, isLimited, others, person, asEverybody, accountId, baseId } =
    await requireAppAs(id, appId, personId);
  const address = { workspaceId: id, appId: app.id };
  return (
    <PeopleProvider accountId={accountId} find={findPeopleAction}>
      <AppFrame
        app={app}
        pathOf={(pageId) => baseAppSeenAsPath(id, app.id, person.id, pageId)}
        leaveTo={baseAppsPath(id, baseId)}
        seenAs={{ ...address, others, person }}
        // Without what takes changes back: also that would change something.
        below={
          <SeenAsNote
            {...address}
            name={asEverybody ? null : person.name}
            isLimited={isLimited}
          />
        }
      >
        {children}
      </AppFrame>
    </PeopleProvider>
  );
}
