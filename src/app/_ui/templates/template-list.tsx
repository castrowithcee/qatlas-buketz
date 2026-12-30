"use client";

import { useState } from "react";
import {
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_NAME_MAX_LENGTH,
  type TemplateKind,
} from "@/lib/templates/rules";
import { NO_ANSWER } from "../button-run";
import { ConfirmSheet } from "../confirm-sheet";
import { Field, Notice, TextArea } from "../form";
import { FormSheet } from "../form-sheet";
import { Menu } from "../menu";
import { SettingsList, SettingsRow } from "../settings-list";
import {
  changeTemplateAction,
  deleteTemplateAction,
  replaceTemplateAction,
} from "./actions";
import { counted, ENTRIES_HINT, TEMPLATE_WORDS } from "./words";

export type ListedTemplate = {
  id: string;
  kind: TemplateKind;
  name: string;
  description: string;
  version: number;
  savedBy: string;
  savedAt: string;
  mayChange: boolean;
  mayReplace: boolean;
  /** Only of a base. */
  base?: {
    tables: number;
    apps: number;
    entries: number;
    withEntries: boolean;
  };
};

const lost = () => ({ status: "refused" as const, message: NO_ANSWER });

const contentsOf = ({
  tables,
  apps,
  entries,
  withEntries,
}: NonNullable<ListedTemplate["base"]>) =>
  [
    counted(tables, "Tabelle", "Tabellen"),
    ...(apps ? [counted(apps, "App", "Apps")] : []),
    withEntries
      ? `mit ${counted(entries, "Eintrag", "Einträgen")}`
      : "ohne Einträge",
  ].join(", ");

/** The templates of a workspace with what may be done with each. */
export function TemplateList({ templates }: { templates: ListedTemplate[] }) {
  const [asked, setAsked] = useState<{
    what: "edit" | "replace" | "remove";
    template: ListedTemplate;
  }>();
  const [message, setMessage] = useState<{
    tone: "info" | "error";
    text: string;
  }>();
  const [error, setError] = useState<string>();
  const close = () => {
    setAsked(undefined);
    setError(undefined);
  };

  async function edit({ id, version }: ListedTemplate, form: FormData) {
    const name = String(form.get("name"));
    const answer = await changeTemplateAction(id, {
      version,
      name,
      description: String(form.get("description")),
    }).catch(lost);
    if (answer.status === "refused") return setError(answer.message);
    close();
    setMessage({ tone: "info", text: "Vorlage gespeichert." });
  }

  async function confirmed() {
    const { what, template } = asked!;
    close();
    setMessage(undefined);
    const run =
      what === "replace" ? replaceTemplateAction : deleteTemplateAction;
    const answer:
      | { status: "refused"; message: string }
      | { status: "done"; missing?: string } = await run(
      template.id,
      template.version,
    ).catch(lost);
    setMessage(
      answer.status === "refused"
        ? { tone: "error", text: answer.message }
        : {
            tone: "info",
            text:
              what === "replace"
                ? [
                    `„${template.name}“ hat jetzt den aktuellen Stand.`,
                    answer.missing,
                  ]
                    .filter(Boolean)
                    .join(" ")
                : `„${template.name}“ ist gelöscht.`,
          },
    );
  }

  return (
    <>
      <div aria-live="polite">
        {message && <Notice {...message}>{message.text}</Notice>}
      </div>
      {templates.length === 0 ? (
        <p className="text-muted text-sm">Noch keine.</p>
      ) : (
        <SettingsList label="Eigene Vorlagen">
          {templates.map((template) => (
            <SettingsRow
              key={template.id}
              title={template.name}
              action={
                template.mayChange && (
                  <Menu
                    label={`Aktionen für ${template.name}`}
                    look="quiet"
                    icon="actions"
                    className="min-w-[32px]! px-0! pointer-coarse:min-w-[44px]!"
                    items={[
                      {
                        id: "edit",
                        label: "Umbenennen und beschreiben",
                        icon: "edit",
                      },
                      ...(template.mayReplace
                        ? [
                            {
                              id: "replace",
                              label: "Durch aktuellen Stand ersetzen",
                              icon: "history" as const,
                            },
                          ]
                        : []),
                      {
                        id: "remove",
                        label: "Löschen",
                        icon: "trash",
                        separated: true,
                        danger: true,
                      },
                    ]}
                    onSelect={(what) => {
                      setMessage(undefined);
                      setAsked({
                        what: what as "edit" | "replace" | "remove",
                        template,
                      });
                    }}
                  />
                )
              }
            >
              <p>
                {TEMPLATE_WORDS[template.kind].one}
                {template.description && `: ${template.description}`}
              </p>
              {template.base && <p>{contentsOf(template.base)}</p>}
              <p>
                Gespeichert von {template.savedBy} am {template.savedAt}
              </p>
            </SettingsRow>
          ))}
        </SettingsList>
      )}
      {asked?.what === "edit" && (
        <FormSheet
          title="Vorlage bearbeiten"
          submit="Speichern"
          error={error}
          onClose={close}
          onSend={(form) => edit(asked.template, form)}
        >
          <Field
            label="Name"
            name="name"
            data-autofocus
            autoFocus
            required
            autoComplete="off"
            defaultValue={asked.template.name}
            maxLength={TEMPLATE_NAME_MAX_LENGTH}
          />
          <TextArea
            label="Kurze Beschreibung (freiwillig)"
            name="description"
            rows={2}
            defaultValue={asked.template.description}
            maxLength={TEMPLATE_DESCRIPTION_MAX_LENGTH}
          />
        </FormSheet>
      )}
      {asked && asked.what !== "edit" && (
        <ConfirmSheet
          title={
            asked.what === "replace"
              ? `„${asked.template.name}“ ersetzen?`
              : `„${asked.template.name}“ löschen?`
          }
          confirm={asked.what === "replace" ? "Ersetzen" : "Löschen"}
          onClose={close}
          onConfirm={() => void confirmed()}
        >
          <p>
            {asked.what === "replace"
              ? "Die Vorlage bekommt den heutigen Stand des Originals. Ihr bisheriger Stand geht verloren. Was schon aus ihr angelegt wurde, bleibt."
              : "Die Vorlage wird endgültig gelöscht. Was schon aus ihr angelegt wurde, bleibt."}
          </p>
          {asked.what === "replace" && asked.template.base?.withEntries && (
            <p>Die aktuellen Einträge werden übernommen. {ENTRIES_HINT}</p>
          )}
        </ConfirmSheet>
      )}
    </>
  );
}
