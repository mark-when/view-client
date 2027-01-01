export type ColorScheme = "light" | "dark";

/**
 * Canonical `--mw-*` theme token names (stored unprefixed in JSON and payloads,
 * emitted as `--mw-<name>` CSS custom properties on `:root`).
 */
export const MW_CORE_SURFACE_TOKENS = [
  "bg-primary",
  "bg-secondary",
  "bg-elevated",
  "bg-hover",
  "bg-active",
  "bg-backdrop",
] as const;

export const MW_BORDER_TOKENS = [
  "border-subtle",
  "border-default",
  "border-strong",
  "ring-focus",
] as const;

export const MW_TEXT_TOKENS = [
  "text-primary",
  "text-secondary",
  "text-muted",
  "text-on-accent",
] as const;

export const MW_ACCENT_TOKENS = [
  "accent",
  "accent-hover",
  "accent-subtle",
  "accent-muted",
  "accent-border",
  "accent-50",
  "accent-100",
  "accent-200",
  "accent-300",
  "accent-400",
  "accent-500",
  "accent-600",
  "accent-700",
  "accent-800",
  "accent-900",
  "accent-950",
] as const;

export const MW_STATUS_TOKENS = [
  "status-error",
  "status-error-bg",
  "status-warning",
  "status-warning-bg",
  "status-success",
  "status-success-bg",
  "status-info",
  "status-info-bg",
] as const;

export const MW_CHROME_TOKENS = [
  "radius-sm",
  "radius-md",
  "radius-lg",
  "shadow-sm",
  "shadow-md",
  "sidebar-bg",
  "tab-bg",
  "tab-active-bg",
  "toolbar-bg",
  "dialog-bg",
] as const;

// Layout defaults are shared by light and dark themes. Components constrain
// these lengths where they interact with controls or available space.
export const DEFAULT_LAYOUT_TOKENS = {
  "tab-width": "13rem",
  "tab-radius": "0.4375rem",
  "tab-padding-y": "0.2rem",
  "tab-gap": "0.0625rem",
  "tab-row-height": "40px",
  "tab-row-padding-top": "0.275rem",
  "tab-row-padding-left": "1.5rem",
  "tab-row-padding-left-collapsed": "0.75rem",
  "toolbar-height": "28px",
  "toolbar-padding-x": "0.5rem",
  "chrome-edge-padding": "0.5rem",
  "chrome-panel-padding": "0.75rem",
  "sidebar-row-padding-y": "0.2rem",
  "sidebar-row-padding-x": "0.5rem",
  "menu-item-padding-x": "0.5rem",
  "menu-item-padding-y": "1px",
  "dialog-padding": "0.5rem",
  "button-padding-x": "0.5rem",
  "button-padding-y": "0.25rem",
  "editor-max-width": "768px",
  "editor-padding-x": "1rem",
  "editor-gutter-gap": "0px",
} as const;

export const MW_LAYOUT_TOKENS = Object.keys(
  DEFAULT_LAYOUT_TOKENS
) as (keyof typeof DEFAULT_LAYOUT_TOKENS)[];

export const isLayoutToken = (
  name: string
): name is keyof typeof DEFAULT_LAYOUT_TOKENS =>
  Object.prototype.hasOwnProperty.call(DEFAULT_LAYOUT_TOKENS, name);

export const LAYOUT_LENGTH = /^(?:0|(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:px|rem))$/;

export const MW_TYPOGRAPHY_TOKENS = [
  "font-ui",
  "font-mono",
  "font-editor",
  "font-size-ui",
] as const;

export const MW_EDITOR_TOKENS = [
  "editor-bg",
  "editor-fg",
  "editor-gutter-bg",
  "editor-gutter-fg",
  "editor-cursor",
  "editor-selection",
  "editor-active-line",
  "editor-tooltip-bg",
  "editor-tooltip-fg",
  "editor-tooltip-border",
  "editor-tooltip-selected-bg",
  "editor-tooltip-selected-fg",
  "syntax-date",
  "syntax-recurrence",
  "syntax-section",
  "syntax-tag",
  "syntax-list",
  "syntax-key",
  "syntax-value",
  "syntax-comment",
  "syntax-muted",
  "syntax-link",
  "syntax-code-bg",
  "syntax-heading",
  "syntax-blockquote-border",
] as const;

export const MW_TIMELINE_TOKENS = [
  "timeline-bg",
  "timeline-header-bg",
  "timeline-marker-stroke",
  "timeline-marker-hover-stroke",
  "timeline-weekend-fill",
  "timeline-now-line",
  "timeline-group-fill",
  "timeline-group-stroke",
  "timeline-group-text",
  "timeline-event-title",
  "timeline-event-date",
  "timeline-event-bar-fill",
  "timeline-event-bar-stroke",
  "timeline-percent-fill",
] as const;

export const MW_CALENDAR_TOKENS = [
  "calendar-bg",
  "calendar-grid-border",
  "calendar-today-bg",
  "calendar-header-bg",
  "calendar-event-text",
] as const;

export const MW_RESUME_TOKENS = [
  "resume-bg",
  "resume-surface",
  "resume-border",
  "resume-heading",
  "resume-link",
] as const;

export const MW_TOKEN_NAMES = [
  ...MW_CORE_SURFACE_TOKENS,
  ...MW_BORDER_TOKENS,
  ...MW_TEXT_TOKENS,
  ...MW_ACCENT_TOKENS,
  ...MW_STATUS_TOKENS,
  ...MW_CHROME_TOKENS,
  ...MW_LAYOUT_TOKENS,
  ...MW_TYPOGRAPHY_TOKENS,
  ...MW_EDITOR_TOKENS,
  ...MW_TIMELINE_TOKENS,
  ...MW_CALENDAR_TOKENS,
  ...MW_RESUME_TOKENS,
] as const;

export type MwTokenName = (typeof MW_TOKEN_NAMES)[number];

export const MW_REQUIRED_CORE_TOKENS = [
  "bg-primary",
  "bg-secondary",
  "bg-elevated",
  "border-default",
  "text-primary",
  "text-muted",
  "accent",
] as const;

export type MwRequiredCoreToken = (typeof MW_REQUIRED_CORE_TOKENS)[number];

export const MW_TOKEN_NAME_SET: ReadonlySet<string> = new Set<string>(
  MW_TOKEN_NAMES
);

export interface ViewThemePayload {
  id: string;
  isDark: boolean;
  colorScheme: ColorScheme;
  tokens: Record<string, string>;
}

const VALID_TOKEN_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UNSAFE_CSS_VALUE_RE =
  /[;{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|@import|javascript:|[\u0000-\u001f\u007f]/i;

/**
 * Strips an optional leading `--mw-` prefix and validates the token key format.
 * Returns `null` for malformed names.
 */
export const normalizeTokenName = (name: string): string | null => {
  if (typeof name !== "string") {
    return null;
  }
  const trimmed = name.trim();
  const stripped = trimmed.startsWith("--mw-") ? trimmed.slice(5) : trimmed;
  if (!stripped || !VALID_TOKEN_NAME_RE.test(stripped)) {
    return null;
  }
  return stripped;
};

export const isKnownMwToken = (name: string): name is MwTokenName =>
  MW_TOKEN_NAME_SET.has(name);

export const toCssVariableName = (tokenName: string): `--mw-${string}` => {
  const normalized = normalizeTokenName(tokenName);
  if (!normalized) {
    throw new Error(`Invalid Markwhen theme token name: ${String(tokenName)}`);
  }
  return `--mw-${normalized}`;
};

/**
 * Guards against CSS injection in structured token payloads.
 * Allows standard CSS colors (hex, rgb/rgba, hsl/hsla, oklch/oklab, color-mix,
 * named colors), lengths, radii, shadows, font stacks, and `var(--mw-...)`.
 */
export const isSafeCssTokenValue = (value: string): boolean => {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512) {
    return false;
  }
  if (UNSAFE_CSS_VALUE_RE.test(trimmed)) {
    return false;
  }
  // Ensure parentheses are balanced to prevent broken CSS rules
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) {
        return false;
      }
    }
  }
  return depth === 0;
};

export interface SanitizeTokensResult {
  tokens: Record<string, string>;
  rejected: Array<{ key: string; reason: string }>;
}

export const sanitizeThemeTokens = (
  rawTokens: Record<string, unknown>
): SanitizeTokensResult => {
  const tokens: Record<string, string> = {};
  const rejected: Array<{ key: string; reason: string }> = [];

  for (const [rawKey, rawVal] of Object.entries(rawTokens)) {
    const key = normalizeTokenName(rawKey);
    if (!key) {
      rejected.push({ key: rawKey, reason: "Invalid token name" });
      continue;
    }
    if (typeof rawVal !== "string" || !isSafeCssTokenValue(rawVal)) {
      rejected.push({ key: rawKey, reason: "Unsafe or non-string CSS value" });
      continue;
    }
    tokens[key] = rawVal.trim();
  }

  return { tokens, rejected };
};

const appliedTokenRegistry = new WeakMap<HTMLElement, Set<string>>();

/**
 * Applies a `ViewThemePayload` to a target element (default `document.documentElement`):
 * sets `data-theme`, toggles `.dark`, sets `color-scheme`, writes validated `--mw-*`
 * CSS custom properties, and removes stale tokens from any previously applied theme.
 */
export const applyViewTheme = (
  theme: ViewThemePayload,
  target?: HTMLElement | null
): string[] => {
  const element =
    target ??
    (typeof document !== "undefined" ? document.documentElement : null);
  if (!element) {
    return [];
  }

  const isDark = Boolean(theme.isDark);
  const colorScheme: ColorScheme =
    theme.colorScheme === "dark" || theme.colorScheme === "light"
      ? theme.colorScheme
      : isDark
        ? "dark"
        : "light";

  element.dataset.theme = isDark ? "dark" : "light";
  element.dataset.mwTheme = theme.id;
  element.classList.toggle("dark", isDark);
  element.style.colorScheme = colorScheme;

  const previousVars = appliedTokenRegistry.get(element) ?? new Set<string>();
  const nextVars = new Set<string>();
  const { tokens } = sanitizeThemeTokens(theme.tokens ?? {});

  for (const [key, value] of Object.entries(tokens)) {
    const cssVar = `--mw-${key}`;
    element.style.setProperty(cssVar, value);
    nextVars.add(cssVar);
  }

  for (const oldVar of previousVars) {
    if (!nextVars.has(oldVar)) {
      element.style.removeProperty(oldVar);
    }
  }

  appliedTokenRegistry.set(element, nextVars);
  return Array.from(nextVars);
};

/**
 * Renders a static CSS block declaring `:root` custom properties and `color-scheme`
 * for standalone HTML exports (`ExportDialog` and `@markwhen/mw --theme`).
 */
export const renderThemeCssVariables = (
  theme: ViewThemePayload,
  selector = ":root"
): string => {
  const { tokens } = sanitizeThemeTokens(theme.tokens ?? {});
  const colorScheme: ColorScheme =
    theme.colorScheme === "dark" || theme.colorScheme === "light"
      ? theme.colorScheme
      : theme.isDark
        ? "dark"
        : "light";

  const lines = [`  color-scheme: ${colorScheme};`];
  for (const key of Object.keys(tokens).sort()) {
    lines.push(`  --mw-${key}: ${tokens[key]};`);
  }
  return `${selector} {\n${lines.join("\n")}\n}`;
};
