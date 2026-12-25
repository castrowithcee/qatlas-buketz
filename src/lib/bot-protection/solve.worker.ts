import type { BotChallenge } from "./challenge";
import { solveBotChallenge } from "./solve";

self.onmessage = async ({ data }: MessageEvent<BotChallenge>) => {
  // A rejection would not reach the page.
  self.postMessage(await solveBotChallenge(data).catch(() => null));
};
