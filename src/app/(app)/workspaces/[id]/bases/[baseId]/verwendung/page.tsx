import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState } from "@/app/_ui/empty-state";
import { PublicBaseUses } from "@/app/_ui/public-bases";
import { placeLabel } from "@/app/_ui/place-names";
import { Sign } from "@/app/_ui/symbol";
import { pagePath } from "@/lib/auth/routes";
import { getPagesShowingBase } from "@/lib/links";
import { listPublicBaseUses } from "@/lib/shares/public-bases";
import { requireBase } from "../base";

export const metadata: Metadata = { title: "Verwendet in – Qatlas One" };

/** The pages that show the base, as far as the account sees them. */
export default async function BaseUsagePage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { actor } = await requireBase(id, baseId);
  const usage = await getPagesShowingBase(actor, baseId);
  if (!usage) notFound();
  const { entries, hidden, more } = usage;
  const uses = await listPublicBaseUses(actor, baseId);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-[0.9375rem] font-semibold">Verwendet in</h2>
      {entries.length + hidden === 0 && (
        <EmptyState title="Noch auf keiner Seite">
          Auf einer Seite bettest du die Base mit „/Base“ ein.
        </EmptyState>
      )}
      {entries.length > 0 && (
        <ul className="flex flex-col">
          {entries.map(({ id: page, title, symbol, place }) => (
            <li key={page} className="flex flex-wrap items-center gap-x-2">
              <Sign kind="page" id={page} symbol={symbol} />
              <Link
                prefetch={false}
                href={pagePath(id, place!, page)}
                className="min-h-target inline-flex min-w-0 items-center wrap-anywhere hover:underline"
              >
                {title}
              </Link>
              <span className="text-muted min-w-0 text-[0.8125rem] wrap-anywhere">
                {placeLabel(place!.kind, place!.name)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {more && <p className="text-muted">Es gibt weitere Seiten.</p>}
      {hidden > 0 && (
        <p className="text-muted">
          {hidden === 1
            ? "1 Seite siehst du nicht."
            : `${hidden} Seiten siehst du nicht.`}
        </p>
      )}
      {uses.length > 0 && <PublicBaseUses uses={uses} />}
    </section>
  );
}
