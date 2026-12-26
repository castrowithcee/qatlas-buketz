import { signedSessionHash } from "@/lib/auth/session-cookie";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import { errorFields, log } from "@/lib/log";
import { clientIp, NO_TRUSTED_IP } from ".";
import { consumeLimits, limitValues, secondsUntil } from "./counting";
import { memoryLimit, remember } from "./memory";

/**
 * The limits outside apiRoute: of accounts in the app itself, and of whoever is not known, who
 * counts by address. All values are per minute.
 */

const WINDOW_SECONDS = 60;
/** Enough for a whole office behind one address. */
export const ADDRESS_REQUESTS = 600;
/** All requests without a trustworthy address share it. */
export const UNTRUSTED_REQUESTS = 3_000;
/** Views of pages of public apps. */
export const PUBLIC_APP_VIEWS = 300;
/** What the blocks of these pages load, about twenty requests for each view. */
export const PUBLIC_APP_REQUESTS = 20 * PUBLIC_APP_VIEWS;
/** What a session asks before and for its connections to open pages. */
export const SESSION_CHECKS = 300;
/** Enough to start files again and again. A script can also load its own page anew. */
export const HTML_RUNS = 60;
/** Where the container checks itself, see the healthcheck of the app in compose.yaml. */
const LOOPBACK = "127.0.0.1";

/** A refused caller waits until this many fit again, about a page with what it loads. */
const ROOM = 60;
const ANSWER_MS = 2_000;

export type Refusal = { seconds: number; capacity: number };
type Limit = { key: string; capacity: number };

function addressLimit(headers: Headers, requests = ADDRESS_REQUESTS): Limit {
  const ip = clientIp(headers);
  return {
    key: `address:${ip}:requests`,
    capacity:
      ip === NO_TRUSTED_IP
        ? (requests * UNTRUSTED_REQUESTS) / ADDRESS_REQUESTS
        : requests,
  };
}

/** For connections of guests of boards. A session of the app changes nothing about it. */
export function guestConnectLimit(headers: Headers): Limit {
  const { key, capacity } = addressLimit(headers, GUEST_LIMITS.addressConnects);
  return { key: `guest:${key}`, capacity };
}

/** Per session, but only of a cookie that this app has signed. Otherwise per address. */
export function sessionOrAddressLimit(headers: Headers): Limit {
  const session = signedSessionHash(headers);
  return session
    ? { key: `session:${session}:checks`, capacity: SESSION_CHECKS }
    : addressLimit(headers);
}

/** Until when a refusal holds, so that whoever does not wait costs the database nothing. */
const refusedUntil = new Map<string, number>();

/** Null if the request fits, or if it could not be counted: that alone must stop nobody. */
async function count(limit: () => Promise<Limit>): Promise<Refusal | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      reject,
      ANSWER_MS,
      new DOMException("no answer in time", "TimeoutError"),
    );
  });
  try {
    return await Promise.race([limit().then(countNow), late]);
  } catch (error) {
    log("warn", "request not counted", errorFields(error));
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function countNow({ key, capacity }: Limit): Promise<Refusal | null> {
  const left = ((refusedUntil.get(key) ?? 0) - performance.now()) / 1000;
  if (left > 0) return { seconds: left, capacity };
  const counter = { key, capacity, windowSeconds: WINDOW_SECONDS, cost: 1 };
  const { allowed, available } = await consumeLimits([counter]);
  if (allowed) return null;
  const seconds = secondsUntil(counter, available[0]!, ROOM);
  remember(refusedUntil, key, performance.now() + seconds * 1000);
  return { seconds, capacity };
}

/** Together with what the account calls of the API with its session, see src/lib/api/limits.ts. */
export const countAppRequest = (accountId: string) =>
  count(async () => ({
    key: `app:${accountId}:requests`,
    capacity: (await limitValues()).appRequests,
  }));

/** Of the account that started the file. Apart from the rest, so that no script in it takes the app from the account. */
export const countHtmlRun = (accountId: string) =>
  count(async () => ({
    key: `html-run:${accountId}:requests`,
    capacity: HTML_RUNS,
  }));

const ownChecks = memoryLimit(WINDOW_SECONDS);

/** For requests nobody is known for. */
export async function countAddress(headers: Headers): Promise<Refusal | null> {
  // Neither the database nor the load of others may make the container look broken.
  if (clientIp(headers) === LOOPBACK) {
    const seconds = ownChecks(LOOPBACK, ADDRESS_REQUESTS);
    return seconds > 0 ? { seconds, capacity: ADDRESS_REQUESTS } : null;
  }
  return count(async () => addressLimit(headers));
}

/**
 * For what is public to everybody with the link, whoever asks. Apart from countAddress, so that many
 * readers behind one address leave it its way to the sign-in.
 */
export const countPublicRequest = (headers: Headers) =>
  count(async () => {
    const { key, capacity } = addressLimit(headers);
    return { key: `public:${key}`, capacity };
  });

/** Pages of public apps and what they load, apart from each other: a page has to load all of its blocks. */
export const countPublicAppView = (headers: Headers) =>
  count(async () => {
    const { key, capacity } = addressLimit(headers, PUBLIC_APP_VIEWS);
    return { key: `public-app:${key}`, capacity };
  });
export const countPublicAppData = (headers: Headers) =>
  count(async () => {
    const { key, capacity } = addressLimit(headers, PUBLIC_APP_REQUESTS);
    return { key: `public-app-data:${key}`, capacity };
  });

/** For guests of boards, apart from the others, see GUEST_LIMITS. */
export const countGuestRequest = (headers: Headers) =>
  count(async () => {
    const { key, capacity } = addressLimit(
      headers,
      GUEST_LIMITS.addressRequests,
    );
    return { key: `guest:${key}`, capacity };
  });

export const countSessionCheck = (headers: Headers) =>
  count(async () => sessionOrAddressLimit(headers));
