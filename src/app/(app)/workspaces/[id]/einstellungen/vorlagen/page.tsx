import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import {
  TemplateList,
  type ListedTemplate,
} from "@/app/_ui/templates/template-list";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import {
  listTemplates,
  seesTemplates,
  type Template,
  type TemplateCursor,
} from "@/lib/templates";

export const metadata: Metadata = { title: "Vorlagen – Buketz" };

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
  const listed = templates.map((template): ListedTemplate => ({
    id: template.id,
    kind: template.kind,
    name: template.name,
    description: template.description,
    version: template.version,
    savedBy: `${template.createdByAgent ? "Agent von " : ""}${template.createdBy?.name ?? "Gelöschtes Konto"}`,
    savedAt: date.format(new Date(template.savedAt)),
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
  }));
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
    </AppPage>
  );
}
