import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/app/_ui/icons";
import { InfoMenu } from "@/app/_ui/info-menu";
import { LastChange } from "@/app/_ui/last-change";
import { PageBodyView } from "@/app/_ui/page-content";
import { PagePath } from "@/app/_ui/page-path";
import { Sign } from "@/app/_ui/symbol";
import { TitleHeading } from "@/app/_ui/title-heading";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { inspectionPath } from "@/lib/auth/routes";
import { getInspectedPage } from "@/lib/inspection";
import { CopyButton } from "../../copy";
import { requireInspection } from "../../inspection";
import { NotShown } from "../../view";

export const metadata: Metadata = { title: "Seite – Qatlas One" };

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
  const hrefOf = (object?: { kind: "page"; id: string }) =>
    inspectionPath(id, inspectionId, object);
  const steps = [
    {
      href: hrefOf(),
      name: "Übersicht des Bereichs",
      prefetch: false as const,
    },
    ...ancestors.map(({ id, title }) => ({
      href: hrefOf({ kind: "page", id }),
      name: title,
      prefetch: false as const,
    })),
  ];
  const above = steps.at(-1)!;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-3 p-4 md:p-6">
      <header className="@container flex min-h-12 flex-wrap items-center gap-1.5">
        <Link
          href={above.href}
          prefetch={false}
          aria-label={`Zurück zu ${above.name}`}
          data-edge-back
          className="text-muted rounded-control -ml-3 flex size-[44px] shrink-0 items-center justify-center md:hidden"
        >
          <Icon name="back" className="size-5" />
        </Link>
        <div className="min-w-16 flex-1">
          <PagePath
            steps={steps}
            current={
              <>
                <Sign kind="page" id={pageId} symbol={symbol} /> {title}
              </>
            }
          />
        </div>
        <CopyButton object={{ kind: "page", id: pageId, name: title }} />
        {lastChange && (
          <InfoMenu label={`Angaben zu ${title}`}>
            <LastChange {...lastChange} />
          </InfoMenu>
        )}
      </header>
      <TitleHeading value={title} />
      <article className="min-w-0">
        <PageBodyView body={body} />
      </article>
    </main>
  );
}
