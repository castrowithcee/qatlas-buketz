interface Text {
  title: string;
  text: string;
  license?: boolean;
}

export interface Entry {
  name: string;
  version: string;
  license: string;
  source: string;
  texts: Text[];
}

export function isAllowed(expression: string): boolean;
export function packageEntry(
  dir: string,
  overrides?: Record<string, object>,
): Entry;
export function problems(entries: Entry[]): string[];
export function bundledDirs(metafile: {
  inputs: Record<string, unknown>;
}): string[];
export function readApkDatabase(content: string): {
  name: string;
  version: string;
  license: string;
  url: string;
  origin: string;
  commit: string;
}[];
export function standardTexts(
  entries: Pick<Entry, "name" | "license">[],
): Text[];
export function render(entries: Entry[], standard?: Text[]): string;
