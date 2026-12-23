"use server";

import { refresh } from "next/cache";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import {
  changeInstanceSetting,
  readInstanceSetting,
} from "@/lib/instance-settings";
import { MAX_ALLOWED_NETWORKS, MIN_PREFIX } from "@/lib/webhooks/address";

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
