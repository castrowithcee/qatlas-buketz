"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { OlderButton } from "@/app/_ui/older-button";
import { useOlder } from "@/app/_ui/use-older";
import type { DeliveryItem } from "./delivery";

export type DeliveryPage = { items: DeliveryItem[]; next: string | null };
export type LogActions = {
  test: (webhookId: string) => Promise<DeliveryItem | null>;
  load: (
    webhookId: string,
    after: string | null,
  ) => Promise<DeliveryPage | null>;
};

/** Waits between the looks for the result of a test, about 20 seconds in all. */
const LOOKS_MS = [1000, 2000, 3000, 5000, 10_000];

export function DeliveryLog({
  actions,
  webhookId,
  url,
  first,
}: {
  actions: LogActions;
  webhookId: string;
  url: string;
  first: DeliveryPage;
}) {
  const list = useOlder(first, (after) => actions.load(webhookId, after));
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function test() {
    setBusy(true);
    setStatus("Testnachricht wird gesendet …");
    const sent = await actions.test(webhookId).catch(() => null);
    if (!sent) {
      setStatus("Das Senden hat nicht geklappt. Lade die Seite neu.");
      return setBusy(false);
    }
    for (const wait of LOOKS_MS) {
      await new Promise((done) => setTimeout(done, wait));
      if (!alive.current) return;
      const page = await actions.load(webhookId, null).catch(() => null);
      const found = page?.items.find((item) => item.id === sent.id);
      if (found && !found.pending) {
        list.replace(found);
        setStatus(
          `Testnachricht: ${found.result.replace(/\.$/, "")}. ${found.detail}`,
        );
        return setBusy(false);
      }
    }
    setStatus(
      "Noch kein Ergebnis. Lade die Seite später neu, dann steht es im Protokoll.",
    );
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-2">
      <Button
        onClick={test}
        disabled={busy}
        className="self-start text-sm noscript:hidden"
        aria-label={`Testnachricht senden an ${url}`}
      >
        Testnachricht senden
      </Button>
      <p role="status" className="text-sm wrap-anywhere">
        {status}
      </p>
      <details>
        <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
          Protokoll
        </summary>
        <div className="flex flex-col gap-2">
          {list.items.length === 0 ? (
            <p className="text-muted text-sm">
              Noch keine Zustellung. Das Protokoll reicht 30 Tage zurück.
            </p>
          ) : (
            <ul
              aria-label={`Protokoll: ${url}`}
              className="divide-line border-line divide-y border-y"
            >
              {list.items.map((item) => (
                <li key={item.id} className="flex flex-col gap-1 py-3 text-sm">
                  <p className="flex flex-wrap justify-between gap-x-3">
                    <span className="font-semibold">{item.event}</span>
                    <span className="text-muted">{item.time}</span>
                  </p>
                  <p
                    className={`flex items-start gap-2 ${item.failed ? "text-negative" : ""}`}
                  >
                    {item.failed && (
                      <Icon name="warning" className="mt-0.5 size-4 shrink-0" />
                    )}
                    <span className="min-w-0 wrap-anywhere">{item.result}</span>
                  </p>
                  <p className="text-muted wrap-anywhere">{item.detail}</p>
                </li>
              ))}
            </ul>
          )}
          <OlderButton list={list}>Ältere laden</OlderButton>
        </div>
      </details>
    </div>
  );
}
