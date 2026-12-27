"use server";

import { refresh } from "next/cache";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import {
  changeInstanceSetting,
  readInstanceSetting,
} from "@/lib/instance-settings";
import {
  confirmedFor,
  daysLabel,
  enteredDays,
  lossMessage,
  type TrashFormState,
} from "@/app/_ui/trash-days";
import { MAX_TRASH_DAYS } from "@/lib/workspaces/trash-days";
import { LIMIT_BOUNDS } from "@/lib/rate-limit/values";
import { MAX_STREAM_LIMIT } from "@/lib/sync/stream-limits";
import { MAX_ALLOWED_NETWORKS, MIN_PREFIX } from "@/lib/webhooks/address";
import {
  API_LIMIT_FIELDS,
  apiLimitTexts,
  type ApiLimitTexts,
} from "./api-limits";

export type NetworksState = {
  tone: "info" | "error";
  message: string;
  /** Kept in the form after a refusal, after a conflict with the version the message showed. */
  entered?: { networks: string; version: string | null };
} | null;

const PROBLEMS: Record<string, string> = {
  not_a_network:
    "ist kein Netz. Schreibe Adresse und Länge, zum Beispiel 192.168.1.0/24.",
  too_broad: `ist zu groß. Erlaubt sind höchstens /${MIN_PREFIX.ipv4} für IPv4 und /${MIN_PREFIX.ipv6} für IPv6.`,
  always_blocked:
    "bleibt immer gesperrt: Loopback, Link-Local, Metadaten-Dienste, Multicast und die unbestimmte Adresse.",
  mapped: "enthält IPv4-Adressen. Schreibe IPv4-Netze in IPv4-Schreibweise.",
};

export async function changeAllowedNetworksAction(
  _previous: NetworksState,
  form: FormData,
): Promise<NetworksState> {
  const session = await requireInstanceAdmin();
  // A browser sends the line breaks of a textarea as CRLF.
  const networks = String(form.get("networks") ?? "").replace(/\r\n/g, "\n");
  const version = String(form.get("version") ?? "") || null;
  const lines = networks.split("\n");
  const entered = { networks, version };
  const result = await changeInstanceSetting(
    accountActor(session.user.id),
    "webhooks.allowed_networks",
    lines,
    version,
  );
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "forbidden":
      return {
        tone: "error",
        message: "Dafür fehlt dir die Berechtigung.",
        entered,
      };
    case "conflict": {
      const current = await readInstanceSetting("webhooks.allowed_networks");
      return {
        tone: "error",
        message: `Die Liste wurde inzwischen geändert. Gespeichert ist: ${current.value.join(", ") || "kein Netz"}. Erneutes Speichern ersetzt das.`,
        entered: { networks, version: current.version },
      };
    }
    case "invalid":
      return {
        tone: "error",
        message: result.issues
          .slice(0, 3)
          .map(({ path, message }) => {
            const index = path[0];
            return typeof index === "number" && PROBLEMS[message]
              ? `Zeile ${index + 1}: „${lines[index]!.trim()}“ ${PROBLEMS[message]}`
              : `Höchstens ${MAX_ALLOWED_NETWORKS} Netze sind möglich.`;
          })
          .join(" "),
        entered,
      };
  }
}

export type LinkPreviewsState = {
  tone: "info" | "error";
  message: string;
  /** Kept in the form after a refusal, after a conflict with the version the message showed. */
  entered?: { enabled: boolean; version: string | null };
} | null;

export async function changeLinkPreviewsAction(
  _previous: LinkPreviewsState,
  form: FormData,
): Promise<LinkPreviewsState> {
  const session = await requireInstanceAdmin();
  const enabled = form.get("enabled") !== null;
  const version = String(form.get("version") ?? "") || null;
  const entered = { enabled, version };
  const result = await changeInstanceSetting(
    accountActor(session.user.id),
    "link_previews.enabled",
    enabled,
    version,
  );
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "conflict": {
      const current = await readInstanceSetting("link_previews.enabled");
      return {
        tone: "error",
        message: `Die Einstellung wurde inzwischen geändert. Gespeichert ist: ${current.value ? "an" : "aus"}. Erneutes Speichern ersetzt das.`,
        entered: { enabled, version: current.version },
      };
    }
    // A boolean is always valid, so only the permission can be missing.
    default:
      return {
        tone: "error",
        message: "Dafür fehlt dir die Berechtigung.",
        entered,
      };
  }
}

export type ReleaseCheckState = {
  tone: "info" | "error";
  message: string;
  /** Kept in the form after a refusal, after a conflict with the version the message showed. */
  entered?: { enabled: boolean; version: string | null };
} | null;

export async function changeReleaseCheckAction(
  _previous: ReleaseCheckState,
  form: FormData,
): Promise<ReleaseCheckState> {
  const session = await requireInstanceAdmin();
  const enabled = form.get("enabled") !== null;
  const version = String(form.get("version") ?? "") || null;
  const entered = { enabled, version };
  const result = await changeInstanceSetting(
    accountActor(session.user.id),
    "release_check.enabled",
    enabled,
    version,
  );
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "conflict": {
      const current = await readInstanceSetting("release_check.enabled");
      return {
        tone: "error",
        message: `Die Einstellung wurde inzwischen geändert. Gespeichert ist: ${current.value ? "an" : "aus"}. Erneutes Speichern ersetzt das.`,
        entered: { enabled, version: current.version },
      };
    }
    // A boolean is always valid, so only the permission can be missing.
    default:
      return {
        tone: "error",
        message: "Dafür fehlt dir die Berechtigung.",
        entered,
      };
  }
}

export type ExternalBackupState = {
  tone: "info" | "error";
  message: string;
  /** Kept in the form after a refusal, after a conflict with the version the message showed. */
  entered?: { external: boolean; version: string | null };
} | null;

export async function changeExternalBackupAction(
  _previous: ExternalBackupState,
  form: FormData,
): Promise<ExternalBackupState> {
  const session = await requireInstanceAdmin();
  const external = form.get("external") !== null;
  const version = String(form.get("version") ?? "") || null;
  const entered = { external, version };
  const result = await changeInstanceSetting(
    accountActor(session.user.id),
    "backup.external",
    external,
    version,
  );
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "conflict": {
      const current = await readInstanceSetting("backup.external");
      return {
        tone: "error",
        message: `Die Einstellung wurde inzwischen geändert. Gespeichert ist: ${current.value ? "an" : "aus"}. Erneutes Speichern ersetzt das.`,
        entered: { external, version: current.version },
      };
    }
    // A boolean is always valid, so only the permission can be missing.
    default:
      return {
        tone: "error",
        message: "Dafür fehlt dir die Berechtigung.",
        entered,
      };
  }
}

export type StreamLimitsState = {
  tone: "info" | "error";
  message: string;
  /** Names of the fields the message is about. */
  invalid?: string[];
  /** Kept in the form after a refusal, after a conflict with the version the message showed. */
  entered?: { account: string; token: string; version: string | null };
} | null;

export async function changeStreamLimitsAction(
  _previous: StreamLimitsState,
  form: FormData,
): Promise<StreamLimitsState> {
  const session = await requireInstanceAdmin();
  const account = String(form.get("account") ?? "").trim();
  const token = String(form.get("token") ?? "").trim();
  const version = String(form.get("version") ?? "") || null;
  const entered = { account, token, version };
  const result = await changeInstanceSetting(
    accountActor(session.user.id),
    "sync.stream_limits",
    { account: Number(account), token: Number(token) },
    version,
  );
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "forbidden":
      return {
        tone: "error",
        message: "Dafür fehlt dir die Berechtigung.",
        entered,
      };
    case "invalid":
      return {
        tone: "error",
        message: `Gib ganze Zahlen von 1 bis ${MAX_STREAM_LIMIT} an.`,
        invalid: result.issues.map(({ path }) => String(path[0])),
        entered,
      };
    case "conflict": {
      const { value, version: current } =
        await readInstanceSetting("sync.stream_limits");
      return {
        tone: "error",
        message: `Die Grenzen wurden inzwischen geändert. Gespeichert sind: ${value.account} je Konto und ${value.token} je API-Token. Erneutes Speichern ersetzt das.`,
        entered: { account, token, version: current },
      };
    }
  }
}

export type ApiLimitsState = {
  tone: "info" | "error";
  message: string;
  /** Names of the fields the message is about. */
  invalid?: string[];
  /** Kept in the form after a refusal, after a conflict with the version the message showed. */
  entered?: { values: ApiLimitTexts; version: string | null };
} | null;

export async function changeApiLimitsAction(
  _previous: ApiLimitsState,
  form: FormData,
): Promise<ApiLimitsState> {
  const session = await requireInstanceAdmin();
  const values = apiLimitTexts((name) => form.get(name));
  const version = String(form.get("version") ?? "") || null;
  const entered = { values, version };
  const result = await changeInstanceSetting(
    accountActor(session.user.id),
    "api.limits",
    Object.fromEntries(
      Object.entries(values).map(([name, text]) => [name, Number(text)]),
    ),
    version,
  );
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "forbidden":
      return {
        tone: "error",
        message: "Dafür fehlt dir die Berechtigung.",
        entered,
      };
    case "invalid": {
      const invalid = result.issues.map(({ path }) => String(path[0]));
      const wrong = API_LIMIT_FIELDS.filter(([name]) => invalid.includes(name));
      return {
        tone: "error",
        message: `Gib ganze Zahlen im erlaubten Bereich an. ${wrong
          .map(([name, label]) => {
            const { min, max } = LIMIT_BOUNDS[name];
            return `${label}: ${min} bis ${max}.`;
          })
          .join(" ")}`,
        invalid,
        entered,
      };
    }
    case "conflict": {
      const { value, version: current } =
        await readInstanceSetting("api.limits");
      return {
        tone: "error",
        message: `Die Grenzen wurden inzwischen geändert. Gespeichert sind: ${API_LIMIT_FIELDS.map(
          ([name, label]) => `${label} ${value[name]}`,
        ).join(", ")}. Erneutes Speichern ersetzt das.`,
        entered: { values, version: current },
      };
    }
  }
}

export async function changeTrashLimitAction(
  _previous: TrashFormState,
  form: FormData,
): Promise<TrashFormState> {
  const session = await requireInstanceAdmin();
  const { days, ...entered } = enteredDays(form);
  const result = await changeInstanceSetting(
    accountActor(session.user.id),
    "trash.max_days",
    days,
    entered.version || null,
    confirmedFor(form, days),
  );
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "forbidden":
      return {
        tone: "error",
        message: "Dafür fehlt dir die Berechtigung.",
        entered,
      };
    case "invalid":
      return {
        tone: "error",
        message: `Gib mindestens 1 und höchstens ${MAX_TRASH_DAYS} Tage an.`,
        invalid: true,
        entered,
      };
    case "confirmation_required":
      return {
        tone: "error",
        message: lossMessage(result.entries, "aller Workspaces"),
        confirm: { entries: result.entries, days: String(days) },
        entered,
      };
    case "conflict": {
      const current = await readInstanceSetting("trash.max_days");
      return {
        tone: "error",
        message: `Die Obergrenze wurde inzwischen geändert. Gespeichert ist: ${daysLabel(current.value)}. Erneutes Speichern ersetzt das.`,
        entered: { ...entered, version: current.version ?? "" },
      };
    }
  }
}
