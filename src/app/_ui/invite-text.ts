import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import type { BringGuestResult } from "@/lib/workspaces/guests";

/** What the actions say that give single pages and apps to a person or group. */

export const AMBIGUOUS_GROUP =
  "Mehrere Gruppen heißen so. Gib der gemeinten zuerst einen eigenen Namen.";
export const UNKNOWN_GROUP_NAME =
  "Eine Gruppe mit diesem Namen lässt sich hier nicht hinzufügen. Eine Person gibst du mit ihrer E-Mail-Adresse an.";

export const UNKNOWN_CHOICE =
  "Wen du gewählt hast, lässt sich hier nicht mehr hinzufügen. Schließe das Fenster, öffne es neu und prüfe den Stand.";

export const INVITE_REFUSED = {
  unauthenticated: SIGNED_OUT,
  not_workspace_member:
    "Die Einladung wurde gerade angenommen oder zurückgezogen. Versuche es erneut.",
  invalid_email: "Gib eine gültige E-Mail-Adresse an.",
  invalid_role: "Diese Rolle gibt es hier nicht. Wähle eine andere.",
  may_not_invite:
    "Zu dieser Adresse gibt es im Workspace niemanden. Neue Personen lädt ein Owner oder Admin des Workspace ein.",
  totp_required:
    "Wer Personen in den Workspace einlädt, braucht die Zwei-Faktor-Anmeldung. Richte sie zuerst in deinem Konto ein.",
  role_not_assignable: "Du darfst hier niemanden als Gast einladen.",
  owner_only:
    "Für diese Adresse ist eine Rolle mit Verwaltungsrechten offen, die dir fehlen. Die Einladung eines Owners ändert nur ein Owner.",
  already_member: "Die Person ist gerade dazugekommen. Versuche es erneut.",
  account_exists:
    "Zu dieser Adresse gibt es bereits ein Konto. Versuche es erneut.",
  mail_failed:
    "Die Einladung konnte nicht verschickt werden. Versuche es später erneut oder bitte die Verwaltung der Instanz, den Mailversand zu prüfen.",
} satisfies Partial<Record<BringGuestResult["status"], string>>;
