import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { CATALOGS, getWorkspaceCatalogs, type Catalog } from "@/lib/catalogs";
import { listSynonymsPage } from "@/lib/search/synonyms";
import { AppPage } from "@/app/_ui/app-page";
import { ColorDot } from "@/app/_ui/color";
import { ChangeEntryForm, CreateEntryForm } from "./entry-forms";
import { CATEGORY_LABELS } from "./labels";
import {
  ChangeSynonymForm,
  CreateSynonymForm,
  DeleteSynonymForm,
} from "./synonym-forms";

export const metadata: Metadata = { title: "Kataloge – Buketz" };

const TITLES: Record<Catalog, string> = {
  statuses: "Status",
  "task-types": "Aufgabentypen",
  labels: "Etiketten",
  "page-types": "Seitentypen",
  "project-statuses": "Projektstatus",
};

export default async function CatalogsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  // Without membership in the workspace the page does not exist for this account.
  const data = actor && (await getWorkspaceCatalogs(actor, id));
  if (!data) notFound();
  const synonyms = await listSynonymsPage(actor, id, {
    limit: null,
    after: null,
  });
  if (!synonyms) notFound();
  const canManage = data.denied === null;

  return (
    <AppPage title={`Kataloge: ${data.workspaceName}`}>
      {data.denied === "totp_required" && (
        <p className="text-sm">
          Zum Ändern brauchst du die Zwei-Faktor-Anmeldung.{" "}
          <Link href={TOTP_SETUP_PATH} className="underline">
            Jetzt einrichten
          </Link>
        </p>
      )}
      {CATALOGS.map((catalog) => {
        const entries = data.catalogs[catalog];
        return (
          <section key={catalog} id={catalog} className="flex flex-col gap-3">
            <h2 className="text-base font-semibold">{TITLES[catalog]}</h2>
            {entries.length === 0 ? (
              <p className="text-muted text-sm">Keine.</p>
            ) : (
              <ul className="divide-line border-line rounded-box divide-y border">
                {entries.map((entry, index) => (
                  <li key={entry.id} className="flex flex-col gap-2 p-3">
                    <span className="flex items-center gap-2">
                      {entry.color && <ColorDot color={entry.color} />}
                      <span className="min-w-0 break-words">{entry.name}</span>
                      <span className="text-muted ml-auto shrink-0 text-sm">
                        {[
                          entry.category && CATEGORY_LABELS[entry.category],
                          entry.isDefaultDone && "Checkbox",
                          !entry.active && "deaktiviert",
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                    </span>
                    {canManage && (
                      <details>
                        <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
                          Bearbeiten
                        </summary>
                        <ChangeEntryForm
                          workspaceId={id}
                          catalog={catalog}
                          entry={entry}
                          upAfter={
                            index === 0
                              ? undefined
                              : (entries[index - 2]?.id ?? null)
                          }
                          downAfter={entries[index + 1]?.id}
                        />
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canManage && (
              <CreateEntryForm workspaceId={id} catalog={catalog} />
            )}
          </section>
        );
      })}
      <section id="synonyme" className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Synonyme</h2>
        <p className="text-muted text-sm">
          Wörter, die in der Suche dieses Workspace füreinander stehen.
        </p>
        {synonyms.items.length === 0 ? (
          <p className="text-muted text-sm">Keine.</p>
        ) : (
          <ul
            aria-label="Synonyme"
            className="divide-line border-line rounded-box divide-y border"
          >
            {synonyms.items.map((synonym) => (
              <li key={synonym.id} className="flex flex-col gap-2 p-3">
                <span className="min-w-0 wrap-anywhere">
                  {synonym.terms.join(", ")}
                </span>
                {canManage && (
                  <>
                    <details>
                      <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
                        Bearbeiten
                      </summary>
                      <ChangeSynonymForm workspaceId={id} synonym={synonym} />
                    </details>
                    <DeleteSynonymForm workspaceId={id} synonym={synonym} />
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {canManage && <CreateSynonymForm workspaceId={id} />}
      </section>
    </AppPage>
  );
}
