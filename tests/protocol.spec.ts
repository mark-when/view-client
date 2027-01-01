import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "../dist");

function startStaticServer(): Promise<{
  server: http.Server;
  origin: string;
}> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname.startsWith("/dist/")) {
        const fileName = url.pathname.slice("/dist/".length);
        const filePath = path.join(distDir, fileName);
        if (!filePath.startsWith(distDir) || !fs.existsSync(filePath)) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
        });
        res.end(fs.readFileSync(filePath));
        return;
      }

      if (url.pathname === "/host.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
<html>
  <head><meta charset="utf-8" /></head>
  <body>
    <div id="mount"></div>
    <script type="module">
      import * as vc from "/dist/index.js";
      window.__vc = vc;
    </script>
  </body>
</html>`);
        return;
      }

      if (url.pathname === "/view.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
<html>
  <head><meta charset="utf-8" /></head>
  <body>
    <div id="status">booting</div>
    <script type="module">
      import { connectViewClient } from "/dist/index.js";
      const log = { themes: [], docs: [], interactions: [], jumped: [] };
      window.__viewLog = log;
      const params = new URLSearchParams(location.search);
      const expectedParentOrigin = params.get("expectedParentOrigin") || undefined;
      const client = connectViewClient(
        {
          theme(t) { log.themes.push(t); },
          document(d) { log.docs.push(d); },
          interaction(i) { log.interactions.push(i); },
          jumpToPath(p) { log.jumped.push(p); return { ok: true, path: p.path }; },
        },
        {
          expectedParentOrigin,
          readyRetryMs: 40,
        }
      );
      window.__client = client;
      client.ready.then(() => {
        document.getElementById("status").textContent = "connected";
      });
    </script>
  </body>
</html>`);
        return;
      }

      if (url.pathname === "/static-export.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
<html>
  <head><meta charset="utf-8" /></head>
  <body>
    <script>
      window.__markwhen_initial_theme = {
        id: "paper:light",
        isDark: false,
        colorScheme: "light",
        tokens: { "bg-primary": "#faf8f5", "text-primary": "#262322" }
      };
      window.__markwhen_initial_document = {
        key: "export.mw",
        rawText: "2026: Shipped",
        parsed: { timelines: [] },
        colorMap: { default: { work: "10, 20, 30" } }
      };
    </script>
    <script type="module">
      import { connectViewClient } from "/dist/index.js";
      window.__staticReceived = { theme: null, doc: null };
      connectViewClient({
        theme(t) { window.__staticReceived.theme = t; },
        document(d) { window.__staticReceived.doc = d; }
      });
    </script>
  </body>
</html>`);
        return;
      }

      res.writeHead(404);
      res.end("Not found");
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

let serverA: { server: http.Server; origin: string };
let serverB: { server: http.Server; origin: string };

test.beforeAll(async () => {
  serverA = await startStaticServer();
  serverB = await startStaticServer();
});

test.afterAll(async () => {
  await Promise.all([
    new Promise((r) => serverA.server.close(r)),
    new Promise((r) => serverB.server.close(r)),
  ]);
});

test("same-origin MessageChannel handshake, live theme application, split channels, and bidirectional RPC", async ({
  page,
}) => {
  await page.goto(`${serverA.origin}/host.html`);

  const result = await page.evaluate(async () => {
    const { attachIframeViewHost } = (window as any).__vc;
    const iframe = document.createElement("iframe");
    iframe.src = `${window.location.origin}/view.html?mwInstanceId=pane-1`;
    document.getElementById("mount")!.appendChild(iframe);

    const receivedEvents: Array<{ type: string; params: unknown }> = [];
    let connectedSession = "";

    const host = attachIframeViewHost({
      iframe,
      expectedOrigin: window.location.origin,
      instanceId: "pane-1",
      getInitialSnapshot: () => ({
        theme: {
          id: "catppuccin:dark",
          isDark: true,
          colorScheme: "dark",
          tokens: {
            "bg-primary": "#1e1e2e",
            "syntax-date": "#f9e2af",
          },
        },
        document: {
          key: "roadmap.mw",
          rawText: "2026: Launch",
          parsed: { timelines: [] } as any,
          colorMap: { default: {} },
        },
        interaction: { hoveringPath: [0, 1] },
      }),
      handlers: {
        setHoveringPath(path) {
          receivedEvents.push({ type: "setHoveringPath", params: path });
        },
        showInEditor(path) {
          receivedEvents.push({ type: "showInEditor", params: path });
          return { focused: path };
        },
      },
      onConnected(sid) {
        connectedSession = sid;
      },
    });

    // Wait for view to connect
    await new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        if (host.isConnected()) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - start > 5000) {
          clearInterval(timer);
          reject(new Error("Timed out waiting for handshake"));
        }
      }, 20);
    });

    // Push multiple high-frequency interaction updates; theme count must NOT grow.
    host.pushInteraction({ hoveringPath: [0, 2] });
    host.pushInteraction({ hoveringPath: [0, 3] });

    // Host -> View RPC
    const jumpResp = await host.request("jumpToPath", { path: [1, 2] });

    // View -> Host event & RPC
    const viewWin = iframe.contentWindow as any;
    viewWin.__client.sendEvent("setHoveringPath", [4, 5]);
    const showResp = await viewWin.__client.request("showInEditor", [7, 8]);

    // Check initial theme applied to view :root
    const darkBgBefore = viewWin.document.documentElement.style.getPropertyValue(
      "--mw-bg-primary"
    );
    const darkClassBefore = viewWin.document.documentElement.classList.contains("dark");

    // Push live theme update -> Light
    host.pushTheme({
      id: "default:light",
      isDark: false,
      colorScheme: "light",
      tokens: {
        "bg-primary": "#ffffff",
      },
    });

    await new Promise((r) => setTimeout(r, 50));

    const lightBgAfter = viewWin.document.documentElement.style.getPropertyValue(
      "--mw-bg-primary"
    );
    const staleDateAfter = viewWin.document.documentElement.style.getPropertyValue(
      "--mw-syntax-date"
    );
    const darkClassAfter = viewWin.document.documentElement.classList.contains("dark");
    const viewLog = viewWin.__viewLog;

    host.close();

    return {
      connectedSession,
      jumpResp,
      showResp,
      receivedEvents,
      darkBgBefore,
      darkClassBefore,
      lightBgAfter,
      staleDateAfter,
      darkClassAfter,
      themeCount: viewLog.themes.length,
      docCount: viewLog.docs.length,
      interactionCount: viewLog.interactions.length,
    };
  });

  expect(result.connectedSession).toMatch(/^mw_sess_/);
  expect(result.jumpResp).toEqual({ ok: true, path: [1, 2] });
  expect(result.showResp).toEqual({ focused: [7, 8] });
  expect(result.receivedEvents).toEqual([
    { type: "setHoveringPath", params: [4, 5] },
    { type: "showInEditor", params: [7, 8] },
  ]);
  expect(result.darkBgBefore).toBe("#1e1e2e");
  expect(result.darkClassBefore).toBe(true);
  expect(result.lightBgAfter).toBe("#ffffff");
  expect(result.staleDateAfter).toBe("");
  expect(result.darkClassAfter).toBe(false);
  // 1 initial theme + 1 pushed theme update (NOT re-sent on interaction pushes!)
  expect(result.themeCount).toBe(2);
  expect(result.docCount).toBe(1);
  expect(result.interactionCount).toBe(3);
});

test("rejects mismatched cross-origin iframe and accepts matching cross-origin iframe", async ({
  page,
}) => {
  await page.goto(`${serverA.origin}/host.html`);

  const result = await page.evaluate(
    async ({ otherOrigin }) => {
      const { attachIframeViewHost } = (window as any).__vc;

      // 1. Mismatched expectedOrigin -> rejected
      const badFrame = document.createElement("iframe");
      badFrame.src = `${otherOrigin}/view.html`;
      document.getElementById("mount")!.appendChild(badFrame);

      const rejected: Array<{ origin: string; reason: string }> = [];
      const badHost = attachIframeViewHost({
        iframe: badFrame,
        expectedOrigin: window.location.origin, // does NOT match otherOrigin
        onRejectedReady(info) {
          rejected.push(info);
        },
      });

      await new Promise((r) => setTimeout(r, 250));
      const badConnected = badHost.isConnected();
      badHost.close();

      // 2. Matching expectedOrigin -> accepted
      const goodFrame = document.createElement("iframe");
      goodFrame.src = `${otherOrigin}/view.html?expectedParentOrigin=${encodeURIComponent(
        window.location.origin
      )}`;
      document.getElementById("mount")!.appendChild(goodFrame);

      const goodHost = attachIframeViewHost({
        iframe: goodFrame,
        expectedOrigin: otherOrigin,
      });

      await new Promise<void>((resolve, reject) => {
        const start = Date.now();
        const timer = setInterval(() => {
          if (goodHost.isConnected()) {
            clearInterval(timer);
            resolve();
          } else if (Date.now() - start > 5000) {
            clearInterval(timer);
            reject(new Error("Cross-origin handshake failed"));
          }
        }, 20);
      });

      const rpcRes = await goodHost.request("jumpToPath", { path: [9] });
      goodHost.close();

      return { badConnected, rejectedCount: rejected.length, rpcRes };
    },
    { otherOrigin: serverB.origin }
  );

  expect(result.badConnected).toBe(false);
  expect(result.rejectedCount).toBeGreaterThan(0);
  expect(result.rpcRes).toEqual({ ok: true, path: [9] });
});

test("sandboxed srcdoc iframe requires explicit allowOpaqueOrigin", async ({
  page,
}) => {
  await page.goto(`${serverA.origin}/host.html`);

  const result = await page.evaluate(async () => {
    const { attachIframeViewHost } = (window as any).__vc;
    const srcdoc = `<!doctype html><html><body><script type="module">
      import { connectViewClient } from "${window.location.origin}/dist/index.js";
      connectViewClient({
        jumpToPath(p) { return { sandboxed: true, path: p.path }; }
      }, { readyRetryMs: 40 });
    </script></body></html>`;

    // Denied by default when allowOpaqueOrigin is false
    const deniedFrame = document.createElement("iframe");
    deniedFrame.setAttribute("sandbox", "allow-scripts");
    deniedFrame.srcdoc = srcdoc;
    document.getElementById("mount")!.appendChild(deniedFrame);

    const deniedReasons: string[] = [];
    const deniedHost = attachIframeViewHost({
      iframe: deniedFrame,
      expectedOrigin: window.location.origin,
      allowOpaqueOrigin: false,
      onRejectedReady(info) {
        deniedReasons.push(info.reason);
      },
    });
    await new Promise((r) => setTimeout(r, 250));
    const deniedConnected = deniedHost.isConnected();
    deniedHost.close();

    // Allowed when allowOpaqueOrigin is explicitly true
    const allowedFrame = document.createElement("iframe");
    allowedFrame.setAttribute("sandbox", "allow-scripts");
    allowedFrame.srcdoc = srcdoc;
    document.getElementById("mount")!.appendChild(allowedFrame);

    const allowedHost = attachIframeViewHost({
      iframe: allowedFrame,
      allowOpaqueOrigin: true,
    });

    await new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        if (allowedHost.isConnected()) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - start > 5000) {
          clearInterval(timer);
          reject(new Error("Sandboxed srcdoc handshake failed"));
        }
      }, 20);
    });

    const rpcRes = await allowedHost.request("jumpToPath", { path: [2, 3] });
    allowedHost.close();

    return { deniedConnected, deniedReasons, rpcRes };
  });

  expect(result.deniedConnected).toBe(false);
  expect(result.deniedReasons.length).toBeGreaterThan(0);
  expect(result.rpcRes).toEqual({ sandboxed: true, path: [2, 3] });
});

test("static standalone export initializes theme and document without parent window", async ({
  page,
}) => {
  await page.goto(`${serverA.origin}/static-export.html`);
  const state = await page.evaluate(() => ({
    bg: document.documentElement.style.getPropertyValue("--mw-bg-primary"),
    themeAttr: document.documentElement.dataset.mwTheme,
    received: (window as any).__staticReceived,
  }));

  expect(state.bg).toBe("#faf8f5");
  expect(state.themeAttr).toBe("paper:light");
  expect(state.received.doc.key).toBe("export.mw");
});
