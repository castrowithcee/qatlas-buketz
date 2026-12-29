import { isMomentary, type ChatApi, type ReadState } from "./api";
import { createLoop } from "./loop";

/** What is read within this time is told at once. */
export const READ_MS = 1_000;

/** Tells the server how far the account has read, for each channel only forwards. */
export function createReads({
  api,
  onState,
  onRefused,
}: {
  api: Pick<ChatApi, "read">;
  onState: (channelId: string, state: ReadState) => void;
  onRefused: (channelId: string) => void;
}) {
  type Reading = {
    position: number;
    told: number;
    loop: ReturnType<typeof createLoop>;
  };
  const readings = new Map<string, Reading>();

  function readingOf(channelId: string): Reading {
    const reading: Reading = readings.get(channelId) ?? {
      position: 0,
      told: 0,
      loop: createLoop(async () => {
        const { position } = reading;
        if (position <= reading.told) return;
        try {
          onState(channelId, await api.read(channelId, position));
          reading.told = position;
        } catch (error) {
          if (!isMomentary(error)) {
            // Another try after joining again.
            reading.position = 0;
            onRefused(channelId);
          }
          throw error;
        }
      }),
    };
    readings.set(channelId, reading);
    return reading;
  }

  return {
    read(channelId: string, position: number) {
      const reading = readingOf(channelId);
      if (position <= reading.position) return;
      reading.position = position;
      reading.loop.request(READ_MS);
    },
    /** Now, as the tab may be closed. */
    flush() {
      for (const { loop } of readings.values())
        if (!loop.isIdle()) loop.request();
    },
  };
}
