import type { OtherCalendarError } from "@/lib/calendars/other-rules";

/** Why a calendar could not be brought up to date, in words of the person. */
export const ERROR_TEXTS: Record<OtherCalendarError, string> = {
  unreachable: "Die Adresse ist nicht erreichbar.",
  insecure: "Die Verbindung zu dieser Adresse ist nicht sicher.",
  timeout: "Der Server hat zu lange nicht geantwortet.",
  "too-many-redirects": "Die Adresse leitet zu oft weiter.",
  "http-error":
    "Der Server hat den Kalender nicht herausgegeben. Prüfe, ob die Adresse noch gilt.",
  "too-large": "Der Kalender ist größer als 5 MB.",
  "not-calendar": "Hinter der Adresse steht kein vollständiger Kalender.",
  "too-complex": "Die Termine ließen sich nicht rechtzeitig berechnen.",
  "service-unavailable":
    "Qatlas One kann gerade nicht abgleichen. Versuche es später erneut.",
  "address-unreadable":
    "Die Adresse lässt sich nicht mehr öffnen. Entferne den Kalender und trage ihn neu ein.",
};
