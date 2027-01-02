"use client";

import Link from "next/link";
import { useState } from "react";
import { TOTP_SETUP_PATH, type CatalogArea } from "@/lib/auth/routes";
import type { CatalogEntry, WorkspaceCatalogs } from "@/lib/catalogs";
import type { EntryList } from "@/lib/catalogs/lists";
import {
  LISTED_CATALOGS,
  type Catalog,
  type ListedCatalog,
} from "@/lib/catalogs/rules";
import type { Synonym } from "@/lib/search/synonyms";
import { AppPage } from "@/app/_ui/app-page";
import { Button } from "@/app/_ui/button";
import { AREAS } from "./areas";
import { CatalogTable } from "./catalog-table";
import { CATALOGS_TITLE, CatalogTabs } from "./catalog-tabs";
import { ListsSection, type ListProject } from "./lists-section";
import { SynonymTable } from "./synonym-table";

/** Heading of a catalog and of the column of its names. */
const TITLES: Record<Catalog, [string, string]> = {
  statuses: ["Status", "Status"],
  "task-types": ["Aufgabentypen", "Aufgabentyp"],
  labels: ["Etiketten", "Etikett"],
  "project-statuses": ["Projektstatus", "Projektstatus"],
};

/** The main action of a page that holds a single list. */
const ADD: Partial<Record<CatalogArea, string>> = {
  etiketten: "Etikett",
  synonyme: "Synonyme",
};

export function CatalogScreen({
  area,
  workspaceId,
  denied,
  catalogs,
  synonyms,
  lists,
  projects = [],
}: {
  area: CatalogArea;
  workspaceId: string;
  denied: WorkspaceCatalogs["denied"];
  /** Those of the area. */
  catalogs: Partial<Record<Catalog, CatalogEntry[]>>;
  synonyms: Synonym[];
  /** Of statuses and types, where the area shows these. */
  lists?: Partial<Record<ListedCatalog, EntryList[]>>;
  /** Those that the actor sees, for the lists. */
  projects?: ListProject[];
}) {
  /** The catalog or list that has the row or sheet of a new entry open. */
  const [adding, setAdding] = useState<string>();
  const close = () => setAdding(undefined);
  const canManage = denied === null;
  const main = ADD[area];
  const { catalogs: shown } = AREAS[area];

  return (
    <AppPage
      title={CATALOGS_TITLE}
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
      <CatalogTabs workspaceId={workspaceId} />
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
          const listed = LISTED_CATALOGS.find((name) => name === catalog);
          if (listed) {
            return (
              <ListsSection
                key={catalog}
                workspaceId={workspaceId}
                catalog={listed}
                title={heading}
                nameTitle={nameTitle}
                lists={lists?.[listed] ?? []}
                entries={catalogs[catalog] ?? []}
                projects={projects}
                canManage={canManage}
                adding={adding}
                onAdding={setAdding}
              />
            );
          }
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
