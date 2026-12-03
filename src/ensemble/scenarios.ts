import { SETREPLACE_DEMO_INIT, hypergraph } from '../engine/rewrite';
import { WITNESS_ALGEBRA_TEXT } from './algebra';
import { addClaim, addModel, emptySpace, type Space } from './space';

export type Scenario = { id: string; label: string; blurb: string; build: () => { space: Space; rules: string } };

export const SCENARIOS: Scenario[] = [
  {
    id: 'ensemble',
    label: 'Ensemble review',
    blurb:
      'Six models of different kinds share one hypergraph: an exact solver, three simulated LLM personas, a classifier and you. Ask the ensemble to judge the claims, then run the rewrite rules and look for branch points.',
    build: () => {
      const s = emptySpace();
      const you = addModel(s, 'You', 'human');
      addModel(s, 'Solver', 'solver');
      addModel(s, 'Skeptic', 'llm-sim', { persona: 'skeptic' });
      const agreeable = addModel(s, 'Agreeable', 'llm-sim', { persona: 'agreeable' });
      addModel(s, 'Rounder', 'llm-sim', { persona: 'rounder' });
      addModel(s, 'Number classifier', 'classifier', { domain: 'prime, factorial, sqrt, number' });
      addClaim(s, '17 * 3 = 51', you);
      addClaim(s, '2^10 = 1000', agreeable);
      addClaim(s, 'Every prime number is odd', agreeable);
      addClaim(s, 'sqrt(2) ≈ 1.414', you);
      addClaim(s, '10! = 3628800', you);
      return { space: s, rules: WITNESS_ALGEBRA_TEXT };
    },
  },
  {
    id: 'setreplace',
    label: 'SetReplace demo (Wolfram model)',
    blurb:
      'The canonical SetReplace rule on its README initial state. Ternary hyperedges, fresh vertices minted each step. It never terminates, so its multiway system is capped.',
    build: () => {
      const s = emptySpace();
      s.graph = hypergraph(SETREPLACE_DEMO_INIT);
      return {
        space: s,
        rules: `# SetReplace README rule (v6 is minted fresh)\nsetreplace: {{v1,v2,v3},{v2,v4,v5}} -> {{v5,v6,v1},{v6,v4,v2},{v4,v5,v3}}`,
      };
    },
  },
  {
    id: 'growth',
    label: 'Wolfram growth rule',
    blurb:
      'A binary-edge rule from the Wolfram Physics Project introduction. Each event mints a new vertex w; from {{1,2},{1,3}} it grows a self-similar structure. Step it and watch causal time build up.',
    build: () => {
      const s = emptySpace();
      s.graph = hypergraph([
        [1, 2],
        [1, 3],
      ]);
      return { space: s, rules: `growth: {{x,y},{x,z}} -> {{x,z},{x,w},{y,w},{z,w}}` };
    },
  },
  {
    id: 'blank',
    label: 'Blank space',
    blurb: 'You and a solver. Add models and claims, or write your own rules.',
    build: () => {
      const s = emptySpace();
      addModel(s, 'You', 'human');
      addModel(s, 'Solver', 'solver');
      return { space: s, rules: WITNESS_ALGEBRA_TEXT };
    },
  },
];
