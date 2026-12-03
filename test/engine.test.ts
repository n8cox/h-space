import { describe, expect, it } from 'vitest';
import { canonicalForm, causalGraph, confluenceOver, criticalPairs, evolveRules, multiway, seededChooser } from '../src/engine/causal';
import { parseRule, parseRules } from '../src/engine/notation';
import { SETREPLACE_DEMO_INIT, SETREPLACE_DEMO_RULE, evolve, formatGraph, hypergraph } from '../src/engine/rewrite';
import { WITNESS_ALGEBRA, WITNESS_ALGEBRA_TEXT } from '../src/ensemble/algebra';
import { evaluate, parseMathClaim, holds } from '../src/ensemble/math';
import { judge } from '../src/ensemble/plugs';
import { SCENARIOS } from '../src/ensemble/scenarios';
import { addJudgment, claims, decoherence, hasJudged, models } from '../src/ensemble/space';

describe('rewrite engine', () => {
  it('reproduces the SetReplace README first steps deterministically', () => {
    const g = hypergraph(SETREPLACE_DEMO_INIT);
    const a = evolve(g, SETREPLACE_DEMO_RULE, 1);
    // {1,2,3},{2,4,5} -> {5,8,1},{8,4,2},{4,5,3} with v6 minted as 8; {4,6,7} kept
    expect(formatGraph(a.graph)).toBe('{{4, 6, 7}, {5, 8, 1}, {8, 4, 2}, {4, 5, 3}}');
    const b = evolve(g, SETREPLACE_DEMO_RULE, 10);
    const c = evolve(g, SETREPLACE_DEMO_RULE, 10);
    expect(formatGraph(b.graph)).toBe(formatGraph(c.graph));
    expect(b.events.length).toBe(10);
  });

  it('parses SetReplace notation, minting right-only variables fresh', () => {
    const r = parseRule('setreplace: {{v1_,v2_,v3_},{v2_,v4_,v5_}} -> {{v5,v6,v1},{v6,v4,v2},{v4,v5,v3}}');
    expect(r.pattern).toEqual(SETREPLACE_DEMO_RULE.pattern);
    expect(r.replacement).toEqual(SETREPLACE_DEMO_RULE.replacement);
    expect(r.fresh).toEqual(['v6']);
    expect(parseRules(WITNESS_ALGEBRA_TEXT).rules.map((x) => x.id)).toEqual(WITNESS_ALGEBRA.map((x) => x.id));
    expect(parseRules('nonsense').errors.length).toBe(1);
  });

  it('builds a causal graph from consumed/produced edges', () => {
    const r = evolve(hypergraph(SETREPLACE_DEMO_INIT), SETREPLACE_DEMO_RULE, 6);
    const cg = causalGraph(r.events);
    expect(cg.eventCount).toBe(6);
    for (const l of cg.links) expect(l.from).toBeLessThan(l.to);
    expect(Math.max(...cg.layer)).toBeGreaterThan(0);
  });
});

describe('witness algebra', () => {
  const base = () =>
    hypergraph([
      ['claim', 'c1', 'k1'],
      ['pending-witness', 'c1', 'm1'],
      ['pending-witness', 'c1', 'm2'],
      ['pending-contest', 'c1', 'm3'],
    ]);

  it('monotone witnessing is confluent and has no critical pairs', () => {
    expect(criticalPairs(base(), WITNESS_ALGEBRA)).toEqual([]);
    const rep = confluenceOver(base(), WITNESS_ALGEBRA);
    expect(rep.allTerminated).toBe(true);
    expect(rep.confluent).toBe(true);
  });

  it('two competing revisions branch at exactly that claim', () => {
    const g = hypergraph([
      ...base().edges,
      ['revision', 'c1', 'k2', 'm1'],
      ['revision', 'c1', 'k3', 'm3'],
      ['claim', 'c2', 'k4'],
      ['pending-witness', 'c2', 'm2'],
    ]);
    const pairs = criticalPairs(g, WITNESS_ALGEBRA);
    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs.every((p) => p.edge[1] === 'c1')).toBe(true);
    const rep = confluenceOver(g, WITNESS_ALGEBRA, 32);
    expect(rep.confluent).toBe(false);
    expect(rep.forms.length).toBe(2);
    const mw = multiway(hypergraph(g.edges.filter((e) => e[1] === 'c1' && (e[0] === 'claim' || e[0] === 'revision'))), WITNESS_ALGEBRA);
    expect(mw.branchStates.length).toBeGreaterThan(0);
    expect(mw.states.filter((s) => s.terminal).length).toBe(2);
  });

  it('different orderings reach the same canonical normal form when confluent', () => {
    const a = evolveRules(base(), WITNESS_ALGEBRA, () => 0);
    const b = evolveRules(base(), WITNESS_ALGEBRA, seededChooser(7));
    expect(canonicalForm(a.graph)).toBe(canonicalForm(b.graph));
  });
});

describe('solver', () => {
  it('evaluates arithmetic safely', () => {
    expect(evaluate('2^10')).toBe(1024);
    expect(evaluate('10!')).toBe(3628800);
    expect(evaluate('2(3+4)')).toBe(14);
    expect(evaluate('-2^2')).toBe(-4);
    expect(evaluate('sqrt(16) + 2^3^2')).toBe(4 + 512);
    expect(() => evaluate('alert(1)')).toThrow();
  });
  it('judges claims', () => {
    expect(holds(parseMathClaim('17 * 3 = 51')!)).toBe(true);
    expect(holds(parseMathClaim('2^10 = 1000')!)).toBe(false);
    expect(holds(parseMathClaim('sqrt(2) ≈ 1.414')!)).toBe(true);
    expect(parseMathClaim('Every prime number is odd')).toBeNull();
  });
});

describe('ensemble review scenario (end to end, no network)', () => {
  it('surfaces 2^10 as the one branch point after the ensemble judges', async () => {
    const { space, rules } = SCENARIOS[0].build();
    const ruleSet = parseRules(rules).rules;
    for (const c of claims(space)) {
      for (const m of models(space)) {
        if (m.kind === 'human' || hasJudged(space, c.id, m.id)) continue;
        const j = await judge(m.kind, c.text, space.modelConfig[m.id]);
        if (j) addJudgment(space, c.id, m.id, j);
      }
    }
    const d = decoherence(space, ruleSet, 32);
    expect(d.mode).toBe('exact');
    expect(d.allTerminated).toBe(true);
    expect(d.outcomes[claims(space).find((c) => c.text === '2^10 = 1000')!.id].map((o) => o.count)).toEqual([1, 1]);
    const powerClaim = claims(space).find((c) => c.text === '2^10 = 1000')!;
    expect(d.branchClaims).toEqual([powerClaim.id]);
    const outs = d.outcomes[powerClaim.id].map((o) => o.text).sort();
    expect(outs).toEqual(['2^10 = 1024', '2^10 ≈ 1000']);
    const prime = claims(space).find((c) => c.text.startsWith('Every prime'))!;
    expect(prime.pending.some((p) => !p.agree)).toBe(true); // the skeptic contests
  });
});

describe('isomorphism-aware multiway', () => {
  it('merges states that differ only in minted vertex names', async () => {
    const { isoKey } = await import('../src/engine/causal');
    const a = hypergraph([[1, 2], [2, 3]]);
    const b = hypergraph([[7, 5], [5, 9]]);
    const c = hypergraph([[1, 2], [3, 2]]);
    expect(isoKey(a)).toBe(isoKey(b));
    expect(isoKey(a)).not.toBe(isoKey(c));
    const growth = parseRule('growth: {{x,y},{x,z}} -> {{x,z},{x,w},{y,w},{z,w}}');
    // Isomorphic successors collapse: 10 states at depth 3 instead of a raw tree.
    expect(multiway(hypergraph([[1, 2], [1, 3]]), [growth], { maxDepth: 3, maxStates: 500 }).states.length).toBe(10);
    // SetReplace re-merges two histories at depth 3.
    const sr = multiway(hypergraph(SETREPLACE_DEMO_INIT), [SETREPLACE_DEMO_RULE], { maxDepth: 3, maxStates: 500 });
    expect(sr.mergeStates.length).toBeGreaterThan(0);
  });
});

describe('content equivalence', () => {
  it('maps equivalent wordings onto one content atom', async () => {
    const { contentAtom, emptySpace } = await import('../src/ensemble/space');
    const s = emptySpace();
    const a = contentAtom(s, '7 * 8 = 56');
    expect(contentAtom(s, '7*8 = 56.0')).toBe(a);
    expect(contentAtom(s, '7 × 8 == 56')).toBe(a);
    expect(contentAtom(s, '7 * 8 ≈ 56')).not.toBe(a); // different relation is different content
    const p = contentAtom(s, 'Every prime number is odd.');
    expect(contentAtom(s, '  every prime   number is odd')).toBe(p);
    expect(contentAtom(s, 'Every prime number is even')).not.toBe(p);
  });
});

describe('exact decoherence', () => {
  it('counts every ordering of three competing revisions', async () => {
    const { emptySpace, addClaim, addModel, addJudgment, decoherence: deco } = await import('../src/ensemble/space');
    const s = emptySpace();
    const m = ['a', 'b', 'c'].map((n) => addModel(s, n, 'human'));
    const c = addClaim(s, 'x = 1', m[0]);
    addJudgment(s, c, m[0], { agree: false, revision: 'x = 2', reason: '' });
    addJudgment(s, c, m[1], { agree: false, revision: 'x = 3', reason: '' });
    addJudgment(s, c, m[2], { agree: false, revision: 'x = 2', reason: '' }); // same content as m0
    const d = deco(s, WITNESS_ALGEBRA);
    expect(d.mode).toBe('exact');
    expect(d.orderings[c]).toBe(6);
    const total = d.outcomes[c].reduce((n, o) => n + o.count, 0);
    expect(total).toBe(6);
    // last revision applied wins: "x = 3" wins only when it goes last (2 of 6 orders)
    expect(d.outcomes[c].find((o) => o.text === 'x = 3')!.count).toBe(2);
  });
});
