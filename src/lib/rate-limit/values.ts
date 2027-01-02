import { z } from "zod";

/** How much the API and the app take. Safe for the browser. */
export type LimitValues = {
  /** Per minute and token, like every value here but concurrent and appRequests. */
  requests: number;
  /** Objects created, changed or deleted. */
  changes: number;
  /** Requests of a token at the same time. */
  concurrent: number;
  /** Counted as requests as well. */
  search: number;
  /** Counted as requests as well. */
  exports: number;
  /** Per minute and account in the app itself, that is with a session. */
  appRequests: number;
};

/** All tokens of an account together get this many times what one of them gets. */
export const ACCOUNT_FACTOR = 3;

export const DEFAULT_LIMIT_VALUES: LimitValues = {
  requests: 600,
  changes: 6000,
  concurrent: 50,
  search: 120,
  exports: 30,
  appRequests: 1200,
};

/** The lower ones keep an instance usable, so that nobody can lock everybody out of the app. */
export const LIMIT_BOUNDS: Record<
  keyof LimitValues,
  { min: number; max: number }
> = {
  requests: { min: 60, max: 100_000 },
  changes: { min: 100, max: 1_000_000 },
  concurrent: { min: 1, max: 1000 },
  search: { min: 10, max: 10_000 },
  exports: { min: 1, max: 1000 },
  appRequests: { min: 300, max: 100_000 },
};

const bounded = ({ min, max }: { min: number; max: number }) =>
  z.int().min(min).max(max);
export const limitValuesSchema = z.strictObject({
  requests: bounded(LIMIT_BOUNDS.requests),
  changes: bounded(LIMIT_BOUNDS.changes),
  concurrent: bounded(LIMIT_BOUNDS.concurrent),
  search: bounded(LIMIT_BOUNDS.search),
  exports: bounded(LIMIT_BOUNDS.exports),
  appRequests: bounded(LIMIT_BOUNDS.appRequests),
});

/** What a token may be limited to. Null: the value of the instance, which also caps the others. */
export type TokenLimits = {
  requests: number | null;
  changes: number | null;
  concurrent: number | null;
};
export const NO_TOKEN_LIMITS: TokenLimits = {
  requests: null,
  changes: null,
  concurrent: null,
};

const tokenLimit = (name: keyof TokenLimits) =>
  bounded({ min: 1, max: LIMIT_BOUNDS[name].max }).nullable();
export const tokenLimitsSchema = z.strictObject({
  requests: tokenLimit("requests"),
  changes: tokenLimit("changes"),
  concurrent: tokenLimit("concurrent"),
});
