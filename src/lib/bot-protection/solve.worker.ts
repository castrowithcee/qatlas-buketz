import type { AltchaChallenge } from "./challenge";
import { solveBotChallenge } from "./solve";

self.onmessage = async ({ data }: MessageEvent<AltchaChallenge>) => {
  // A rejection would not reach the page.
  self.postMessage(await solveBotChallenge(data).catch(() => null));
};
