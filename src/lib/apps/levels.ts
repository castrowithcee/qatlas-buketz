/** edit: may also change what the app marks as editable. */
export const APP_LEVELS = ["view", "edit"] as const;
export type AppLevel = (typeof APP_LEVELS)[number];
