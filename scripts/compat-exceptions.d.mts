export type ApiException = {
  operation: string;
  change: string;
  reason: string;
};
export type SampleException = { sample: string; reason: string };
export type Exceptions = { api: ApiException[]; samples: SampleException[] };
export function parseExceptions(text: string, version: string): Exceptions;
export function readExceptions(root: string): Exceptions;
