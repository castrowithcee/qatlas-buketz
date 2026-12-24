"use client";

import Link from "next/link";
import { useState } from "react";
import {
  CATALOG_AREAS,
  TOTP_SETUP_PATH,
  workspaceCatalogsPath,
  type CatalogArea,
} from "@/lib/auth/routes";
import type { CatalogEntry, WorkspaceCatalogs } from "@/lib/catalogs";
import type { Catalog } from "@/lib/catalogs/rules";
import type { Synonym } from "@/lib/search/synonyms";
import { AppPage } from "@/app/_ui/app-page";
import { Button } from "@/app/_ui/button";
import { TabNav } from "@/app/_ui/tab-nav";
import { AREAS } from "./areas";
import { CatalogTable } from "./catalog-table";
import { SynonymTable } from "./synonym-table";

/** Heading of a catalog and of the column of its names. */
const TITLES: Record<Catalog, [string, string]> = {
  statuses: ["Status", "Status"],
  "task-types": ["Aufgabentypen", "Aufgabentyp"],
  labels: ["Etiketten", "Etikett"],
  "page-types": ["Seitentypen", "Seitentyp"],
  "project-statuses": ["Projektstatus", "Projektstatus"],
};

/** The main action of a page that holds a single list. */
const ADD: Partial<Record<CatalogArea, string>> = {
  etiketten: "Etikett",
  seitentypen: "Seitentyp",
  synonyme: "Synonyme",
};

export function CatalogScreen({
  area,
  workspaceId,
  denied,
  catalogs,
  synonyms,
}: {
  area: CatalogArea;
  workspaceId: string;
  denied: WorkspaceCatalogs["denied"];
  /** Those of the area. */
  catalogs: Partial<Record<Catalog, CatalogEntry[]>>;
  synonyms: Synonym[];
}) {
  /** The list that has the row or sheet of a new entry open. */
  const [adding, setAdding] = useState<string>();
  const close = () => setAdding(undefined);
  const canManage = denied === null;
  const main = ADD[area];
  const { title, catalogs: shown } = AREAS[area];

  return (
    <AppPage
      title={title}
      action={
        canManage &&
        main && (
          <Button
            look="primary"
            icon="plus"
            compact
            className="noscript:hidden"
            onClick={() => setAdding(shown[0] ?? area)}
          >
            {main}
          </Button>
        )
      }
    >
      {/* Who may only read keeps the frame of the app, which has no way between the areas. */}
      {denied === "forbidden" && (
        <TabNav
          label="Bereiche der Kataloge"
          items={CATALOG_AREAS.map((id) => ({
            title: AREAS[id].title,
            href: workspaceCatalogsPath(workspaceId, id),
          }))}
        />
      )}
      {denied === "totp_required" && (
        <p className="text-sm">
          Zum Ändern brauchst du die Zwei-Faktor-Anmeldung.{" "}
          <Link href={TOTP_SETUP_PATH} className="underline">
            Jetzt einrichten
          </Link>
        </p>
      )}
      {area === "synonyme" ? (
        <>
          <p className="text-muted text-sm">
            Wörter, die in der Suche dieses Workspace füreinander stehen.
          </p>
          <SynonymTable
            workspaceId={workspaceId}
            synonyms={synonyms}
            canManage={canManage}
            adding={adding !== undefined}
            onCloseAdding={close}
          />
        </>
      ) : (
        shown.map((catalog) => {
          const [heading, nameTitle] = TITLES[catalog];
          const table = (
            <CatalogTable
              workspaceId={workspaceId}
              catalog={catalog}
              title={heading}
              nameTitle={nameTitle}
              entries={catalogs[catalog] ?? []}
              canManage={canManage}
              adding={adding === catalog}
              onCloseAdding={close}
            />
          );
          if (main) return <div key={catalog}>{table}</div>;
          return (
            <section key={catalog} id={catalog} className="flex flex-col gap-2">
              <h2 className="text-base font-semibold">{heading}</h2>
              {table}
              {canManage && adding !== catalog && (
                <Button
                  look="quiet"
                  icon="plus"
                  aria-label={`${heading} hinzufügen`}
                  onClick={() => setAdding(catalog)}
                  className="self-start text-sm noscript:hidden"
                >
                  Hinzufügen
                </Button>
              )}
            </section>
          );
        })
      )}
    </AppPage>
  );
}
