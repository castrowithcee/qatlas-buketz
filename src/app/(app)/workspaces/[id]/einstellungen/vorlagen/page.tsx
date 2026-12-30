import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { BuiltInSwitches } from "@/app/_ui/templates/built-in-switches";
import {
  TemplateList,
  type ListedTemplate,
} from "@/app/_ui/templates/template-list";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import {
  listBuiltInSwitches,
  listTemplates,
  seesTemplates,
  type Template,
  type TemplateCursor,
} from "@/lib/templates";

export const metadata: Metadata = { title: "Vorlagen – Qatlas One" };

export default async function WorkspaceTemplatesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  if (!actor || !(await seesTemplates(actor, id))) notFound();
  const templates: Template[] = [];
  let after: TemplateCursor | null = null;
  do {
    const page = await listTemplates(actor, id, { limit: 100, after });
    if (!page) notFound();
    templates.push(...page.items);
    after = page.next;
  } while (after);
  const date = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeZone: await getTimeZone(actor),
  });
  const listed = templates.flatMap(({ savedAt, ...template }) =>
    // Only a built-in one was never saved.
    savedAt === null
      ? []
      : [
          {
            id: template.id,
            kind: template.kind,
            name: template.name,
            description: template.description,
            version: template.version,
            savedBy: `${template.createdByAgent ? "Agent von " : ""}${template.createdBy?.name ?? "Gelöschtes Konto"}`,
            savedAt: date.format(new Date(savedAt)),
            mayChange: template.mayChange,
            mayReplace: template.mayReplace,
            ...(template.kind === "base" && {
              base: {
                tables: template.tables,
                apps: template.apps,
                entries: template.entries,
                withEntries: template.withEntries,
              },
            }),
          } satisfies ListedTemplate,
        ],
  );
  const builtIn = await listBuiltInSwitches(actor, id);
  return (
    <AppPage title="Vorlagen">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Eigene Vorlagen</h2>
        <p className="text-muted text-sm">
          Seiten, Boards, Projekte, Teamspaces und Bases lassen sich über ihr
          Menü als Vorlage speichern. Alle Mitglieder außer Gästen sehen diese
          Vorlagen.
        </p>
        <TemplateList templates={listed} />
      </section>
      {(builtIn.status === "ok" || builtIn.status === "totp_required") && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Mitgeliefert</h2>
          <p className="text-muted text-sm">
            Ausgeschaltete erscheinen in diesem Workspace nicht zur Auswahl.
          </p>
          {builtIn.status === "ok" ? (
            <BuiltInSwitches workspaceId={id} templates={builtIn.templates} />
          ) : (
            <Link href={TOTP_SETUP_PATH} className="text-sm underline">
              Zum Ändern brauchst du die Zwei-Faktor-Anmeldung.
            </Link>
          )}
        </section>
      )}
    </AppPage>
  );
}
