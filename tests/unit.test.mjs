import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  applyViewTheme,
  DEFAULT_LAYOUT_TOKENS,
  isLayoutToken,
  isSafeCssTokenValue,
  isViewInitMessage,
  isViewProtocolMessage,
  isViewReadyMessage,
  LAYOUT_LENGTH,
  MW_LAYOUT_TOKENS,
  MW_REQUIRED_CORE_TOKENS,
  MW_TOKEN_NAMES,
  normalizeTokenName,
  renderThemeCssVariables,
  sanitizeThemeTokens,
  toCssVariableName,
  VIEW_INIT_TYPE,
  VIEW_PROTOCOL_VERSION,
  VIEW_READY_TYPE,
} from "../dist/index.js";

test("token normalization and CSS variable naming", () => {
  assert.equal(normalizeTokenName("bg-primary"), "bg-primary");
  assert.equal(normalizeTokenName("--mw-bg-primary"), "bg-primary");
  assert.equal(normalizeTokenName("  --mw-syntax-date  "), "syntax-date");
  assert.equal(normalizeTokenName("BAD_NAME"), null);
  assert.equal(normalizeTokenName(""), null);
  assert.equal(toCssVariableName("accent-500"), "--mw-accent-500");
  assert.equal(toCssVariableName("--mw-accent-500"), "--mw-accent-500");
  assert.throws(() => toCssVariableName("not valid!"));
});

test("isSafeCssTokenValue accepts safe CSS and rejects injection payloads", () => {
  const safe = [
    "#fff",
    "#18181b",
    "rgba(24, 24, 27, 0.5)",
    "color-mix(in srgb, var(--mw-bg-primary) 90%, black)",
    "0 8px 18px rgba(0, 0, 0, 0.14)",
    '"iA-Mono", ui-monospace, monospace',
    "0.375rem",
  ];
  for (const value of safe) {
    assert.equal(isSafeCssTokenValue(value), true, `expected safe: ${value}`);
  }

  const unsafe = [
    "",
    "   ",
    "red; background: url(https://evil.example)",
    "url(https://evil.example/x.png)",
    "expression(alert(1))",
    "@import 'evil.css'",
    "javascript:alert(1)",
    "#fff /* comment */",
    "rgb(1, 2, 3))",
    "rgb(1, 2, 3",
    "red { color: blue }",
    "<script>",
  ];
  for (const value of unsafe) {
    assert.equal(
      isSafeCssTokenValue(value),
      false,
      `expected unsafe: ${value}`
    );
  }
});

test("sanitizeThemeTokens strips unsafe entries and keeps valid ones", () => {
  const { tokens, rejected } = sanitizeThemeTokens({
    "--mw-bg-primary": "#ffffff",
    "text-primary": "#18181b",
    "bad-val": "url(https://evil.example)",
    "BAD KEY": "#000000",
    "non-string": 42,
  });

  assert.deepEqual(tokens, {
    "bg-primary": "#ffffff",
    "text-primary": "#18181b",
  });
  assert.equal(rejected.length, 3);
});

test("applyViewTheme updates classes, dataset, colorScheme, and cleans up stale vars", () => {
  const styles = new Map();
  const classes = new Set();
  const mockEl = {
    dataset: {},
    classList: {
      toggle(name, force) {
        if (force) classes.add(name);
        else classes.delete(name);
      },
    },
    style: {
      colorScheme: "",
      setProperty(k, v) {
        styles.set(k, v);
      },
      removeProperty(k) {
        styles.delete(k);
      },
    },
  };

  applyViewTheme(
    {
      id: "catppuccin:dark",
      isDark: true,
      colorScheme: "dark",
      tokens: {
        "bg-primary": "#1e1e2e",
        "custom-glow": "0 0 8px #89b4fa",
        "evil-token": "url(https://evil.example)",
      },
    },
    mockEl
  );

  assert.equal(mockEl.dataset.theme, "dark");
  assert.equal(mockEl.dataset.mwTheme, "catppuccin:dark");
  assert.equal(classes.has("dark"), true);
  assert.equal(mockEl.style.colorScheme, "dark");
  assert.equal(styles.get("--mw-bg-primary"), "#1e1e2e");
  assert.equal(styles.get("--mw-custom-glow"), "0 0 8px #89b4fa");
  assert.equal(styles.has("--mw-evil-token"), false);

  // Switch to a light theme without `custom-glow`; stale property must be removed.
  applyViewTheme(
    {
      id: "default:light",
      isDark: false,
      colorScheme: "light",
      tokens: {
        "bg-primary": "#ffffff",
      },
    },
    mockEl
  );

  assert.equal(mockEl.dataset.theme, "light");
  assert.equal(classes.has("dark"), false);
  assert.equal(mockEl.style.colorScheme, "light");
  assert.equal(styles.get("--mw-bg-primary"), "#ffffff");
  assert.equal(styles.has("--mw-custom-glow"), false);
});

test("renderThemeCssVariables produces sorted safe :root CSS block", () => {
  const css = renderThemeCssVariables({
    id: "paper:light",
    isDark: false,
    colorScheme: "light",
    tokens: {
      "text-primary": "#222222",
      "bg-primary": "#faf8f5",
      evil: "red; color: blue",
    },
  });

  assert.equal(
    css,
    [
      ":root {",
      "  color-scheme: light;",
      "  --mw-bg-primary: #faf8f5;",
      "  --mw-text-primary: #222222;",
      "}",
    ].join("\n")
  );
});

test("protocol v2 type guards accept valid messages and reject v1/malformed", () => {
  assert.equal(
    isViewReadyMessage({
      type: VIEW_READY_TYPE,
      protocolVersion: VIEW_PROTOCOL_VERSION,
      instanceId: "pane-1",
    }),
    true
  );
  assert.equal(
    isViewReadyMessage({ type: VIEW_READY_TYPE, protocolVersion: 1 }),
    false
  );
  assert.equal(
    isViewInitMessage({
      type: VIEW_INIT_TYPE,
      protocolVersion: VIEW_PROTOCOL_VERSION,
      sessionId: "mw_sess_123",
    }),
    true
  );
  assert.equal(
    isViewProtocolMessage({
      protocolVersion: VIEW_PROTOCOL_VERSION,
      kind: "event",
      type: "theme",
      params: {},
    }),
    true
  );
  assert.equal(
    isViewProtocolMessage({
      type: "appState",
      request: true,
      id: "markwhen_legacy",
    }),
    false
  );
  assert.ok(MW_TOKEN_NAMES.includes("bg-primary"));
  assert.ok(MW_TOKEN_NAMES.includes("timeline-now-line"));
  assert.ok(MW_TOKEN_NAMES.includes("syntax-date"));
});

test("layout token exports and validation helpers", () => {
  assert.ok(MW_LAYOUT_TOKENS.length > 0);
  for (const token of MW_LAYOUT_TOKENS) {
    assert.equal(isLayoutToken(token), true, `expected layout token: ${token}`);
    assert.ok(
      MW_TOKEN_NAMES.includes(token),
      `MW_TOKEN_NAMES missing layout token "${token}"`
    );
    assert.match(
      DEFAULT_LAYOUT_TOKENS[token],
      LAYOUT_LENGTH,
      `invalid default layout length for "${token}": ${DEFAULT_LAYOUT_TOKENS[token]}`
    );
  }
  assert.equal(isLayoutToken("bg-primary"), false);
  assert.equal(isLayoutToken("toString"), false);
  assert.equal(LAYOUT_LENGTH.test("0"), true);
  assert.equal(LAYOUT_LENGTH.test("13rem"), true);
  assert.equal(LAYOUT_LENGTH.test("0.4375rem"), true);
  assert.equal(LAYOUT_LENGTH.test(".5rem"), true);
  assert.equal(LAYOUT_LENGTH.test("40px"), true);
  assert.equal(LAYOUT_LENGTH.test("100%"), false);
  assert.equal(LAYOUT_LENGTH.test("-4px"), false);
  assert.equal(LAYOUT_LENGTH.test("calc(10px + 2px)"), false);
});

test("monorepo token parity: view-client and antemeridiem tokens.ts match bidirectionally", () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const amTokensPath = path.resolve(
    __dirname,
    "../../antemeridiem/src/Theme/tokens.ts"
  );
  if (!fs.existsSync(amTokensPath)) {
    return; // standalone public subrepo checkout
  }
  const source = fs.readFileSync(amTokensPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const amExports = {};
  const sandbox = { exports: amExports, module: { exports: amExports } };
  vm.runInNewContext(outputText, sandbox, { filename: amTokensPath });
  const am = sandbox.module.exports;

  const vcSet = new Set(MW_TOKEN_NAMES);
  const amSet = new Set(am.MW_TOKEN_NAMES);

  // view-client -> antemeridiem
  for (const token of vcSet) {
    assert.ok(
      amSet.has(token),
      `antemeridiem tokens.ts missing canonical token "${token}"`
    );
  }
  // antemeridiem -> view-client
  for (const token of amSet) {
    assert.ok(
      vcSet.has(token),
      `view-client theme.ts missing canonical token "${token}"`
    );
  }

  assert.deepEqual([...MW_TOKEN_NAMES], [...am.MW_TOKEN_NAMES]);
  assert.deepEqual({ ...DEFAULT_LAYOUT_TOKENS }, { ...am.DEFAULT_LAYOUT_TOKENS });
  assert.deepEqual([...MW_LAYOUT_TOKENS], [...am.MW_LAYOUT_TOKENS]);
  assert.deepEqual([...MW_REQUIRED_CORE_TOKENS], [...am.MW_REQUIRED_CORE_TOKENS]);
  assert.equal(LAYOUT_LENGTH.source, am.LAYOUT_LENGTH.source);
});
