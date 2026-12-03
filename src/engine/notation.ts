/**
 * SetReplace-style rule notation.
 *
 *   name: {{v1,v2,v3},{v2,v4,v5}} -> {{v5,v6,v1},{v6,v4,v2},{v4,v5,v3}}
 *
 * Variables are a single letter plus optional digits; anything longer is a literal tag.
 * Variables that appear only on the right-hand side are minted fresh (Module[{v6}, …]).
 * A trailing `_` on a variable (Wolfram pattern style) is accepted and ignored.
 */

import { isPatternVar } from './rewrite';
import type { PatternEdge, RewriteRule } from './types';

function parseEdgeList(src: string, where: string): PatternEdge[] {
  const s = src.trim();
  if (!s.startsWith('{') || !s.endsWith('}')) throw new Error(`${where}: expected {{…},{…}}`);
  const inner = s.slice(1, -1).trim();
  const edges: PatternEdge[] = [];
  const re = /\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner))) {
    const atoms = m[1]
      .split(',')
      .map((a) => a.trim().replace(/_$/, ''))
      .filter(Boolean);
    if (!atoms.length) throw new Error(`${where}: empty hyperedge`);
    edges.push(atoms);
  }
  const leftover = inner.replace(/\{[^{}]*\}/g, '').replace(/[\s,]/g, '');
  if (leftover) throw new Error(`${where}: could not read "${leftover}"`);
  if (!edges.length) throw new Error(`${where}: no hyperedges`);
  return edges;
}

export function parseRule(line: string, fallbackId = 'rule'): RewriteRule {
  let body = line.trim();
  let id = fallbackId;
  const named = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(body);
  if (named) {
    id = named[1];
    body = named[2];
  }
  const parts = body.split(/->|:>|→/);
  if (parts.length !== 2) throw new Error(`${id}: expected "pattern -> replacement"`);
  const pattern = parseEdgeList(parts[0], `${id} pattern`);
  const replacement = parseEdgeList(parts[1], `${id} replacement`);
  const bound = new Set(pattern.flat().filter(isPatternVar));
  const fresh = [...new Set(replacement.flat().filter((a) => isPatternVar(a) && !bound.has(a)))];
  return { id, pattern, replacement, ...(fresh.length ? { fresh } : {}) };
}

/** Parse a block of rules, one per line; `#` starts a comment. */
export function parseRules(text: string): { rules: RewriteRule[]; errors: string[] } {
  const rules: RewriteRule[] = [];
  const errors: string[] = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) return;
    try {
      rules.push(parseRule(line, `rule${i + 1}`));
    } catch (e) {
      errors.push(`line ${i + 1}: ${(e as Error).message}`);
    }
  });
  return { rules, errors };
}

export function formatRule(rule: RewriteRule): string {
  const list = (es: readonly PatternEdge[]) => `{${es.map((e) => `{${e.join(',')}}`).join(',')}}`;
  return `${rule.id ?? 'rule'}: ${list(rule.pattern)} -> ${list(rule.replacement)}`;
}
