import { z } from "zod";

/** How long the trash keeps something. Safe for the browser. */
export type TrashDays = number | "unlimited";

export const MAX_TRASH_DAYS = 36500;
/** 12 months. A limit above needs a word about its consequences before it is stored. */
export const YEAR_TRASH_DAYS = 365;

export const trashDaysSchema = z.custom<TrashDays>(
  (value) =>
    value === "unlimited" ||
    (Number.isInteger(value) &&
      (value as number) >= 1 &&
      (value as number) <= MAX_TRASH_DAYS),
  "not_trash_days",
);
