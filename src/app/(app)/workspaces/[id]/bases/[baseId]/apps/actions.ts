"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { createBaseApp } from "@/lib/apps";
import { APP_TEMPLATES } from "@/lib/apps/format";
import { getSessionActor } from "@/lib/auth/access";

const CREATE = z.object({
  baseId: z.guid(),
  name: z.string().max(1000),
  template: z.enum(APP_TEMPLATES),
  /** Not for the empty template. */
  tableId: z.guid().optional(),
});

export type CreateAppAnswer =
  | { status: "created"; appId: string }
  | {
      status:
        | "invalid_name"
        | "unknown_table"
        | "unfit_table"
        | "archived"
        | "locked"
        | "restricted"
        | "forbidden"
        | "signed_out"
        | "failed";
    };

/** An app with a first page from a template. The operation checks every right itself. */
export async function createAppAction(
  input: z.infer<typeof CREATE>,
): Promise<CreateAppAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { status: "signed_out" };
  const parsed = CREATE.safeParse(input);
  if (!parsed.success) return { status: "invalid_name" };
  const { baseId, name, ...page } = parsed.data;
  const result = await createBaseApp(actor, baseId, {
    name,
    page: { ...page, name: "Start" },
  });
  switch (result.status) {
    case "created":
      return { status: "created", appId: result.app.id };
    case "invalid_name":
    case "unknown_table":
    case "unfit_table":
    case "archived":
    case "locked":
    case "restricted":
    case "forbidden":
      return { status: result.status };
    case "not_found":
      return { status: "forbidden" };
    default:
      return { status: "failed" };
  }
}
