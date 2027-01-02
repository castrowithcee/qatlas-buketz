import { useEffect, useState } from "react";
import { ConnectionBanner } from "../live-place";
import { SLOW_AFTER_MS } from "../save-state";
import { isListening } from "./kept-pages";

/** Says that what is shown is from an earlier visit, once it takes long to be replaced. */
export function LateNotice() {
  const [late, setLate] = useState<"ok" | "offline" | null>(null);
  useEffect(() => {
    const timer = setTimeout(
      () => setLate(isListening() ? "ok" : "offline"),
      SLOW_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, []);
  return late && <ConnectionBanner connection={late} isSlow />;
}
