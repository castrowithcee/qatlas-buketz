"use client";

import Link from "next/link";
import { useState } from "react";
import { AppPage } from "@/app/_ui/app-page";
import { Button } from "@/app/_ui/button";
import { EntryTable } from "@/app/_ui/entry-table";
import { ChangeFieldForm } from "@/app/_ui/field-admin";
import { ConvertFieldForm } from "@/app/_ui/field-conversion";
import {
  FIELD_WORDS,
  fieldFilter,
  FieldNoScript,
  FieldSearchBar,
  NewFieldRow,
  NO_SEARCH,
} from "@/app/_ui/field-table";
import { FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { Icon } from "@/app/_ui/icons";
import { Sheet } from "@/app/_ui/sheet";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import type { WorkspaceFields } from "@/lib/fields";
import { hasOptions } from "@/lib/fields/value";
import { CATALOGS_TITLE, CatalogTabs } from "../kataloge/catalog-tabs";
import {
  changeEntryAction,
  changeFieldAction,
  changeOptionAction,
  convertFieldAction,
  createFieldAction,
  createOptionAction,
} from "./actions";
import { DeletableFieldValues, useFieldDeletion } from "./delete-field";

const formOf = (form: FormData, values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  return form;
};

const projects = (usedIn: { name: string }[]) =>
  usedIn.map(({ name }) => name).join(", ");

export function FieldScreen({
  workspaceId,
  denied,
  fields,
}: {
  workspaceId: string;
  denied: WorkspaceFields["denied"];
  fields: WorkspaceFields["fields"];
}) {
  const [search, setSearch] = useState(NO_SEARCH);
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string>();
  const canManage = denied === null;
  const deletion = useFieldDeletion(workspaceId);
  const rows = fields.map((field) => ({ ...field, active: !field.archived }));
  type Row = (typeof rows)[number];
  const open = rows.find((row) => row.id === openId);
  const change = (
    row: Row,
    values: Record<string, string>,
    version = row.version,
  ) =>
    changeEntryAction(
      formOf(new FormData(), {
        ...values,
        workspaceId,
        fieldId: row.id,
        version: String(version),
      }),
    );

  return (
    <AppPage
      title={CATALOGS_TITLE}
      action={
        canManage && (
          <Button
            look="primary"
            icon="plus"
            compact
            className="noscript:hidden"
            onClick={() => setAdding(true)}
          >
            Feld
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
      {rows.length > 0 && (
        <FieldSearchBar search={search} onChange={setSearch} />
      )}
      <EntryTable<Row>
        label="Felder"
        nameTitle="Feld"
        rows={rows}
        maxLength={ENTRY_NAME_MAX_LENGTH}
        words={FIELD_WORDS}
        filter={fieldFilter(search)}
        icon={() => <Icon name="columns" className="size-4" />}
        columns={[
          {
            key: "type",
            title: "Typ",
            keep: true,
            render: (row) => FIELD_TYPE_LABELS[row.type],
          },
          {
            key: "used",
            title: "Verwendet in",
            render: (row) => (
              <span className="block truncate" data-tip={projects(row.usedIn)}>
                {projects(row.usedIn) || "–"}
              </span>
            ),
          },
        ]}
        below={(row) => (
          <FieldNoScript description={row.description} options={row.options} />
        )}
        open={(row) => setOpenId(row.id)}
        {...(canManage && {
          rename: (row, name, version) => change(row, { name }, version),
          setActive: (row, active) =>
            change(row, { archived: String(!active) }),
          actions: (row) => [
            {
              id: "details",
              label: "Details",
              icon: "details" as const,
              run: () => setOpenId(row.id),
            },
            {
              id: "delete",
              label: "Löschen",
              icon: "trash" as const,
              danger: true,
              run: () => deletion.remove(row),
            },
          ],
        })}
        footer={
          adding && (
            <NewFieldRow
              taken={rows.map(({ name }) => name)}
              add={(form) => createFieldAction(formOf(form, { workspaceId }))}
              onClose={() => setAdding(false)}
            />
          )
        }
      />
      {open && (
        <Sheet
          key={open.id}
          title={open.name}
          onClose={() => setOpenId(undefined)}
          wide
        >
          <p className="text-muted text-sm wrap-anywhere">
            {FIELD_TYPE_LABELS[open.type]}
            {open.archived && ", archiviert"}. Verwendet in:{" "}
            {projects(open.usedIn) || "keinem Projekt, das du siehst"}
          </p>
          {canManage ? (
            <ChangeFieldForm
              action={changeFieldAction}
              hidden={{ workspaceId }}
              field={open}
            />
          ) : (
            open.description && (
              <p className="text-sm wrap-anywhere whitespace-pre-wrap">
                {open.description}
              </p>
            )
          )}
          {hasOptions(open.type) && (
            <DeletableFieldValues
              key={open.id}
              workspaceId={workspaceId}
              fieldId={open.id}
              label="Werte"
              values={open.options}
              {...(canManage && {
                create: (form: FormData) =>
                  createOptionAction(
                    formOf(form, { workspaceId, fieldId: open.id }),
                  ),
                change: (form: FormData) =>
                  changeOptionAction(
                    formOf(form, { workspaceId, fieldId: open.id }),
                  ),
              })}
            />
          )}
          {canManage && !open.archived && (
            <ConvertFieldForm
              action={convertFieldAction}
              workspaceId={workspaceId}
              field={open}
            />
          )}
        </Sheet>
      )}
      {deletion.sheet}
    </AppPage>
  );
}
