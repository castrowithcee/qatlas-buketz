import { execFileSync } from "node:child_process";

/** Tests start the same conversion process as the app, which loads it as a finished bundle. */
export default function setup() {
  execFileSync("npm", ["run", "--silent", "build:converter"], {
    stdio: "pipe",
  });
}
