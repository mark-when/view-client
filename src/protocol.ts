import type {
  DateFormat,
  DateRangeIso,
  DateTimeGranularity,
  Event,
  EventGroup,
  Eventy,
  ParseResult,
  Path,
} from "@markwhen/parser";
import type { EventPath } from "./paths.js";
import type { ViewThemePayload } from "./theme.js";

export const VIEW_PROTOCOL_VERSION = 2 as const;
export const VIEW_READY_TYPE = "mw:view:ready" as const;
export const VIEW_INIT_TYPE = "mw:view:init" as const;

export type DisplayScale =
  | "second"
  | "quarterminute"
  | "minute"
  | "quarterhour"
  | "hour"
  | "day"
  | "month"
  | "year"
  | "decade";

export type Source = string;
export type Sourced<T extends Eventy> = T extends Event
  ? T & { source?: Source; originalPath?: Path }
  : T & {
      source?: Source;
      originalPath?: Path;
      children: Array<Sourced<Eventy>>;
    };

export type ColorMap = Record<string, Record<string, string>>;

export interface DocumentState {
  key: string;
  path?: string;
  rawText?: string;
  parsed: ParseResult;
  transformed?: Sourced<EventGroup>;
  colorMap: ColorMap;
}

export interface InteractionState {
  hoveringPath?: EventPath;
  detailPath?: EventPath;
}

export interface ViewInitialSnapshot {
  theme?: ViewThemePayload;
  document?: DocumentState;
  interaction?: InteractionState;
}

export type KeystrokeAction = "proxy" | "skip";

export interface KeystrokeOverride {
  combo: string;
  action: KeystrokeAction;
}

export interface KeystrokePayload {
  combo: string;
  key: string;
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  location: number;
  type: "keydown" | "keyup";
}

export interface HostToViewEvents {
  theme: ViewThemePayload;
  document: DocumentState;
  interaction: InteractionState;
}

export interface BaseHostToViewRequests {
  jumpToPath: { path: EventPath };
  jumpToRange: { dateRangeIso: DateRangeIso };
}

export interface TimelineSpecificRequests {
  toggleMiniMap: void;
  toggleNowLine: void;
  startZoomingIn: void;
  startZoomingOut: void;
  stopZooming: void;
  autoCenter: void;
  collapseAll: void;
  expandAll: void;
  setMode: string;
}

export interface ViewToHostEvents {
  setHoveringPath: EventPath | undefined;
  setDetailPath: EventPath | undefined;
  keystroke: KeystrokePayload;
}

export interface ViewToHostRequests {
  getTheme: void;
  getDocument: void;
  getInteraction: void;
  showInEditor: EventPath;
  setText: {
    text: string;
    at?: {
      from: number;
      to: number;
    };
  };
  newEvent: {
    dateRangeIso: DateRangeIso;
    granularity?: DateTimeGranularity;
    immediate: boolean;
  };
  editEventDateRange: {
    path: EventPath;
    range: DateRangeIso;
    scale: DisplayScale;
    preferredInterpolationFormat: DateFormat | undefined;
  };
}

export interface ViewReadyMessage {
  type: typeof VIEW_READY_TYPE;
  protocolVersion: typeof VIEW_PROTOCOL_VERSION;
  instanceId?: string;
}

export interface ViewInitMessage {
  type: typeof VIEW_INIT_TYPE;
  protocolVersion: typeof VIEW_PROTOCOL_VERSION;
  sessionId: string;
  instanceId?: string;
  initial?: ViewInitialSnapshot;
}

export interface RpcRequest<T extends string = string, P = unknown> {
  protocolVersion: typeof VIEW_PROTOCOL_VERSION;
  sessionId?: string;
  id: string;
  kind: "request";
  type: T;
  params?: P;
}

export interface RpcError {
  code: string;
  message: string;
}

export interface RpcResponse<T extends string = string, R = unknown> {
  protocolVersion: typeof VIEW_PROTOCOL_VERSION;
  sessionId?: string;
  id: string;
  kind: "response";
  type: T;
  result?: R;
  error?: RpcError;
}

export interface RpcEvent<T extends string = string, P = unknown> {
  protocolVersion: typeof VIEW_PROTOCOL_VERSION;
  sessionId?: string;
  kind: "event";
  type: T;
  params: P;
}

export type ViewProtocolMessage = RpcRequest | RpcResponse | RpcEvent;

let fallbackCounter = 0;

export const createProtocolId = (prefix = "mw"): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  fallbackCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${fallbackCounter.toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const isViewReadyMessage = (value: unknown): value is ViewReadyMessage =>
  isObject(value) &&
  value.type === VIEW_READY_TYPE &&
  value.protocolVersion === VIEW_PROTOCOL_VERSION &&
  (value.instanceId === undefined || typeof value.instanceId === "string");

export const isViewInitMessage = (value: unknown): value is ViewInitMessage =>
  isObject(value) &&
  value.type === VIEW_INIT_TYPE &&
  value.protocolVersion === VIEW_PROTOCOL_VERSION &&
  typeof value.sessionId === "string" &&
  value.sessionId.length > 0 &&
  (value.instanceId === undefined || typeof value.instanceId === "string");

export const isViewProtocolMessage = (
  value: unknown
): value is ViewProtocolMessage => {
  if (
    !isObject(value) ||
    value.protocolVersion !== VIEW_PROTOCOL_VERSION ||
    typeof value.type !== "string"
  ) {
    return false;
  }
  if (value.kind === "event") {
    return true;
  }
  if (value.kind === "request" || value.kind === "response") {
    return typeof value.id === "string" && value.id.length > 0;
  }
  return false;
};

export const mergeColorMaps = (
  base?: ColorMap,
  override?: ColorMap
): ColorMap => {
  const merged: ColorMap = { default: {} };
  if (base) {
    for (const [source, map] of Object.entries(base)) {
      merged[source] = { ...(merged[source] ?? {}), ...map };
    }
  }
  if (override) {
    for (const [source, map] of Object.entries(override)) {
      merged[source] = { ...(merged[source] ?? {}), ...map };
    }
  }
  return merged;
};
