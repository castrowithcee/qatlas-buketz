import { cookies } from "next/headers";
import { AppFrame } from "@/app/_ui/app-frame";
import { devicePrefs } from "@/app/_ui/device-prefs";
import { findPeopleAction } from "@/app/_ui/people-actions";
import { PeopleProvider } from "@/app/_ui/people-search";
import { PushSync } from "@/app/_ui/push-sync";
import { fileAction } from "@/app/_ui/files/actions";
import { OpenAsProvider } from "@/app/_ui/open-as";
import { saveOpenAsAction } from "@/app/_ui/open-as-actions";
import { PublicMarksProvider } from "@/app/_ui/public-mark";
import { savePhoneBarAction } from "@/app/_ui/phone-bar-actions";
import { PhoneBarProvider } from "@/app/_ui/phone-bar-setup";
import { ShortIdCodes } from "@/app/_ui/short-id";
import { FrameMessages } from "@/i18n/frame-messages";
import { hiddenShortIdCodes } from "@/lib/projects/code";
import { getFrameChoices } from "@/lib/accounts/frame-choices";
import { readAuthEnv } from "@/lib/auth/config";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import { listPlaceSymbols } from "@/lib/symbols";
import {
  currentActor,
  deletedWorkspaces,
  ownWorkspaces,
} from "./own-workspaces";

// Taking a change back is offered on every page. An action that the page does not know would
// be answered with the page that does, in place of the shown one.
void [fileAction];

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user } = await requireSession();
  const actor = await currentActor();
  const [workspaces, deleted, symbols, { admin, totp }, choices, jar] =
    await Promise.all([
      ownWorkspaces(),
      deletedWorkspaces(),
      actor ? listPlaceSymbols(actor) : {},
      getInstanceAdminStatus(user.id),
      getFrameChoices(user.id),
      cookies(),
    ]);
  return (
    <FrameMessages>
      <PublicMarksProvider
        marks={{
          teamspaces: workspaces.flatMap((it) => it.publicMarks.teamspaces),
          pages: workspaces.flatMap((it) => it.publicMarks.pages),
        }}
      >
        <PhoneBarProvider initial={choices.phoneBar} save={savePhoneBarAction}>
          <AppFrame
            account={{
              id: user.id,
              name: user.name || user.email,
              admin,
              hasTotp: totp,
            }}
            address={admin ? readAuthEnv().publicUrl.host : undefined}
            prefs={devicePrefs((name) => jar.get(name)?.value)}
            symbols={symbols}
            deleted={deleted}
            workspaces={workspaces.map(
              ({
                id,
                name,
                canManageMembers,
                canManageSettings,
                canManageCatalogs,
                canCreate,
                canCreateTeamspace,
                canCreateBase,
                canRename,
                canInspect,
                hasPersonal,
                hasShared,
                personalPlaces,
                ownPlaces,
                projects,
                teamspaces,
                bases,
                canManageGroups,
                canManageRoles,
                canViewUsage,
                canViewAudit,
                seesTemplates,
              }) => ({
                id,
                name,
                canManageMembers,
                canManageSettings,
                canManageCatalogs,
                canCreate,
                canCreateTeamspace,
                canCreateBase,
                canRename,
                canInspect,
                hasPersonal,
                hasShared,
                personalPlaces,
                ownPlaces,
                projects,
                teamspaces,
                bases,
                canManageGroups,
                canManageRoles,
                canViewUsage,
                canViewAudit,
                seesTemplates,
              }),
            )}
          >
            <PushSync accountId={user.id} />
            <ShortIdCodes
              hidden={hiddenShortIdCodes(
                workspaces.flatMap((it) => it.shortIdProjects),
              )}
            >
              <OpenAsProvider initial={choices.openAs} save={saveOpenAsAction}>
                <PeopleProvider accountId={user.id} find={findPeopleAction}>
                  {children}
                </PeopleProvider>
              </OpenAsProvider>
            </ShortIdCodes>
          </AppFrame>
        </PhoneBarProvider>
      </PublicMarksProvider>
    </FrameMessages>
  );
}
