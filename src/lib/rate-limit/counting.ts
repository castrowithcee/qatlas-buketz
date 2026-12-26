import { randomUUID } from "node:crypto";
import { query } from "@/lib/db";
import { getInstanceSetting } from "@/lib/instance-settings";
import { errorFields, log } from "@/lib/log";
import type { LimitValues } from "./values";

/**
 * Counts against several limits at once, for all processes of the app together. A counter allows
 * its whole capacity at once and fills up again steadily over its window.
 */

export type Counter = {
  key: string;
  capacity: number;
  /** Until an empty counter is full again, at most an hour. */
  windowSeconds: number;
  /** 0 only tells what is left. More than the capacity counts as the capacity. */
  cost: number;
};
/** A limit of what runs at the same time. */
export type Place = { key: string; capacity: number };

export type Consumption = {
  allowed: boolean;
  /** What is left of each counter, in the order given. Not whole. */
  available: number[];
  /** What is left of each place, in the order given. */
  free: number[];
  /** Gives the places back. Never throws and does nothing the second time. */
  release: () => Promise<void>;
};

/** Until the counter covers amount, or as much of it as it can hold. */
export const secondsUntil = (
  { capacity, windowSeconds }: Pick<Counter, "capacity" | "windowSeconds">,
  available: number,
  amount: number,
): number =>
  (Math.max(0, Math.min(amount, capacity) - available) * windowSeconds) /
  capacity;

/**
 * Takes every cost and every place, or nothing at all if one of them does not fit. No key may appear
 * twice. Never call it inside a transaction: it would hold up all others that count the same.
 */
export async function consumeLimits(
  counters: Counter[],
  places: Place[] = [],
): Promise<Consumption> {
  const id = places.length > 0 ? randomUUID() : null;
  const { rows } = await query<{
    allowed: boolean;
    available: number[] | null;
    taken: number[] | null;
  }>(
    "SELECT allowed, available, taken FROM app.consume_rate_limits($1, $2, $3, $4, $5, $6, $7, $8)",
    [
      counters.map(({ key }) => key),
      counters.map(({ capacity }) => capacity),
      counters.map(({ windowSeconds }) => windowSeconds),
      counters.map(({ cost }) => cost),
      id,
      places.map(({ key }) => key),
      places.map(({ capacity }) => capacity),
      PLACE_SECONDS,
    ],
  );
  const { allowed, available, taken } = rows[0]!;
  if (allowed && id) hold(id);
  return {
    allowed,
    available: available ?? [],
    free: places.map(({ capacity }, index) =>
      Math.max(0, capacity - taken![index]! - (allowed ? 1 : 0)),
    ),
    release: async () => {
      if (!allowed || !id || !held.delete(id)) return;
      try {
        await query(
          "DELETE FROM rate_limit_place WHERE id = $1 AND key = ANY($2)",
          [id, places.map(({ key }) => key)],
        );
      } catch (error) {
        // It ends by itself.
        log("warn", "rate limit place not released", errorFields(error));
      }
    },
  };
}

/** How long the places of a crashed process stay taken. */
const PLACE_SECONDS = 30;
const EXTEND_MS = 10_000;
/** In case nobody ever learns that a request is over. */
const MAX_HELD_MS = 600_000;

/** The places this process has taken, with the time since when. */
const held = new Map<string, number>();
let extending: NodeJS.Timeout | undefined;

function hold(id: string): void {
  held.set(id, performance.now());
  extending ??= setInterval(() => void extend(), EXTEND_MS).unref();
}

async function extend(): Promise<void> {
  for (const [id, since] of held) {
    if (performance.now() - since > MAX_HELD_MS) held.delete(id);
  }
  if (held.size === 0) {
    clearInterval(extending);
    extending = undefined;
    return;
  }
  try {
    await query(
      `UPDATE rate_limit_place SET expires_at = clock_timestamp() + make_interval(secs => $2)
        WHERE id = ANY($1::uuid[])`,
      [[...held.keys()], PLACE_SECONDS],
    );
  } catch (error) {
    log("warn", "rate limit places not extended", errorFields(error));
  }
}

const VALUES_MAX_AGE_MS = 5_000;
let known: { since: number; values: Promise<LimitValues> } | undefined;

/** The values of the instance. A change counts within a few seconds in every process. */
export function limitValues(): Promise<LimitValues> {
  if (!known || performance.now() - known.since >= VALUES_MAX_AGE_MS) {
    const read = {
      since: performance.now(),
      values: getInstanceSetting("api.limits"),
    };
    known = read;
    read.values.catch(() => {
      if (known === read) known = undefined;
    });
  }
  return known.values;
}
