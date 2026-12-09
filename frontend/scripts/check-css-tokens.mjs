// Design-system guard for the built CSS and the source that produces it.
// It started as a purge check for legacy token utility classes. Every
// signed-in file has since moved to Signal classes and primitives, so the
// check now runs the other way: a legacy token class anywhere in src fails
// the build. Run after `vite build`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC_DIR = join(FRONTEND_ROOT, "src");
const DIST_ASSETS_DIR = join(FRONTEND_ROOT, "dist", "assets");
const SIGNAL_CSS_FILE = join(SRC_DIR, "ui", "signal.css");
const SIGNAL_ROUTE_FILES = new Set([
  "pages/Landing.tsx",
  "pages/SignIn.tsx",
  "pages/Dashboard.tsx",
  "check/Progress.tsx",
  "rubric/Manage.tsx",
  "rubric/SignalReviewCriteria.tsx",
  "report/SignalReport.tsx",
  "report/SignalReviewSections.tsx",
  "report/SignalDecisionPanel.tsx",
  "report/SignalShareDialog.tsx",
  "report/AdviserView.tsx",
  "flags/FlagDetail.tsx",
  "document/SignalDocumentViewer.tsx",
  "library/SignalLibrary.tsx",
  "library/SignalLibraryAdd.tsx",
  "library/SignalLibraryDetail.tsx",
  "library/SignalLibraryCompare.tsx",
  "shell/SideNavShell.tsx",
  "settings/Settings.tsx",
  "audit/AuditLog.tsx",
  "audit/HistorySections.tsx",
  "storedFiles/StoredFiles.tsx",
  "auth/RequireAuth.tsx",
  "check/NewCheck.tsx",
  "check/UploadManuscriptModal.tsx",
  "check/GroupProposalDialog.tsx",
  "check/GroupProposalFields.tsx",
  "check/GroupAssignmentFields.tsx",
  "check/SavedGroupFields.tsx",
  "rubric/UploadRubricModal.tsx",
  "rubric/RerunModal.tsx",
  "document/ReuseExplorePanel.tsx",
  "document/PassagePairPanel.tsx",
  "document/WorkspaceSteps.tsx",
  "report/ReportVisuals.tsx",
  "library/LibraryContentPane.tsx",
  "upload/UploadAttemptNotice.tsx",
  "overview/Overview.tsx",
  "overview/OverviewCards.tsx",
  "overview/OriginalitySection.tsx",
  "flags/StatCorrection.tsx",
  "panel/PanelPage.tsx",
  "panel/InviteLinkDialog.tsx",
  "panel/InvitePage.tsx",
  "panel/PanelistHome.tsx",
  "panel/ScoreSheetPage.tsx",
  "panel/SheetRow.tsx",
  "panel/PanelComparisonPage.tsx",
  "panel/RoleGate.tsx",
  "rubric/RubricVisuals.tsx",
  "rubric/RubricIdentityForm.tsx",
  "outcomes/StudentOutcomes.tsx",
  "outcomes/OutcomeSetCards.tsx",
  "outcomes/OutcomeDialogs.tsx",
  "panel/comments/CommentsRail.tsx",
  "shell/ChangePasswordDialog.tsx",
]);
// The public pages draw their route boundary through the shared public layout;
// the invite page still draws its own.
const SIGNAL_SELF_BOUNDARY_FILES = new Set(["ui/PublicPage.tsx", "panel/InvitePage.tsx"]);
const PUBLIC_LAYOUT_PAGES = ["pages/Landing.tsx", "pages/SignIn.tsx"];
const SIGNAL_PAGE_FLOW_FILES = new Set([
  "pages/Dashboard.tsx",
  "overview/Overview.tsx",
  "check/Progress.tsx",
  "rubric/Manage.tsx",
  "rubric/SignalReviewCriteria.tsx",
  "report/SignalReport.tsx",
  "flags/FlagDetail.tsx",
  "document/SignalDocumentViewer.tsx",
  "library/SignalLibrary.tsx",
  "library/SignalLibraryAdd.tsx",
  "library/SignalLibraryDetail.tsx",
  "library/SignalLibraryCompare.tsx",
  "settings/Settings.tsx",
  "audit/AuditLog.tsx",
  "panel/PanelPage.tsx",
  "panel/PanelistHome.tsx",
  "panel/ScoreSheetPage.tsx",
  "panel/PanelComparisonPage.tsx",
]);

const sourceFiles = readdirSync(SRC_DIR, { recursive: true })
  .map(String)
  .filter((name) => /\.(?:ts|tsx)$/.test(name) && !/\.test\./.test(name));

const cssFiles = readdirSync(DIST_ASSETS_DIR)
  .filter((name) => name.endsWith(".css"))
  .map((name) => readFileSync(join(DIST_ASSETS_DIR, name), "utf8"));

if (cssFiles.length === 0) {
  console.error("check-css-tokens: no built CSS found — run `npm run build` first");
  process.exit(1);
}

const builtCss = cssFiles.join("\n");

// ---------------------------------------------------------------------------
// Guards added 2026-08-16. Each exists because the thing it checks already
// went wrong once; the purge check above could not see any of them.
// ---------------------------------------------------------------------------
const failures = [];

// BUG-101: three motion tokens were declared in tokens.css, documented in
// DESIGN.md as a live system, and silently tree-shaken by Tailwind because
// nothing referenced them. Measured on the running app, the variable
// resolved to "". This single assertion would have caught it that day.
const REQUIRED_IN_BUILD = [
  "--signal-motion-instant",
  "--signal-motion-ease-exit",
  "--signal-z-toast",
  "--signal-shadow-floating",
  "--color-signal-scrim",
  "--signal-focus-ring-width",
  "--signal-shared-wording-surface",
  "--color-signal-brand",
  "--font-signal-display",
  "--font-signal-interface",
  "--signal-space-4",
  "--signal-radius-control",
  "--signal-shadow-modal",
  "--signal-motion-base",
  "--signal-z-modal",
  "--signal-border-emphasis",
  "--signal-rhythm-attached",
  "--signal-rhythm-control",
  "--signal-rhythm-copy",
  "--signal-rhythm-group",
  "--signal-rhythm-related",
  "--signal-rhythm-related-compact",
  "--signal-rhythm-section",
  "--signal-rhythm-section-compact",
  "--signal-rhythm-dialog",
  "--signal-rhythm-card-padding",
  "--signal-rhythm-card-stack",
  "--signal-link-underline-offset",
  "--signal-sidenav-width",
  "--signal-sidenav-rail-width",
  "--signal-page-header-compact-height",
  "--signal-section-nav-width",
];
for (const token of REQUIRED_IN_BUILD) {
  if (!builtCss.includes(token)) {
    failures.push(`${token} is declared but absent from the built CSS (tree-shaken? needs @theme static)`);
  }
}

const REQUIRED_RHYTHM_SELECTORS = [
  ".signal-page-flow",
  ".signal-section-flow",
  ".signal-group-flow",
  ".signal-copy-flow",
  ".signal-attached-flow",
  ".signal-control-cluster",
];
for (const selector of REQUIRED_RHYTHM_SELECTORS) {
  if (!builtCss.includes(selector)) {
    failures.push(`built CSS does not emit required rhythm selector ${selector}`);
  }
}

// BUG-196: presence is not behavior. Pin the semantic aliases to the approved
// primitive scale and the flow selectors to their semantic roles, including
// the established compact media block. A selector that survives the build but
// silently regresses to `gap: 0` must fail this guard.
const tokenSource = readFileSync(join(SRC_DIR, "tokens.css"), "utf8");
const rhythmSource = readFileSync(SIGNAL_CSS_FILE, "utf8");
const REQUIRED_RHYTHM_VALUES = new Map([
  ["--signal-rhythm-attached", "var(--signal-space-2)"],
  ["--signal-rhythm-control", "var(--signal-space-3)"],
  ["--signal-rhythm-copy", "var(--signal-space-4)"],
  ["--signal-rhythm-group", "var(--signal-space-5)"],
  ["--signal-rhythm-related", "var(--signal-space-6)"],
  ["--signal-rhythm-related-compact", "var(--signal-space-5)"],
  ["--signal-rhythm-section", "var(--signal-space-10)"],
  ["--signal-rhythm-section-compact", "var(--signal-space-8)"],
  ["--signal-rhythm-dialog", "var(--signal-space-5)"],
  ["--signal-rhythm-card-padding", "var(--signal-space-5)"],
  ["--signal-rhythm-card-stack", "var(--signal-space-3)"],
]);

function customPropertyValues(source, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...source.matchAll(new RegExp(`${escaped}\\s*:\\s*([^;]+);`, "g"))]
    .map((match) => match[1].trim());
}

function cssBlockAfter(source, marker) {
  const markerIndex = source.indexOf(marker);
  const openIndex = markerIndex < 0 ? -1 : source.indexOf("{", markerIndex + marker.length);
  if (openIndex < 0) return "";
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex + 1, index);
    }
  }
  return "";
}

function cssBlocksAfterAll(source, marker) {
  const blocks = [];
  let fromIndex = 0;
  let markerIndex = source.indexOf(marker, fromIndex);
  while (markerIndex >= 0) {
    blocks.push(cssBlockAfter(source.slice(markerIndex), marker));
    fromIndex = markerIndex + marker.length;
    markerIndex = source.indexOf(marker, fromIndex);
  }
  return blocks;
}

function rulePropertyValues(source, selector, property) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedProperty = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rules = source.matchAll(
    new RegExp(`(?:^|[{},])\\s*${escapedSelector}\\s*\\{([^{}]*)\\}`, "gm"),
  );
  const values = [];
  for (const rule of rules) {
    const value = rule[1].match(new RegExp(`${escapedProperty}\\s*:\\s*([^;]+);`))?.[1].trim();
    if (value !== undefined) values.push(value);
  }
  return values;
}

function validateRhythmContract(candidateTokens, candidateRhythm) {
  const violations = [];

  for (const [name, expectedValue] of REQUIRED_RHYTHM_VALUES) {
    const actualValues = customPropertyValues(candidateTokens, name);
    if (actualValues.length !== 1 || actualValues[0] !== expectedValue) {
      violations.push(
        `${name} must have exactly one ${expectedValue} declaration; found ${actualValues.join(", ") || "missing"}`,
      );
    }
  }

  const requiredFlowGaps = new Map([
    [".signal-page-flow", ["var(--signal-rhythm-section)", "var(--signal-rhythm-section-compact)"]],
    [".signal-section-flow", ["var(--signal-rhythm-related)", "var(--signal-rhythm-related-compact)"]],
    [".signal-group-flow", ["var(--signal-rhythm-group)"]],
    [".signal-copy-flow", ["var(--signal-rhythm-copy)"]],
    [".signal-attached-flow", ["var(--signal-rhythm-attached)"]],
    [".signal-control-cluster", ["var(--signal-rhythm-control)"]],
  ]);
  for (const [selector, expectedValues] of requiredFlowGaps) {
    const actualValues = rulePropertyValues(candidateRhythm, selector, "gap");
    if (
      actualValues.length !== expectedValues.length
      || actualValues.some((value, index) => value !== expectedValues[index])
    ) {
      violations.push(
        `${selector} gap declarations must be ${expectedValues.join(" then ")}; found ${actualValues.join(" then ") || "missing"}`,
      );
    }
  }

  const settingsNavOffsets = rulePropertyValues(
    candidateRhythm,
    ".signal-section-nav",
    "inset-block-start",
  );
  const expectedSettingsNavOffsets = [
    "calc(var(--signal-workspace-header-height) + var(--signal-space-5))",
  ];
  if (
    settingsNavOffsets.length !== expectedSettingsNavOffsets.length
    || settingsNavOffsets.some((value, index) => value !== expectedSettingsNavOffsets[index])
  ) {
    violations.push(
      `.signal-section-nav must stick below the top chrome of the shell; found ${settingsNavOffsets.join(" then ") || "missing"}`,
    );
  }

  const workspaceHorizontalOverflow = rulePropertyValues(
    candidateRhythm,
    ".signal-workspace-main",
    "overflow-x",
  );
  if (
    workspaceHorizontalOverflow.length !== 1
    || workspaceHorizontalOverflow[0] !== "clip"
  ) {
    violations.push(
      `.signal-workspace-main must use overflow-x: clip so compact sticky descendants follow the viewport; found ${workspaceHorizontalOverflow.join(", ") || "missing"}`,
    );
  }

  const compactRhythmSource = cssBlocksAfterAll(candidateRhythm, "@media (max-width: 767px)")
    .find((block) => block.includes(".signal-page-flow")) ?? "";
  for (const [selector, expectedValue] of [
    [".signal-page-flow", "var(--signal-rhythm-section-compact)"],
    [".signal-section-flow", "var(--signal-rhythm-related-compact)"],
  ]) {
    const actualValues = rulePropertyValues(compactRhythmSource, selector, "gap");
    if (actualValues.length !== 1 || actualValues[0] !== expectedValue) {
      violations.push(
        `compact ${selector} gap must have exactly one ${expectedValue} declaration; found ${actualValues.join(", ") || "missing"}`,
      );
    }
  }

  return violations;
}

failures.push(...validateRhythmContract(tokenSource, rhythmSource));

// BUG-085: raw z-index values. Eleven layering sites now carry a --z-* token
// (9 class-based + 2 inline in CoachMark); before the migration the skip link
// and the modal backdrop were BOTH z-50, a genuine tie broken only by paint
// order. Use the scale.
//
// GUARD GAP, named by UX review 2026-08-16 and not yet closed: this catches a
// raw z-index but NOT a component using --z-raised without `isolation:
// isolate` on its own root, which DESIGN.md §1.9 requires. Stepper.tsx shipped
// exactly that violation on the same change that wrote the rule.
const RAW_Z = /(?:^|[\s"'`])z-(?:\[)?\d+\]?|zIndex:\s*\d/;
// D4: 2 of 12 animation sites shipped with no reduced-motion guard.
//
// KNOWN LIMITATION, found while negative-testing this guard: it works at line
// granularity, so a line that carries one correctly-guarded animation masks an
// unguarded one on the same line. Planting `animate-pulse` onto
// StatusPill.tsx:47 (which already has motion-safe:animate-spin) is NOT caught.
// Both halves are otherwise verified to fail on a planted violation and pass
// when it is removed. Tightening this needs a real JSX class parser; the line
// check catches the realistic case (a new element with a new animation).
const ANIM = /(?:^|[\s"'`])animate-[a-z[]/;

for (const name of sourceFiles) {
  const lines = readFileSync(join(SRC_DIR, name), "utf8").split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    // Skip comment lines. A comment that mentions a class is prose, not a
    // usage — AppShell.tsx:123 documents a spinner "minus the animate-spin
    // class" and tripped this guard on its first run. Same lesson as
    // tools/check_dashes.py: a naive line grep over source is mostly noise.
    const code = line.trim();
    if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) continue;
    if (RAW_Z.test(line)) {
      failures.push(`${name}:${i + 1} raw z-index — use a --z-* token (DESIGN.md §1.9)`);
    }
    if (
      ANIM.test(line) &&
      !line.includes("motion-safe:") &&
      !line.includes("motion-reduce:")
    ) {
      failures.push(
        `${name}:${i + 1} animate-* with no motion-safe:/motion-reduce: guard (DESIGN.md §1.10)`,
      );
    }
  }
}

// V-073 migration boundary. The retired UI remains only while routes are
// replaced. Signal routes/components get the complete ground-rule-7 gate now,
// so the legacy baseline cannot hide a new violation or a hybrid route.
const RAW_COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|lab|lch|color)\s*\(/i;
const ARBITRARY_VISUAL_CLASS = /-\[[^\]]+\]/;
const INLINE_STYLE = /\bstyle\s*=\s*\{\{/;
const LEGACY_VISUAL_CLASS =
  /(?:bg|text|border)-(?:tip|accent|action|panel|canvas|ink|neutral|danger|status|severity|step)-/;
// Anything the legacy token block turned into a utility class or a custom
// property: its colours, type scale, radii, shadows, layers and animations.
// No file may use these again; the public pages never did.
const LEGACY_TOKEN_CLASS = new RegExp(
  "(?:^|[\\s\"'`:])(?:"
    + "(?:bg|text|border|ring|divide|outline|fill|stroke|accent|decoration)-"
    + "(?:tip|accent|action|panel|page|ink|neutral|danger|status|severity|step|scrim|link|on-action|on-danger|on-tip|focus-inner|border-input|border-disabled|reuse)(?:-[a-z0-9/]+)*"
    + "|border-border(?:\\/[0-9]+)?"
    + "|text-(?:xs|sm|md|base|lg|xl|2xl)"
    + "|font-(?:sans|medium|semibold|bold)"
    + "|rounded-(?:sm|md|lg|pill)"
    + "|shadow-(?:sm|md|lg)"
    + "|tracking-header"
    + "|z-(?:raised|sticky|nav-scrim|header|dropdown|modal|tour-spotlight|tour-card|toast|skip-link)"
    + "|animate-(?:scrim-in|dialog-in|coachmark-in|panel-in)"
    + ")(?=[\\s\"'`]|$)",
);
const LEGACY_TOKEN_REFERENCE =
  /var\(\s*--(?:color-(?:page|panel|ink|border|action|on-action|link|danger|on-danger|accent|focus-inner|status|severity|step|neutral|tip|on-tip|scrim)|font-sans|text-(?:xs|sm|md|base|lg|xl|2xl)|radius-(?:sm|md|lg|pill)|border-width-|shadow-|z-|elevation-|motion-|animate-|header-height|spacing)/;
// A brand-coloured top border belongs to the shared adviser view only; the
// public pages dropped theirs with V-111. Inside the product, yellow marks
// the current place, step or selection, never a card.
const BRAND_TOP_BORDER = /border-(?:block-start|top)\s*:[^;]*var\(--color-signal-brand\)/;
// A brand bar at the start edge marks quoted evidence or the selected item.
// On an information callout it is decoration, so it is refused.
const BRAND_START_BORDER = /border-inline-start\s*:[^;]*var\(--color-signal-brand\)/;
const BRAND_START_BORDER_ALLOWED = /quote|select|shared|suggestion/;
const BRAND_TOP_BORDER_ALLOWED = new Set([
  ".signal-shared-verdict",
  ".signal-shared-decision",
]);
const RAW_CSS_SIZE = /-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|ch|vh|vw)\b/i;
const CSS_Z_DECLARATION = /\bz-index\s*:\s*([^;]+)/i;
const TRANSITION_ALL = /\btransition(?:-property)?\s*:\s*all\b/i;
const ANIMATION_DECLARATION = /\banimation(?:-name)?\s*:/i;
const TOKENIZED_ANIMATION = /var\(--signal-motion-/;
const FONT_FAMILY_DECLARATION = /\bfont-family\s*:\s*([^;]+)/i;
const SIGNAL_TOKEN_DEF_RE = /(--(?:color-|font-)?signal-[a-z0-9-]+)\s*:/g;
const SIGNAL_TOKEN_REF_RE = /var\(\s*(--(?:color-|font-)?signal-[a-z0-9-]+)/g;
const DEFINED_SIGNAL_TOKENS = new Set(
  [...(tokenSource + "\n" + rhythmSource).matchAll(SIGNAL_TOKEN_DEF_RE)].map(
    (match) => match[1],
  ),
);
// CSS custom properties cannot be used in media-query conditions. Keep the
// shell thresholds and the Library's document-reading threshold (DESIGN §6,
// V-079) are sanctioned. Other one-off breakpoints still fail this gate.
// The manuscript workbench switches to manual panes at the documented
// desktop reading-width boundary; other one-off sizes remain rejected.
const MEDIA_BREAKPOINT = /^@media \(max-width: (?:767|1023|1199)px\) \{$/;

function isCommentLine(code) {
  return code.startsWith("//") || code.startsWith("*") || code.startsWith("/*");
}

// Custom properties the legacy token block declared. A declaration or a
// var() read of any of them in a stylesheet fails the check.
const RETIRED_TOKEN_PATTERN =
  "--(?:color-(?:neutral|tip|on-tip|page|panel|ink|border|action|on-action|link|danger|on-danger|accent|focus-inner|status|reuse|severity|scrim)(?:-[a-z0-9-]+)?"
  + "|font-sans|text-(?:xs|sm|base|md|lg|xl|2xl|3xl)(?:--line-height)?|tracking-(?:header|display)"
  + "|spacing-[0-9]+|header-height(?:-mobile)?|radius-(?:sm|md|lg|full)|border-width-(?:sm|md|lg)"
  + "|shadow-(?:sm|md|lg)|z-[a-z-]+|elevation-[a-z]+|motion-[a-z-]+|animate-[a-z-]+)";
const RETIRED_TOKEN_DECLARATION = new RegExp(String.raw`(?:^|[\s;{])${RETIRED_TOKEN_PATTERN}\s*:`);
const RETIRED_TOKEN_READ = new RegExp(String.raw`var\(\s*${RETIRED_TOKEN_PATTERN}\b`);
const RETIRED_TOKEN_NAMES = [
  "--color-page",
  "--color-ink",
  "--color-accent",
  "--z-modal",
  "--motion-duration-base",
  "--animate-dialog-in",
];
const PUBLIC_SANS = /public[\s_-]?sans/i;

function scanRetiredCss(name, source, target) {
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const code = line.trim();
    if (!code || isCommentLine(code)) continue;
    if (RETIRED_TOKEN_DECLARATION.test(line) || RETIRED_TOKEN_READ.test(line)) {
      target.push(`${name}:${index + 1} retired legacy token -- use a Signal token`);
    }
  }
  scanPublicSans(name, source, target);
}

function scanPublicSans(name, source, target) {
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    if (PUBLIC_SANS.test(line)) {
      target.push(`${name}:${index + 1} Public Sans is retired -- use the Signal font tokens`);
    }
  }
}

function scanLegacyTokens(name, source, target) {
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const code = line.trim();
    if (!code || isCommentLine(code)) continue;
    if (LEGACY_TOKEN_CLASS.test(line)) {
      target.push(`${name}:${index + 1} legacy token class -- use a Signal class or primitive`);
    }
    if (LEGACY_TOKEN_REFERENCE.test(line)) {
      target.push(`${name}:${index + 1} legacy token reference -- use a Signal token`);
    }
  }
}

function scanBrandBorders(source, target) {
  let selector = "";
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const code = line.trim();
    if (!code || isCommentLine(code)) continue;
    const opens = code.match(/^([^{}@][^{}]*)\{/);
    if (opens) selector = opens[1].trim();
    if (BRAND_TOP_BORDER.test(line) && !BRAND_TOP_BORDER_ALLOWED.has(selector)) {
      target.push(`ui/signal.css:${index + 1} brand top border on ${selector || "a rule"} -- yellow marks selection, not a card`);
    }
    if (BRAND_START_BORDER.test(line) && !BRAND_START_BORDER_ALLOWED.test(selector)) {
      target.push(`ui/signal.css:${index + 1} brand start border on ${selector || "a rule"} -- a callout uses a neutral rule; yellow is for quoted evidence and selection`);
    }
  }
}

function scanSignalTsx(name, source, target) {
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const code = line.trim();
    if (!code || isCommentLine(code)) continue;
    if (RAW_COLOR.test(line)) {
      target.push(`${name}:${index + 1} raw color -- declare it in tokens.css`);
    }
    if (ARBITRARY_VISUAL_CLASS.test(line)) {
      target.push(`${name}:${index + 1} arbitrary visual utility -- use a named Signal token`);
    }
    if (INLINE_STYLE.test(line)) {
      target.push(`${name}:${index + 1} inline style -- use a Signal class and token`);
    }
    if (LEGACY_VISUAL_CLASS.test(line)) {
      target.push(`${name}:${index + 1} legacy visual class inside a Signal route/component`);
    }
  }
}

function scanSignalCss(source, target, definedTokens = DEFINED_SIGNAL_TOKENS, name = "ui/signal.css") {
  let braceDepth = 0;
  let reducedMotionDepth = null;

  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const code = line.trim();
    if (!code || isCommentLine(code)) continue;

    for (const refMatch of line.matchAll(SIGNAL_TOKEN_REF_RE)) {
      const tokenName = refMatch[1];
      if (!definedTokens.has(tokenName)) {
        target.push(
          `${name}:${index + 1} undefined token reference ${tokenName} -- declare it in tokens.css`,
        );
      }
    }

    const startsReducedMotion = code.startsWith(
      "@media (prefers-reduced-motion: no-preference)",
    );
    const insideReducedMotion = reducedMotionDepth !== null;

    if (RAW_COLOR.test(line)) {
      target.push(`${name}:${index + 1} raw color -- declare it in tokens.css`);
    }
    if (RAW_CSS_SIZE.test(line) && !MEDIA_BREAKPOINT.test(code)) {
      target.push(`${name}:${index + 1} ad hoc size -- declare a named Signal token`);
    }
    const zDeclaration = line.match(CSS_Z_DECLARATION);
    if (zDeclaration && !zDeclaration[1].trim().startsWith("var(")) {
      target.push(`${name}:${index + 1} raw z-index -- use the Signal z-order scale`);
    }
    if (TRANSITION_ALL.test(line)) {
      target.push(`${name}:${index + 1} transition all -- name the changing properties`);
    }
    if (
      ANIMATION_DECLARATION.test(line) &&
      (!insideReducedMotion || !TOKENIZED_ANIMATION.test(line))
    ) {
      target.push(
        `${name}:${index + 1} animation must use a motion token inside the reduced-motion gate`,
      );
    }
    const fontDeclaration = line.match(FONT_FAMILY_DECLARATION);
    if (fontDeclaration && !fontDeclaration[1].trim().startsWith("var(")) {
      target.push(`${name}:${index + 1} raw font family -- use a Signal font token`);
    }

    const opens = (line.match(/\{/g) ?? []).length;
    const closes = (line.match(/\}/g) ?? []).length;
    braceDepth += opens - closes;
    if (startsReducedMotion) reducedMotionDepth = braceDepth;
    if (reducedMotionDepth !== null && braceDepth < reducedMotionDepth) {
      reducedMotionDepth = null;
    }
  }
}

for (const name of sourceFiles) {
  const normalized = name.replaceAll("\\", "/");
  const source = readFileSync(join(SRC_DIR, name), "utf8");
  // Every file: nothing uses a legacy token again.
  scanLegacyTokens(normalized, source, failures);
  if (!normalized.startsWith("ui/") && !SIGNAL_ROUTE_FILES.has(normalized)) continue;
  scanSignalTsx(normalized, source, failures);
  if (
    SIGNAL_SELF_BOUNDARY_FILES.has(normalized) &&
    (!source.includes('data-design="signal"') || !source.includes("signal-theme"))
  ) {
    failures.push(`${normalized} does not declare the Signal route boundary`);
  }
}

for (const normalized of SIGNAL_PAGE_FLOW_FILES) {
  const source = readFileSync(join(SRC_DIR, normalized), "utf8");
  const routeRoots = source.match(/className="signal-route(?:\s[^"]*)?"/g) ?? [];
  const missingFlow = routeRoots.filter((root) => !root.includes("signal-page-flow"));
  if (routeRoots.length === 0 || missingFlow.length > 0) {
    failures.push(`${normalized} has ${missingFlow.length} route root(s) without signal-page-flow`);
  }
}

const adviserSource = readFileSync(join(SRC_DIR, "report", "AdviserView.tsx"), "utf8");
const sharedRouteRoots = adviserSource.match(/className="signal-shared-route[^"]*"/g) ?? [];
if (
  sharedRouteRoots.length === 0
  || sharedRouteRoots.some((root) => !root.includes("signal-page-flow"))
) {
  failures.push("report/AdviserView.tsx has a shared route root without signal-page-flow");
}

const signalCss = readFileSync(SIGNAL_CSS_FILE, "utf8");
scanSignalCss(signalCss, failures);
scanLegacyTokens("ui/signal.css", signalCss, failures);
scanBrandBorders(signalCss, failures);

// The set-up pictures have their own stylesheet and follow the same rules.
// Its few size tokens are declared in the theme block at its top, the one
// place a raw size may be written, so only the rules after it are scanned.
const SETUP_VISUAL_CSS = "rubric/setup-visual.css";
const setupVisualCss = readFileSync(join(SRC_DIR, SETUP_VISUAL_CSS), "utf8");
const setupVisualRules = setupVisualCss.slice(Math.max(0, setupVisualCss.indexOf("@layer components")));
const setupVisualTokens = new Set([
  ...DEFINED_SIGNAL_TOKENS,
  ...[...setupVisualCss.matchAll(SIGNAL_TOKEN_DEF_RE)].map((match) => match[1]),
]);
const setupVisualFailures = [];
scanSignalCss(setupVisualRules, setupVisualFailures, setupVisualTokens);
scanBrandBorders(setupVisualRules, setupVisualFailures);
scanLegacyTokens(SETUP_VISUAL_CSS, setupVisualCss, failures);
failures.push(...setupVisualFailures.map((message) => message.replace("ui/signal.css", SETUP_VISUAL_CSS)));
// The report's visual stylesheet keeps the same rules as signal.css: tokens
// only, no ad hoc size or colour. It may also read the chart tokens.
const REPORT_VISUAL_CSS = "report/report-visual.css";
const reportVisualCss = readFileSync(join(SRC_DIR, REPORT_VISUAL_CSS), "utf8");
const chartCss = readFileSync(join(SRC_DIR, "ui", "charts", "charts.css"), "utf8");
scanSignalCss(
  reportVisualCss,
  failures,
  new Set([
    ...DEFINED_SIGNAL_TOKENS,
    ...[...(chartCss + "\n" + reportVisualCss).matchAll(SIGNAL_TOKEN_DEF_RE)].map((match) => match[1]),
  ]),
  REPORT_VISUAL_CSS,
);

for (const normalized of PUBLIC_LAYOUT_PAGES) {
  const source = readFileSync(join(SRC_DIR, normalized), "utf8");
  if (!/\bPublic(?:Page|Auth)Layout\b/.test(source)) {
    failures.push(`${normalized} does not render through the shared public layout (ui/PublicPage.tsx)`);
  }
}

// V-111: the legacy token block and the Public Sans font are retired. No
// stylesheet may declare or read a legacy token again, and Public Sans may
// not come back through an import, a font stack or a dependency.
const cssSourceFiles = readdirSync(SRC_DIR, { recursive: true })
  .map(String)
  .filter((name) => name.endsWith(".css"));
for (const name of cssSourceFiles) {
  const normalized = name.replaceAll("\\", "/");
  scanRetiredCss(normalized, readFileSync(join(SRC_DIR, name), "utf8"), failures);
}
for (const name of sourceFiles) {
  const normalized = name.replaceAll("\\", "/");
  scanPublicSans(normalized, readFileSync(join(SRC_DIR, name), "utf8"), failures);
}
for (const name of ["package.json", "index.html"]) {
  scanPublicSans(name, readFileSync(join(FRONTEND_ROOT, name), "utf8"), failures);
}
scanPublicSans("dist/assets/*.css", builtCss, failures);
for (const token of RETIRED_TOKEN_NAMES) {
  if (new RegExp(String.raw`${token}\s*:`).test(builtCss)) {
    failures.push(`built CSS still declares the retired legacy token ${token}`);
  }
}

// No hatching or other repeating texture anywhere: a part of a drawing is a
// solid fill with an outline, and its meaning is carried by the words and
// counts beside it. Comments are stripped first so prose that names the
// old look does not raise a false alarm.
const TEXTURE_PATTERN = /repeating-(?:linear|radial|conic)-gradient\s*\(|<pattern[\s>]/i;

function scanTexture(name, source, found) {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
    .split(/\r?\n/)
    .map((line) => (line.trimStart().startsWith("//") ? "" : line));
  for (const [i, line] of code.entries()) {
    if (TEXTURE_PATTERN.test(line)) found.push(`${name}:${i + 1} repeating texture (hatch) -- use a solid tint with an outline`);
  }
}

const textureFiles = readdirSync(SRC_DIR, { recursive: true })
  .map(String)
  .filter((name) => /\.(?:css|ts|tsx)$/.test(name) && !/\.test\./.test(name));
for (const name of textureFiles) {
  scanTexture(name.replaceAll("\\", "/"), readFileSync(join(SRC_DIR, name), "utf8"), failures);
}

// Permanent negative controls. Each planted defect is passed through the same
// scanner as production source. A regex rewrite cannot keep printing OK after
// it loses the ability to see the defect it claims to reject.
const negativeControls = [
  ["raw color", () => {
    const found = [];
    scanSignalTsx("negative.tsx", 'className="bg-[#ff0000]"', found);
    return found;
  }],
  ["arbitrary value", () => {
    const found = [];
    scanSignalTsx("negative.tsx", 'className="p-[17px]"', found);
    return found;
  }],
  ["inline style", () => {
    const found = [];
    scanSignalTsx("negative.tsx", "style={{ color: token }}", found);
    return found;
  }],
  ["legacy hybrid", () => {
    const found = [];
    scanSignalTsx("negative.tsx", 'className="bg-tip-yellow"', found);
    return found;
  }],
  ["legacy token class in any file", () => {
    const found = [];
    scanLegacyTokens("negative.tsx", 'className="flex text-sm text-ink-secondary"', found);
    return found;
  }],
  ["legacy state class in a template", () => {
    const found = [];
    scanLegacyTokens("negative.tsx", "className={`h-11 ${bad ? \"border-status-attention-text\" : \"border-border-input\"}`}", found);
    return found;
  }],
  ["legacy token in an inline style", () => {
    const found = [];
    scanLegacyTokens("negative.tsx", 'style={{ backgroundColor: "var(--color-panel)" }}', found);
    return found;
  }],
  ["brand top border on a card", () => {
    const found = [];
    scanBrandBorders(".signal-x-card {\n  border-block-start: var(--signal-border-brand) solid var(--color-signal-brand);\n}", found);
    return found;
  }],
  ["brand bar on a callout", () => {
    const found = [];
    scanBrandBorders(".signal-x-callout {\n  border-inline-start: var(--signal-border-brand) solid var(--color-signal-brand);\n}", found);
    return found;
  }],
  ["retired legacy token declared in a stylesheet", () => {
    const found = [];
    scanRetiredCss("negative.css", ":root {\n  --color-page: var(--color-signal-canvas);\n}", found);
    return found;
  }],
  ["retired legacy token read in a stylesheet", () => {
    const found = [];
    scanRetiredCss("negative.css", "body {\n  outline: var(--border-width-lg) solid red;\n}", found);
    return found;
  }],
  ["Public Sans import", () => {
    const found = [];
    scanRetiredCss("negative.css", '@import "@fontsource/public-sans/400.css";', found);
    return found;
  }],
  ["Public Sans dependency", () => {
    const found = [];
    scanPublicSans("package.json", '    "@fontsource/public-sans": "5.3.0",', found);
    return found;
  }],
  ["Public Sans in a font stack", () => {
    const found = [];
    scanPublicSans("negative.tsx", 'const stack = "Public Sans, sans-serif";', found);
    return found;
  }],
  ["raw CSS size", () => {
    const found = [];
    scanSignalCss(".x { padding: 17px; }", found);
    return found;
  }],
  ["unapproved CSS breakpoint", () => {
    const found = [];
    scanSignalCss("@media (max-width: 999px) { .x { display: block; } }", found);
    return found;
  }],
  ["raw CSS z-index", () => {
    const found = [];
    scanSignalCss(".x { z-index: 999; }", found);
    return found;
  }],
  ["transition all", () => {
    const found = [];
    scanSignalCss(".x { transition: all 1s; }", found);
    return found;
  }],
  ["unguarded animation", () => {
    const found = [];
    scanSignalCss(".x { animation: pulse 1s infinite; }", found);
    return found;
  }],
  ["repeating gradient hatch", () => {
    const found = [];
    scanTexture("x.css", ".x { background: repeating-linear-gradient(45deg, red 0 2px, blue 2px 4px); }", found);
    return found;
  }],
  ["svg pattern fill", () => {
    const found = [];
    scanTexture("x.tsx", "const a = <defs><pattern id=\"p\" /></defs>;", found);
    return found;
  }],
  ["undefined Signal CSS token", () => {
    const found = [];
    scanSignalCss(".x { text-underline-offset: var(--signal-nonexistent-token); }", found);
    return found;
  }],
  ["later rhythm-token override", () => validateRhythmContract(
    `${tokenSource}\n:root { --signal-rhythm-attached: 0; }`,
    rhythmSource,
  )],
  ["later flow-gap override", () => validateRhythmContract(
    tokenSource,
    `${rhythmSource}\n.signal-page-flow { gap: 0; }`,
  )],
  ["section navigation header collision", () => validateRhythmContract(
    tokenSource,
    `${rhythmSource}\n.signal-section-nav { inset-block-start: 0; }`,
  )],
  ["desktop window horizontal-overflow guard", () => validateRhythmContract(
    tokenSource,
    `${rhythmSource}\n.signal-workspace-main { overflow-x: hidden; }`,
  )],
];

for (const [label, run] of negativeControls) {
  if (run().length === 0) failures.push(`guard negative control did not reject ${label}`);
}

if (failures.length > 0) {
  console.error(`check-css-tokens: ${failures.length} design-system violation(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `check-css-tokens: OK -- ${sourceFiles.length} source files and ${cssSourceFiles.length} stylesheets free of legacy tokens and Public Sans, ${REQUIRED_IN_BUILD.length} required tokens emitted, Signal source tokenized, ${negativeControls.length} negative controls rejected`,
);
