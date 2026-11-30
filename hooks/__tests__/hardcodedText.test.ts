/**
 * No user-facing English written straight into the code (CHG-110). A literal
 * in JSX text, in a label / hint / placeholder, or passed to a banner, an
 * error setter or Alert.alert never reaches the locale files, so a Spanish
 * screen showed it in English (the scheduler's form errors and banners, the
 * error boundary, the tooltip's "Got it"). Text goes through t() instead.
 *
 * Found with the TypeScript parser, so comments and type names never match.
 * ALLOWED lists what may stay, each with its reason.
 */
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const ROOT = path.resolve(__dirname, '..', '..');
const SOURCE_DIRS = ['app', 'components', 'hooks', 'contexts'];

/** file (relative) → why its literals may stay English. */
const ALLOWED: Record<string, string> = {
  'app/(tabs)/diagnostics.tsx': 'support diagnostics: a developer screen, not reachable in production builds (utils/appEnv.ts)',
  'components/DiagnosticsPanel.tsx': 'part of the diagnostics screen above',
  'app/_layout.tsx': 'the font-loading screen renders before LocaleProvider exists',
  'app/admin.tsx': 'platform-admin screen for the team, not for customers',
  'hooks/useDemandAnalysis.ts': 'no screen uses this hook (grep useDemandAnalysis); word it when it is wired in',
};

const LABEL_ATTRS = /^(accessibilityLabel|accessibilityHint|placeholder|title|label|aria-label)$/;
const MESSAGE_CALLS = /^(showActionBanner|set\w*(Error|Message|Banner|Notice)|alert)$/;
/** Words of two or more letters, twice: a sentence or a label, not an id, a time or a code. */
const looksLikeText = (s: string): boolean => /[A-Za-z]{2,}[^A-Za-z]+[A-Za-z]{2,}/.test(s) || /^[A-Z][a-z]{2,}[.!…]?$/.test(s);

function listSources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'api' ? [] : listSources(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const literalText = (node: ts.Node | undefined): string | null => {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((s) => s.literal.text).join(' ');
  return null;
};

/** The literal of a label / hint / placeholder attribute, else null. */
const attributeText = (node: ts.JsxAttribute): string | null => {
  const init = node.initializer;
  if (!init || !LABEL_ATTRS.test(node.name.getText())) return null;
  if (ts.isStringLiteral(init)) return init.text;
  return ts.isJsxExpression(init) ? literalText(init.expression) : null;
};

const calleeName = (call: ts.CallExpression): string => {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
};

/** A literal argument, or the literal after `??` (`result.error ?? 'Failed to save'`). */
const argumentText = (arg: ts.Expression): string | null => {
  const direct = literalText(arg);
  if (direct !== null) return direct;
  return ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ? literalText(arg.right) : null;
};

function findings(file: string): string[] {
  const rel = path.relative(ROOT, file);
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const report = (node: ts.Node, what: string, text: string) =>
    out.push(`${rel}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}: ${JSON.stringify(text.trim().slice(0, 80))}`);
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node) && /[A-Za-z]{2,}/.test(node.getText())) report(node, 'JSX text', node.getText());
    const label = ts.isJsxAttribute(node) ? attributeText(node) : null;
    if (label !== null && looksLikeText(label)) report(node, (node as ts.JsxAttribute).name.getText(), label);
    if (ts.isCallExpression(node) && MESSAGE_CALLS.test(calleeName(node))) {
      for (const arg of node.arguments) {
        const text = argumentText(arg);
        if (text !== null && looksLikeText(text)) report(arg, `${calleeName(node)}()`, text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

describe('hard-coded user-facing text', () => {
  const files = SOURCE_DIRS.flatMap((dir) => listSources(path.join(ROOT, dir)));

  it('scans the screens and the hooks that word their messages', () => {
    const scanned = files.map((f) => path.relative(ROOT, f));
    expect(scanned).toEqual(expect.arrayContaining(['hooks/useSchedulerHandlers.ts', 'components/ErrorBoundary.tsx', 'app/(tabs)/scheduler.tsx']));
  });

  it('finds a literal when there is one (the check is not blind)', () => {
    const probe = path.join(ROOT, 'hooks', '__tests__', '__probe__.tsx');
    fs.writeFileSync(probe, "export const P = () => { showActionBanner('Shift is already in Draft.', 'info'); return <Text accessibilityLabel=\"Close tooltip\">Got it</Text>; };\ndeclare const showActionBanner: (m: string, k: string) => void; declare const Text: any;\n");
    try {
      expect(findings(probe).map((f) => f.replace(/^.*?:\d+ /, ''))).toEqual([
        'showActionBanner(): "Shift is already in Draft."',
        'accessibilityLabel: "Close tooltip"',
        'JSX text: "Got it"',
      ]);
    } finally {
      fs.unlinkSync(probe);
    }
  });

  it('has no English literal outside t() in a label, JSX text, banner, error or alert', () => {
    const found = files.filter((f) => !ALLOWED[path.relative(ROOT, f)]).flatMap(findings);
    expect(found).toEqual([]);
  });
});
