import { isMomentary } from "./api";
import { createLoop } from "./loop";

/** What is read within this time is told at once. */
export const READ_MS = 1_000;

/** Tells the server how far the account has read, for each channel or thread only forwards. */
export function createReads<State>({
  api,
  onState,
  onRefused,
}: {
  api: { read: (id: string, position: number) => Promise<State> };
  onState: (id: string, state: State) => void;
  onRefused: (id: string) => void;
}) {
  type Reading = {
    position: number;
    told: number;
    loop: ReturnType<typeof createLoop>;
  };
  const readings = new Map<string, Reading>();

  function readingOf(id: string): Reading {
    const reading: Reading = readings.get(id) ?? {
      position: 0,
      told: 0,
      loop: createLoop(async () => {
        const { position } = reading;
        if (position <= reading.told) return;
        try {
          onState(id, await api.read(id, position));
          reading.told = position;
        } catch (error) {
          if (!isMomentary(error)) {
            // Another try after joining again.
            reading.position = 0;
            onRefused(id);
          }
          throw error;
        }
      }),
    };
    readings.set(id, reading);
    return reading;
  }

  return {
    read(id: string, position: number) {
      const reading = readingOf(id);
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
