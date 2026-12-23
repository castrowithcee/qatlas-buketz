/** Entry of the reader service and, started with "child", of its child processes. */
import { fileURLToPath } from "node:url";
import { log } from "@/lib/log";
import { runChild } from "./child";
import { createReaderServer } from "./server";

if (process.argv[2] === "child") {
  void runChild(JSON.parse(process.argv[3]!));
} else {
  const port = Number(process.env.PORT || 3000);
  createReaderServer({
    childScript: fileURLToPath(import.meta.url),
    timeoutMs: Number(process.env.READER_TIMEOUT_MS) || undefined,
  }).listen(port, () =>
    log("info", "reader started", { service: "reader", port }),
  );
  // As PID 1 the process would ignore the signal otherwise.
  process.on("SIGTERM", () => process.exit(0));
  process.on("SIGINT", () => process.exit(0));
}
