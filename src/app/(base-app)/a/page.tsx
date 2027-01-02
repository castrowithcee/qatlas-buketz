import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccountMenu } from "@/app/_ui/account-menu";
import { EmptyState } from "@/app/_ui/empty-state";
import { RefreshOnReturn } from "@/app/_ui/refresh-on-return";
import { SharedAppList } from "@/app/_ui/shared-app-list";
import { FrameMessages } from "@/i18n/frame-messages";
import { listOnlyApps } from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { HOME_PATH } from "@/lib/auth/routes";

export const metadata: Metadata = { title: "Deine Apps" };

/** The start of whoever has nothing but apps, without the empty workspace around them. */
export default async function OnlyAppsPage() {
  const { user } = await requireSession();
  const actor = await getSessionActor(await headers());
  const apps = actor && (await listOnlyApps(actor));
  if (!apps) redirect(HOME_PATH);
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg min-w-0 flex-col gap-6 pt-[calc(env(safe-area-inset-top)+1rem)] pr-[calc(env(safe-area-inset-right)+1rem)] pb-[calc(env(safe-area-inset-bottom)+2rem)] pl-[calc(env(safe-area-inset-left)+1rem)]">
      <RefreshOnReturn />
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-[1.375rem] leading-7 font-semibold">Deine Apps</h1>
        <FrameMessages>
          <AccountMenu
            account={{ id: user.id, name: user.name || user.email }}
            isCompact
          />
        </FrameMessages>
      </div>
      {apps.length > 0 ? (
        <SharedAppList label="Deine Apps" apps={apps} />
      ) : (
        <EmptyState title="Gerade ist nichts für dich freigegeben">
          Dein Konto besteht weiter, hat aber im Moment keinen Zugang. Wende
          dich an die Person, die dich eingeladen hat.
        </EmptyState>
      )}
    </main>
  );
}
