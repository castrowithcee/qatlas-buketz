// Stands in for the reverse proxy in the stack of the tests (compose.ci.yaml): /collab/ goes to the
// service collab, everything else to the app. It only looks at the first line of a connection and
// passes on every byte as it is, so the app gets the same requests as without it. That is enough,
// because a WebSocket always has a connection of its own. All of the second address, on which HTML
// files run, goes to the port of the app for them.
import { connect, createServer } from "node:net";
import { Transform } from "node:stream";

const COLLAB = /^GET \/collab\//;
const HTML_PREVIEW = 3002;

function pass(client) {
  client.on("error", () => client.destroy());
  client.once("data", (start) => {
    client.pause();
    const [host, port] =
      client.localPort === HTML_PREVIEW
        ? ["app", HTML_PREVIEW]
        : COLLAB.test(start.toString("latin1"))
          ? ["collab", 3001]
          : ["app", 3000];
    const target = connect({ host, port, allowHalfOpen: true });
    // The app may answer an upload before it has read all of it, and then closes. The write that fails
    // then must not be faster than reading the answer, and the answer still has to get out.
    const upload = new Transform({
      transform: (chunk, _, done) => setImmediate(done, null, chunk),
    });
    target.on("error", () => {
      client.unpipe(upload);
      client.resume();
      client.end();
    });
    client.on("close", () => target.destroy());
    target.write(start);
    client.pipe(upload).pipe(target).pipe(client);
  });
}

for (const port of [3000, HTML_PREVIEW]) {
  createServer({ allowHalfOpen: true }, pass).listen(port);
}
