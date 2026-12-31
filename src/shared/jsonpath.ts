/** JSONPath (RFC 9535), sans exécuter de code : noms, indices, tranches, « * », « .. » et filtres « ?@.prix < 10 ». */
import { tr } from './i18n';


type Node = unknown;
type Selector = (node: Node, root: Node) => Node[];
type Operand = (node: Node, root: Node) => Node[];
type Test = (node: Node, root: Node) => boolean;

/** Un entier trop grand pour un nombre reste exact. */
export function parseJson(text: string): unknown {
  const exact = (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(context?.source ?? '') ? BigInt(context!.source!) : value;
  return JSON.parse(text, exact as (key: string, value: unknown) => unknown);
}
export const writeJson = (value: unknown): string => {
  if (typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) return `[${value.map(writeJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}:${writeJson(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const children = (node: Node): Node[] => (Array.isArray(node) ? node : isObject(node) ? Object.values(node) : []);
const everyNode = (node: Node): Node[] => [node, ...children(node).flatMap(everyNode)];

export function equal(a: unknown, b: unknown): boolean {
  if (typeof a === 'bigint' || typeof b === 'bigint') return (typeof a === 'bigint' || typeof a === 'number') && (typeof b === 'bigint' || typeof b === 'number') && a == b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]));
  }
  return a === b;
}

class Parser {
  private pos = 0;
  constructor(private readonly text: string) {}

  private fail(): never {
    throw new Error(tr`JSONPath non compris : ${this.text}${this.pos ? tr`, à partir de « ${this.text.slice(this.pos, this.pos + 20)} »` : ''}`);
  }
  private match(re: RegExp): RegExpExecArray | null {
    re.lastIndex = this.pos;
    const found = re.exec(this.text);
    if (found) this.pos += found[0].length;
    return found;
  }
  private take(token: string): boolean {
    this.match(/\s+/y);
    const here = this.text.startsWith(token, this.pos);
    if (here) this.pos += token.length;
    return here;
  }

  whole(): Selector {
    if (!this.take('$')) this.fail();
    const path = this.segments();
    this.match(/\s+/y);
    if (this.pos < this.text.length) this.fail();
    return path;
  }

  private segments(): Selector {
    const steps: Selector[] = [];
    for (;;) {
      const deep = !!this.match(/\s*\.\.(?=[[*\p{L}_])/uy);
      const name = this.match(deep ? /[\p{L}_][\p{L}\p{N}_-]*/uy : /\s*\.([\p{L}_][\p{L}\p{N}_-]*)/uy);
      let step: Selector;
      if (name) step = this.named(name[1] ?? name[0]);
      else if (this.match(deep ? /\*/y : /\s*\.\*/y)) step = children;
      else if (this.match(/\s*\[/y)) step = this.bracket();
      else if (deep) this.fail();
      else break;
      steps.push(deep ? (node, root) => everyNode(node).flatMap((n) => step(n, root)) : step);
    }
    return (node, root) => steps.reduce((nodes, step) => nodes.flatMap((n) => step(n, root)), [node]);
  }

  private named = (name: string): Selector => (node) => (isObject(node) && Object.hasOwn(node, name) ? [node[name]] : []);

  private bracket(): Selector {
    const all: Selector[] = [];
    do all.push(this.selector());
    while (this.take(','));
    if (!this.take(']')) this.fail();
    return (node, root) => all.flatMap((s) => s(node, root));
  }

  private selector(): Selector {
    if (this.take('*')) return children;
    if (this.take('?')) {
      const test = this.or();
      return (node, root) => children(node).filter((n) => test(n, root));
    }
    const text = this.quoted();
    if (text !== undefined) return this.named(text);
    const slice = this.match(/\s*(-?\d+)?\s*:\s*(-?\d+)?\s*(?::\s*(-?\d+)?)?/y);
    if (slice) {
      const [from, to, step = 1] = slice.slice(1).map((n) => (n === undefined ? undefined : Number(n)));
      return (node) => (Array.isArray(node) ? cut(node, from, to, step) : []);
    }
    const index = this.match(/\s*(-?\d+)/y);
    if (!index) return this.fail();
    const at = Number(index[1]);
    return (node) => (Array.isArray(node) && at < node.length && at >= -node.length ? [node.at(at)] : []);
  }

  private quoted(): string | undefined {
    const found = this.match(/\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/y);
    if (!found) return undefined;
    const json = found[1] ?? found[2].replaceAll("\\'", "'").replace(/\\[^]|"/g, (c) => (c === '"' ? '\\"' : c));
    try {
      return JSON.parse(`"${json}"`) as string;
    } catch {
      return this.fail();
    }
  }

  private or(): Test {
    const all = [this.and()];
    while (this.take('||')) all.push(this.and());
    return (n, r) => all.some((t) => t(n, r));
  }
  private and(): Test {
    const all = [this.test()];
    while (this.take('&&')) all.push(this.test());
    return (n, r) => all.every((t) => t(n, r));
  }
  private test(): Test {
    if (this.match(/\s*!(?!=)/y)) {
      const test = this.test();
      return (n, r) => !test(n, r);
    }
    if (this.take('(')) {
      const test = this.or();
      if (!this.take(')')) this.fail();
      return test;
    }
    const call = this.match(/\s*(match|search)\s*\(/y);
    if (call) {
      const text = this.operand();
      if (!this.take(',')) this.fail();
      const pattern = this.operand();
      if (!this.take(')')) this.fail();
      return (n, r) => {
        const [[value], [source]] = [text(n, r), pattern(n, r)];
        return typeof value === 'string' && typeof source === 'string' && new RegExp(call[1] === 'match' ? `^(?:${source})$` : source, 'u').test(value);
      };
    }
    const left = this.operand();
    const operator = this.match(/\s*(==|!=|<=|>=|<|>)/y)?.[1];
    if (!operator) return (n, r) => left(n, r).length > 0;
    const right = this.operand();
    return (n, r) => compare(left(n, r), operator, right(n, r));
  }

  private operand(): Operand {
    const start = this.match(/\s*([@$])/y)?.[1];
    if (start) {
      const path = this.segments();
      return (node, root) => path(start === '@' ? node : root, root);
    }
    const call = this.match(/\s*(length|count)\s*\(/y)?.[1];
    if (call) {
      const inner = this.operand();
      if (!this.take(')')) this.fail();
      return (n, r) => {
        const found = inner(n, r);
        if (call === 'count') return [found.length];
        const [v] = found;
        return typeof v === 'string' ? [[...v].length] : v && typeof v === 'object' ? [children(v).length] : [];
      };
    }
    const text = this.quoted();
    if (text !== undefined) return () => [text];
    const literal = this.match(/\s*(true\b|false\b|null\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/y);
    if (!literal) return this.fail();
    const value = parseJson(literal[1]);
    return () => [value];
  }
}

function compare(left: Node[], operator: string, right: Node[]): boolean {
  const same = left.length === right.length && (!left.length || equal(left[0], right[0]));
  if (operator === '==') return same;
  if (operator === '!=') return !same;
  if (operator.endsWith('=') && same) return true;
  const [[a], [b]] = [left, right] as [any[], any[]];
  const number = (v: unknown) => typeof v === 'number' || typeof v === 'bigint';
  if (!(number(a) && number(b)) && !(typeof a === 'string' && typeof b === 'string')) return false;
  return operator.startsWith('<') ? a < b : a > b;
}

function cut(list: Node[], from: number | undefined, to: number | undefined, step: number): Node[] {
  if (!step) return [];
  const n = list.length;
  const at = (i: number, low: number, high: number) => Math.min(Math.max(i < 0 ? n + i : i, low), high);
  const out: Node[] = [];
  if (step > 0) for (let i = at(from ?? 0, 0, n); i < at(to ?? n, 0, n); i += step) out.push(list[i]);
  else for (let i = from === undefined ? n - 1 : at(from, -1, n - 1); i > (to === undefined ? -1 : at(to, -1, n - 1)); i += step) out.push(list[i]);
  return out;
}

/** Toutes les valeurs que désigne le chemin. */
export function jsonPath(path: string, root: unknown): unknown[] {
  return new Parser(path).whole()(root, root);
}
