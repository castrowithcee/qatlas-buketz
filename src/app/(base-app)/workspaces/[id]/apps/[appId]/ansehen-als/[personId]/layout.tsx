import type { ReactNode } from "react";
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
  const { app, people, person, baseId } = await requireAppAs(
    id,
    appId,
    personId,
  );
  const address = { workspaceId: id, appId: app.id };
  return (
    <AppFrame
      app={app}
      pathOf={(pageId) => baseAppSeenAsPath(id, app.id, person.id, pageId)}
      leaveTo={baseAppsPath(id, baseId)}
      seenAs={{ ...address, people, personId: person.id }}
      // Without what takes changes back: also that would change something.
      below={
        <SeenAsNote {...address} name={person.name} isLimited={app.isLimited} />
      }
    >
      {children}
    </AppFrame>
  );
}
