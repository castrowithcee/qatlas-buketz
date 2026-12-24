import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { ColorDot } from "@/app/_ui/color";
import {
  ChangeFieldForm,
  CreateFieldForm,
  FieldOptions,
} from "@/app/_ui/field-admin";
import { ConvertFieldForm } from "@/app/_ui/field-conversion";
import { FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getWorkspaceFields, hasOptions } from "@/lib/fields";
import {
  changeFieldAction,
  changeOptionAction,
  convertFieldAction,
  createFieldAction,
  createOptionAction,
} from "./actions";

export const metadata: Metadata = { title: "Felder – Buketz" };

export default async function FieldsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  // Without membership in the workspace the page does not exist for this account.
  const data = actor && (await getWorkspaceFields(actor, id));
  if (!data) notFound();
  const canManage = data.denied === null;

  return (
    <AppPage title={`Felder: ${data.workspaceName}`}>
      {data.denied === "totp_required" && (
        <p className="text-sm">
          Zum Ändern brauchst du die Zwei-Faktor-Anmeldung.{" "}
          <Link href={TOTP_SETUP_PATH} className="underline">
            Jetzt einrichten
          </Link>
        </p>
      )}
      {data.fields.length === 0 ? (
        <p className="text-muted text-sm">Noch keine Felder.</p>
      ) : (
        // One list for both states: an archived field moves down and keeps its open form.
        <ul className="divide-line border-line rounded-box divide-y border">
          {data.fields.map((field) => (
            <li key={field.id} className="flex flex-col gap-2 p-3">
              <h2 className="font-semibold wrap-anywhere">{field.name}</h2>
              <p className="text-muted text-sm">
                {FIELD_TYPE_LABELS[field.type]}
                {field.archived && ", archiviert"}
              </p>
              {canManage ? (
                <details>
                  <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
                    Bearbeiten
                  </summary>
                  <div className="flex flex-col gap-4">
                    <ChangeFieldForm
                      action={changeFieldAction}
                      hidden={{ workspaceId: id }}
                      field={{
                        id: field.id,
                        name: field.name,
                        description: field.description,
                        archived: field.archived,
                        version: field.version,
                      }}
                    />
                    {hasOptions(field.type) && (
                      <FieldOptions
                        fieldName={field.name}
                        options={field.options}
                        hidden={{ workspaceId: id, fieldId: field.id }}
                        createAction={createOptionAction}
                        changeAction={changeOptionAction}
                      />
                    )}
                  </div>
                </details>
              ) : (
                field.options.length > 0 && (
                  <ul
                    aria-label={`Optionen: ${field.name}`}
                    className="flex flex-col gap-1 text-sm"
                  >
                    {field.options.map((option) => (
                      <li key={option.id} className="flex items-center gap-2">
                        <ColorDot color={option.color} />
                        <span className="min-w-0 wrap-anywhere">
                          {option.name}
                          {!option.active && " (deaktiviert)"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )
              )}
              {canManage && !field.archived && (
                <ConvertFieldForm
                  action={convertFieldAction}
                  workspaceId={id}
                  field={field}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Neues Feld</h2>
          <CreateFieldForm
            action={createFieldAction}
            hidden={{ workspaceId: id }}
          />
        </section>
      )}
    </AppPage>
  );
}
