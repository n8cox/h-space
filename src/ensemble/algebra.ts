/**
 * The witness algebra — growth rules derived from what ensemble growth MEANS
 * (claim / witness / contest / revise), not picked because they draw pretty structure.
 *
 * Property: causally invariant by construction, broken exactly and only where two
 * models want incompatible content. Ordering alone never causes a branch; real
 * disagreement always does.
 *
 *   R1 admit-witness   {pending-witness,c,w}               -> {witness,c,w}
 *   R2 admit-contest   {pending-contest,c,w}               -> {contest,c,w}
 *   R3 revise-claim    {claim,c,v},{revision,c,x,w}        -> {claim,c,x}
 *
 * R1/R2 have single-edge left-hand sides keyed by (claim, model), so no two of their
 * matches can consume the same edge: no critical pairs. They consume a token and mint
 * none, so the system terminates; terminating + locally confluent ⇒ confluent
 * (Newman's lemma). R3 deliberately has a critical pair: two competing revisions of
 * one claim both consume {claim,c,v}. That branch is the decoherence signal.
 */

import type { RewriteRule } from '../engine/types';

export const TAG = {
  model: 'model',
  claim: 'claim',
  by: 'by',
  witness: 'witness',
  contest: 'contest',
  pendingWitness: 'pending-witness',
  pendingContest: 'pending-contest',
  revision: 'revision',
} as const;

export const ADMIT_WITNESS: RewriteRule = {
  id: 'admit-witness',
  pattern: [[TAG.pendingWitness, 'c', 'w']],
  replacement: [[TAG.witness, 'c', 'w']],
};

export const ADMIT_CONTEST: RewriteRule = {
  id: 'admit-contest',
  pattern: [[TAG.pendingContest, 'c', 'w']],
  replacement: [[TAG.contest, 'c', 'w']],
};

export const REVISE_CLAIM: RewriteRule = {
  id: 'revise-claim',
  pattern: [
    [TAG.claim, 'c', 'v'],
    [TAG.revision, 'c', 'x', 'w'],
  ],
  replacement: [[TAG.claim, 'c', 'x']],
};

export const WITNESS_ALGEBRA: readonly RewriteRule[] = [ADMIT_WITNESS, ADMIT_CONTEST, REVISE_CLAIM];

export const WITNESS_ALGEBRA_TEXT = `# Witness algebra — confluent except where models disagree on content
admit-witness: {{pending-witness,c,w}} -> {{witness,c,w}}
admit-contest: {{pending-contest,c,w}} -> {{contest,c,w}}
revise-claim:  {{claim,c,v},{revision,c,x,w}} -> {{claim,c,x}}`;
