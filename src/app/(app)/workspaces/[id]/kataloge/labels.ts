import type { StatusCategory } from "@/lib/catalogs/rules";

export const CATEGORY_LABELS: Record<StatusCategory, string> = {
  open: "offen",
  done: "erledigt",
  discarded: "verworfen",
};
