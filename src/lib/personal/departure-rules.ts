/** Without server code, so client components can use it too. */

/** For how many days a personal area may stay after its owner has left. As in app.inspection_setting. */
export const DEPARTURE_DAYS = [7, 30, 60, 90] as const;
export type DepartureDays = (typeof DEPARTURE_DAYS)[number];

export const isDepartureDays = (value: unknown): value is DepartureDays =>
  (DEPARTURE_DAYS as readonly unknown[]).includes(value);
