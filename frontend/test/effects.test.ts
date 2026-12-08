import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * An effect may return only a cleanup function (or nothing). React keeps whatever an effect returns and calls it on the
 * next run and on unmount; anything else crashes the page with "u is not a function". An expression-bodied effect
 * returns its expression: `useEffect(() => el.scrollIntoView(), …)` was harmless until Chrome's scroll methods began
 * returning a Promise, and then every link in the app crashed. So: block bodies, never async, and `return` only a function.
 */
const SRC = join(__dirname, '..', 'src');
const EFFECT = /^(React\.)?use(Layout|Insertion)?Effect$/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|jsx?)$/.test(f) ? [p] : [];
  });
}

function problems(): string[] {
  const out: string[] = [];
  for (const file of files(SRC)) {
    const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const at = (n: ts.Node) => `${relative(SRC, file)}:${src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1}`;
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && EFFECT.test(n.expression.getText(src)) && n.arguments[0]) {
        const cb = n.arguments[0];
        if (!ts.isArrowFunction(cb) && !ts.isFunctionExpression(cb)) out.push(`${at(n)} passes a named function; write the effect inline`);
        else if (cb.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) out.push(`${at(n)} is async (it returns a Promise)`);
        else if (!ts.isBlock(cb.body)) {
          if (!ts.isArrowFunction(cb.body) && !ts.isFunctionExpression(cb.body)) out.push(`${at(n)} returns its expression; use a block body`);
        } else {
          const returns = (node: ts.Node): ts.ReturnStatement[] => (ts.isFunctionLike(node) && node !== cb ? [] : [...(ts.isReturnStatement(node) ? [node] : []), ...node.getChildren(src).flatMap(returns)]);
          for (const r of returns(cb.body)) if (r.expression && !ts.isArrowFunction(r.expression) && !ts.isFunctionExpression(r.expression)) out.push(`${at(r)} returns something other than a cleanup function`);
        }
      }
      n.forEachChild(visit);
    };
    visit(src);
  }
  return out;
}

describe('effects return only cleanup functions', () => {
  it('no effect returns a value React would call as its cleanup', () => {
    expect(problems()).toEqual([]);
  });
});
