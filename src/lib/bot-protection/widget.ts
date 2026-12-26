import { TURNSTILE_ORIGIN, type TurnstileChallenge } from "./challenge";

/** The widget of Cloudflare Turnstile. Its script is loaded with the first one, so that no other page asks Cloudflare. */

const SCRIPT = `${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit`;
/** So long Cloudflare may take while nobody has to do anything. */
export const PATIENCE_MS = 10_000;
/** What the widget needs at least, unless it is the compact one. */
const FLEXIBLE_WIDTH = 300;

export type WidgetProblem =
  /** The script or the frame is kept from loading, by the browser, its extensions or the network. */
  | "blocked"
  | "silent"
  | "site_key"
  /** The widget is not for the address of this page. */
  | "hostname"
  /** Not solved, or not in time. */
  | "failed";
export class WidgetError extends Error {
  constructor(readonly problem: WidgetProblem) {
    super(`No token of Turnstile: ${problem}`);
  }
}

/** https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/ */
const problemOf = (code: string): WidgetProblem =>
  /^(110100|110110|400020|400070)$/.test(code)
    ? "site_key"
    : /^(110200|400021)$/.test(code)
      ? "hostname"
      : code === "200500"
        ? "blocked"
        : "failed";

type Turnstile = {
  render: (
    box: HTMLElement,
    options: Record<string, unknown>,
  ) => string | null | undefined;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let script: Promise<Turnstile> | null = null;
const loadScript = () =>
  (script ??= new Promise<Turnstile>((resolve, reject) => {
    const element = document.createElement("script");
    const fail = () => {
      // Another try loads it again.
      script = null;
      element.remove();
      reject(new WidgetError("blocked"));
    };
    element.src = SCRIPT;
    element.async = true;
    // An extension may have put something empty in its place.
    element.onload = () =>
      window.turnstile ? resolve(window.turnstile) : fail();
    element.onerror = fail;
    document.head.append(element);
  }));

/** The scheme that is chosen for the page and not only that of the device. */
function themeOf(box: HTMLElement) {
  const scheme = getComputedStyle(box).colorScheme;
  return scheme === "light" || scheme === "dark" ? scheme : "auto";
}

/**
 * The token of a widget in this element, which shows something only when a person has to do something. Fails with a
 * WidgetError, or with the reason of the signal. Afterwards nothing of it is left.
 */
export function solveTurnstile(
  { siteKey, action }: Pick<TurnstileChallenge, "siteKey" | "action">,
  box: HTMLElement,
  {
    onAsk,
    signal,
  }: {
    /** Whether a person has to do something in the widget now. There is no time limit of this page for that. */
    onAsk: (isAsking: boolean) => void;
    signal: AbortSignal;
  },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const holder = document.createElement("div");
    let id: string | null | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let isOver = false;

    function clear() {
      // The focus would be lost with the frame.
      if (holder.contains(document.activeElement)) box.focus();
      try {
        if (id) window.turnstile?.remove(id);
      } finally {
        holder.remove();
      }
    }
    function end(settle: () => void) {
      if (isOver) return;
      isOver = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      document.removeEventListener("securitypolicyviolation", refuse);
      settle();
      onAsk(false);
      clear();
    }
    const fail = (problem: WidgetProblem) =>
      end(() => reject(new WidgetError(problem)));
    const stop = () => end(() => reject(signal.reason));
    // After a navigation within a page that was opened without the widget. It would not notice itself.
    function refuse({ blockedURI }: SecurityPolicyViolationEvent) {
      if (blockedURI.startsWith(TURNSTILE_ORIGIN)) fail("blocked");
    }
    function wait() {
      clearTimeout(timer);
      timer = setTimeout(() => fail("silent"), PATIENCE_MS);
    }

    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", stop);
    document.addEventListener("securitypolicyviolation", refuse);
    wait();
    box.append(holder);
    loadScript().then(
      (turnstile) => {
        if (isOver) return;
        try {
          id = turnstile.render(holder, {
            ...{ sitekey: siteKey, action },
            language: document.documentElement.lang || "auto",
            theme: themeOf(box),
            size: box.clientWidth < FLEXIBLE_WIDTH ? "compact" : "flexible",
            appearance: "interaction-only",
            // The token goes to the server at once, and what comes after a failure is up to the caller.
            "response-field": false,
            ...{ retry: "never", "refresh-expired": "never" },
            "refresh-timeout": "never",
            callback: (token: string) => end(() => resolve(token)),
            "error-callback": (code: unknown) => {
              fail(problemOf(String(code)));
              // Otherwise Cloudflare reports it to the console.
              return true;
            },
            "timeout-callback": () => fail("failed"),
            "unsupported-callback": () => fail("failed"),
            "before-interactive-callback": () => {
              if (isOver) return;
              clearTimeout(timer);
              onAsk(true);
            },
            "after-interactive-callback": () => {
              if (!isOver) wait();
            },
          });
        } catch {
          // Cloudflare throws for a key that cannot be one.
          return fail("site_key");
        }
        if (isOver) clear();
      },
      (error: unknown) => end(() => reject(error)),
    );
  });
}
