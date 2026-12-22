import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { FieldFormState } from "@/app/_ui/field-admin";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { COLORS } from "@/lib/catalogs";
import {
  changeField,
  changeOption,
  createOption,
  type ChangeFieldResult,
  type ChangeOptionResult,
  type CreateFieldResult,
  type CreateOptionResult,
} from "@/lib/fields";

// What the server actions of the field pages share. Not a "use server" module: each page
// publishes its own actions.

export const field = (form: FormData, name: string) =>
  String(form.get(name) ?? "");

/** The member of a fixed list a field names; anything else was not sent by the page. */
export function choice<T extends string>(
  form: FormData,
  name: string,
  values: readonly T[],
): T {
  const value = values.find((candidate) => candidate === form.get(name));
  if (!value) throw new Error(`Invalid field ${name}`);
  return value;
}

/** The acting account of the session; without one the visitor is sent to the sign-in. */
export async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

type Refusal = Exclude<
  (
    | CreateFieldResult
    | ChangeFieldResult
    | CreateOptionResult
    | ChangeOptionResult
  )["status"],
  "created" | "changed"
>;
export const MESSAGES: Record<Refusal, string> = {
  not_found: "Dieses Feld gibt es nicht. Lade die Seite neu.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
  invalid_name: "Der Name ist leer oder länger als 100 Zeichen. Kürze ihn.",
  invalid_project: "Dieses Projekt gibt es nicht. Lade die Seite neu.",
  type_change: "Der Typ eines Feldes ist fest. Lege ein neues Feld an.",
  no_options: "Dieses Feld hat keine Optionen. Lade die Seite neu.",
  invalid_after: "Dorthin lässt sich nicht verschieben. Lade die Seite neu.",
  version_conflict:
    "Der Eintrag wurde inzwischen geändert. Der aktuelle Stand ist geladen, deine Eingabe bleibt im Formular. Prüfe beides und versuche es erneut.",
};

export const message = (status: Refusal, forbidden: string) =>
  status === "forbidden" ? forbidden : MESSAGES[status];

export function answer(
  previous: FieldFormState,
  tone: "info" | "error",
  message: string,
  form?: NonNullable<FieldFormState>["form"],
): FieldFormState {
  return { tone, message, form, attempt: (previous?.attempt ?? 0) + 1 };
}

/** Saves the name, or archives or brings back, as the pressed button says. */
export async function changeFieldFromForm(
  previous: FieldFormState,
  form: FormData,
  forbidden: string,
): Promise<FieldFormState> {
  const name = field(form, "name");
  const intent = form.get("intent");
  const result = await changeField(
    await actor(),
    field(form, "workspaceId"),
    field(form, "fieldId"),
    {
      version: Number(field(form, "version")),
      ...(intent === "archive"
        ? { archived: true }
        : intent === "restore"
          ? { archived: false }
          : { name }),
    },
  );
  if (result.status === "changed") {
    refresh();
    return answer(previous, "info", "Gespeichert.");
  }
  if (result.status === "version_conflict") refresh();
  return answer(
    previous,
    "error",
    message(result.status, forbidden),
    name === field(form, "baseName") ? undefined : { name },
  );
}

export async function createOptionFromForm(
  previous: FieldFormState,
  form: FormData,
  forbidden: string,
): Promise<FieldFormState> {
  const entered = {
    name: field(form, "name"),
    color: choice(form, "color", COLORS),
  };
  const result = await createOption(
    await actor(),
    field(form, "workspaceId"),
    field(form, "fieldId"),
    entered,
  );
  if (result.status !== "created") {
    return answer(
      previous,
      "error",
      message(result.status, forbidden),
      entered,
    );
  }
  refresh();
  return answer(previous, "info", `„${result.option.name}“ angelegt.`);
}

/** Saves name and color, or does what the pressed button or the drop says. */
export async function changeOptionFromForm(
  previous: FieldFormState,
  form: FormData,
  forbidden: string,
): Promise<FieldFormState> {
  const intent = form.get("intent");
  const change: Omit<Parameters<typeof changeOption>[4], "version"> = {};
  switch (intent) {
    case "up":
      change.after = field(form, "upAfter") || null;
      break;
    case "down":
      change.after = field(form, "downAfter");
      break;
    case "move":
      change.after = field(form, "after") || null;
      break;
    case "deactivate":
      change.active = false;
      break;
    case "activate":
      change.active = true;
      break;
    default:
      change.name = field(form, "name");
      change.color = choice(form, "color", COLORS);
  }
  const result = await changeOption(
    await actor(),
    field(form, "workspaceId"),
    field(form, "fieldId"),
    field(form, "optionId"),
    { ...change, version: Number(field(form, "version")) },
  );
  if (result.status === "changed") {
    refresh();
    return answer(previous, "info", "Gespeichert.");
  }
  if (result.status === "version_conflict") refresh();
  const edited =
    intent !== "move" &&
    (field(form, "name") !== field(form, "baseName") ||
      field(form, "color") !== field(form, "baseColor"));
  return answer(
    previous,
    "error",
    message(result.status, forbidden),
    // Only what was changed, so that the rest follows the current state.
    edited
      ? {
          name:
            field(form, "name") === field(form, "baseName")
              ? undefined
              : field(form, "name"),
          color:
            field(form, "color") === field(form, "baseColor")
              ? undefined
              : choice(form, "color", COLORS),
        }
      : undefined,
  );
}
