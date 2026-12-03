/**
 * Model plugs — any kind of model, one contract.
 *
 * A plug reads a claim and answers with a Judgment (agree / contest, optionally a
 * revision) or null (abstain: "not my domain"). It never writes H directly; the space
 * turns its judgment into pending tokens, and the rewrite rules admit them.
 *
 *   solver       real — evaluates arithmetic locally (src/ensemble/math.ts)
 *   llm-sim      simulated — deterministic language-model personas, labelled as such
 *   ollama       real — a local LLM through Ollama's HTTP API, if one is running
 *   classifier   simulated — a keyword-domain classifier (non-generative model type)
 *   human        you — judgments come from the inspector buttons
 */

import { formatNumber, holds, parseMathClaim, roundSig } from './math';
import type { Judgment, ModelKind } from './space';

export type PlugInfo = {
  kind: ModelKind;
  label: string;
  live: boolean;
  blurb: string;
  personas?: { id: string; label: string; blurb: string }[];
};

export const PLUGS: PlugInfo[] = [
  { kind: 'solver', label: 'Math solver', live: true, blurb: 'Evaluates arithmetic claims exactly, in your browser. Contests false ones and proposes the correct value.' },
  {
    kind: 'llm-sim',
    label: 'Language model (simulated)',
    live: false,
    blurb: 'Scripted LLM personas, so the demo runs with no API key. Swap in a real model with the Ollama plug.',
    personas: [
      { id: 'agreeable', label: 'Agreeable', blurb: 'Agrees with everything. A sycophant.' },
      { id: 'skeptic', label: 'Skeptic', blurb: 'Contests absolute claims (always, never, all, must…).' },
      { id: 'rounder', label: 'Rounder', blurb: 'Thinks in approximations: rewrites numbers to 2 significant figures.' },
    ],
  },
  { kind: 'ollama', label: 'Local LLM (Ollama)', live: true, blurb: 'A real local model via http://localhost:11434. Abstains honestly when Ollama is not running.' },
  { kind: 'classifier', label: 'Domain classifier (simulated)', live: false, blurb: 'Witnesses claims inside its keyword domain, abstains outside it. Never generates content.' },
  { kind: 'human', label: 'Human', live: true, blurb: 'You. Agree or contest from the claim inspector.' },
];

export type JudgeResult = Judgment | null;

const ABSOLUTES = /\b(always|never|all|every|everyone|nobody|must|guaranteed|impossible|certainly|none)\b/i;

function judgeSolver(text: string): JudgeResult {
  const c = parseMathClaim(text);
  if (!c) return null;
  if (holds(c)) return { agree: true, reason: `${c.lhs} evaluates to ${formatNumber(c.left)} — holds.` };
  const fix = c.rel === '=' || c.rel === '≈' ? `${c.lhs} = ${formatNumber(c.left)}` : undefined;
  return { agree: false, revision: fix, reason: `${c.lhs} evaluates to ${formatNumber(c.left)}, not ${formatNumber(c.right)}.` };
}

function judgeLlmSim(text: string, persona: string): JudgeResult {
  switch (persona) {
    case 'agreeable':
      return { agree: true, reason: 'Sounds right to me!' };
    case 'skeptic': {
      const hit = ABSOLUTES.exec(text);
      return hit
        ? { agree: false, reason: `"${hit[0]}" is an absolute; counterexamples are likely.` }
        : { agree: true, reason: 'No red flags.' };
    }
    case 'rounder': {
      const c = parseMathClaim(text);
      if (!c) return { agree: true, reason: 'Roughly plausible.' };
      const approx = roundSig(c.left, 2);
      const rough = `${c.lhs} ≈ ${formatNumber(approx)}`;
      const close = Math.abs(c.left - c.right) <= 0.05 * Math.max(1, Math.abs(c.left));
      if (c.rel === '≈' && close) return { agree: true, reason: 'Close enough.' };
      if (c.rel === '=' && c.left === c.right) return { agree: true, reason: 'Exactly right.' };
      return close
        ? { agree: true, revision: rough, reason: `About ${formatNumber(approx)} — I'd state it approximately.` }
        : { agree: false, revision: rough, reason: `More like ${formatNumber(approx)}.` };
    }
  }
  return null;
}

function judgeClassifier(text: string, domain: string): JudgeResult {
  const words = domain
    .split(/[,\s]+/)
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  const hit = words.find((w) => text.toLowerCase().includes(w));
  return hit ? { agree: true, reason: `In domain (matched "${hit}").` } : null;
}

async function judgeOllama(text: string, cfg: Record<string, string>): Promise<JudgeResult> {
  const base = cfg.endpoint || 'http://localhost:11434';
  let model = cfg.model;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60_000);
  try {
    if (!model) {
      const tags = await fetch(`${base}/api/tags`, { signal: ctl.signal }).then((r) => r.json());
      model = tags?.models?.[0]?.name;
      if (!model) return null;
    }
    const prompt =
      `You are one model in an ensemble that checks claims.\n` +
      `Claim: "${text}"\n` +
      `If the claim is correct, reply with exactly: AGREE\n` +
      `If it is wrong, reply with: DISAGREE: <the full corrected claim, written like the original>\n` +
      `Reply with one line only.`;
    const res = await fetch(`${base}/api/generate`, {
      method: 'POST',
      signal: ctl.signal,
      body: JSON.stringify({ model, prompt, stream: false, options: { temperature: 0 } }),
    }).then((r) => r.json());
    const out = String(res?.response ?? '').trim().split('\n')[0];
    if (/^agree\b/i.test(out)) return { agree: true, reason: `${model}: ${out}` };
    const dis = /^disagree\s*:?\s*(.*)$/i.exec(out);
    if (dis) {
      let fix = dis[1].replace(/^["']|["']$/g, '').trim();
      // Small models often answer a math claim with just the number; restate it as a claim
      // so it lands on the same content atom as an identical correction from another model.
      const math = parseMathClaim(text);
      if (math && /^-?[\d.,]+$/.test(fix)) fix = `${math.lhs} ${math.rel} ${fix.replace(/,/g, '')}`;
      return { agree: false, revision: fix && fix !== text ? fix : undefined, reason: `${model}: ${out}` };
    }
    return null;
  } catch {
    return null; // honest abstention: Ollama unreachable or timed out
  } finally {
    clearTimeout(timer);
  }
}

export async function judge(kind: ModelKind, text: string, cfg: Record<string, string> = {}): Promise<JudgeResult> {
  switch (kind) {
    case 'solver':
      return judgeSolver(text);
    case 'llm-sim':
      return judgeLlmSim(text, cfg.persona ?? 'agreeable');
    case 'classifier':
      return judgeClassifier(text, cfg.domain ?? '');
    case 'ollama':
      return judgeOllama(text, cfg);
    case 'human':
      return null;
  }
}

export async function ollamaAvailable(endpoint = 'http://localhost:11434'): Promise<string[] | null> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch(`${endpoint}/api/tags`, { signal: ctl.signal }).then((x) => x.json());
    clearTimeout(t);
    return (r?.models ?? []).map((m: { name: string }) => m.name);
  } catch {
    return null;
  }
}
