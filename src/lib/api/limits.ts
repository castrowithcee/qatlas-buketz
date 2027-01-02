import { AsyncLocalStorage } from "node:async_hooks";
import {
  consumeLimits,
  limitValues,
  secondsUntil,
  type Consumption,
  type Counter,
  type Place,
} from "@/lib/rate-limit/counting";
import { ACCOUNT_FACTOR } from "@/lib/rate-limit/values";
import type { ApiAuth } from "./auth";
import type { Endpoint } from "./contract";
import { errors, type ApiError, type LimitName } from "./errors";
import { placeFreed, waitForPlace } from "./place-line";

/**
 * The limits of a call of /api/v1. With a token it counts for the token and for all tokens of its
 * account together. With a session it counts for the app on its own, so that an agent cannot shut
 * out its human, and nothing limits how much runs at the same time.
 */

const WINDOW_SECONDS = 60;
type CounterName = Exclude<
  LimitName,
  | "concurrent"
  | "concurrent_exports"
  | "concurrent_waits"
  | "link_previews"
  | "calendar_syncs"
>;

const REFUSALS: Record<CounterName | "concurrent", string> = {
  requests: "Too many requests.",
  changes: "Too many changes.",
  search: "Too many searches.",
  exports: "Too many exports.",
  concurrent: "Too many requests at the same time.",
};
const BATCH_HINT =
  "Send many writes in one POST /api/v1/batch, which counts as one request.";

/**
 * Takes the changes a write is about to make out of their limit, 429 if they do not fit. Called
 * before the transaction of the write, and not for an answer that is already stored.
 */
export type Charge = (
  changes: number,
  /** With everything that is to follow: how long a refused caller should wait covers it. */
  due?: number,
) => Promise<void>;

type State = { name: LimitName; limit: number; left: number; reset?: number };

export type CallLimits = {
  /**
   * Counts the call itself, 429 if it does not fit. When only the calls at the same time are used up, it first
   * waits for one of them to end, as long as signal does not abort.
   */
  begin: (signal: AbortSignal) => Promise<void>;
  charge: Charge;
  /** Gives the place among the calls at the same time back, for a call that only waits from here on. */
  rest: () => Promise<void>;
  /** What the call knows about its limits by now. */
  headers: () => Record<string, string>;
  /** Ends the call. An answer that is still being sent as a download ends it afterwards. */
  end: (response: Response, signal: AbortSignal) => Promise<Response>;
};

type NamedCounter = Counter & { name: CounterName };
type NamedPlace = Place & { name: "concurrent" };

async function limitsOf(
  auth: ApiAuth,
  costs: Partial<Record<CounterName, number>>,
): Promise<{ counters: NamedCounter[]; places: NamedPlace[] }> {
  const values = await limitValues();
  const { accountId, tokenId } = auth.actor;
  const own = auth.via === "token" ? auth.limits : null;
  const counters = Object.entries(costs).flatMap(([key, cost]) => {
    const name = key as CounterName;
    const counter = (holder: string, capacity: number) => ({
      name,
      key: `${holder}:${name}`,
      capacity,
      windowSeconds: WINDOW_SECONDS,
      cost,
    });
    if (!own) {
      const capacity = name === "requests" ? values.appRequests : values[name];
      return [counter(`app:${accountId}`, capacity)];
    }
    const tighter =
      name === "requests" || name === "changes" ? own[name] : null;
    return [
      counter(`token:${tokenId}`, Math.min(values[name], tighter ?? Infinity)),
      counter(`account:${accountId}`, values[name] * ACCOUNT_FACTOR),
    ];
  });
  const places: NamedPlace[] = own
    ? [
        {
          name: "concurrent",
          key: `token:${tokenId}:concurrent`,
          capacity: Math.min(values.concurrent, own.concurrent ?? Infinity),
        },
        {
          name: "concurrent",
          key: `account:${accountId}:concurrent`,
          capacity: values.concurrent * ACCOUNT_FACTOR,
        },
      ]
    : [];
  return { counters, places };
}

/** Per name the state of what is used up first, the token or its account. */
function tightest(
  { available, free }: Consumption,
  counters: NamedCounter[],
  places: NamedPlace[],
): State[] {
  const states = [
    ...counters.map((counter, index): State => {
      const left = available[index]!;
      return {
        name: counter.name,
        limit: counter.capacity,
        left: Math.floor(left + 1e-6),
        reset: Math.ceil(secondsUntil(counter, left, counter.capacity)),
      };
    }),
    ...places.map((place, index): State => ({
      name: place.name,
      limit: place.capacity,
      left: free[index]!,
    })),
  ];
  const found = new Map<LimitName, State>();
  for (const state of states) {
    const other = found.get(state.name);
    if (
      !other ||
      state.left < other.left ||
      (state.left === other.left && state.limit < other.limit)
    ) {
      found.set(state.name, state);
    }
  }
  return [...found.values()];
}

/** The refusal of the limit that takes longest. */
function refusal(
  { available, free }: Consumption,
  counters: NamedCounter[],
  places: NamedPlace[],
  due: number | undefined,
  batchable: boolean,
): ApiError {
  const waits = [
    ...counters.flatMap((counter, index) => {
      const left = available[index]!;
      return secondsUntil(counter, left, counter.cost) > 0
        ? [
            {
              name: counter.name,
              value: counter.capacity,
              seconds: secondsUntil(counter, left, due ?? counter.cost),
            },
          ]
        : [];
    }),
    // Nobody knows when one of them ends.
    ...places.flatMap(({ name, capacity }, index) =>
      free[index] === 0 ? [{ name, value: capacity, seconds: 1 }] : [],
    ),
  ];
  const { name, value, seconds } = waits.reduce((longest, wait) =>
    wait.seconds > longest.seconds ? wait : longest,
  );
  return errors.rateLimited(
    seconds,
    { name, value },
    REFUSALS[name],
    name === "requests" && batchable ? BATCH_HINT : undefined,
  );
}

/** Whether a refused call would fit into every counter, so that only a place is missing. */
const lacksOnlyPlace = (
  { allowed, available }: Consumption,
  counters: NamedCounter[],
) =>
  !allowed &&
  counters.every(
    ({ cost, capacity }, index) =>
      available[index]! + 1e-6 >= Math.min(cost, capacity),
  );

/** Counts requests that call nothing of the API, such as those to the MCP endpoint, 429 if they do not fit. */
export async function countRequests(
  auth: ApiAuth,
  requests: number,
): Promise<void> {
  if (requests <= 0) return;
  const { counters } = await limitsOf(auth, { requests });
  const consumed = await consumeLimits(counters);
  if (!consumed.allowed)
    throw refusal(consumed, counters, [], undefined, false);
}

export function callLimits(
  auth: ApiAuth,
  endpoint: Endpoint | undefined,
  writes: boolean,
): CallLimits {
  const states = new Map<LimitName, State>();
  /** Only while the call holds a place. */
  let release: (() => Promise<void>) | undefined;
  const batchable = endpoint?.batch !== undefined;

  /** All or nothing, so a refused attempt can be repeated. */
  const take = async (counters: NamedCounter[], places: NamedPlace[] = []) => {
    const consumed = await consumeLimits(counters, places);
    if (consumed.allowed && places.length > 0) {
      release = async () => {
        await consumed.release();
        placeFreed(places[0]!.key);
      };
    }
    for (const state of tightest(consumed, counters, places)) {
      states.set(state.name, state);
    }
    return consumed;
  };

  return {
    begin: async (signal) => {
      const { counters, places } = await limitsOf(auth, {
        requests: 1,
        ...(endpoint?.limit ? { [endpoint.limit]: 1 } : {}),
        // Only to tell what is left.
        ...(writes ? { changes: 0 } : {}),
      });
      let consumed = await take(counters, places);
      if (places.length > 0 && lacksOnlyPlace(consumed, counters)) {
        await waitForPlace(places[0]!.key, signal, async () => {
          consumed = await take(counters, places);
          return !lacksOnlyPlace(consumed, counters);
        });
      }
      if (!consumed.allowed) {
        throw refusal(consumed, counters, places, undefined, batchable);
      }
    },
    charge: async (changes, due) => {
      const { counters } = await limitsOf(auth, { changes });
      const consumed = await take(counters);
      if (!consumed.allowed) {
        throw refusal(consumed, counters, [], due, batchable);
      }
    },
    rest: async () => {
      await release?.();
      release = undefined;
    },
    headers: () => limitHeaders([...states.values()]),
    end: async (response, signal) => {
      if (!release) return response;
      if (
        (endpoint?.responses[200] === "binary" || endpoint?.streamed) &&
        response.body &&
        !signal.aborted
      ) {
        signal.addEventListener("abort", release, { once: true });
        return afterBody(response, release);
      }
      await release();
      return response;
    },
  };
}

/** The fields of draft-ietf-httpapi-ratelimit-headers. */
function limitHeaders(states: State[]): Record<string, string> {
  if (states.length === 0) return {};
  return {
    "RateLimit-Policy": states
      .map(({ name, limit }) =>
        name === "concurrent"
          ? `"${name}";q=${limit};qu="concurrent-requests"`
          : `"${name}";q=${limit};w=${WINDOW_SECONDS}`,
      )
      .join(", "),
    RateLimit: states
      .map(
        ({ name, left, reset }) =>
          `"${name}";r=${left}${reset === undefined ? "" : `;t=${reset}`}`,
      )
      .join(", "),
  };
}

/** The same answer, with done once its body has been sent or nobody wants it any more. */
function afterBody(response: Response, done: () => Promise<void>): Response {
  const reader = response.body!.getReader();
  // The server reads after the handler has returned, but the content still belongs to its caller.
  const inContext = AsyncLocalStorage.snapshot();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done: over, value } = await inContext(() => reader.read());
          if (!over) return controller.enqueue(value);
        } catch (error) {
          await done();
          throw error;
        }
        await done();
        controller.close();
      },
      async cancel(reason) {
        await done();
        await reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
