// Stands in for the reverse proxy in the stack of the tests (compose.ci.yaml): /collab/ goes to the
// service collab, everything else to the app. It only looks at the first line of a connection and
// passes on every byte as it is, so the app gets the same requests as without it. That is enough,
// because a WebSocket always has a connection of its own.
import { connect, createServer } from "node:net";

const COLLAB = /^GET \/collab\//;

createServer({ allowHalfOpen: true }, (client) => {
  client.on("error", () => client.destroy());
  client.once("data", (start) => {
    client.pause();
    const [host, port] = COLLAB.test(start.toString("latin1"))
      ? ["collab", 3001]
      : ["app", 3000];
    const target = connect({ host, port, allowHalfOpen: true });
    target.on("error", () => client.destroy());
    client.on("close", () => target.destroy());
    target.write(start);
    client.pipe(target).pipe(client);
  });
}).listen(3000);
