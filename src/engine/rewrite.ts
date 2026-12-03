/**
 * Hypergraph rewrite engine — match, replace, step, evolve.
 * Deterministic: edge scan order is list order; first complete match wins.
 */

import type {
  EvolveResult,
  Hyperedge,
  Hypergraph,
  Match,
  RewriteEvent,
  RewriteRule,
  StepResult,
  VertexId,
} from './types';

export type * from './types';

/** Build a hypergraph from edge tuples. nextVertex defaults to max numeric id + 1. */
export function hypergraph(edges: readonly Hyperedge[], nextVertex?: number): Hypergraph {
  const cloned = edges.map((e) => Object.freeze([...e]) as Hyperedge);
  let nv = nextVertex;
  if (nv === undefined) {
    let max = 0;
    for (const e of cloned) {
      for (const v of e) if (typeof v === 'number' && Number.isFinite(v) && v > max) max = v;
    }
    nv = max + 1;
  }
  return { edges: cloned, nextVertex: nv };
}

/** The canonical SetReplace demo rule. */
export const SETREPLACE_DEMO_RULE: RewriteRule = {
  id: 'setreplace-demo',
  pattern: [
    ['v1', 'v2', 'v3'],
    ['v2', 'v4', 'v5'],
  ],
  fresh: ['v6'],
  replacement: [
    ['v5', 'v6', 'v1'],
    ['v6', 'v4', 'v2'],
    ['v4', 'v5', 'v3'],
  ],
};

/** Initial state from the SetReplace README worked example. */
export const SETREPLACE_DEMO_INIT: Hyperedge[] = [
  [1, 2, 3],
  [2, 4, 5],
  [4, 6, 7],
];

/**
 * Pattern variables are a single letter plus optional digits (`a`, `v1`, `_x`).
 * Multi-letter names (`claim`, `pending-witness`) are literal tags, so a tagged rule
 * can never bind a witness edge as a claim edge.
 */
export function isPatternVar(name: string): boolean {
  return /^_?[A-Za-z]\d*$/.test(name);
}

function bindEdge(
  pat: readonly string[],
  edge: Hyperedge,
  binding: Record<string, VertexId>,
): Record<string, VertexId> | null {
  if (pat.length !== edge.length) return null;
  const next = { ...binding };
  for (let i = 0; i < pat.length; i++) {
    const name = pat[i];
    const val = edge[i];
    if (!isPatternVar(name)) {
      if (String(val) !== name) return null;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(next, name)) {
      if (next[name] !== val) return null;
    } else {
      next[name] = val;
    }
  }
  return next;
}

/** Every match of `rule.pattern` against `graph`, in deterministic order. */
export function findMatches(graph: Hypergraph, rule: RewriteRule, limit = Infinity): Match[] {
  const pats = rule.pattern;
  if (!pats.length) return [];
  const n = graph.edges.length;
  const matches: Match[] = [];

  function search(depth: number, used: Set<number>, binding: Record<string, VertexId>, indices: number[]): void {
    if (matches.length >= limit) return;
    if (depth === pats.length) {
      matches.push({ edgeIndices: [...indices], binding: { ...binding } });
      return;
    }
    const pat = pats[depth];
    for (let i = 0; i < n; i++) {
      if (used.has(i)) continue;
      const ext = bindEdge(pat, graph.edges[i], binding);
      if (!ext) continue;
      used.add(i);
      indices.push(i);
      search(depth + 1, used, ext, indices);
      indices.pop();
      used.delete(i);
    }
  }

  search(0, new Set(), {}, []);
  return matches;
}

export function findFirstMatch(graph: Hypergraph, rule: RewriteRule): Match | null {
  return findMatches(graph, rule, 1)[0] ?? null;
}

/** Apply one match: consume matched edges, mint fresh vertices, emit replacement. Pure. */
export function applyMatch(graph: Hypergraph, rule: RewriteRule, match: Match, step: number): StepResult {
  const fresh: Record<string, VertexId> = {};
  let nextVertex = graph.nextVertex;
  for (const name of rule.fresh ?? []) fresh[name] = nextVertex++;

  const env: Record<string, VertexId> = { ...match.binding, ...fresh };
  for (const edge of rule.replacement) {
    for (const name of edge) {
      if (isPatternVar(name) && !Object.prototype.hasOwnProperty.call(env, name)) {
        throw new Error(`rewrite: replacement var "${name}" is unbound (not in pattern or fresh)`);
      }
    }
  }

  const produced: Hyperedge[] = rule.replacement.map(
    (pat) => Object.freeze(pat.map((name) => (isPatternVar(name) ? env[name] : name))) as Hyperedge,
  );
  const consumedSet = new Set(match.edgeIndices);
  const consumed = match.edgeIndices.map((i) => Object.freeze([...graph.edges[i]]) as Hyperedge);
  const kept = graph.edges.filter((_, i) => !consumedSet.has(i));

  const event: RewriteEvent = {
    step,
    ruleId: rule.id ?? 'rule',
    consumed,
    produced,
    binding: { ...match.binding },
    fresh: { ...fresh },
  };
  return { graph: { edges: [...kept, ...produced], nextVertex }, event, applied: true };
}

/** One single-event step (SetReplace per-replacement counting). */
export function step(graph: Hypergraph, rule: RewriteRule, stepIndex = 0): StepResult {
  const match = findFirstMatch(graph, rule);
  if (!match) return { graph, event: null, applied: false };
  return applyMatch(graph, rule, match, stepIndex);
}

/** Up to `n` single-event rewrites; stops early when nothing matches. */
export function evolve(graph: Hypergraph, rule: RewriteRule, n: number): EvolveResult {
  if (!Number.isInteger(n) || n < 0) throw new Error(`evolve: n must be a non-negative integer (got ${n})`);
  let current = graph;
  const events: RewriteEvent[] = [];
  let stepsRun = 0;
  for (let i = 0; i < n; i++) {
    const result = step(current, rule, i);
    if (!result.applied || !result.event) break;
    current = result.graph;
    events.push(result.event);
    stepsRun++;
  }
  return { graph: current, events, stepsRun };
}

/** Stable string for equality / snapshots (order-sensitive). */
export function graphKey(graph: Hypergraph): string {
  return `${graph.edges.map((e) => `[${e.join(',')}]`).join(';')}|nv=${graph.nextVertex}`;
}

export function formatEdge(e: Hyperedge): string {
  return `{${e.join(', ')}}`;
}

export function formatGraph(graph: Hypergraph): string {
  return `{${graph.edges.map(formatEdge).join(', ')}}`;
}
