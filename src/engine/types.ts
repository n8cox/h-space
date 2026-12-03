/**
 * Hypergraph rewrite primitives.
 *
 * Ordered hyperedges + pattern → replacement rules with fresh-vertex minting.
 * The shape follows Wolfram Physics / SetReplace (maxitg/SetReplace, MIT), written
 * natively in TypeScript. No Wolfram Engine, no API key, no network.
 */

/** Atomic vertex identity. Numbers are the default minting domain. */
export type VertexId = number | string;

/** Ordered hyperedge — a tuple of vertex ids (arity ≥ 1). */
export type Hyperedge = readonly VertexId[];

/** A hypergraph: ordered hyperedges + a mint counter, so evolution is deterministic. */
export interface Hypergraph {
  edges: Hyperedge[];
  /** Next numeric vertex id to mint (used when a rule has fresh variables). */
  nextVertex: number;
}

/** Pattern edge: ordered list of variable names and literal tags. */
export type PatternEdge = readonly string[];

/**
 * A rewrite rule. Variables unify on shared names across pattern edges; `fresh`
 * variables are minted on every application.
 *
 *   SetReplace:  {{v1_,v2_,v3_},{v2_,v4_,v5_}} :> Module[{v6}, {{v5,v6,v1},{v6,v4,v2},{v4,v5,v3}}]
 */
export interface RewriteRule {
  id?: string;
  pattern: readonly PatternEdge[];
  fresh?: readonly string[];
  replacement: readonly PatternEdge[];
}

/** One successful match: which edge indices + the variable binding. */
export interface Match {
  edgeIndices: number[];
  binding: Readonly<Record<string, VertexId>>;
}

/** One rule application — an updating event. The causal graph is a fold over these. */
export interface RewriteEvent {
  step: number;
  ruleId: string;
  consumed: Hyperedge[];
  produced: Hyperedge[];
  binding: Readonly<Record<string, VertexId>>;
  fresh: Readonly<Record<string, VertexId>>;
}

export interface StepResult {
  graph: Hypergraph;
  event: RewriteEvent | null;
  applied: boolean;
}

export interface EvolveResult {
  graph: Hypergraph;
  events: RewriteEvent[];
  stepsRun: number;
}
