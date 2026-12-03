/**
 * Causal graph, multi-rule evolution, multiway states, confluence and critical pairs.
 *
 * - Causal graph: event A precedes event B iff B consumed a hyperedge A produced.
 *   Time is derived from the event log, never stored.
 * - Causal invariance / confluence: evolve under many orderings; if every terminal
 *   state is the same there is one objective history.
 * - Where it fails, the branch point is a specific location in the hypergraph —
 *   the place two rewrites both want to consume.
 */

import { applyMatch, findMatches, hypergraph } from './rewrite';
import type { Hyperedge, Hypergraph, Match, RewriteEvent, RewriteRule, VertexId } from './types';

export function edgeKey(e: Hyperedge): string {
  return e.map(String).join('\u0000');
}

// ── causal graph ─────────────────────────────────────────────────────────────

export type CausalLink = { from: number; to: number; via: Hyperedge };

export type CausalGraph = {
  eventCount: number;
  links: CausalLink[];
  /** Longest-path depth of each event (its causal "time slice"). */
  layer: number[];
};

export function causalGraph(events: readonly RewriteEvent[]): CausalGraph {
  const producedBy = new Map<string, number[]>();
  events.forEach((ev, i) => {
    for (const p of ev.produced) {
      const k = edgeKey(p);
      const list = producedBy.get(k);
      if (list) list.push(i);
      else producedBy.set(k, [i]);
    }
  });

  const links: CausalLink[] = [];
  const seen = new Set<string>();
  events.forEach((ev, j) => {
    for (const c of ev.consumed) {
      // The most recent earlier producer of this exact edge is its cause.
      const producers = (producedBy.get(edgeKey(c)) ?? []).filter((i) => i < j);
      const i = producers[producers.length - 1];
      if (i === undefined) continue;
      const id = `${i}->${j}@${edgeKey(c)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      links.push({ from: i, to: j, via: c });
    }
  });

  const layer = events.map(() => 0);
  for (const l of [...links].sort((a, b) => a.to - b.to)) {
    layer[l.to] = Math.max(layer[l.to], layer[l.from] + 1);
  }
  return { eventCount: events.length, links, layer };
}

export function causalGraphKey(cg: CausalGraph): string {
  return cg.links
    .map((l) => `${l.from}->${l.to}:${edgeKey(l.via)}`)
    .sort()
    .join('|');
}

// ── multi-rule evolution ─────────────────────────────────────────────────────

export type RuleOption = { rule: RewriteRule; match: Match };

export function ruleOptions(graph: Hypergraph, rules: readonly RewriteRule[], limitPerRule = 512): RuleOption[] {
  const opts: RuleOption[] = [];
  for (const rule of rules) for (const match of findMatches(graph, rule, limitPerRule)) opts.push({ rule, match });
  return opts;
}

export type EvolveRulesResult = {
  graph: Hypergraph;
  events: RewriteEvent[];
  steps: number;
  terminated: boolean;
};

export type Chooser = (step: number, count: number) => number;

/** Seeded ordering — the "which rewrite next" axis. */
export function seededChooser(seed: number): Chooser {
  let s = (Math.imul(seed + 1, 2654435761) >>> 0) || 1;
  return (_step, count) => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 8) % count;
  };
}

/** Safe step bound derived from the graph, with headroom for growth. */
export function deriveStepBound(graph: Hypergraph): number {
  return Math.max(64, graph.edges.length * 2);
}

/** Evolve a rule set to normal form (no rule applies) or the step bound, recording events. */
export function evolveRules(
  graph: Hypergraph,
  rules: readonly RewriteRule[],
  choose: Chooser = () => 0,
  maxSteps = deriveStepBound(graph),
): EvolveRulesResult {
  let g = hypergraph(graph.edges, graph.nextVertex);
  const events: RewriteEvent[] = [];
  let steps = 0;
  for (; steps < maxSteps; steps++) {
    const opts = ruleOptions(g, rules);
    if (!opts.length) return { graph: g, events, steps, terminated: true };
    const pick = opts[Math.min(opts.length - 1, Math.max(0, choose(steps, opts.length)))];
    const r = applyMatch(g, pick.rule, pick.match, events.length);
    g = r.graph;
    if (r.event) events.push(r.event);
  }
  return { graph: g, events, steps, terminated: false };
}

// ── canonical form + confluence ──────────────────────────────────────────────

/** Sorted raw edges. A true canonical form only for rule sets that mint no fresh vertices. */
export function canonicalForm(graph: Hypergraph): string {
  return graph.edges
    .map((e) => e.join(','))
    .sort()
    .join(';');
}

/**
 * Isomorphism-aware key for rule sets that mint fresh vertices: numeric vertices are
 * relabelled by Weisfeiler–Lehman colour refinement; string atoms stay fixed. Sound (equal
 * keys ⇒ isomorphic states), though symmetric ties may leave some isomorphic states apart.
 */
export function isoKey(graph: Hypergraph): string {
  const isFree = (v: VertexId) => typeof v === 'number';
  const verts = [...new Set(graph.edges.flat().filter(isFree))] as number[];
  let color = new Map<number, string>(verts.map((v) => [v, '']));
  const sig = (e: Hyperedge, c: Map<number, string>) => e.map((a) => (isFree(a) ? `#${c.get(a as number)}` : `=${a}`)).join(',');
  for (let round = 0; round < 4; round++) {
    const next = new Map<number, string>();
    for (const v of verts) {
      const occ = graph.edges
        .flatMap((e) => e.map((a, i) => (a === v ? `${i}:${sig(e, color)}` : null)).filter(Boolean))
        .sort()
        .join('|');
      next.set(v, `${color.get(v)}/${occ}`);
    }
    // compress colours to short ranks so strings stay small
    const ranks = [...new Set(next.values())].sort();
    color = new Map(verts.map((v) => [v, String(ranks.indexOf(next.get(v)!))]));
  }
  const firstSeen = new Map<number, number>();
  [...graph.edges]
    .sort((a, b) => sig(a, color).localeCompare(sig(b, color)))
    .flat()
    .forEach((a) => {
      if (isFree(a) && !firstSeen.has(a as number)) firstSeen.set(a as number, firstSeen.size);
    });
  const order = [...verts].sort(
    (a, b) => Number(color.get(a)) - Number(color.get(b)) || firstSeen.get(a)! - firstSeen.get(b)!,
  );
  const relabel = new Map(order.map((v, i) => [v, i]));
  return graph.edges
    .map((e) => e.map((a) => (isFree(a) ? `v${relabel.get(a as number)}` : String(a))).join(','))
    .sort()
    .join(';');
}

export function mintsFresh(rules: readonly RewriteRule[]): boolean {
  return rules.some((r) => (r.fresh?.length ?? 0) > 0);
}

export type ConfluenceReport = {
  confluent: boolean;
  /** Distinct terminal states, each with one representative run. */
  forms: { key: string; graph: Hypergraph; events: RewriteEvent[]; count: number }[];
  trials: number;
  allTerminated: boolean;
};

/**
 * Confluence over terminal states: evolve under many orderings, compare normal forms.
 * A verdict from runs that never terminated is not a verdict — `allTerminated` says so.
 */
export function confluenceOver(
  graph: Hypergraph,
  rules: readonly RewriteRule[],
  trials = 24,
  maxSteps = deriveStepBound(graph),
): ConfluenceReport {
  const forms = new Map<string, { key: string; graph: Hypergraph; events: RewriteEvent[]; count: number }>();
  let allTerminated = true;
  for (let t = 0; t < trials; t++) {
    const choose: Chooser = t === 0 ? () => 0 : t === 1 ? (_s, c) => c - 1 : seededChooser(t);
    const r = evolveRules(graph, rules, choose, maxSteps);
    if (!r.terminated) allTerminated = false;
    const key = canonicalForm(r.graph);
    const hit = forms.get(key);
    if (hit) hit.count++;
    else forms.set(key, { key, graph: r.graph, events: r.events, count: 1 });
  }
  return {
    confluent: allTerminated && forms.size === 1,
    forms: [...forms.values()],
    trials,
    allTerminated,
  };
}

// ── critical pairs (branch points) ───────────────────────────────────────────

export type CriticalPair = {
  ruleA: string;
  ruleB: string;
  /** Index of the edge both rewrites want to consume. */
  sharedEdge: number;
  edge: Hyperedge;
};

/** Every pair of distinct available rewrites that would consume the same edge. */
export function criticalPairs(graph: Hypergraph, rules: readonly RewriteRule[]): CriticalPair[] {
  const all = ruleOptions(graph, rules, 256).map((o) => ({ ruleId: o.rule.id ?? 'rule', match: o.match }));
  const pairs: CriticalPair[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      const sameSites =
        a.ruleId === b.ruleId &&
        a.match.edgeIndices.length === b.match.edgeIndices.length &&
        [...a.match.edgeIndices].sort().join() === [...b.match.edgeIndices].sort().join();
      if (sameSites) continue;
      for (const idx of a.match.edgeIndices) {
        if (!b.match.edgeIndices.includes(idx)) continue;
        const key = `${idx}|${[a.ruleId, b.ruleId].sort().join('|')}|${a.match.edgeIndices}|${b.match.edgeIndices}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push({ ruleA: a.ruleId, ruleB: b.ruleId, sharedEdge: idx, edge: graph.edges[idx] });
      }
    }
  }
  return pairs;
}

// ── multiway states graph ────────────────────────────────────────────────────

export type MultiwayState = { id: number; key: string; graph: Hypergraph; depth: number; terminal: boolean };
export type MultiwayEdge = { from: number; to: number; ruleId: string };
export type MultiwaySystem = {
  states: MultiwayState[];
  edges: MultiwayEdge[];
  truncated: boolean;
  /** States with more than one distinct successor — where histories split. */
  branchStates: number[];
  /** States reached from more than one parent — where histories merge again. */
  mergeStates: number[];
};

/**
 * Breadth-first multiway evolution: every available rewrite from every state, with
 * identical states merged (by canonical form). Capped so it stays interactive.
 */
export function multiway(
  graph: Hypergraph,
  rules: readonly RewriteRule[],
  opts: { maxStates?: number; maxDepth?: number } = {},
): MultiwaySystem {
  const maxStates = opts.maxStates ?? 120;
  const maxDepth = opts.maxDepth ?? 12;
  const keyOf = mintsFresh(rules) ? isoKey : canonicalForm;
  const start = hypergraph(graph.edges, graph.nextVertex);
  const states: MultiwayState[] = [{ id: 0, key: keyOf(start), graph: start, depth: 0, terminal: false }];
  const byKey = new Map<string, number>([[states[0].key, 0]]);
  const edges: MultiwayEdge[] = [];
  const edgeSeen = new Set<string>();
  let truncated = false;
  let frontier = [0];

  while (frontier.length) {
    const next: number[] = [];
    for (const sid of frontier) {
      const s = states[sid];
      if (s.depth >= maxDepth) {
        truncated = true;
        continue;
      }
      const options = ruleOptions(s.graph, rules, 64);
      if (!options.length) {
        s.terminal = true;
        continue;
      }
      for (const o of options) {
        const r = applyMatch(s.graph, o.rule, o.match, s.depth);
        const k = keyOf(r.graph);
        let tid = byKey.get(k);
        if (tid === undefined) {
          if (states.length >= maxStates) {
            truncated = true;
            continue;
          }
          tid = states.length;
          states.push({ id: tid, key: k, graph: r.graph, depth: s.depth + 1, terminal: false });
          byKey.set(k, tid);
          next.push(tid);
        }
        const ek = `${sid}>${tid}`;
        if (!edgeSeen.has(ek)) {
          edgeSeen.add(ek);
          edges.push({ from: sid, to: tid, ruleId: o.rule.id ?? 'rule' });
        }
      }
    }
    frontier = next;
  }

  const outCount = new Map<number, number>();
  const inCount = new Map<number, number>();
  for (const e of edges) {
    outCount.set(e.from, (outCount.get(e.from) ?? 0) + 1);
    inCount.set(e.to, (inCount.get(e.to) ?? 0) + 1);
  }
  return {
    states,
    edges,
    truncated,
    branchStates: [...outCount].filter(([, n]) => n > 1).map(([id]) => id),
    mergeStates: [...inCount].filter(([, n]) => n > 1).map(([id]) => id),
  };
}
