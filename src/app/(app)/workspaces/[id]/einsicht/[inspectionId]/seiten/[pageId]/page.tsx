import type { Metadata } from "next";
import { Avatar } from "@/app/_ui/actor";
import { LastChange } from "@/app/_ui/last-change";
import { PageBodyView } from "@/app/_ui/page-content";
import { Sign } from "@/app/_ui/symbol";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getInspectedPage } from "@/lib/inspection";
import { CopyButton } from "../../copy";
import { requireInspection } from "../../inspection";
import { Above, NotShown, ObjectPage } from "../../view";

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
        <Above
          {...at}
          label="Übergeordnete Seiten"
          objects={ancestors.map(({ id, title }) => ({
            kind: "page",
            id,
            name: title,
          }))}
        />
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
