import { useCallback, useEffect, useRef, useState } from "react";

/**
 * What a block of a page shows of a base, loaded anew with every other `load` and `round`. What was there stays until
 * the answer. hidden: the account does not see the base.
 */
export function useShown<T>(
  load: (signal: AbortSignal) => Promise<T | null>,
  round: number,
) {
  const [answer, setAnswer] = useState<T | null>(null);
  const [problem, setProblem] = useState<"hidden" | "failed" | null>(null);
  const loading = useRef<AbortController>(null);
  const reload = useCallback(() => {
    loading.current?.abort();
    const control = new AbortController();
    loading.current = control;
    load(control.signal).then(
      (found) => {
        if (control.signal.aborted) return;
        setAnswer(found);
        setProblem(found ? null : "hidden");
      },
      () => {
        if (!control.signal.aborted) setProblem("failed");
      },
    );
  }, [load]);
  useEffect(() => reload(), [reload, round]);
  useEffect(() => () => loading.current?.abort(), []);
  return { answer, problem, reload };
}
