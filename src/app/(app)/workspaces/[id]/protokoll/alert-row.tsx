import type { AuditCheck } from "@/lib/audit";
import { toLocalTime } from "@/lib/tasks/local-time";
import { Chip } from "@/app/_ui/chip";
import type { AuditRow } from "./rows";

const CHECKED = "Geprüft";

/** The row with its mark while nobody has checked it, afterwards with who did and when. */
export function withCheck(
  row: AuditRow,
  check: AuditCheck,
  timeZone: string,
): AuditRow {
  const details = row.details.filter(({ label }) => label !== CHECKED);
  if (check.checkedAt === null) {
    return {
      ...row,
      alert: check,
      badge: <Chip tone="notice">Auffällig</Chip>,
      details,
    };
  }
  const { date, time } = toLocalTime(check.checkedAt, timeZone);
  const when = `${date.split("-").reverse().join(".")}, ${time}`;
  const value = [check.checkedBy?.name, when].filter(Boolean).join(", ");
  return {
    ...row,
    alert: check,
    badge: undefined,
    details: [...details, { label: CHECKED, value }],
  };
}
