import { AsyncLocalStorage } from "node:async_hooks";

export type ServerSentEvent = { event: string; id?: string; data: object };

function encode({ event, id, data }: ServerSentEvent): string {
  return `event: ${event}\n${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`;
}

/**
 * A text/event-stream answer. The next batch is asked for only when the client has taken the one
 * before, so nothing waits in memory for a slow client while its rights may change.
 */
export function eventStreamResponse<T>(
  follow: (signal: AbortSignal) => AsyncGenerator<T[]>,
  toEvent: (item: T) => ServerSentEvent,
): Response {
  const left = new AbortController();
  const batches = follow(left.signal);
  const encoder = new TextEncoder();
  // The server asks for the batches after the request, but they are still read for its caller.
  const inContext = AsyncLocalStorage.snapshot();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await inContext(() => batches.next());
        // The client may have left while waiting, the stream is closed then.
        if (left.signal.aborted) return;
        if (done) controller.close();
        else {
          controller.enqueue(
            encoder.encode(value.map((item) => encode(toEvent(item))).join("")),
          );
        }
      },
      async cancel() {
        left.abort();
        await batches.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // Reverse proxies like nginx would hold events back otherwise.
      "X-Accel-Buffering": "no",
    },
  });
}
