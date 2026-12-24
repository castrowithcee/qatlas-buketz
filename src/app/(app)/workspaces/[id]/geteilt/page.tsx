import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { EmptyState } from "@/app/_ui/empty-state";
import { RefreshOnReturn } from "@/app/_ui/refresh-on-return";
import { SharedPageList } from "@/app/_ui/shared-page-list";
import { sharedPageCursorSchema } from "@/lib/api/endpoints/geteilte-seiten";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import { requireSession } from "@/lib/auth/page";
import { sharedPagesPath, workspaceTeamspacesPath } from "@/lib/auth/routes";
import { listSharedWithMe, type SharedWithMeCursor } from "@/lib/shares";
import { currentActor } from "../../../own-workspaces";

export const metadata: Metadata = { title: "Mit mir geteilt – Buketz" };

const PAGES_PER_PART = 100;
const AFTER = "nach";

/** From the start when the address was made up. */
function cursorOf(after: string | string[] | undefined) {
  if (typeof after !== "string") return null;
  try {
    const cursor: SharedWithMeCursor = decodeCursor(
      after,
      sharedPageCursorSchema,
    );
    return cursor;
  } catch {
    return null;
  }
}

export default async function SharedPagesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [AFTER]?: string | string[] }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  const after = cursorOf((await searchParams)[AFTER]);
  const shared =
    actor &&
    (await listSharedWithMe(actor, id, { limit: PAGES_PER_PART, after }));
  // Without membership in the workspace the page does not exist for this account.
  if (!shared) notFound();
  const path = sharedPagesPath(id);
  return (
    <AppPage
      title="Mit mir geteilt"
      back={{ href: workspaceTeamspacesPath(id), label: "Zurück zu Wissen" }}
    >
      <RefreshOnReturn />
      {shared.items.length === 0 ? (
        <EmptyState title="Hier ist nichts geteilt">
          Hier stehen einzelne Seiten, die jemand mit dir oder einer deiner
          Gruppen teilt.
        </EmptyState>
      ) : (
        <SharedPageList workspaceId={id} pages={shared.items} />
      )}
      {(after || shared.next) && (
        <p className="flex flex-wrap gap-2">
          {after && (
            <Link href={path} className={buttonClass()}>
              Zum Anfang
            </Link>
          )}
          {shared.next && (
            <Link
              href={`${path}?${AFTER}=${encodeCursor(shared.next)}`}
              className={buttonClass()}
            >
              Weitere Seiten
            </Link>
          )}
        </p>
      )}
    </AppPage>
  );
}
