import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const url = "http://127.0.0.1:3010";

async function ready() {
  try {
    const response = await fetch(`${url}/api/workspace`, { signal: AbortSignal.timeout(1800) });
    if (!response.ok) return false;
    const data = await response.json();
    return typeof data.saved === "number" && Array.isArray(data.runs);
  } catch {
    return false;
  }
}

function openBrowser() {
  const [command, args] = process.platform === "win32"
    ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
    : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  const opener = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  opener.on("error", () => console.log(`Open ${url} in a browser.`));
  opener.unref();
}

if (await ready()) {
  openBrowser();
} else {
  const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
  const server = spawn(process.execPath, [next, "dev", "--webpack", "--hostname", "127.0.0.1", "-p", "3010"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    stdio: "inherit",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
  });
  let exited = false;
  const completion = new Promise((resolve) => {
    server.once("exit", (code) => { exited = true; resolve(code || 0); });
    server.once("error", (error) => { console.error(error.message); exited = true; resolve(1); });
  });
  for (let tries = 0; tries < 80 && !exited; tries += 1) {
    if (await ready()) {
      openBrowser();
      break;
    }
    await delay(500);
  }
  if (!exited) console.log(`Listing Export is available at ${url}. Keep this window open while using it.`);
  process.exitCode = await completion;
}
