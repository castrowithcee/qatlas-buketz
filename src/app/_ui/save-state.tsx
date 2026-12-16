import { Icon } from "./icons";

/** local: kept on this device; confirmed: the server has it; failed: the server refused or did not answer. */
export type SaveState = "local" | "confirmed" | "failed";

const LOOK = {
  local: { icon: "save", text: "Lokal gespeichert", tone: "text-muted" },
  confirmed: {
    icon: "check",
    text: "Vom Server bestätigt",
    tone: "text-positive",
  },
  failed: { icon: "warning", text: "Nicht gesendet", tone: "text-negative" },
} as const;

export function SaveMark({
  state,
  compact = false,
}: {
  state: SaveState | undefined;
  compact?: boolean;
}) {
  if (!state) return null;
  const { icon, text, tone } = LOOK[state];
  return (
    <span className={`inline-flex items-center gap-1 text-xs ${tone}`}>
      <Icon name={icon} />
      <span className={compact ? "sr-only" : ""}>{text}</span>
    </span>
  );
}
