/** The blocks of a page do not take all connections of the browser and the server at once. */
const AT_ONCE = 3;
let running = 0;
const waiting: (() => void)[] = [];

/** Runs it once fewer than three others do. */
export async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  // Whoever ends hands its turn on.
  if (running >= AT_ONCE) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else running++;
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}
