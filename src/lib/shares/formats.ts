/** What a shared page can be read as. Without imports, for the contract of the API. */
export const SHARED_CONTENT_FORMATS = ["markdown", "html"] as const;
export type SharedContentFormat = (typeof SHARED_CONTENT_FORMATS)[number];
