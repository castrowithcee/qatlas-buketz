import type { Metadata } from "next";
import Link from "next/link";
import { Avatar } from "@/app/_ui/actor";
import { LastChange } from "@/app/_ui/last-change";
import { PageBodyView } from "@/app/_ui/page-content";
import { Sign } from "@/app/_ui/symbol";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { inspectionPath } from "@/lib/auth/routes";
import { getInspectedPage } from "@/lib/inspection";
import { CopyButton } from "../../copy";
import { requireInspection } from "../../inspection";
import { NotShown, ObjectPage } from "../../view";

export const metadata: Metadata = { title: "Seite – Buketz" };

export default async function InspectedPagePage({
  params,
}: {
  params: Promise<{ id: string; inspectionId: string; pageId: string }>;
}) {
  const { id, inspectionId, pageId } = await params;
  const at = { workspaceId: id, inspectionId };
  const { actor, inspection } = await requireInspection(id, inspectionId);
  const found =
    inspection &&
    (await getInspectedPage(
      actor,
      inspectionId,
      pageId,
      await getTimeZone(actor),
    ));
  if (!found) return <NotShown inspection={inspection} {...at} />;
  const { page, body } = found;
  const { title, ancestors, symbol, lastChange } = page;
  const member = inspection!.member?.name ?? "Gelöschtes Konto";

  return (
    <ObjectPage
      {...at}
      title={title}
      icon={<Sign kind="page" id={pageId} symbol={symbol} />}
      action={<CopyButton object={{ kind: "page", id: pageId, name: title }} />}
    >
      <div className="flex flex-col gap-1.5">
        {ancestors.length > 0 && (
          <nav aria-label="Übergeordnete Seiten">
            <ol className="text-muted flex flex-wrap gap-x-1.5 text-sm">
              {ancestors.map((above) => (
                <li
                  key={above.id}
                  className="flex min-w-0 items-center gap-1.5"
                >
                  <Link
                    href={inspectionPath(id, inspectionId, {
                      kind: "page",
                      id: above.id,
                    })}
                    prefetch={false}
                    className="hover:text-fg min-h-target inline-flex items-center wrap-anywhere"
                  >
                    {above.title}
                  </Link>
                  <span aria-hidden="true">/</span>
                </li>
              ))}
            </ol>
          </nav>
        )}
        <p className="text-muted flex items-center gap-2 text-sm">
          <Avatar name={member} id={inspection!.member?.id} />
          <span className="min-w-0 wrap-anywhere">{`${member}, nur zum Lesen`}</span>
        </p>
        {lastChange && <LastChange {...lastChange} />}
      </div>
      <article className="min-w-0">
        <PageBodyView body={body} />
      </article>
    </ObjectPage>
  );
}
