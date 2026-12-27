import {
  mailChangedPassword,
  PASSWORD_MAIL_JOB,
} from "@/lib/accounts/password-mail";
import { AUDIT_COUNT_JOB, countAuditEntry } from "@/lib/audit/count";
import { purgeAuditLog } from "@/lib/audit/purge";
import { INSPECTION_MAIL_JOB } from "@/lib/inspection/job";
import { mailInspectedMember, purgeInspections } from "@/lib/inspection/worker";
import { PLACE_PURGE_JOB, purgePlaces } from "@/lib/places/purge";
import { purgeWorkspaces, WORKSPACE_PURGE_JOB } from "@/lib/workspaces/purge";
import type { JobHandlers } from "../registry";

export const zugriffHandlers: JobHandlers = {
  [PLACE_PURGE_JOB]: (_payload, _lastAttempt, stopping) =>
    purgePlaces(stopping),
  [WORKSPACE_PURGE_JOB]: (_payload, _lastAttempt, stopping) =>
    purgeWorkspaces(stopping),
  "inspections.cleanup": purgeInspections,
  "audit_log.cleanup": (_payload, _lastAttempt, stopping) =>
    purgeAuditLog(stopping),
  [AUDIT_COUNT_JOB]: (payload) => countAuditEntry(payload),
  [PASSWORD_MAIL_JOB]: (payload) => mailChangedPassword(payload),
  [INSPECTION_MAIL_JOB]: (payload) => mailInspectedMember(payload),
};
