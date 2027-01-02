import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Outcome } from "@/app/_ui/entry-table";
import type { FieldFormState } from "@/app/_ui/field-admin";
import type { ConversionState } from "@/app/_ui/field-conversion";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { COLORS } from "@/lib/catalogs";
import { TEAMSPACE_DESCRIPTION_MAX_LENGTH } from "@/lib/teamspaces/rules";
import {
  changeField,
  changeOption,
  convertField,
  createOption,
  FIELD_TYPES,
  previewConversion,
  type ChangeFieldResult,
  type ChangeOptionResult,
  type ConversionDenied,
  type ConvertFieldResult,
  type CreateFieldResult,
  type CreateOptionResult,
} from "@/lib/fields";

// What the server actions of the field pages share. Not a "use server" module: each page
// publishes its own actions.

export const field = (form: FormData, name: string) =>
  String(form.get(name) ?? "");

/** A form sends line breaks as CRLF, which would count twice against the limit. */
export const textField = (form: FormData, name: string) =>
  field(form, name).replace(/\r\n/g, "\n");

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
  invalid_description: `Die Beschreibung ist länger als ${TEAMSPACE_DESCRIPTION_MAX_LENGTH} Zeichen. Kürze sie.`,
  invalid_project: "Dieses Projekt gibt es nicht. Lade die Seite neu.",
  type_change: "Den Typ ändert nur die Umwandlung des Feldes.",
  no_options: "Dieses Feld hat keine Optionen. Lade die Seite neu.",
  invalid_options:
    "Jede Option braucht einen eigenen Namen, und nur ein Auswahlfeld hat Optionen.",
  invalid_icon: "Dieses Symbol gibt es nicht. Wähle ein anderes.",
  invalid_after: "Dorthin lässt sich nicht verschieben. Lade die Seite neu.",
  // Only the API asks for unique names.
  exists: "Ein Feld mit diesem Namen gibt es schon.",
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

/** Saves name and description, or archives or brings back, as the pressed button says. */
export async function changeFieldFromForm(
  previous: FieldFormState,
  form: FormData,
  forbidden: string,
): Promise<FieldFormState> {
  const name = field(form, "name");
  const description = textField(form, "description");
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
          : { name, description }),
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
    // Only what was changed, so that the rest follows the current state.
    name === field(form, "baseName") &&
      description === textField(form, "baseDescription")
      ? undefined
      : {
          name: name === field(form, "baseName") ? undefined : name,
          description:
            description === textField(form, "baseDescription")
              ? undefined
              : description,
        },
  );
}

const CONFLICT =
  "Der Eintrag wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.";

/** What a row of a table gets for the result of a change. */
function outcome(
  result: { status: Refusal | "created" | "changed"; currentVersion?: number },
  forbidden: string,
): Awaited<Outcome> {
  if (result.status === "created" || result.status === "changed") {
    refresh();
    return;
  }
  if (result.status === "version_conflict") refresh();
  return {
    message:
      result.status === "version_conflict"
        ? CONFLICT
        : message(result.status, forbidden),
    version: result.currentVersion,
  };
}

/** Renames, archives or brings back, as the form names. */
export async function changeFieldEntry(
  form: FormData,
  forbidden: string,
): Outcome {
  const result = await changeField(
    await actor(),
    field(form, "workspaceId"),
    field(form, "fieldId"),
    {
      version: Number(field(form, "version")),
      ...(form.has("archived")
        ? {
            archived: choice(form, "archived", ["true", "false"]) === "true",
          }
        : { name: field(form, "name") }),
    },
  );
  return outcome(result, forbidden);
}

export async function createOptionEntry(
  form: FormData,
  forbidden: string,
): Outcome {
  const result = await createOption(
    await actor(),
    field(form, "workspaceId"),
    field(form, "fieldId"),
    {
      name: field(form, "name"),
      color: choice(form, "color", COLORS),
      icon: field(form, "icon") || null,
    },
  );
  return outcome(result, forbidden);
}

/** Changes what the form names: name, color, icon, place or activity. */
export async function changeOptionEntry(
  form: FormData,
  forbidden: string,
): Outcome {
  const change: Omit<Parameters<typeof changeOption>[4], "version"> = {};
  if (form.has("name")) change.name = field(form, "name");
  if (form.has("color")) change.color = choice(form, "color", COLORS);
  if (form.has("icon")) change.icon = field(form, "icon") || null;
  // Empty is the front.
  if (form.has("after")) change.after = field(form, "after") || null;
  if (form.has("active")) {
    change.active = choice(form, "active", ["true", "false"]) === "true";
  }
  const result = await changeOption(
    await actor(),
    field(form, "workspaceId"),
    field(form, "fieldId"),
    field(form, "optionId"),
    { ...change, version: Number(field(form, "version")) },
  );
  return outcome(result, forbidden);
}

const LOST_PAGE = 20;

type ConversionRefusal =
  | ConversionDenied
  | Extract<ConvertFieldResult, { status: "outdated" | "unconfirmed" }>;

export function conversionMessage(
  refusal: ConversionRefusal,
  forbidden: string,
): string {
  switch (refusal.status) {
    case "outdated":
      return "Seit der Vorschau hat sich etwas geändert, nichts wurde umgewandelt. Der Zieltyp bleibt gewählt. Wähle „Vorschau ansehen“, um die Vorschau neu zu laden.";
    case "unconfirmed":
      return "Nichts wurde geändert, weil Werte geleert würden. Setze den Haken mit ihrer Anzahl und wandle erneut um.";
    case "hidden_options":
      return "Eine neue Option trüge einen Wert, den du nicht sehen darfst. Bitte einen Owner des Workspace, das Feld umzuwandeln.";
    case "archived":
      return "Dieses Feld ist inzwischen archiviert. Hole es zurück und wandle es dann um.";
    case "same_type":
      return "Das Feld hat diesen Typ schon. Lade die Seite neu.";
    case "not_convertible":
      return refusal.targets.length === 0
        ? "Dieses Feld lässt sich nicht umwandeln. Lege ein neues Feld an und archiviere dieses."
        : "Diese Umwandlung gibt es nicht. Lade die Seite neu und wähle einen anderen Zieltyp.";
    default:
      return message(refusal.status, forbidden);
  }
}

/** Previews, pages through the lost values or converts, as the pressed button says. */
export async function convertFieldFromForm(
  previous: ConversionState,
  form: FormData,
  forbidden: string,
): Promise<ConversionState> {
  const target = choice(form, "to", FIELD_TYPES);
  const intent = form.get("intent");
  const who = await actor();
  const workspaceId = field(form, "workspaceId");
  const fieldId = field(form, "fieldId");
  const answered = {
    attempt: (previous?.attempt ?? 0) + 1,
    target,
    tone: "info" as const,
  };

  if (intent === "convert") {
    // The number the person ticked, never one read again.
    const confirmed = form.has("emptied");
    const result = await convertField(who, workspaceId, fieldId, {
      type: target,
      state: field(form, "state"),
      emptied: confirmed ? Number(field(form, "emptied")) : undefined,
    });
    if (result.status === "converted") {
      refresh();
      return {
        ...answered,
        message: `Umgewandelt. Übernommen: ${result.converted}, geleert: ${result.emptied}.`,
      };
    }
    const outdated = result.status === "outdated";
    if (outdated || result.status === "same_type") refresh();
    return {
      ...answered,
      tone: "error",
      message: conversionMessage(result, forbidden),
      shown: outdated ? undefined : previous?.shown,
      confirmed,
    };
  }

  const after =
    intent === "next"
      ? { name: field(form, "afterName"), id: field(form, "afterId") }
      : null;
  const result = await previewConversion(who, workspaceId, fieldId, {
    type: target,
    limit: LOST_PAGE,
    after,
  });
  // The pages before showed another state, so confirming this one would lose values never shown.
  if (
    result.status === "ok" &&
    after !== null &&
    result.preview.state !== field(form, "state")
  ) {
    return {
      ...answered,
      tone: "error",
      message: conversionMessage({ status: "outdated" }, forbidden),
    };
  }
  if (result.status !== "ok") {
    return {
      ...answered,
      tone: "error",
      message: conversionMessage(result, forbidden),
      shown:
        intent === "next" || intent === "first" ? previous?.shown : undefined,
    };
  }
  return {
    ...answered,
    message:
      "Noch ist nichts geändert. Prüfe die Vorschau und bestätige die Umwandlung.",
    shown: {
      preview: result.preview,
      items: result.items.map(({ target, id, name, text }) => ({
        target,
        id,
        name,
        text,
      })),
      next: result.next,
      later: after !== null,
    },
  };
}
