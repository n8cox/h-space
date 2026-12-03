/**
 * A small, safe symbolic-numeric evaluator — the "solver" model's brain.
 *
 * Supports + - * / ^ %, unary minus, parentheses, postfix factorial (n!),
 * constants pi / e / tau, and sqrt cbrt abs floor ceil round sin cos tan asin acos atan
 * ln log log2 log10 exp. Recursive descent; never calls eval.
 *
 * Claims it can judge:  "<expr> = <expr>", "≈", "≠", "<", ">", "<=", ">=".
 */

const FUNCS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  ln: Math.log,
  log: Math.log10,
  log10: Math.log10,
  log2: Math.log2,
  exp: Math.exp,
};
const CONSTS: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E, tau: 2 * Math.PI };

type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };

function tokenize(src: string): Tok[] {
  const s = src.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/√/g, 'sqrt');
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/.exec(s.slice(i));
    if (num) {
      out.push({ t: 'num', v: parseFloat(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-zπ][A-Za-z0-9]*/.exec(s.slice(i));
    if (id) {
      out.push({ t: 'id', v: id[0].toLowerCase() });
      i += id[0].length;
      continue;
    }
    if ('+-*/^%()!,'.includes(c)) {
      out.push({ t: 'op', v: c });
      i++;
      continue;
    }
    throw new Error(`unexpected "${c}"`);
  }
  return out;
}

function factorial(n: number): number {
  if (!Number.isInteger(n) || n < 0) throw new Error('factorial needs a non-negative integer');
  if (n > 170) return Infinity;
  let r = 1;
  for (let k = 2; k <= n; k++) r *= k;
  return r;
}

/** Evaluate an arithmetic expression. Throws on anything it does not understand. */
export function evaluate(src: string): number {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;

  function expr(): number {
    let v = term();
    while (isOp('+') || isOp('-')) {
      const op = toks[p++].v;
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  function term(): number {
    let v = unary();
    for (;;) {
      if (isOp('*') || isOp('/') || isOp('%')) {
        const op = toks[p++].v;
        const r = unary();
        v = op === '*' ? v * r : op === '/' ? v / r : v % r;
      } else if (peek() && (peek()!.t === 'num' || peek()!.t === 'id' || isOp('('))) {
        v *= unary(); // implicit multiplication: 2pi, 3(4+1)
      } else return v;
    }
  }
  function unary(): number {
    if (isOp('-')) {
      p++;
      return -unary();
    }
    if (isOp('+')) {
      p++;
      return unary();
    }
    return power();
  }
  function power(): number {
    const base = postfix();
    if (isOp('^')) {
      p++;
      return Math.pow(base, unary()); // right-associative
    }
    return base;
  }
  function postfix(): number {
    let v = atom();
    while (isOp('!')) {
      p++;
      v = factorial(v);
    }
    return v;
  }
  function atom(): number {
    const t = toks[p++];
    if (!t) throw new Error('unexpected end');
    if (t.t === 'num') return t.v;
    if (t.t === 'op' && t.v === '(') {
      const v = expr();
      if (!isOp(')')) throw new Error('missing )');
      p++;
      return v;
    }
    if (t.t === 'id') {
      if (t.v in FUNCS) {
        if (isOp('(')) {
          p++;
          const a = expr();
          if (!isOp(')')) throw new Error('missing )');
          p++;
          return FUNCS[t.v](a);
        }
        return FUNCS[t.v](power());
      }
      if (t.v in CONSTS) return CONSTS[t.v];
      throw new Error(`unknown name "${t.v}"`);
    }
    throw new Error(`unexpected "${t.v}"`);
  }

  const v = expr();
  if (p !== toks.length) throw new Error(`unexpected "${toks[p].v}"`);
  return v;
}

export type Relation = '=' | '≈' | '≠' | '<' | '>' | '<=' | '>=';

export type MathClaim = { lhs: string; rel: Relation; rhs: string; left: number; right: number };

/** Read "<expr> <rel> <expr>". Returns null if the text is not arithmetic. */
export function parseMathClaim(text: string): MathClaim | null {
  const m = /^(.*?)(<=|>=|≤|≥|!=|≠|≈|~=|==|=|<|>)(.*)$/.exec(text.trim());
  if (!m) return null;
  const relRaw = m[2];
  const rel: Relation =
    relRaw === '≤' ? '<=' : relRaw === '≥' ? '>=' : relRaw === '!=' ? '≠' : relRaw === '~=' ? '≈' : relRaw === '==' ? '=' : (relRaw as Relation);
  const lhs = m[1].trim();
  const rhs = m[3].trim();
  if (!lhs || !rhs) return null;
  try {
    return { lhs, rel, rhs, left: evaluate(lhs), right: evaluate(rhs) };
  } catch {
    return null;
  }
}

export function closeEnough(a: number, b: number, rel = 1e-9): boolean {
  if (a === b) return true;
  return Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
}

export function holds(c: MathClaim): boolean {
  switch (c.rel) {
    case '=':
      return closeEnough(c.left, c.right);
    case '≈':
      return closeEnough(c.left, c.right, 0.01);
    case '≠':
      return !closeEnough(c.left, c.right);
    case '<':
      return c.left < c.right;
    case '>':
      return c.left > c.right;
    case '<=':
      return c.left <= c.right || closeEnough(c.left, c.right);
    case '>=':
      return c.left >= c.right || closeEnough(c.left, c.right);
  }
}

/** Compact number formatting: integers stay exact, others get 10 significant digits. */
export function formatNumber(x: number): string {
  if (!Number.isFinite(x)) return String(x);
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
  return String(parseFloat(x.toPrecision(10)));
}

export function roundSig(x: number, sig: number): number {
  if (x === 0 || !Number.isFinite(x)) return x;
  return parseFloat(x.toPrecision(sig));
}
