import {
  createProtocolId,
  isViewProtocolMessage,
  isViewReadyMessage,
  VIEW_INIT_TYPE,
  VIEW_PROTOCOL_VERSION,
  type BaseHostToViewRequests,
  type DocumentState,
  type InteractionState,
  type RpcEvent,
  type RpcRequest,
  type RpcResponse,
  type ViewInitMessage,
  type ViewInitialSnapshot,
  type ViewToHostEvents,
  type ViewToHostRequests,
} from "./protocol.js";
import type { ViewThemePayload } from "./theme.js";

export type ViewToHostHandlers = {
  [K in keyof ViewToHostEvents]?: (params: ViewToHostEvents[K]) => void;
} & {
  [K in keyof ViewToHostRequests]?: (
    params: ViewToHostRequests[K]
  ) => unknown | Promise<unknown>;
};

export interface AttachIframeViewHostOptions {
  iframe: HTMLIFrameElement;
  /**
   * Required for non-opaque origins (for example `window.location.origin` or
   * a configured external view origin). Handshakes from any other origin are
   * rejected.
   */
  expectedOrigin?: string;
  /**
   * Allow `"null"` opaque origin ONLY for host-owned sandboxed `srcdoc`
   * iframes. Source window identity (`event.source === iframe.contentWindow`)
   * is still enforced strictly.
   */
  allowOpaqueOrigin?: boolean;
  /**
   * Optional instance identifier expected in `mw:view:ready`.
   */
  instanceId?: string;
  /**
   * Supplies fresh initial `theme`, `document`, and `interaction` state on
   * every handshake (including iframe reloads).
   */
  getInitialSnapshot?: () => ViewInitialSnapshot;
  handlers?: ViewToHostHandlers;
  onConnected?: (sessionId: string) => void;
  onRejectedReady?: (info: { origin: string; reason: string }) => void;
  /**
   * Optional window override (defaults to `window`).
   */
  hostWindow?: Window;
}

export interface ViewHostConnection<
  ViewSpecificRequests extends Record<string, unknown> = Record<string, never>,
> {
  pushTheme: (theme: ViewThemePayload) => void;
  pushDocument: (document: DocumentState) => void;
  pushInteraction: (interaction: InteractionState) => void;
  request: <
    K extends keyof (BaseHostToViewRequests & ViewSpecificRequests) & string,
  >(
    type: K,
    params?: (BaseHostToViewRequests & ViewSpecificRequests)[K]
  ) => Promise<unknown>;
  isConnected: () => boolean;
  sessionId: () => string | null;
  close: () => void;
}

/**
 * Attaches an origin-verified View Protocol v2 host to a single iframe.
 *
 * Handshake security:
 * 1. Verifies `event.source === iframe.contentWindow`.
 * 2. Verifies `event.origin === expectedOrigin` (or `"null"` only when
 *    `allowOpaqueOrigin` is explicitly enabled for sandboxed `srcdoc` views).
 * 3. Transfers a private `MessagePort` via `mw:view:init`. All subsequent
 *    `theme`, `document`, `interaction`, and RPC traffic flows exclusively
 *    over that private port.
 */
export const attachIframeViewHost = <
  ViewSpecificRequests extends Record<string, unknown> = Record<string, never>,
>(
  options: AttachIframeViewHostOptions
): ViewHostConnection<ViewSpecificRequests> => {
  const hostWin =
    options.hostWindow ?? (typeof window !== "undefined" ? window : undefined);
  if (!hostWin) {
    throw new Error("attachIframeViewHost requires a browser window.");
  }

  let port: MessagePort | null = null;
  let activeSessionId: string | null = null;
  let closed = false;

  // Latest coalesced state snapshots queued before handshake completes.
  let latestTheme: ViewThemePayload | undefined;
  let latestDocument: DocumentState | undefined;
  let latestInteraction: InteractionState | undefined;

  const pendingCalls = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (reason?: unknown) => void }
  >();

  const rejectAllPending = (message: string) => {
    for (const [id, entry] of pendingCalls) {
      entry.reject(new Error(message));
      pendingCalls.delete(id);
    }
  };

  const closePort = () => {
    if (port) {
      port.onmessage = null;
      port.close();
      port = null;
    }
    activeSessionId = null;
    rejectAllPending("View host connection closed or reset.");
  };

  const sendEvent = <T extends string, P>(type: T, params: P) => {
    if (!port || !activeSessionId || closed) {
      return;
    }
    const message: RpcEvent<T, P> = {
      protocolVersion: VIEW_PROTOCOL_VERSION,
      sessionId: activeSessionId,
      kind: "event",
      type,
      params,
    };
    port.postMessage(message);
  };

  const sendResponse = (
    id: string,
    type: string,
    result?: unknown,
    error?: { code: string; message: string }
  ) => {
    if (!port || !activeSessionId || closed) {
      return;
    }
    const response: RpcResponse = {
      protocolVersion: VIEW_PROTOCOL_VERSION,
      sessionId: activeSessionId,
      id,
      kind: "response",
      type,
      ...(error ? { error } : { result }),
    };
    port.postMessage(response);
  };

  const handlePortMessage = (event: MessageEvent) => {
    const msg = event.data;
    if (!isViewProtocolMessage(msg)) {
      return;
    }
    if (msg.sessionId && activeSessionId && msg.sessionId !== activeSessionId) {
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
      const handler = options.handlers?.[
        msg.type as keyof ViewToHostEvents
      ] as ((params: unknown) => void) | undefined;
      handler?.(msg.params);
      return;
    }

    if (msg.kind === "request") {
      const requestType = msg.type as keyof ViewToHostRequests;
      // Built-in state getters fall back to the latest snapshot when no custom
      // handler is provided.
      const builtInGetter = (): unknown => {
        if (requestType === "getTheme") {
          return latestTheme ?? options.getInitialSnapshot?.().theme;
        }
        if (requestType === "getDocument") {
          return latestDocument ?? options.getInitialSnapshot?.().document;
        }
        if (requestType === "getInteraction") {
          return (
            latestInteraction ?? options.getInitialSnapshot?.().interaction
          );
        }
        return undefined;
      };

      const handler = options.handlers?.[requestType] as
        | ((params: unknown) => unknown | Promise<unknown>)
        | undefined;

      if (
        !handler &&
        requestType !== "getTheme" &&
        requestType !== "getDocument" &&
        requestType !== "getInteraction"
      ) {
        sendResponse(msg.id, msg.type, undefined, {
          code: "method_not_found",
          message: `Unhandled host request "${msg.type}".`,
        });
        return;
      }

      Promise.resolve()
        .then(() => (handler ? handler(msg.params) : builtInGetter()))
        .then((result) => {
          sendResponse(msg.id, msg.type, result);
        })
        .catch((err) => {
          sendResponse(msg.id, msg.type, undefined, {
            code: "handler_error",
            message: err instanceof Error ? err.message : String(err),
          });
        });
    }
  };

  const handleWindowMessage = (event: MessageEvent) => {
    if (closed) {
      return;
    }
    if (!isViewReadyMessage(event.data)) {
      return;
    }

    const contentWindow = options.iframe.contentWindow;
    if (!contentWindow || event.source !== contentWindow) {
      return;
    }

    if (
      options.instanceId !== undefined &&
      event.data.instanceId !== options.instanceId
    ) {
      options.onRejectedReady?.({
        origin: event.origin,
        reason: `instanceId mismatch (expected ${options.instanceId}, got ${String(
          event.data.instanceId
        )})`,
      });
      return;
    }

    let targetOrigin: string;
    if (event.origin === "null") {
      if (!options.allowOpaqueOrigin) {
        options.onRejectedReady?.({
          origin: event.origin,
          reason: "Opaque 'null' origin is not allowed for this view.",
        });
        return;
      }
      // Sandboxed srcdoc frames have opaque origin "null"; transferring the
      // MessagePort directly to the verified `contentWindow` requires "*".
      targetOrigin = "*";
    } else {
      if (!options.expectedOrigin || event.origin !== options.expectedOrigin) {
        options.onRejectedReady?.({
          origin: event.origin,
          reason: `Origin mismatch (expected ${String(
            options.expectedOrigin
          )}, got ${event.origin})`,
        });
        return;
      }
      targetOrigin = options.expectedOrigin;
    }

    closePort();

    const channel = new MessageChannel();
    const sessionId = createProtocolId("mw_sess");
    activeSessionId = sessionId;
    port = channel.port1;
    port.onmessage = handlePortMessage;
    port.start();

    const providerInitial = options.getInitialSnapshot?.() ?? {};
    const initial: ViewInitialSnapshot = {
      theme: latestTheme ?? providerInitial.theme,
      document: latestDocument ?? providerInitial.document,
      interaction: latestInteraction ?? providerInitial.interaction,
    };

    const initMessage: ViewInitMessage = {
      type: VIEW_INIT_TYPE,
      protocolVersion: VIEW_PROTOCOL_VERSION,
      sessionId,
      ...(options.instanceId !== undefined
        ? { instanceId: options.instanceId }
        : {}),
      initial,
    };

    contentWindow.postMessage(initMessage, targetOrigin, [channel.port2]);
    options.onConnected?.(sessionId);
  };

  hostWin.addEventListener("message", handleWindowMessage);

  const pushTheme = (theme: ViewThemePayload) => {
    latestTheme = theme;
    sendEvent("theme", theme);
  };

  const pushDocument = (doc: DocumentState) => {
    latestDocument = doc;
    sendEvent("document", doc);
  };

  const pushInteraction = (interaction: InteractionState) => {
    latestInteraction = interaction;
    sendEvent("interaction", interaction);
  };

  const request = <
    K extends keyof (BaseHostToViewRequests & ViewSpecificRequests) & string,
  >(
    type: K,
    params?: (BaseHostToViewRequests & ViewSpecificRequests)[K]
  ): Promise<unknown> => {
    if (closed || !port || !activeSessionId) {
      return Promise.reject(
        new Error(`Cannot send "${type}": view channel is not connected.`)
      );
    }
    const id = createProtocolId("mw_rpc");
    const msg: RpcRequest<K, unknown> = {
      protocolVersion: VIEW_PROTOCOL_VERSION,
      sessionId: activeSessionId,
      id,
      kind: "request",
      type,
      params,
    };
    return new Promise((resolve, reject) => {
      pendingCalls.set(id, { resolve, reject });
      port!.postMessage(msg);
    });
  };

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    hostWin.removeEventListener("message", handleWindowMessage);
    closePort();
  };

  return {
    pushTheme,
    pushDocument,
    pushInteraction,
    request,
    isConnected: () => !closed && port !== null && activeSessionId !== null,
    sessionId: () => activeSessionId,
    close,
  };
};
