"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DragHandle } from "@/app/_ui/drag";
import type { ListedValue } from "@/app/_ui/field-values";
import { Field } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { onRowHover } from "@/app/_ui/row-actions";
import { Sheet } from "@/app/_ui/sheet";
import { offerUndo } from "@/app/_ui/undo";
import { ENTRY_NAME_MAX_LENGTH, rotatingColor } from "@/lib/catalogs/rules";
import { hasOptions, type FieldType } from "@/lib/fields/value";
import {
  changeOptionAction as changeProjectOptionAction,
  createOptionAction as createProjectOptionAction,
  moveFieldAction,
} from "../../einstellungen/felder/actions";
import { DeletableFieldValues } from "../../../../felder/delete-field";
import {
  changeOptionAction as changeWorkspaceOptionAction,
  createOptionAction as createWorkspaceOptionAction,
} from "../../../../felder/actions";
import {
  addValueAction,
  detachFieldAction,
  previewPromotionAction,
  promoteFieldAction,
  removeFieldAction,
  renameFieldAction,
  restoreFieldAction,
  showAlwaysAction,
} from "./field-setting-actions";

/** What the actor may do with one field of one's own. */
export type FieldSetting = {
  id: string;
  name: string;
  type: FieldType;
  /** Of the definition. */
  version: number;
  options: ListedValue[];
  ofWorkspace: boolean;
  /** May rename it and change its values. */
  define: boolean;
  promote: boolean;
  /** Of the project of the page, when it uses the field and the actor manages it. */
  binding?: { id: string; version: number; alwaysShown: boolean };
  /** The page where it is set up. */
  settings?: string;
};

export type FieldSettings = {
  projectId: string;
  project: string;
  /** All bindings of the project of the page in their order, hidden ones too. */
  order: string[];
  /** By the name of the control. */
  fields: Record<string, FieldSetting>;
};

const NO_ANSWER = "Der Server hat nicht geantwortet. Versuche es erneut.";
const EVERYWHERE = "Die Änderung wirkt in allen Projekten.";

const fail = (text: string) =>
  offerUndo({ text, failed: true, key: "field-setting" });

/** Runs an action of the menu and says what was refused. */
export async function runFieldAction(
  action: () => Promise<string | { message: string } | undefined | void>,
) {
  const answer = await action().catch(() => NO_ANSWER);
  if (answer) fail(typeof answer === "string" ? answer : answer.message);
}

/** Moves a field of the project of the page behind another binding of it, to the front without one. */
export const moveField = (
  projectId: string,
  binding: { id: string; version: number },
  after: string | null,
) =>
  runFieldAction(() => {
    const form = new FormData();
    form.set("projectId", projectId);
    form.set("bindingId", binding.id);
    form.set("version", String(binding.version));
    form.set("after", after ?? "");
    return moveFieldAction(form);
  });

export const addValue = async (
  workspaceId: string,
  field: FieldSetting,
  name: string,
) => {
  const answer = await addValueAction(
    workspaceId,
    field.id,
    name,
    rotatingColor(field.options.length),
  ).catch(() => ({ message: NO_ANSWER }));
  if ("id" in answer) return answer.id;
  fail(answer.message);
};

async function remove(
  workspaceId: string,
  { projectId, project }: FieldSettings,
  field: FieldSetting,
) {
  const { id, version } = field.binding!;
  const answer = await removeFieldAction(projectId, id, version).catch(() => ({
    message: NO_ANSWER,
  }));
  if (!("removed" in answer)) return fail(answer.message);
  offerUndo({
    text: `„${field.name}“ ist aus „${project}“ genommen. Die Werte bleiben erhalten.`,
    focus: true,
    async undo() {
      const message = await restoreFieldAction(
        workspaceId,
        projectId,
        answer.removed,
      );
      return message
        ? { ok: false, message: `„${field.name}“: ${message}` }
        : {
            ok: true,
            message: `„${field.name}“ ist wieder in „${project}“.`,
          };
    },
  });
}

export type FieldSheetKind = "rename" | "values" | "promote" | "detach";

/**
 * The handle and the menu of a field at a task. `up` and `down` are set where the field can go
 * there.
 */
export function FieldTools({
  workspaceId,
  settings,
  field,
  up,
  down,
  draggable,
  onSheet,
  onDelete,
}: {
  workspaceId: string;
  settings: FieldSettings;
  field: FieldSetting;
  up?: () => void;
  down?: () => void;
  draggable: boolean;
  onSheet: (kind: FieldSheetKind) => void;
  onDelete: () => Promise<{ message: string } | undefined>;
}) {
  const router = useRouter();
  const { binding } = field;
  const items: MenuItem[] = [
    ...(field.define
      ? [{ id: "rename", label: "Umbenennen", icon: "edit" as const }]
      : []),
    ...(field.define && hasOptions(field.type)
      ? [{ id: "values", label: "Werte bearbeiten" }]
      : []),
    ...(binding
      ? [
          {
            id: "always",
            label: "Immer anzeigen",
            checked: binding.alwaysShown,
            toggle: true,
          },
        ]
      : []),
    ...(up ? [{ id: "up", label: "Nach oben", icon: "up" as const }] : []),
    ...(down
      ? [{ id: "down", label: "Nach unten", icon: "down" as const }]
      : []),
    ...(field.promote
      ? [
          {
            id: "promote",
            label: "Als Standard für den Workspace",
            icon: "globe" as const,
            separated: true,
          },
        ]
      : []),
    ...(binding && field.ofWorkspace
      ? [{ id: "detach", label: "Nur für dieses Projekt", separated: true }]
      : []),
    ...(binding
      ? [
          {
            id: "remove",
            label: "Aus dem Projekt nehmen",
            icon: "close" as const,
          },
        ]
      : []),
    ...(field.define
      ? [
          {
            id: "delete",
            label: "Löschen",
            icon: "trash" as const,
            danger: true,
            separated: true,
          },
        ]
      : []),
    ...(field.settings
      ? [
          {
            id: "settings",
            label: "In den Einstellungen öffnen",
            icon: "settings" as const,
            separated: true,
          },
        ]
      : []),
  ];
  function select(id: string) {
    if (id === "up") up!();
    else if (id === "down") down!();
    else if (id === "settings") router.push(field.settings!);
    else if (id === "remove") void remove(workspaceId, settings, field);
    else if (id === "delete") void runFieldAction(onDelete);
    else if (id === "always") {
      void runFieldAction(() =>
        showAlwaysAction(
          settings.projectId,
          binding!.id,
          binding!.version,
          !binding!.alwaysShown,
        ),
      );
    } else onSheet(id as FieldSheetKind);
  }
  return (
    <div className="flex shrink-0 items-center noscript:hidden">
      {draggable && <DragHandle className={`w-6 ${onRowHover}`} />}
      {items.length > 0 && (
        <span data-drag-menu className={onRowHover}>
          <Menu
            label={`Aktionen für ${field.name}`}
            look="quiet"
            items={items}
            onSelect={select}
            description={
              field.define && field.ofWorkspace
                ? `Feld des Workspace: Umbenennen, Werte und Löschen wirken in allen Projekten.`
                : undefined
            }
          />
        </span>
      )}
    </div>
  );
}

/** The window that an entry of the menu opens. */
export function FieldSheet({
  kind,
  workspaceId,
  settings,
  field,
  onClose,
}: {
  kind: FieldSheetKind;
  workspaceId: string;
  settings: FieldSettings;
  field: FieldSetting;
  onClose: () => void;
}) {
  const props = { workspaceId, field, onClose };
  if (kind === "rename") return <RenameSheet {...props} />;
  if (kind === "values") return <ValuesSheet {...props} />;
  if (kind === "promote") return <PromoteSheet {...props} />;
  return <DetachSheet {...props} settings={settings} />;
}

type SheetProps = {
  workspaceId: string;
  field: FieldSetting;
  onClose: () => void;
};

/** Sends with the version the person saw, and after a refusal with the one they were told of. */
function useSend(field: FieldSetting, onClose: () => void) {
  const [version, setVersion] = useState(field.version);
  const [error, setError] = useState<string>();
  async function send(
    action: (
      version: number,
    ) => Promise<{ message: string; version?: number } | undefined>,
  ) {
    setError(undefined);
    const answer = await action(version).catch(() => ({
      message: NO_ANSWER,
      version: undefined,
    }));
    if (!answer) return onClose();
    setError(answer.message);
    if (answer.version !== undefined) setVersion(answer.version);
  }
  return { error, send };
}

function RenameSheet({ workspaceId, field, onClose }: SheetProps) {
  const { error, send } = useSend(field, onClose);
  return (
    <FormSheet
      title="Feld umbenennen"
      submit="Umbenennen"
      error={error}
      onClose={onClose}
      onSend={(form) =>
        send((version) =>
          renameFieldAction(
            workspaceId,
            field.id,
            version,
            String(form.get("name")),
          ),
        )
      }
    >
      <Field
        label="Name"
        name="name"
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
        defaultValue={field.name}
      />
      {field.ofWorkspace && <p className="text-muted">{EVERYWHERE}</p>}
    </FormSheet>
  );
}

function ValuesSheet({ workspaceId, field, onClose }: SheetProps) {
  const [create, change] = field.ofWorkspace
    ? [createWorkspaceOptionAction, changeWorkspaceOptionAction]
    : [createProjectOptionAction, changeProjectOptionAction];
  const named = (form: FormData) => {
    form.set("workspaceId", workspaceId);
    form.set("fieldId", field.id);
    return form;
  };
  return (
    <Sheet title={`Werte von „${field.name}“`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        {field.ofWorkspace && (
          <p className="text-muted text-sm">{EVERYWHERE}</p>
        )}
        <DeletableFieldValues
          workspaceId={workspaceId}
          fieldId={field.id}
          label="Werte"
          values={field.options}
          create={(form) => create(named(form))}
          change={(form) => change(named(form))}
        />
      </div>
    </Sheet>
  );
}

function PromoteSheet({ workspaceId, field, onClose }: SheetProps) {
  const { error, send } = useSend(field, onClose);
  /** Null while the server is asked, empty when nothing is in the way. */
  const [blocked, setBlocked] = useState<string | null>(null);
  useEffect(() => {
    let isGone = false;
    void previewPromotionAction(workspaceId, field.id)
      .catch(() => NO_ANSWER)
      .then((message) => {
        if (!isGone) setBlocked(message ?? "");
      });
    return () => {
      isGone = true;
    };
  }, [workspaceId, field.id]);
  return (
    <FormSheet
      title="Als Standard für den Workspace"
      submit={blocked ? null : "Zum Standard machen"}
      ready={blocked === ""}
      error={blocked || error}
      onClose={onClose}
      onSend={() =>
        send((version) => promoteFieldAction(workspaceId, field.id, version))
      }
    >
      <p>
        „{field.name}“ wird ein Feld des Workspace. Andere Projekte können es
        übernehmen. Alle Werte bleiben erhalten.
      </p>
      {blocked === null && (
        <p role="status" className="text-muted">
          Der Name wird geprüft…
        </p>
      )}
    </FormSheet>
  );
}

function DetachSheet({
  workspaceId,
  settings,
  field,
  onClose,
}: SheetProps & { settings: FieldSettings }) {
  const { error, send } = useSend(field, onClose);
  return (
    <FormSheet
      title="Nur für dieses Projekt"
      submit="Eigenes Feld anlegen"
      error={error}
      onClose={onClose}
      onSend={() =>
        send((version) =>
          detachFieldAction(workspaceId, settings.projectId, field.id, version),
        )
      }
    >
      <p>
        „{settings.project}“ bekommt ein eigenes Feld „{field.name}“ mit
        denselben Werten. Änderungen daran wirken nur hier. Das Feld des
        Workspace bleibt in den anderen Projekten.
      </p>
    </FormSheet>
  );
}
