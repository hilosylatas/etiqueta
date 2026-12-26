import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

// Runs the page in Chrome, at its real address and under its real policy. This
// answers every request itself, so there is no server, and nothing reaches the
// network.

export const PAGE = "https://e.hilosylatas.dev/";
const DOCS = new URL("../docs/", import.meta.url);
const TYPES: Record<string, string> = {
  "index.html": "text/html; charset=utf-8",
  "style.css": "text/css",
  "page.js": "text/javascript",
  "batch.js": "text/javascript",
  "visible.js": "text/javascript",
};

const chromePath =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const hasChrome = existsSync(chromePath);

/** What hilo answers. Null is a connection that fails. */
export type Hilo = (
  url: string,
) => { status: number; body?: Uint8Array } | null | undefined;

// biome-ignore lint/suspicious/noExplicitAny: Chrome's messages have no types here.
type Message = any;

export async function launch(options: { headless: boolean }) {
  const profile = await mkdtemp(join(tmpdir(), "etiqueta-"));
  const chrome = spawn(
    chromePath,
    [
      ...(options.headless ? ["--headless=new"] : []),
      // A pipe, so that no other program can connect.
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--disable-background-networking",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  const closed = new Promise<void>((resolve) => {
    chrome.on("close", () => resolve());
  });
  const input = chrome.stdio[3] as Writable;
  const output = chrome.stdio[4] as Readable;
  input.on("error", () => {});

  const waiting = new Map<number, PromiseWithResolvers<Message>>();
  const listeners = new Map<string, (message: Message) => void>();
  let lastId = 0;
  const call = (method: string, params: object = {}, sessionId?: string) => {
    const id = ++lastId;
    const answer = Promise.withResolvers<Message>();
    waiting.set(id, answer);
    input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    return answer.promise;
  };
  let received = "";
  output.setEncoding("utf8").on("data", (data: string) => {
    const messages = (received + data).split("\0");
    received = messages.pop() ?? "";
    for (const message of messages.map((each) => JSON.parse(each))) {
      const answer = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) answer?.reject(new Error(message.error.message));
      else if (answer) answer.resolve(message.result);
      else listeners.get(message.sessionId)?.(message);
    }
  });
  closed.then(() => {
    for (const { reject } of waiting.values()) reject(new Error("Closed"));
  });

  const open = async (hash: string, hilo: Hilo, dark = false) => {
    const { targetId } = await call("Target.createTarget", {
      url: "about:blank",
    });
    const { sessionId } = await call("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const send = (method: string, params?: object) =>
      call(method, params, sessionId);
    /** Anything here is a bug in the page, or an attack that got through. */
    const problems: string[] = [];
    const lookups: string[] = [];

    const answer = async ({ requestId, request }: Message) => {
      const respond = (status: number, type: string, body: Uint8Array) =>
        send("Fetch.fulfillRequest", {
          requestId,
          responseCode: status,
          responseHeaders: [
            { name: "content-type", value: type },
            { name: "access-control-allow-origin", value: "*" },
          ],
          body: Buffer.from(body).toString("base64"),
        });
      const fail = (errorReason: string) =>
        send("Fetch.failRequest", { requestId, errorReason });
      const url = new URL(request.url);
      url.hash = "";
      if (url.href.startsWith(PAGE)) {
        const name = url.href.slice(PAGE.length) || "index.html";
        const type = TYPES[name];
        if (type) {
          return respond(200, type, await readFile(new URL(name, DOCS)));
        }
        if (name === "favicon.ico") {
          return respond(404, "text/plain", Buffer.alloc(0));
        }
      } else if (url.pathname.startsWith("/approval/")) {
        lookups.push(url.href);
        const found = hilo(url.href);
        if (found === null) return fail("ConnectionFailed");
        if (found) {
          const body = found.body ?? Buffer.alloc(0);
          return respond(found.status, "application/octet-stream", body);
        }
      }
      problems.push(`Unexpected request: ${url.href}`);
      return fail("Aborted");
    };

    listeners.set(sessionId, ({ method, params }) => {
      if (method === "Fetch.requestPaused") {
        // Fails if the page has moved on, which is fine.
        answer(params).catch(() => {});
      } else if (method === "Runtime.exceptionThrown") {
        problems.push(JSON.stringify(params.exceptionDetails));
      } else if (method === "Page.javascriptDialogOpening") {
        problems.push("A script ran.");
        send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
      } else if (
        method === "Log.entryAdded" &&
        params.entry.source !== "network"
      ) {
        problems.push(params.entry.text);
      }
    });

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Log.enable");
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    const resize = (width: number) =>
      send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
    await resize(390);
    await send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
      ],
    });
    await send("Page.navigate", { url: PAGE + hash });

    const evaluate = async (expression: string): Promise<Message> => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (exceptionDetails) {
        throw new Error(exceptionDetails.exception?.description);
      }
      return result.value;
    };
    /** Waits until this is true, including while the page reloads. */
    const until = async (expression: string) => {
      const deadline = Date.now() + 10_000;
      while (!(await evaluate(expression).catch(() => false))) {
        if (Date.now() > deadline) throw new Error(`Never: ${expression}`);
        await sleep(20);
      }
    };
    return {
      problems,
      lookups,
      evaluate,
      until,
      resize,
      /** Waits for this heading, once the page has a result. */
      heading: (text: string) =>
        until(
          `document.querySelector("main:not([aria-busy]) h1")?.textContent === ${JSON.stringify(text)}`,
        ),
      text: (): Promise<string> => evaluate("document.body.innerText"),
      screenshot: async (): Promise<Buffer> => {
        const { data } = await send("Page.captureScreenshot", {
          captureBeyondViewport: true,
        });
        return Buffer.from(data, "base64");
      },
    };
  };

  return {
    open,
    closed,
    close: async () => {
      call("Browser.close").catch(() => {});
      const timer = setTimeout(() => chrome.kill("SIGKILL"), 5_000);
      await closed;
      clearTimeout(timer);
      await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
