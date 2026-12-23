/** Just enough of the Chrome DevTools protocol to test the card in a real browser. */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

export type Point = [number, number];

export function findBrowser(): string | undefined {
  if (process.env.CHROME) return process.env.CHROME;
  for (const folder of (process.env.PATH ?? "").split(delimiter))
    for (const name of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"])
      if (existsSync(join(folder, name))) return join(folder, name);
}

export async function open(browser: string, html: string) {
  const folder = mkdtempSync(join(tmpdir(), "map-card-"));
  const file = join(folder, "page.html");
  writeFileSync(file, html);
  const child = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${join(folder, "profile")}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const address = await new Promise<string>((resolve, reject) => {
    let text = "";
    child.stderr.on("data", (data) => {
      const found = (text += data).match(/ws:\/\/\S+/);
      if (found) resolve(found[0]);
    });
    child.on("error", reject);
    child.on("exit", () => reject(new Error(`The browser stopped: ${text.slice(0, 500)}`)));
  });
  const tabs = (await (await fetch(`http://127.0.0.1:${new URL(address).port}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(tabs.find((tab) => tab.type === "page")!.webSocketDebuggerUrl);
  await new Promise((resolve) => (socket.onopen = resolve));

  let last = 0;
  const answers = new Map<number, (message: any) => void>(), errors: string[] = [];
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id) answers.get(message.id)!(message);
    else if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? "error");
  };
  const send = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
    answers.set(++last, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    socket.send(JSON.stringify({ id: last, method, params }));
  });
  const run = async (expression: string): Promise<any> => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? "error in page");
    return result.value;
  };
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (expression: string, ms = 3000) => {
    for (const end = Date.now() + ms; !(await run(expression)); await wait(20)) if (Date.now() > end) throw new Error(`Never happened: ${expression}`);
  };
  const touch = (type: string, points: Point[]) => send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const mouse = (type: string, [x, y]: Point, buttons = 0) => send("Input.dispatchMouseEvent", { type, x, y, buttons, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });

  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 412, height: 800, deviceScaleFactor: 1, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 3 });
  await send("Page.navigate", { url: pathToFileURL(file).href });
  await until("window.ready");

  const close = async () => {
    const gone = new Promise((resolve) => child.on("exit", resolve));
    socket.close();
    child.kill();
    await gone;
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  return { run, wait, until, touch, mouse, errors, close };
}
