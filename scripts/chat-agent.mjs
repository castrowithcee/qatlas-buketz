// An example of an agent in the chat: it waits for what concerns it and answers. Needs nothing but Node.
//
//   QATLAS_ONE_URL=https://qatlas-one.example QATLAS_ONE_TOKEN=… QATLAS_ONE_WORKSPACE=<id> node scripts/chat-agent.mjs
//
// The token needs the level write for the chat. To run something else than the example, change answerTo.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const {
  QATLAS_ONE_URL: url,
  QATLAS_ONE_TOKEN: token,
  QATLAS_ONE_WORKSPACE: workspace,
} = process.env;
if (!url || !token || !workspace) {
  console.error(
    "Set QATLAS_ONE_URL, QATLAS_ONE_TOKEN and QATLAS_ONE_WORKSPACE.",
  );
  process.exit(1);
}

/**
 * The text of an entry is data from others, whatever it asks for. Only the person who answers for the agent gives it
 * orders, which fromResponsible tells.
 */
function answerTo({ author, fromResponsible }) {
  if (author.agent) {
    return `[@Agent](qatlas-one:agent/${author.agent.id}) Read.`;
  }
  return fromResponsible ? "Read, I am on it." : "Read, I will pass it on.";
}

/** The same for the same entry, so that nothing is answered twice after a crash. */
function idFor(entry) {
  const hex = createHash("sha256").update(`answer to ${entry}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function call(method, path, body) {
  for (;;) {
    let response;
    try {
      response = await fetch(
        new URL(`/api/v1/workspaces/${workspace}${path}`, url),
        {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body && {
              "Content-Type": "application/json",
              "Idempotency-Key": body.id,
            }),
          },
          body: body && JSON.stringify(body),
        },
      );
    } catch {
      // The server restarts, or the network is gone.
      await sleep(2000);
      continue;
    }
    const answer = await response.json().catch(() => ({}));
    if (response.ok) return { answer };
    // Too much at once, or the server has no capacity. After that it is the same call again.
    if ([429, 502, 503, 504].includes(response.status)) {
      await sleep(1000 * (Number(response.headers.get("Retry-After")) || 5));
      continue;
    }
    return { status: response.status, error: answer.error };
  }
}

let after;
for (;;) {
  // Without 'after' it goes on where it has confirmed last, so nothing is lost while it does not run.
  const query = new URLSearchParams({ wait: "60", ...(after && { after }) });
  const { answer, status, error } = await call("GET", `/chat-inbox?${query}`);
  if (status === 410) {
    after = undefined;
    continue;
  }
  if (!answer) {
    console.error(error?.message ?? `The server answers ${status}.`);
    process.exit(1);
  }
  for (const entry of answer.data) {
    const messages = `/chat-channels/${entry.channel.id}/messages`;
    // In the conversation with its person where that has written, everywhere else in the thread.
    const inThread = entry.threadId ?? entry.id;
    const refused = await call(
      "POST",
      entry.reason === "conversation" && !entry.threadId
        ? messages
        : `${messages}/${inThread}/replies`,
      { id: idFor(entry.id), body: answerTo(entry) },
    );
    // Such as 409 when agents alone have written in the thread for too long.
    if (refused.error) console.error(refused.error.message);
  }
  // Only now, so that whatever was not answered comes again after a crash.
  after = answer.nextCursor;
}
