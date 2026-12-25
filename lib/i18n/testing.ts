import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import ts from "typescript";
import { NAMESPACE_FILES, type Namespace } from "./config";
import { icuArguments } from "./icu";
import { SOURCE } from "./messages";
import identicalOk from "./identical-ok.json";
import ignored from "./server-text-ignore.json";
import { hasServerText, type ServerTextTable } from "./server-text";

type Found = { text: string; line: number };

function sentenceLike(text: string): boolean {
  return /^[A-Z]/.test(text) && /[a-z]/.test(text) && (/\s/.test(text) || /[.?!]$/.test(text));
}

function isLogCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const target = node.expression.expression;
  return ts.isIdentifier(target) && (target.text === "console" || target.text === "logger");
}

/** Every sentence-like string literal in a file (maps such as FAILURE_MESSAGES included). */
export function collectServerText(file: string): Found[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const skip = new Set((ignored as { file: string; text: string }[]).filter((e) => e.file === file).map((e) => e.text));
  const found: Found[] = [];
  const add = (node: ts.Node, text: string) => {
    if (!sentenceLike(text) || skip.has(text)) return;
    found.push({ text, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || isLogCall(node)) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      add(node, node.text);
    } else if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      node.templateSpans.forEach((span, i) => {
        text += `{${i}}${span.literal.text}`;
      });
      add(node, text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * A word or a sentence a person reads: a capital, then lower case ("Yes", "Join: {0}", "Updated: {0}"),
 * or lower-case words with spaces between ("to be announced", "can't be reached."). Codes like "REQUEST" or "UTC" are not.
 */
const readerWord = (raw: string) => {
  // "{0}\n\nInvitees: {1}": the words after a leading value count.
  const text = raw.replace(/^(?:\{\d+\}|\s)+/, "");
  return /^[A-Z][a-z]/.test(text) || /^[a-z][a-z']*(?: [a-z][a-z']*)+[.,:;?!]?$/.test(text) || sentenceLike(text);
};

const sourceFiles = new Map<string, ts.SourceFile>();
function parsed(file: string): ts.SourceFile {
  let source = sourceFiles.get(file);
  if (!source) {
    source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    sourceFiles.set(file, source);
  }
  return source;
}

/** The repo file an import names ("@/lib/x", "./x"); null for packages and JSON. */
function importedFile(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/") ? specifier.slice(2) : specifier.startsWith(".") ? path.join(path.dirname(from), specifier) : null;
  if (base === null) return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (existsSync(candidate)) return path.normalize(candidate);
  return null;
}

type Decl = { file: string; node: ts.Node };

const binds = (name: ts.BindingName, text: string): boolean =>
  ts.isIdentifier(name) ? name.text === text : name.elements.some((e) => !ts.isOmittedExpression(e) && binds(e.name, text));

/** The value a declaration in `statements` gives `name`: a function, or a constant's initializer (a destructured one's whole). */
function declaredIn(file: string, statements: readonly ts.Statement[], name: string): Decl | null | undefined {
  for (const statement of statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return { file, node: statement };
    if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) if (binds(d.name, name)) return d.initializer ? { file, node: d.initializer } : null;
    }
  }
  return undefined;
}

/** A top-level function or constant of a file, or what the file imports under that name. */
function exported(file: string, name: string): Decl | null {
  const source = parsed(file);
  const own = declaredIn(file, source.statements, name);
  if (own !== undefined) return own;
  for (const statement of source.statements) {
    // An import, or a re-export: `export { x as y } from "./z"`.
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
    if (!bindings || !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) continue;
    for (const element of bindings.elements) {
      if (element.name.text !== name) continue;
      const target = importedFile(file, statement.moduleSpecifier.text);
      return target ? exported(target, (element.propertyName ?? element.name).text) : null;
    }
  }
  return null;
}

/** What a name means where it is used: the nearest enclosing declaration, a parameter (nothing to follow), or an import. */
function resolve(file: string, id: ts.Identifier): Decl | null {
  for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((p) => binds(p.name, id.text))) return null;
    if ((ts.isForOfStatement(scope) || ts.isForInStatement(scope)) && ts.isVariableDeclarationList(scope.initializer) && scope.initializer.declarations.some((d) => binds(d.name, id.text))) return null;
    if (ts.isCatchClause(scope) && scope.variableDeclaration && binds(scope.variableDeclaration.name, id.text)) return null;
    const statements = ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope) || ts.isCaseClause(scope) || ts.isDefaultClause(scope) ? scope.statements : null;
    if (!statements) continue;
    if (ts.isSourceFile(scope)) return exported(file, id.text);
    const local = declaredIn(file, statements, id.text);
    if (local !== undefined) return local;
  }
  return null;
}

const isDeclarationName = (node: ts.Identifier) => {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    ((ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isPropertySignature(parent) || ts.isMethodDeclaration(parent)) && parent.name === node)
  );
};

/**
 * Fixed English that reaches a reader: every word or sentence written in code that a mail's `props`,
 * or one of `roots` (a calendar event's or a text message's builder, as `file#function`), is made of.
 * It follows the names they use into the functions and constants behind them, in this file or one it
 * imports, so a helper's "Yes" counts as the mail's. Errors thrown and log lines are not followed.
 * Mails are found by their shape, `{ template: "<name>", props: … }`, in `mailFiles`.
 */
export function collectOutgoingText(mailFiles: readonly string[], roots: readonly string[]): (Found & { file: string })[] {
  const ignore = ignored as { file: string; text: string; why: string }[];
  const found = new Map<string, Found & { file: string }>();
  const seen = new Set<ts.Node>();
  const add = (file: string, node: ts.Node, text: string) => {
    if (!readerWord(text) || ignore.some((e) => e.file === file && e.text === text && !e.why.startsWith("TRACKED GAP"))) return;
    const line = parsed(file).getLineAndCharacterOfPosition(node.getStart()).line + 1;
    found.set(`${file}:${line}:${text}`, { file, line, text });
  };
  const walk = (file: string, node: ts.Node): void => {
    if (seen.has(node)) return;
    seen.add(node);
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isThrowStatement(node) || isLogCall(node)) return;
    if (ts.isNewExpression(node) && /Error$/.test(node.expression.getText())) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) add(file, node, node.text);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      node.templateSpans.forEach((span, i) => {
        text += `{${i}}${span.literal.text}`;
      });
      add(file, node, text);
    }
    // OBJECT.key: only that key's value, when OBJECT is a constant object literal.
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const target = resolve(file, node.expression);
      if (target && ts.isObjectLiteralExpression(target.node)) {
        const entry = target.node.properties.find((p) => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === node.name.text);
        if (entry) walk(target.file, entry);
        return;
      }
    }
    if (ts.isIdentifier(node) && !isDeclarationName(node)) {
      const target = resolve(file, node);
      if (target) follow(target.file, target.node);
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      const target = resolve(file, node.name);
      if (target) follow(target.file, target.node);
    }
    ts.forEachChild(node, (child) => walk(file, child));
  };
  /** Into a function, only what it gives back: its guards' and checks' messages are not the mail's words. */
  const follow = (file: string, node: ts.Node): void => {
    if (!(ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node))) return walk(file, node);
    if (seen.has(node)) return;
    seen.add(node);
    if (!node.body) return;
    if (!ts.isBlock(node.body)) return walk(file, node.body);
    const returns = (n: ts.Node): void => {
      if (ts.isReturnStatement(n) && n.expression) walk(file, n.expression);
      else if (!ts.isFunctionLike(n)) ts.forEachChild(n, returns);
    };
    returns(node.body);
  };
  for (const file of mailFiles) {
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const prop = (name: string) =>
          node.properties.find((p): p is ts.PropertyAssignment | ts.ShorthandPropertyAssignment => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && ts.isIdentifier(p.name) && p.name.text === name);
        const template = prop("template");
        const props = prop("props");
        // `template: "x"` or `"x" as const`; `props: {…}` or the shorthand `props`, a name to follow.
        let name = template && ts.isPropertyAssignment(template) ? template.initializer : undefined;
        while (name && (ts.isAsExpression(name) || ts.isSatisfiesExpression(name) || ts.isParenthesizedExpression(name))) name = name.expression;
        if (props && name && ts.isStringLiteral(name)) walk(file, ts.isPropertyAssignment(props) ? props.initializer : props.name);
      }
      ts.forEachChild(node, visit);
    };
    visit(parsed(file));
  }
  for (const root of roots) {
    const [file, name] = root.split("#");
    const target = exported(file, name);
    if (!target) throw new Error(`No ${name} in ${file}`);
    // A root is read whole: it is the builder itself.
    const node = target.node;
    walk(target.file, (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.body ? node.body : node);
  }
  return [...found.values()].sort((a, b) => `${a.file}:${a.line}`.localeCompare(`${b.file}:${b.line}`, undefined, { numeric: true }));
}

function serverTableOf(namespace: Namespace): ServerTextTable {
  const table: ServerTextTable = { exact: {}, patterns: [] };
  const walk = (value: unknown) => {
    if (typeof value === "string") {
      if (/\{[A-Za-z_]\w*\}/.test(value)) table.patterns.push({ source: value, target: value });
      else table.exact[value] = value;
    } else if (value && typeof value === "object") for (const v of Object.values(value)) walk(v);
  };
  walk((SOURCE.en[namespace] as { server?: unknown }).server);
  return table;
}

/** Fails, listing ready-to-paste lines, when a sentence in `files` is not in the namespace's `server` subtree. */
export function expectServerTextCataloged(files: readonly string[], namespace: Namespace): void {
  const table = serverTableOf(namespace);
  const missing: string[] = [];
  for (const file of files) {
    for (const { text, line } of collectServerText(file)) {
      if (!hasServerText(table, text)) missing.push(`${file}:${line}  ${JSON.stringify(text)}`);
    }
  }
  expect(missing, `Not in messages/en/${NAMESPACE_FILES[namespace]}.json "server":\n${missing.join("\n")}`).toEqual([]);
}

function leaves(value: unknown, path = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      for (const [p, v] of leaves(child, path ? `${path}.${key}` : key)) out.set(p, v);
    }
  } else {
    out.set(path, value);
  }
  return out;
}

function exempt(key: string, en: string): boolean {
  if (!/[A-Za-z]/.test(en)) return true;
  if (!/\s/.test(en.trim()) && en.length <= 12) return true;
  return (identicalOk as string[]).includes(key);
}

/** Parity between en and de for one namespace: rules (a) to (e) of the plan. Keys are named `namespace.dotted.key`. */
export function expectNamespaceComplete(namespace: Namespace, options: { allowEmpty?: boolean } = {}): void {
  const en = leaves(SOURCE.en[namespace]);
  const de = leaves(SOURCE.de[namespace]);
  if (en.size === 0 && !options.allowEmpty) throw new Error(`${namespace}: no keys`);
  const problems: string[] = [];
  for (const [key, value] of en) {
    const name = `${namespace}.${key}`;
    if (typeof value !== "string") problems.push(`${name}: not a string`);
    if (!de.has(key)) {
      problems.push(`${name}: missing in de`);
      continue;
    }
    const german = de.get(key);
    if (typeof german !== "string") {
      problems.push(`${name}: de is not a string`);
      continue;
    }
    if (typeof value !== "string") continue;
    if (icuArguments(value).join() !== icuArguments(german).join()) problems.push(`${name}: ICU arguments differ`);
    if (german === value && !exempt(name, value)) problems.push(`${name}: de equals en`);
  }
  for (const key of de.keys()) if (!en.has(key)) problems.push(`${namespace}.${key}: in de, not in en`);
  expect(problems, problems.join("\n")).toEqual([]);
}
