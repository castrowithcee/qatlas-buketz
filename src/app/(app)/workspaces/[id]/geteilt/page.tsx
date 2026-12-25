import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { z } from "zod";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { EmptyState } from "@/app/_ui/empty-state";
import { RefreshOnReturn } from "@/app/_ui/refresh-on-return";
import { SharedAppList } from "@/app/_ui/shared-app-list";
import { SharedPageList } from "@/app/_ui/shared-page-list";
import { grantedAppCursorSchema } from "@/lib/api/endpoints/app-access";
import { sharedPageCursorSchema } from "@/lib/api/endpoints/geteilte-seiten";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import { listGrantedApps } from "@/lib/apps";
import { requireSession } from "@/lib/auth/page";
import { sharedPagesPath, workspaceTeamspacesPath } from "@/lib/auth/routes";
import { listSharedWithMe } from "@/lib/shares";
import { currentActor } from "../../../own-workspaces";

export const metadata: Metadata = { title: "Mit mir geteilt – Buketz" };

const PER_PART = 100;
/** The parameters that say where each of the two lists begins. */
const PAGES_AFTER = "nach";
const APPS_AFTER = "apps";
type Param = typeof PAGES_AFTER | typeof APPS_AFTER;

/** From the start when the address was made up. */
function cursorOf<Cursor>(
  after: string | string[] | undefined,
  schema: z.ZodType<Cursor>,
): Cursor | null {
  if (typeof after !== "string") return null;
  try {
    return decodeCursor(after, schema);
  } catch {
    return null;
  }
}

/** The ways to the other parts of a list. Null when it has but one. */
function Parts({
  first,
  further,
  label,
}: {
  /** Missing on the first part. */
  first: string | null;
  /** Missing on the last part. */
  further: string | null;
  label: string;
}) {
  if (!first && !further) return null;
  return (
    <p className="flex flex-wrap gap-2">
      {first && (
        <Link href={first} className={buttonClass()}>
          Zum Anfang
        </Link>
      )}
      {further && (
        <Link href={further} className={buttonClass()}>
          {label}
        </Link>
      )}
    </p>
  );
}

export default async function SharedPagesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [Name in Param]?: string | string[] }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  const query = await searchParams;
  const pagesAfter = cursorOf(query[PAGES_AFTER], sharedPageCursorSchema);
  const appsAfter = cursorOf(query[APPS_AFTER], grantedAppCursorSchema);
  const [shared, apps] = await Promise.all([
    actor &&
      listSharedWithMe(actor, id, { limit: PER_PART, after: pagesAfter }),
    actor && listGrantedApps(actor, id, { limit: PER_PART, after: appsAfter }),
  ]);
  // Without membership in the workspace the page does not exist for this account.
  if (!shared || !apps) notFound();
  /** With another part of one list and the same of the other. */
  const address = (param: Param, after: object | null) => {
    const next = {
      [PAGES_AFTER]: pagesAfter,
      [APPS_AFTER]: appsAfter,
      [param]: after,
    };
    const written = new URLSearchParams(
      Object.entries(next).flatMap(([name, cursor]) =>
        cursor ? [[name, encodeCursor(cursor)]] : [],
      ),
    ).toString();
    return sharedPagesPath(id) + (written && `?${written}`);
  };
  const hasApps = apps.items.length > 0 || appsAfter !== null;
  const hasPages = shared.items.length > 0 || pagesAfter !== null;
  return (
    <AppPage
      title="Mit mir geteilt"
      back={{ href: workspaceTeamspacesPath(id), label: "Zurück zu Wissen" }}
    >
      <RefreshOnReturn />
      {!hasApps && !hasPages && (
        <EmptyState title="Hier ist nichts geteilt">
          Hier stehen einzelne Seiten und Apps, die jemand mit dir oder einer
          deiner Gruppen teilt.
        </EmptyState>
      )}
      {hasApps && (
        <section className="flex min-w-0 flex-col gap-2">
          <h2 className="text-base font-semibold">Apps</h2>
          <SharedAppList workspaceId={id} apps={apps.items} />
          <Parts
            first={appsAfter && address(APPS_AFTER, null)}
            further={apps.next && address(APPS_AFTER, apps.next)}
            label="Weitere Apps"
          />
        </section>
      )}
      {hasPages && (
        <section className="flex min-w-0 flex-col gap-2">
          <h2 className="text-base font-semibold">Seiten</h2>
          <SharedPageList workspaceId={id} pages={shared.items} />
          <Parts
            first={pagesAfter && address(PAGES_AFTER, null)}
            further={shared.next && address(PAGES_AFTER, shared.next)}
            label="Weitere Seiten"
          />
        </section>
      )}
    </AppPage>
  );
}
