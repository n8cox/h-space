/**
 * The shared space — one hypergraph H that every model writes into.
 *
 * Everything is a hyperedge in H, in H's own language (no side tables of prose):
 *
 *   {model, m, kind}                 a model plugged into the space
 *   {claim, c, k}                    claim c currently holds content k
 *   {by, c, m}                       provenance: m authored c
 *   {pending-witness, c, m}          m agrees with c — not yet admitted
 *   {pending-contest, c, m}          m disagrees with c — not yet admitted
 *   {revision, c, k, m}              m proposes that c should hold content k
 *   {witness, c, m} / {contest, c, m}  admitted judgments
 *
 * `labels` only maps atom ids to display text (model names, content strings).
 */

import { canonicalForm, confluenceOver, criticalPairs, multiway, type ConfluenceReport } from '../engine/causal';
import { hypergraph } from '../engine/rewrite';
import type { Hyperedge, Hypergraph, RewriteRule, VertexId } from '../engine/types';
import { REVISE_CLAIM, TAG, WITNESS_ALGEBRA } from './algebra';
import { formatNumber, parseMathClaim } from './math';

export type ModelKind = 'solver' | 'llm-sim' | 'ollama' | 'classifier' | 'human';

export interface Space {
  graph: Hypergraph;
  labels: Record<string, string>;
  /** Per-model settings (persona, endpoint, …). Not part of H. */
  modelConfig: Record<string, Record<string, string>>;
  counters: Record<string, number>;
}

export function emptySpace(): Space {
  return { graph: hypergraph([], 1), labels: {}, modelConfig: {}, counters: {} };
}

function mint(space: Space, prefix: string): string {
  const n = (space.counters[prefix] ?? 0) + 1;
  space.counters[prefix] = n;
  return `${prefix}${n}`;
}

function push(space: Space, ...edges: Hyperedge[]): void {
  space.graph = { edges: [...space.graph.edges, ...edges], nextVertex: space.graph.nextVertex };
}

/**
 * Equivalence key for content. Two texts with the same key share one content atom, so
 * models that say the same thing differently do not manufacture a false branch.
 *   math claims: same left side (spacing/case/×÷ ignored), same relation, same right-side value
 *   prose:       case, spacing, quotes and trailing punctuation ignored
 * Not semantic: "water boils at 100°C" and "water's boiling point is 100°C" stay different.
 */
export function contentKey(text: string): string {
  const m = parseMathClaim(text);
  if (m) {
    const lhs = m.lhs.toLowerCase().replace(/×/g, '*').replace(/÷/g, '/').replace(/\s+/g, '');
    return `math:${lhs}|${m.rel}|${formatNumber(m.right)}`;
  }
  return `text:${text
    .toLowerCase()
    .replace(/[“”"‘’']/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.!;,]+$/, '')
    .trim()}`;
}

/** Content atoms (`k1`, `k2`…) are graph values, never rule patterns; labels hold the first wording seen. */
export function contentAtom(space: Space, text: string): string {
  const key = contentKey(text);
  for (const [id, t] of Object.entries(space.labels)) if (/^k\d+$/.test(id) && contentKey(t) === key) return id;
  const id = mint(space, 'k');
  space.labels[id] = text.trim();
  return id;
}

export function addModel(space: Space, name: string, kind: ModelKind, config: Record<string, string> = {}): string {
  const id = mint(space, 'm');
  space.labels[id] = name;
  space.modelConfig[id] = config;
  push(space, [TAG.model, id, kind]);
  return id;
}

export function removeModel(space: Space, id: string): void {
  space.graph = {
    ...space.graph,
    edges: space.graph.edges.filter((e) => !(e[0] === TAG.model && e[1] === id) && !e.slice(1).includes(id)),
  };
}

export function addClaim(space: Space, text: string, author: string): string {
  const c = mint(space, 'c');
  const k = contentAtom(space, text);
  push(space, [TAG.claim, c, k], [TAG.by, c, author]);
  return c;
}

export type Judgment = { agree: boolean; revision?: string; reason: string };

export function addJudgment(space: Space, claim: string, model: string, j: Judgment): void {
  const edges: Hyperedge[] = [[j.agree ? TAG.pendingWitness : TAG.pendingContest, claim, model]];
  if (j.revision) edges.push([TAG.revision, claim, contentAtom(space, j.revision), model]);
  push(space, ...edges);
}

// ── reading H ────────────────────────────────────────────────────────────────

export type ModelView = { id: string; name: string; kind: ModelKind };

export function models(space: Space): ModelView[] {
  return space.graph.edges
    .filter((e) => e[0] === TAG.model)
    .map((e) => ({ id: String(e[1]), name: space.labels[String(e[1])] ?? String(e[1]), kind: e[2] as ModelKind }));
}

export type ClaimStanding = 'unwitnessed' | 'pending' | 'machine-witnessed' | 'co-witnessed' | 'contested';

export type ClaimView = {
  id: string;
  /** Current content(s). More than one only if the user hand-edited H. */
  text: string;
  author: string | null;
  witnesses: string[];
  contests: string[];
  pending: { model: string; agree: boolean }[];
  revisions: { model: string; text: string }[];
  standing: ClaimStanding;
  /** Models touching this claim that agree — the derived n-ary ensemble hyperedge. */
  ensemble: string[];
};

export function claims(space: Space): ClaimView[] {
  const E = space.graph.edges;
  const kindOf = new Map(models(space).map((m) => [m.id, m.kind]));
  const ids = [...new Set(E.filter((e) => e[0] === TAG.claim).map((e) => String(e[1])))];
  return ids.map((id) => {
    const about = (tag: string) => E.filter((e) => e[0] === tag && String(e[1]) === id);
    const text = about(TAG.claim)
      .map((e) => space.labels[String(e[2])] ?? String(e[2]))
      .join(' | ');
    const witnesses = about(TAG.witness).map((e) => String(e[2]));
    const contests = about(TAG.contest).map((e) => String(e[2]));
    const pending = [
      ...about(TAG.pendingWitness).map((e) => ({ model: String(e[2]), agree: true })),
      ...about(TAG.pendingContest).map((e) => ({ model: String(e[2]), agree: false })),
    ];
    const revisions = about(TAG.revision).map((e) => ({
      model: String(e[3]),
      text: space.labels[String(e[2])] ?? String(e[2]),
    }));
    const author = about(TAG.by)[0]?.[2];
    let standing: ClaimStanding = 'unwitnessed';
    if (contests.length) standing = 'contested';
    else if (witnesses.some((w) => kindOf.get(w) === 'human')) standing = 'co-witnessed';
    else if (witnesses.length) standing = 'machine-witnessed';
    else if (pending.length) standing = 'pending';
    const ensemble = [...new Set([...witnesses, ...pending.filter((p) => p.agree).map((p) => p.model)])];
    return { id, text, author: author == null ? null : String(author), witnesses, contests, pending, revisions, standing, ensemble };
  });
}

/** Has this model already judged this claim (pending or admitted)? */
export function hasJudged(space: Space, claim: string, model: string): boolean {
  return space.graph.edges.some(
    (e) =>
      [TAG.pendingWitness, TAG.pendingContest, TAG.witness, TAG.contest].includes(e[0] as never) &&
      String(e[1]) === claim &&
      String(e[2]) === model,
  );
}

// ── decoherence ──────────────────────────────────────────────────────────────

export type Outcome = { text: string; count: number };

export type Decoherence = {
  /**
   * exact:   the witness algebra — every ordering accounted for (see below).
   * sampled: any other terminating rule set — a confluence test over random orderings.
   */
  mode: 'exact' | 'sampled';
  /** Every run reached a normal form (always true in exact mode: the algebra terminates). */
  allTerminated: boolean;
  /** Number of distinct terminal states of the whole space. */
  normalForms: number;
  /** Claim ids whose content differs between terminal states — the branch points. */
  branchClaims: string[];
  /** For each branch claim, the distinct outcomes and how many orderings reach each. */
  outcomes: Record<string, Outcome[]>;
  /** Orderings behind each claim's counts (exact: all of them; sampled: the trials). */
  orderings: Record<string, number>;
  /** Vertices touched by a critical pair in the current H (would-branch locations). */
  criticalVertices: VertexId[];
  /** Sampled mode only. */
  report?: ConfluenceReport;
};

const ruleShape = (r: RewriteRule) => JSON.stringify([r.pattern, r.replacement, r.fresh ?? []]);

/** Exactly the witness algebra (ids aside)? */
export function isWitnessAlgebra(rules: readonly RewriteRule[]): boolean {
  const a = rules.map(ruleShape).sort();
  const b = WITNESS_ALGEBRA.map(ruleShape).sort();
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function factorial(n: number): number {
  let r = 1;
  for (let k = 2; k <= n; k++) r *= k;
  return r;
}

/**
 * Exact branch analysis for the witness algebra.
 *
 * Why it is exact: admit-witness / admit-contest consume single tokens keyed by
 * (claim, model) and never compete for an edge, so they commute with everything and
 * cannot change any claim's content. Content changes only through revise-claim, which
 * touches one claim's {claim} edge and that claim's {revision} tokens. Claims are
 * therefore independent, and each claim's final content depends only on the order its
 * own revisions apply. We enumerate that order exhaustively with a merged multiway
 * system and count orderings per terminal state by dynamic programming over the DAG.
 */
function exactDecoherence(space: Space, rules: readonly RewriteRule[]): Decoherence | null {
  const E = space.graph.edges;
  const claimIds = [...new Set(E.filter((e) => e[0] === TAG.claim).map((e) => String(e[1])))];
  const outcomes: Record<string, Outcome[]> = {};
  const orderings: Record<string, number> = {};
  const branchClaims: string[] = [];
  let normalForms = 1;
  for (const c of claimIds) {
    const local = E.filter((e) => (e[0] === TAG.claim || e[0] === TAG.revision) && String(e[1]) === c);
    const revs = local.filter((e) => e[0] === TAG.revision).length;
    if (revs > 9) return null; // 9! orderings is the cap for exhaustive enumeration
    const mw = multiway(hypergraph(local, space.graph.nextVertex), [REVISE_CLAIM], { maxStates: 20000, maxDepth: revs + 1 });
    if (mw.truncated) return null;
    // paths[s] = number of orderings that reach state s
    const paths = new Map<number, number>([[0, 1]]);
    for (const st of [...mw.states].sort((a, b) => a.depth - b.depth)) {
      for (const e of mw.edges) if (e.from === st.id) paths.set(e.to, (paths.get(e.to) ?? 0) + (paths.get(st.id) ?? 0));
    }
    const byText = new Map<string, number>();
    for (const st of mw.states.filter((x) => x.terminal)) {
      const content = st.graph.edges.filter((e) => e[0] === TAG.claim).map((e) => space.labels[String(e[2])] ?? String(e[2]));
      const text = content.join(' | ');
      byText.set(text, (byText.get(text) ?? 0) + (paths.get(st.id) ?? 0));
    }
    orderings[c] = factorial(revs);
    outcomes[c] = [...byText].map(([text, count]) => ({ text, count }));
    normalForms *= byText.size || 1;
    if (byText.size > 1) branchClaims.push(c);
  }
  const pairs = criticalPairs(space.graph, rules);
  return {
    mode: 'exact',
    allTerminated: true,
    normalForms,
    branchClaims,
    outcomes: Object.fromEntries(branchClaims.map((c) => [c, outcomes[c]])),
    orderings,
    criticalVertices: [...new Set(pairs.flatMap((p) => p.edge.slice(1)))],
  };
}

/** Locate where histories disagree: exactly for the witness algebra, by sampling otherwise. */
export function decoherence(space: Space, rules: readonly RewriteRule[], trials = 24): Decoherence {
  if (isWitnessAlgebra(rules)) {
    const exact = exactDecoherence(space, rules);
    if (exact) return exact;
  }
  const report = confluenceOver(space.graph, rules, trials);
  const outcomes: Record<string, Map<string, number>> = {};
  for (const form of report.forms) {
    for (const e of form.graph.edges) {
      if (e[0] !== TAG.claim) continue;
      const c = String(e[1]);
      const text = space.labels[String(e[2])] ?? String(e[2]);
      outcomes[c] ??= new Map();
      outcomes[c].set(text, (outcomes[c].get(text) ?? 0) + form.count);
    }
  }
  const branchClaims = Object.entries(outcomes)
    .filter(([, m]) => m.size > 1)
    .map(([c]) => c);
  const pairs = criticalPairs(space.graph, rules);
  return {
    mode: 'sampled',
    allTerminated: report.allTerminated,
    normalForms: report.forms.length,
    branchClaims,
    outcomes: Object.fromEntries(
      branchClaims.map((c) => [c, [...outcomes[c]].map(([text, count]) => ({ text, count }))]),
    ),
    orderings: Object.fromEntries(branchClaims.map((c) => [c, trials])),
    criticalVertices: [...new Set(pairs.flatMap((p) => p.edge.slice(1)))],
    report,
  };
}

export { canonicalForm };
