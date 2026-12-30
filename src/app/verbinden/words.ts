import type {
  ApproveConnectionResult,
  DenyConnectionResult,
} from "@/lib/assistants";

export const EXPIRED_REQUEST =
  "Diese Anfrage ist abgelaufen oder ungültig. Beginne im Assistenten neu.";
const UNAVAILABLE =
  "Auf dieser Instanz lassen sich keine Assistenten verbinden. Dafür braucht sie eine Adresse mit HTTPS.";
const FAILED =
  "Die Verbindung hat nicht geklappt. Es ist nichts verbunden. Beginne im Assistenten neu.";

/** For the parameter `error`, whose value comes from outside: only known codes have a text of their own. */
const CONNECT_ERRORS: Record<string, string> = {
  unknown_assistant:
    "Diesen Assistenten kennt Qatlas One nicht. Verbinden lassen sich Claude, Claude Code und ChatGPT.",
  invalid_client:
    "Der Assistent hat sich nicht richtig ausgewiesen. Beginne im Assistenten neu.",
  invalid_redirect:
    "Die Adresse, zu der es zurückgehen soll, gehört nicht zum Assistenten.",
  invalid_redirect_uri:
    "Die Adresse, zu der es zurückgehen soll, gehört nicht zum Assistenten.",
  server_error:
    "In Qatlas One ist etwas schiefgegangen. Versuche es noch einmal.",
  temporarily_unavailable:
    "Der Assistent ist gerade nicht erreichbar. Versuche es später noch einmal.",
};

export const connectErrorText = (code: string): string =>
  Object.hasOwn(CONNECT_ERRORS, code)
    ? CONNECT_ERRORS[code]!
    : "Die Anfrage des Assistenten ließ sich nicht annehmen. Beginne im Assistenten neu.";

export const REFUSALS: Record<
  Exclude<
    ApproveConnectionResult["status"] | DenyConnectionResult["status"],
    "connected" | "denied"
  >,
  string
> = {
  unauthenticated: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.",
  token_not_allowed: "Verbinden kannst du nur angemeldet in der App.",
  unavailable: UNAVAILABLE,
  invalid_request: EXPIRED_REQUEST,
  invalid_name: FAILED,
  invalid_expiry: FAILED,
  invalid_levels: "Die Stufe eines Bereichs gibt es nicht. Lade die Seite neu.",
  no_access: "Gib dem Assistenten in mindestens einem Bereich Zugriff.",
  invalid_limits: FAILED,
  invalid_scope:
    "Die Auswahl enthält einen Workspace, zu dem du nicht mehr gehörst. Lade die Seite neu.",
  empty_scope: "Wähle mindestens einen Workspace.",
  mixed_scope: FAILED,
  blocked_assistant:
    "Ein gewählter Workspace erlaubt diesen Assistenten nicht. Lade die Seite neu.",
  limit_reached:
    "Es gibt schon zu viele aktive Tokens und Verbindungen. Widerrufe oder trenne zuerst eines unter Agents und Tokens.",
  failed: FAILED,
};

const LOOPBACK = /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|\[::1\])$/;

/** Where the browser goes with the answer, in words. */
export function targetOf(redirectUri: string): string {
  const { host, hostname } = new URL(redirectUri);
  return LOOPBACK.test(hostname)
    ? `einem Programm auf diesem Gerät (${host})`
    : host;
}
