import {
  createProtocolId,
  isViewInitMessage,
  isViewProtocolMessage,
  mergeColorMaps,
  VIEW_PROTOCOL_VERSION,
  VIEW_READY_TYPE,
  type BaseHostToViewRequests,
  type DocumentState,
  type HostToViewEvents,
  type InteractionState,
  type KeystrokeAction,
  type KeystrokeOverride,
  type KeystrokePayload,
  type RpcEvent,
  type RpcRequest,
  type RpcResponse,
  type ViewInitialSnapshot,
  type ViewProtocolMessage,
  type ViewReadyMessage,
  type ViewToHostEvents,
  type ViewToHostRequests,
} from "./protocol.js";
import { applyViewTheme, type ViewThemePayload } from "./theme.js";

declare const acquireVsCodeApi:
  | (() => { postMessage: (message: unknown) => void })
  | undefined;

export type ViewClientListeners<
  ViewSpecificRequests extends Record<string, unknown> = Record<string, never>,
> = {
  [K in keyof HostToViewEvents]?: (params: HostToViewEvents[K]) => void;
} & {
  [K in keyof (BaseHostToViewRequests & ViewSpecificRequests)]?: (
    params: (BaseHostToViewRequests & ViewSpecificRequests)[K]
  ) => unknown | Promise<unknown>;
};

export interface ConnectViewClientOptions {
  /**
   * Automatically apply received `theme` payloads to `document.documentElement`
   * (or `themeTarget`) via `applyViewTheme()`. Defaults to `true`.
   */
  autoApplyTheme?: boolean;
  themeTarget?: HTMLElement | null;
  /**
   * Optional view instance identifier sent in `mw:view:ready`.
   * Defaults to `window.__markwhen_instance_id` or `?mwInstanceId=...`.
   */
  instanceId?: string;
  /**
   * If provided, only accepts `mw:view:init` handshakes from this exact parent origin.
   */
  expectedParentOrigin?: string;
  /**
   * Target origin for the initial `mw:view:ready` signal to `window.parent`.
   * Defaults to `expectedParentOrigin ?? "*"`.
   */
  parentTargetOrigin?: string;
  proxyKeystrokes?: boolean;
  keystrokeOverrides?: KeystrokeOverride[];
  preventDefaultOnProxy?: boolean;
  /**
   * Interval (ms) between bounded `mw:view:ready` retries while waiting for
   * the host handshake. Defaults to 150ms. Set to 0 to send only once.
   */
  readyRetryMs?: number;
  maxReadyAttempts?: number;
  /**
   * Optional hook to enrich static `window.__markwhen_initial_document` (e.g.
   * computing colorMap in standalone HTML exports).
   */
  initialDocumentFromStatic?: (doc: DocumentState) => Partial<DocumentState>;
}

export interface ViewClientConnection {
  sendEvent: <K extends keyof ViewToHostEvents>(
    type: K,
    params: ViewToHostEvents[K]
  ) => void;
  request: <K extends keyof ViewToHostRequests>(
    type: K,
    params?: ViewToHostRequests[K]
  ) => Promise<unknown>;
  ready: Promise<void>;
  isConnected: () => boolean;
  close: () => void;
}

const normalizeCombo = (combo: string) =>
  combo
    .split("+")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
    .join("+");

const comboFromEvent = (event: KeyboardEvent) => {
  const segments: string[] = [];
  if (event.metaKey) segments.push("meta");
  if (event.ctrlKey) segments.push("ctrl");
  if (event.altKey) segments.push("alt");
  if (event.shiftKey) segments.push("shift");
  segments.push(event.key.toLowerCase());
  return segments.join("+");
};

const hasParentWindow = () =>
  typeof window !== "undefined" &&
  typeof window.parent !== "undefined" &&
  window.parent !== window.self;

const readInstanceId = (explicit?: string): string | undefined => {
  if (explicit !== undefined) {
    return explicit;
  }
  if (typeof window === "undefined") {
    return undefined;
  }
  const win = window as unknown as Record<string, unknown>;
  if (typeof win.__markwhen_instance_id === "string") {
    return win.__markwhen_instance_id;
  }
  try {
    const param = new URLSearchParams(window.location.search).get(
      "mwInstanceId"
    );
    return param ?? undefined;
  } catch {
    return undefined;
  }
};

/**
 * Connects a Markwhen view to its host using View Protocol v2.
 *
 * Transport selection order:
 * 1. WebSocket (`window.__markwhen_wss_url`) — live dev/watch server (`mw`)
 * 2. VS Code Webview (`acquireVsCodeApi`)
 * 3. Browser iframe (`window.parent` -> `MessageChannel` handshake)
 * 4. Static standalone HTML snapshot (`window.__markwhen_initial_document` /
 *    `window.__markwhen_initial_theme`)
 */
export const connectViewClient = <
  ViewSpecificRequests extends Record<string, unknown> = Record<string, never>,
>(
  listeners?: ViewClientListeners<ViewSpecificRequests>,
  options?: ConnectViewClientOptions
): ViewClientConnection => {
  const autoApplyTheme = options?.autoApplyTheme ?? true;
  const proxyKeystrokes = options?.proxyKeystrokes ?? true;
  const preventDefaultOnProxy = options?.preventDefaultOnProxy ?? true;
  const keystrokeOverrides = new Map<string, KeystrokeAction>();
  options?.keystrokeOverrides?.forEach(({ combo, action }) => {
    keystrokeOverrides.set(normalizeCombo(combo), action);
  });

  let closed = false;
  let connected = false;
  let sessionId: string | undefined;
  let port: MessagePort | null = null;
  let socket: WebSocket | null = null;
  let vscApi: { postMessage: (message: unknown) => void } | null = null;
  let readyTimer: ReturnType<typeof setInterval> | null = null;

  const outboundQueue: ViewProtocolMessage[] = [];
  const pendingCalls = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (reason?: unknown) => void }
  >();

  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  const deliverTheme = (theme: ViewThemePayload) => {
    if (autoApplyTheme) {
      applyViewTheme(theme, options?.themeTarget);
    }
    listeners?.theme?.(theme);
  };

  const applyInitialSnapshot = (initial?: ViewInitialSnapshot) => {
    if (!initial) {
      return;
    }
    if (initial.theme) {
      deliverTheme(initial.theme);
    }
    if (initial.document) {
      listeners?.document?.(initial.document);
    }
    if (initial.interaction) {
      listeners?.interaction?.(initial.interaction);
    }
  };

  const sendRaw = (message: ViewProtocolMessage) => {
    if (closed) {
      return;
    }
    const payload =
      sessionId && !message.sessionId ? { ...message, sessionId } : message;

    if (socket) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(payload));
      } else {
        outboundQueue.push(payload);
      }
      return;
    }
    if (vscApi) {
      vscApi.postMessage(payload);
      return;
    }
    if (port) {
      port.postMessage(payload);
      return;
    }
    if (hasParentWindow()) {
      outboundQueue.push(payload);
    }
  };

  const flushQueue = () => {
    while (outboundQueue.length > 0 && connected && !closed) {
      const next = outboundQueue.shift()!;
      sendRaw(next);
    }
  };

  const handleProtocolMessage = (msg: ViewProtocolMessage) => {
    if (closed) {
      return;
    }
    if (msg.sessionId && sessionId && msg.sessionId !== sessionId) {
      return;
    }

    if (msg.kind === "response") {
      const entry = pendingCalls.get(msg.id);
      if (!entry) {
        return;
      }
      pendingCalls.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.kind === "event") {
      if (msg.type === "theme") {
        deliverTheme(msg.params as ViewThemePayload);
      } else if (msg.type === "document") {
        listeners?.document?.(msg.params as DocumentState);
      } else if (msg.type === "interaction") {
        listeners?.interaction?.(msg.params as InteractionState);
      }
      return;
    }

    if (msg.kind === "request") {
      const handler = listeners?.[
        msg.type as keyof (BaseHostToViewRequests & ViewSpecificRequests)
      ] as ((params: unknown) => unknown | Promise<unknown>) | undefined;

      if (!handler) {
        const errorResp: RpcResponse = {
          protocolVersion: VIEW_PROTOCOL_VERSION,
          sessionId,
          id: msg.id,
          kind: "response",
          type: msg.type,
          error: {
            code: "method_not_found",
            message: `View does not handle request "${msg.type}".`,
          },
        };
        sendRaw(errorResp);
        return;
      }

      Promise.resolve()
        .then(() => handler(msg.params))
        .then((result) => {
          const resp: RpcResponse = {
            protocolVersion: VIEW_PROTOCOL_VERSION,
            sessionId,
            id: msg.id,
            kind: "response",
            type: msg.type,
            result,
          };
          sendRaw(resp);
        })
        .catch((err) => {
          const resp: RpcResponse = {
            protocolVersion: VIEW_PROTOCOL_VERSION,
            sessionId,
            id: msg.id,
            kind: "response",
            type: msg.type,
            error: {
              code: "handler_error",
              message: err instanceof Error ? err.message : String(err),
            },
          };
          sendRaw(resp);
        });
    }
  };

  const sendEvent = <K extends keyof ViewToHostEvents>(
    type: K,
    params: ViewToHostEvents[K]
  ) => {
    const eventMsg: RpcEvent<K, ViewToHostEvents[K]> = {
      protocolVersion: VIEW_PROTOCOL_VERSION,
      sessionId,
      kind: "event",
      type,
      params,
    };
    sendRaw(eventMsg);
  };

  const request = <K extends keyof ViewToHostRequests>(
    type: K,
    params?: ViewToHostRequests[K]
  ): Promise<unknown> => {
    if (closed) {
      return Promise.reject(new Error("View client is closed."));
    }
    const id = createProtocolId("mw_rpc");
    const req: RpcRequest<K, ViewToHostRequests[K] | undefined> = {
      protocolVersion: VIEW_PROTOCOL_VERSION,
      sessionId,
      id,
      kind: "request",
      type,
      params,
    };
    return new Promise((resolve, reject) => {
      pendingCalls.set(id, { resolve, reject });
      sendRaw(req);
    });
  };

  // --- Transport setup ---
  const winRecord =
    typeof window !== "undefined"
      ? (window as unknown as Record<string, unknown>)
      : undefined;
  const wssUrl =
    typeof winRecord?.__markwhen_wss_url === "string"
      ? (winRecord.__markwhen_wss_url as string)
      : undefined;

  const stopReadyRetry = () => {
    if (readyTimer !== null) {
      clearInterval(readyTimer);
      readyTimer = null;
    }
  };

  const handleInitWindowMessage = (event: MessageEvent) => {
    if (closed) {
      return;
    }

    // VS Code webview receives standard protocol messages on window.
    if (vscApi) {
      if (isViewInitMessage(event.data)) {
        sessionId = event.data.sessionId;
        connected = true;
        applyInitialSnapshot(event.data.initial);
        flushQueue();
        resolveReady();
        return;
      }
      if (isViewProtocolMessage(event.data)) {
        handleProtocolMessage(event.data);
      }
      return;
    }

    // Browser iframe handshake: accept mw:view:init ONLY from window.parent.
    if (!isViewInitMessage(event.data)) {
      return;
    }
    if (typeof window === "undefined" || event.source !== window.parent) {
      return;
    }
    if (
      options?.expectedParentOrigin &&
      event.origin !== options.expectedParentOrigin
    ) {
      return;
    }
    const transferredPort = event.ports?.[0];
    if (!transferredPort) {
      return;
    }

    stopReadyRetry();
    window.removeEventListener("message", handleInitWindowMessage);

    sessionId = event.data.sessionId;
    port = transferredPort;
    port.onmessage = (portEvent) => {
      if (isViewProtocolMessage(portEvent.data)) {
        handleProtocolMessage(portEvent.data);
      }
    };
    port.start();

    connected = true;
    applyInitialSnapshot(event.data.initial);
    flushQueue();
    resolveReady();
  };

  if (wssUrl) {
    socket = new WebSocket(wssUrl);
    socket.onopen = () => {
      connected = true;
      flushQueue();
      resolveReady();
      void request("getTheme").then((theme) => {
        if (theme) deliverTheme(theme as ViewThemePayload);
      });
      void request("getDocument").then((doc) => {
        if (doc) listeners?.document?.(doc as DocumentState);
      });
      void request("getInteraction").then((interaction) => {
        if (interaction) listeners?.interaction?.(interaction as InteractionState);
      });
    };
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      if (isViewProtocolMessage(parsed)) {
        handleProtocolMessage(parsed);
      }
    };
    socket.onclose = () => {
      connected = false;
    };
  } else if (typeof acquireVsCodeApi !== "undefined") {
    vscApi = acquireVsCodeApi();
    connected = true;
    if (typeof window !== "undefined") {
      window.addEventListener("message", handleInitWindowMessage);
    }
    const readyMsg: ViewReadyMessage = {
      type: VIEW_READY_TYPE,
      protocolVersion: VIEW_PROTOCOL_VERSION,
      ...(readInstanceId(options?.instanceId) !== undefined
        ? { instanceId: readInstanceId(options?.instanceId) }
        : {}),
    };
    vscApi.postMessage(readyMsg);
    resolveReady();
  } else if (hasParentWindow()) {
    window.addEventListener("message", handleInitWindowMessage);
    const instanceId = readInstanceId(options?.instanceId);
    const readyMsg: ViewReadyMessage = {
      type: VIEW_READY_TYPE,
      protocolVersion: VIEW_PROTOCOL_VERSION,
      ...(instanceId !== undefined ? { instanceId } : {}),
    };
    const parentTargetOrigin =
      options?.parentTargetOrigin ?? options?.expectedParentOrigin ?? "*";

    const sendReady = () => {
      if (!closed && !connected) {
        window.parent.postMessage(readyMsg, parentTargetOrigin);
      }
    };

    sendReady();
    const retryMs = options?.readyRetryMs ?? 150;
    const maxAttempts = options?.maxReadyAttempts ?? 40;
    if (retryMs > 0) {
      let attempts = 1;
      readyTimer = setInterval(() => {
        if (closed || connected || attempts >= maxAttempts) {
          stopReadyRetry();
          return;
        }
        attempts += 1;
        sendReady();
      }, retryMs);
    }
  } else {
    // Static standalone HTML snapshot (ExportDialog / mw CLI)
    const staticTheme = winRecord?.__markwhen_initial_theme as
      | ViewThemePayload
      | undefined;
    const staticDoc = winRecord?.__markwhen_initial_document as
      | DocumentState
      | undefined;
    if (staticTheme) {
      deliverTheme(staticTheme);
    }
    if (staticDoc) {
      const enriched = options?.initialDocumentFromStatic?.(staticDoc);
      const mergedDoc: DocumentState = enriched
        ? {
            ...staticDoc,
            ...enriched,
            colorMap: mergeColorMaps(staticDoc.colorMap, enriched.colorMap),
          }
        : staticDoc;
      listeners?.document?.(mergedDoc);
    }
    connected = true;
    resolveReady();
  }

  // --- Keystroke proxying ---
  const shouldProxyKeystroke = (event: KeyboardEvent) => {
    if (!proxyKeystrokes) return false;
    const combo = comboFromEvent(event);
    const override = keystrokeOverrides.get(combo);
    if (override === "proxy") return true;
    if (override === "skip") return false;
    return true;
  };

  const keystrokeListener = (event: KeyboardEvent) => {
    if (!shouldProxyKeystroke(event)) {
      return;
    }
    if (preventDefaultOnProxy && event.cancelable) {
      event.preventDefault();
    }
    if (!connected && !hasParentWindow()) {
      return;
    }
    const payload: KeystrokePayload = {
      combo: comboFromEvent(event),
      key: event.key,
      code: event.code,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      repeat: event.repeat,
      location: event.location,
      type: event.type as "keydown" | "keyup",
    };
    sendEvent("keystroke", payload);
  };

  if (typeof window !== "undefined" && proxyKeystrokes) {
    window.addEventListener("keydown", keystrokeListener);
  }

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    connected = false;
    stopReadyRetry();
    if (socket) {
      socket.close();
      socket = null;
    }
    if (port) {
      port.onmessage = null;
      port.close();
      port = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("message", handleInitWindowMessage);
      if (proxyKeystrokes) {
        window.removeEventListener("keydown", keystrokeListener);
      }
    }
    for (const [id, entry] of pendingCalls) {
      entry.reject(new Error("View client closed."));
      pendingCalls.delete(id);
    }
  };

  return {
    sendEvent,
    request,
    ready,
    isConnected: () => connected && !closed,
    close,
  };
};
