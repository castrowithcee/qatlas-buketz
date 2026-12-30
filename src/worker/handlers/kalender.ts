import {
  CALENDAR_MONTHS_JOB,
  CALENDAR_SYNC_JOB,
} from "@/lib/calendars/other-jobs";
import { syncCalendar, workOutMonths } from "@/lib/calendars/other-sync";
import type { JobHandlers } from "../registry";

export const kalenderHandlers: JobHandlers = {
  [CALENDAR_SYNC_JOB]: syncCalendar,
  [CALENDAR_MONTHS_JOB]: workOutMonths,
};
