/**
 * The fetcher service: the only part of Qatlas One that talks to foreign web servers. It holds no
 * secrets and reaches neither database nor storage.
 */
import { errorFields, log } from "@/lib/log";
import { FETCHER_PORT } from "@/lib/link-previews/protocol";
import { parseExceptions } from "./address";
import { DEFAULT_OPTIONS } from "./preview";
import { createFetcherServer } from "./server";

// The default handler would print messages, which can hold addresses.
process.on("uncaughtException", (error) => {
  log("error", "fetcher crashed", errorFields(error));
  process.exit(1);
});

const exceptions = parseExceptions(process.env.FETCHER_TEST_ALLOW);
if (exceptions.size > 0) {
  log("warn", "FETCHER_TEST_ALLOW is set: address checks are off for these", {
    targets: [...exceptions],
    service: "fetcher",
  });
}
const server = createFetcherServer({ ...DEFAULT_OPTIONS, exceptions });
server.listen(FETCHER_PORT, "0.0.0.0", () =>
  log("info", "fetcher started", { service: "fetcher" }),
);
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
