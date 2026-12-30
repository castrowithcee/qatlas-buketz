import type { Refusal } from "./clients";

const page = (seconds: number) => `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${seconds}">
<title>Zu viele Anfragen – Qatlas One</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100dvh; display: grid; place-content: center; font: 1rem/1.5 system-ui, sans-serif; }
main { max-width: 26rem; padding: 1.5rem; }
h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
p { margin: 0; }
</style>
</head>
<body>
<main>
<h1>Zu viele Anfragen</h1>
<p>Gerade kamen sehr viele Anfragen auf einmal. Diese Seite lädt in ${seconds === 1 ? "einer Sekunde" : `${seconds} Sekunden`} von selbst neu.</p>
</main>
</body>
</html>
`;

/** The answer beyond a limit: a page that loads again by itself for a browser, JSON for all others. */
export function tooManyRequests(
  headers: Headers,
  { seconds }: Refusal,
): Response {
  const wait = Math.max(1, Math.ceil(seconds));
  const init = {
    status: 429,
    headers: {
      "Retry-After": String(wait),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  };
  if (!headers.get("accept")?.includes("text/html")) {
    return Response.json({ error: "rate_limited", retryAfter: wait }, init);
  }
  const response = new Response(page(wait), init);
  response.headers.set("Content-Type", "text/html; charset=utf-8");
  response.headers.set(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  );
  return response;
}
