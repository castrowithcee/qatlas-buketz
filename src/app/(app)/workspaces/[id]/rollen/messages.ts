import type {
  ChangeRoleResult,
  CreateRoleResult,
  DeleteRoleResult,
} from "@/lib/roles";
import { ROLE_NAME_MAX_LENGTH } from "@/lib/roles/rules";

type Refusal = Exclude<
  | CreateRoleResult["status"]
  | ChangeRoleResult["status"]
  | DeleteRoleResult["status"],
  "created" | "changed" | "deleted" | "version_conflict"
>;

/** What to do about every refusal. None names a place. */
export const MESSAGES: Record<Refusal, string> = {
  not_found:
    "Die Rolle oder den Workspace gibt es nicht mehr. Lade die Seite neu.",
  forbidden: "Dafür fehlt dir die Berechtigung. Bitte einen Owner darum.",
  totp_required:
    "Rollen ändern geht nur mit Zwei-Faktor-Anmeldung. Richte sie in deinem Konto ein.",
  invalid_name: `Der Name ist leer oder länger als ${ROLE_NAME_MAX_LENGTH} Zeichen. Wähle einen anderen.`,
  name_taken:
    "Eine Rolle dieser Ebene heißt schon so. Wähle einen anderen Namen.",
  invalid_permissions:
    "Diese Rechte passen nicht zusammen. Lade die Seite neu und wähle erneut.",
  permission_not_held:
    "Die Rolle enthält Rechte, die du selbst nicht hast. Wähle nur eigene Rechte oder bitte einen Owner.",
  predefined:
    "Vorgegebene Rollen lassen sich nicht ändern. Kopiere die Rolle und ändere die Kopie.",
  permission_not_held_where_used:
    "Die Rolle wird schon verwendet, und du hast das neue Recht nicht überall, wo sie gilt. Bitte einen Owner, es hinzuzufügen.",
  last_manager:
    "So könnte irgendwo niemand mehr verwalten. Gib dort zuerst einer anderen Person oder Gruppe die Rolle Verwalter.",
  last_admin:
    "So könnte niemand mehr Mitglieder verwalten. Gib zuerst einer anderen Person eine Rolle mit dem Recht „Mitglieder einladen und entfernen“.",
  role_in_use:
    "Die Rolle wird inzwischen verwendet. Wähle eine Ersatzrolle und bestätige erneut.",
  invalid_replacement:
    "Diese Ersatzrolle gibt es nicht mehr oder sie passt nicht. Wähle eine andere.",
  replacement_not_assignable:
    "Diese Ersatzrolle darfst du nicht allen geben, die die Rolle haben. Wähle eine mit weniger Rechten oder bitte einen Owner.",
};
