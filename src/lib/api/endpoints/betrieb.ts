import { z } from "zod";
import {
  REASON_KEYS,
  STATUSES,
  type Service,
} from "@/lib/instance-overview/reasons";
import type { Endpoint } from "../contract";

const bytes = z.int().min(0);
const time = z.iso.datetime();
const lastSevenDays = "In the last 7 days, null when it could not be read.";

const state = z.object({
  status: z.enum(STATUSES).meta({
    description:
      "ok: it works. off: turned off on purpose. external: done outside of Qatlas One. warning: it works, but needs attention. error: it does not work. unknown: nobody could find out.",
  }),
  reason: z.enum(REASON_KEYS).nullable().meta({
    description: "Stable, machine readable. null exactly with status ok.",
  }),
  checkedAt: time.nullable().meta({
    description:
      "When it was checked, a few seconds ago at most as a rule. null when nobody has.",
  }),
});
const services = {
  database: state.extend({
    responseMs: z.int().min(0).nullable().meta({
      description: "Milliseconds until it answers, null when it does not.",
    }),
  }),
  storage: state,
  virusScan: state.extend({
    signaturesFrom: time.nullable().meta({
      description: "When the signatures in use were made.",
    }),
  }),
  mail: state.extend({
    waiting: z.int().nullable().meta({
      description:
        "Messages that wait for more than 5 minutes, null when it could not be read.",
    }),
    failed: z.int().nullable().meta({ description: lastSevenDays }),
  }),
  jobs: state.extend({
    oldestDueSeconds: z.int().nullable().meta({
      description: "How long the oldest job that is due has been waiting.",
    }),
    failed: z
      .int()
      .nullable()
      .meta({
        description: `${lastSevenDays} Jobs that failed for good, without those of mail, push and link previews.`,
      }),
  }),
  liveEditing: state,
  push: state.extend({
    failed: z
      .int()
      .nullable()
      .meta({
        description: `${lastSevenDays} Does not count what a push service has refused.`,
      }),
  }),
  fileReading: state,
  linkPreviews: state,
  backup: state.extend({
    finishedAt: time.nullable().meta({
      description:
        "When the last backup made with Qatlas One was done. A restored instance shows the one before that it was restored from.",
    }),
    filesAtProvider: z.boolean().meta({
      description:
        "The files are in a bucket and not part of the backup, they have to be backed up at the storage provider.",
    }),
  }),
} satisfies Record<Service, z.ZodType>;

const overviewSchema = z.object({
  version: z.string(),
  release: z
    .object({
      version: z.string(),
      notes: z.array(z.string()).meta({
        description:
          "What is new, in English, as plain text. Empty when the release does not say.",
      }),
      checkedAt: time.meta({ description: "When it was last read." }),
    })
    .nullable()
    .meta({
      description:
        "A release newer than the running version. null without one, for an unversioned build and while the daily check is turned off.",
    }),
  accounts: z.object({
    total: z
      .int()
      .meta({ description: "Without deleted ones, with locked and guests." }),
    locked: z.int(),
    guests: z.int().meta({
      description:
        "Guests in every workspace they belong to, without locked ones.",
    }),
  }),
  storage: z.object({
    calculatedAt: time.nullable().meta({
      description:
        "Of the oldest of these numbers, which are renewed every hour. null before the first time.",
    }),
    totalBytes: bytes.meta({
      description:
        "The sum of all workspaces shown here and of previewBytes, not what is really stored.",
    }),
    previewBytes: bytes.meta({
      description:
        "Images of link previews in steps of 10 MB (10485760 bytes). No workspace counts them.",
    }),
    freeBytes: bytes.nullable().meta({
      description:
        "What is left on the volume, in whole GB (1073741824 bytes). null with a bucket or while the storage does not answer.",
    }),
    workspaces: z
      .array(
        z.object({
          id: z.uuid(),
          name: z.string(),
          bytes: bytes.nullable().meta({
            description: "null until a new workspace is calculated.",
          }),
        }),
      )
      .meta({
        description:
          "All workspaces, the largest first. Personal areas count only where at least three people have files in theirs, and rounded. Which workspaces that is about is not told.",
      }),
  }),
  services: z.object(services),
});

export const betriebEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/instance/overview",
    summary: "What runs on the instance and how much it stores",
    description:
      "Only for an admin of the instance with two-factor authentication and a session, a token answers 403 token_not_allowed. Holds no content and no name of a place. Answers with 200 also when a service does not work, /api/health is for a monitoring.",
    responses: { 200: z.object({ overview: overviewSchema }) },
  },
];
