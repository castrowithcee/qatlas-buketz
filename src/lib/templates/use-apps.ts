import type { PoolClient } from "pg";
import { createBaseApp } from "@/lib/apps";
import { loadAppSource } from "@/lib/apps/source";
import type { Actor } from "@/lib/auth/actor";
import { knownSymbol } from "@/lib/symbols/library";
import { appWithoutGaps } from "./app-structure";
import { withIds } from "./base-structure";
import type { AppPart } from "./parts";
import type { Omitted } from "./rules";

/**
 * Makes the apps of a template over a base that is new, once everything that they name is there. None of them is
 * published or has an address, and nobody has access.
 */
export async function addApps(
  {
    client,
    actor,
    baseId,
    ids,
    gone,
    omitted,
  }: {
    client: PoolClient;
    actor: Actor;
    baseId: string;
    /** By the ids in the template those in the base. */
    ids: ReadonlyMap<string, string>;
    /** Fields that came as texts, by their ids in the template. */
    gone: ReadonlySet<string>;
    omitted: Omitted[];
  },
  apps: AppPart[],
): Promise<void> {
  const texts = new Set(Array.from(gone, (id) => ids.get(id) ?? id));
  for (const { title: name, description, symbol, app: before } of apps) {
    const app = withIds(before, ids);
    const source = await loadAppSource(client, baseId, null, [app]);
    const kept = appWithoutGaps({ name, app }, source, texts);
    const made =
      kept.app &&
      (await createBaseApp(actor, baseId, {
        ...{ name, description, document: kept.app },
        icon: knownSymbol(symbol?.icon ?? null),
        color: symbol?.color ?? null,
      }));
    if (made && made.status !== "created") {
      omitted.push({ kind: "app", name });
    } else omitted.push(...kept.omitted);
  }
}
