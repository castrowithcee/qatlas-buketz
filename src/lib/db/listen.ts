import { Client } from "pg";
import { errorFields, log } from "@/lib/log";
import { readDbConfig } from "./index";

const RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;

/**
 * Listens on notification channels over a connection of its own, outside the pool, and keeps
 * reconnecting. onConnect runs after every connect, the first included: notifications sent while
 * there was no connection are lost, so the caller has to look for itself then. Notifications arrive
 * in the order of their commits, also those of different channels. Returns how to stop.
 */
export function listen(
  channels: string | string[],
  on: {
    notify: (payload: string, channel: string) => void;
    connect: () => void;
  },
): () => void {
  let client: Client | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let failures = 0;

  async function connect(): Promise<void> {
    const current = new Client({
      ...readDbConfig(),
      connectionTimeoutMillis: 5_000,
      keepAlive: true,
    });
    client = current;
    let lost = false;
    const retry = (error?: unknown) => {
      if (lost || stopped) return;
      lost = true;
      current.end().catch(() => {});
      if (failures === 0) {
        log("warn", "database listener lost", errorFields(error));
      }
      timer = setTimeout(
        () => void connect(),
        Math.min(RETRY_MS * 2 ** failures, MAX_RETRY_MS),
      );
      failures += 1;
    };
    // Stays attached after the loss: an error without a listener would end the process.
    current.on("error", retry);
    current.on("end", () => retry());
    current.on("notification", ({ payload, channel }) =>
      on.notify(payload ?? "", channel),
    );
    try {
      await current.connect();
      await current.query(
        [channels]
          .flat()
          .map((name) => `LISTEN ${current.escapeIdentifier(name)}`)
          .join("; "),
      );
      failures = 0;
      on.connect();
    } catch (error) {
      retry(error);
    }
  }

  void connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    client?.end().catch(() => {});
  };
}
