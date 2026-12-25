export function fetchChecked(
  sha256: string,
  url: string,
  options?: {
    get?: (url: string, init: RequestInit) => Promise<Response>;
    wait?: (ms: number) => Promise<unknown>;
    report?: (line: string) => void;
  },
): Promise<Buffer>;
