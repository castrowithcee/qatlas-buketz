import { closePool, getPool } from "@/lib/db";
import { listen } from "@/lib/db/listen";
import { errorFields, log } from "@/lib/log";
import { createCollab } from "./server";

/**
 * Keeps connections to pages and descriptions of tasks open. It holds nothing that is not stored, so
 * it can stop any time.
 */

// Only inside the container network, the reverse proxy passes /collab/ on.
const PORT = 3001;
const ROUND_MS = 30_000;

// Hocuspocus and Yjs print what they stumble over, which can be content.
console.warn = () => {};
console.error = (...args: unknown[]) =>
  log(
    "warn",
    "collab library error",
    errorFields(args.find((arg) => arg instanceof Error)),
  );

// Without a listener a database that restarts would end the process with every connection.
getPool().on("error", (error) =>
  log("warn", "database connection lost", errorFields(error)),
);

const collab = createCollab();
// On one connection: a change that follows on the end of a right is then told after it.
const stopListening = listen(
  ["buketz_pages", "buketz_task_descriptions", "buketz_access"],
  {
    notify: (payload, channel) => {
      if (channel === "buketz_access") return collab.accessChanged(payload);
      const [id, revision] = payload.split(" ");
      if (channel === "buketz_pages") collab.pageChanged(id!, Number(revision));
      else collab.taskChanged(id!, Number(revision));
    },
    connect: () => {
      collab.accessChanged();
      collab.catchUp();
    },
  },
);
const round = setInterval(collab.catchUp, ROUND_MS);

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log("info", "collab stopping", { signal });
  clearInterval(round);
  await collab.stop();
  stopListening();
  await closePool();
  log("info", "collab stopped", { service: "collab" });
  process.exit(0);
}
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));

collab.server.listen(PORT, () =>
  log("info", "collab started", { service: "collab" }),
);
