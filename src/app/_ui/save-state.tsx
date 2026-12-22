import { Icon } from "./icons";

/** local: kept on this device; confirmed: the server has it; failed: not accepted or no answer. */
export type SaveState = "local" | "confirmed" | "failed";

const LOOK = {
  local: { icon: "save", text: "Lokal gespeichert", tone: "text-muted" },
  confirmed: {
    icon: "check",
    text: "Vom Server bestätigt",
    tone: "text-positive",
  },
  failed: {
    icon: "warning",
    text: "Speichern fehlgeschlagen",
    tone: "text-negative",
  },
} as const;

/** Always render it, also without a state: a live region only announces later changes. */
export function SaveMark({ state }: { state?: SaveState }) {
  const look = state && LOOK[state];
  return (
    <span role="status" className="inline-flex text-sm">
      {look && (
        <span className={`inline-flex items-center gap-1 ${look.tone}`}>
          <Icon name={look.icon} />
          {look.text}
        </span>
      )}
    </span>
  );
}
