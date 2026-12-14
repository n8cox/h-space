import './style.css';
import {
  causalGraph,
  criticalPairs,
  deriveStepBound,
  evolveRules,
  mintsFresh,
  multiway,
  seededChooser,
  type MultiwaySystem,
} from './engine/causal';
import { findMatches, formatEdge, hypergraph } from './engine/rewrite';
import { formatRule, parseRules } from './engine/notation';
import type { Hyperedge, RewriteEvent, RewriteRule } from './engine/types';
import { TAG } from './ensemble/algebra';
import { PLUGS, judge, ollamaAvailable } from './ensemble/plugs';
import { SCENARIOS } from './ensemble/scenarios';
import {
  addClaim,
  addJudgment,
  addModel,
  claims,
  decoherence,
  hasJudged,
  models,
  removeModel,
  type Decoherence,
  type ModelKind,
  type Space,
} from './ensemble/space';
import { HCanvas, edgeKeyOf, edgeMembers, type NodeKind } from './ui/canvas';
import { drawDag } from './ui/dag';

type Tab = 'ensemble' | 'rules' | 'causal' | 'multiway' | 'data';
type Snapshot = { space: Space; events: RewriteEvent[]; settled: Record<string, { text: string; count: number }[]> };

const GLYPH: Record<ModelKind, string> = { solver: '∑', 'llm-sim': '✎', ollama: '◉', classifier: '▦', human: '☺' };

const state = {
  scenarioId: 'ensemble',
  space: null as unknown as Space,
  ruleText: '',
  rules: [] as RewriteRule[],
  ruleErrors: [] as string[],
  events: [] as RewriteEvent[],
  lastEvent: null as RewriteEvent | null,
  undo: [] as Snapshot[],
  deco: null as Decoherence | null,
  mw: null as (MultiwaySystem & { focus: Hyperedge[] | null }) | null,
  tab: 'ensemble' as Tab,
  busy: '' as string,
  log: [] as string[],
  ollama: null as string[] | null,
  /** Branch points a run settled only by picking an ordering — kept visible, never silently dropped. */
  settled: {} as Record<string, { text: string; count: number }[]>,
};

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// ── layout ───────────────────────────────────────────────────────────────────

document.querySelector('#app')!.innerHTML = `
<header>
  <div class="brand"><h1>H-Space</h1><span>Compare AI models in one shared hypergraph</span></div>
  <label class="scen">Scenario <select id="scenario">${SCENARIOS.map((s) => `<option value="${s.id}">${esc(s.label)}</option>`).join('')}</select></label>
  <div class="actions">
    <button id="ask" class="primary" title="Every model judges every claim it has not judged yet">Ask the ensemble</button>
    <button id="step" title="Apply one rewrite (first match)">Step</button>
    <button id="run" title="Rewrite until no rule applies (or the step bound)">Run</button>
    <button id="shuffle" title="Run to normal form in a random order">Run shuffled</button>
    <button id="mw" title="Explore every ordering: confluence, branch points, multiway graph">Multiway check</button>
    <button id="undo" title="Undo">↶</button>
    <button id="fit" title="Fit to view">⤢</button>
  </div>
</header>
<main>
  <section class="stage">
    <div id="canvas"></div>
    <div id="blurb" class="blurb"></div>
    <div id="status" class="status"></div>
    <div class="legend">
      <span><i class="lg model"></i>model</span><span><i class="lg claim"></i>claim</span><span><i class="lg content"></i>content</span>
      <span><i class="ln witness"></i>witness</span><span><i class="ln contest"></i>contest</span><span><i class="ln pending"></i>pending</span>
      <span><i class="ln revision"></i>revision</span><span><i class="lg ens"></i>ensemble</span><span><i class="lg fray"></i>branch point</span>
    </div>
  </section>
  <aside>
    <nav id="tabs">${(['ensemble', 'rules', 'causal', 'multiway', 'data'] as Tab[])
      .map((t) => `<button data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`)
      .join('')}</nav>
    <div id="panel"></div>
  </aside>
</main>`;

const canvas = new HCanvas($('#canvas'), {
  kindOf: () => 'vertex',
  label: (v) => v,
});
(window as unknown as { hspaceCanvas: HCanvas }).hspaceCanvas = canvas; // profiling hook
canvas.onSelect = () => {
  if (state.tab !== 'ensemble') state.tab = 'ensemble';
  refresh();
  $('#panel').scrollTop = 0;
};

function describe() {
  const ms = new Map(models(state.space).map((m) => [m.id, m]));
  const claimIds = new Set(state.space.graph.edges.filter((e) => e[0] === TAG.claim).map((e) => String(e[1])));
  const standings = new Map(claims(state.space).map((c) => [c.id, c.standing as string]));
  return {
    standing: (v: string) => standings.get(v),
    kindOf: (v: string): NodeKind =>
      ms.has(v) ? 'model' : claimIds.has(v) ? 'claim' : /^k\d+$/.test(v) && state.space.labels[v] ? 'content' : 'vertex',
    label: (v: string) => state.space.labels[v] ?? v,
    glyph: (v: string) => GLYPH[ms.get(v)?.kind ?? 'human'] ?? '◆',
  };
}

// ── state transitions ────────────────────────────────────────────────────────

function snapshot() {
  state.undo.push({ space: structuredClone(state.space), events: [...state.events], settled: { ...state.settled } });
  // Whatever is contested now and gets rewritten next is settled by ordering, not agreement.
  if (state.deco) Object.assign(state.settled, state.deco.outcomes);
  if (state.undo.length > 100) state.undo.shift();
}

function log(msg: string) {
  state.log.unshift(msg);
  state.log = state.log.slice(0, 60);
}

function loadScenario(id: string) {
  const sc = SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
  const { space, rules } = sc.build();
  state.scenarioId = sc.id;
  state.space = space;
  state.events = [];
  state.lastEvent = null;
  state.undo = [];
  state.mw = null;
  state.log = [];
  state.settled = {};
  setRules(rules);
  $('#blurb').textContent = sc.blurb;
  $('.legend').style.display = models(space).length ? '' : 'none';
  $<HTMLSelectElement>('#scenario').value = sc.id;
  canvas.resetLayout();
  refresh();
  canvas.requestFit();
}

function setRules(text: string) {
  state.ruleText = text;
  const { rules, errors } = parseRules(text);
  state.rules = rules;
  state.ruleErrors = errors;
}

function applyEvents(events: RewriteEvent[], graph: Space['graph']) {
  const base = state.events.length;
  events.forEach((e, i) => state.events.push({ ...e, step: base + i }));
  state.lastEvent = events[events.length - 1] ?? null;
  state.space.graph = graph;
}

function stepOnce() {
  snapshot();
  const r = evolveRules(state.space.graph, state.rules, () => 0, 1);
  if (!r.events.length) {
    state.undo.pop();
    log('Normal form: no rule applies.');
  } else {
    applyEvents(r.events, r.graph);
    log(`Event ${state.events.length - 1}: ${r.events[0].ruleId}`);
  }
  state.mw = null;
  refresh();
}

function runAll(shuffled: boolean) {
  snapshot();
  const minting = mintsFresh(state.rules);
  const bound = minting ? 24 : deriveStepBound(state.space.graph);
  const seed = Math.floor(Math.random() * 1e9);
  const r = evolveRules(state.space.graph, state.rules, shuffled ? seededChooser(seed) : () => 0, bound);
  if (!r.events.length) {
    state.undo.pop();
    log('Normal form: no rule applies.');
  } else {
    applyEvents(r.events, r.graph);
    log(
      `${shuffled ? 'Shuffled run' : 'Run'}: ${r.events.length} events — ${
        r.terminated ? 'reached normal form' : `stopped at the ${bound}-step bound (rule set does not terminate)`
      }.`,
    );
  }
  state.mw = null;
  refresh();
}

function multiwayCheck() {
  const g = state.space.graph;
  const pairs = criticalPairs(g, state.rules);
  // Branching only lives where rewrites compete. Focus the multiway system there,
  // otherwise the monotone tokens multiply into an uninteresting 2^n lattice.
  let focus: Hyperedge[] | null = null;
  if (pairs.length && !mintsFresh(state.rules)) {
    const hot = new Set(pairs.flatMap((p) => p.edge.slice(1).map(String)));
    const claimsHot = new Set(
      g.edges.filter((e) => e[0] === TAG.claim && hot.has(String(e[1]))).map((e) => String(e[1])),
    );
    focus = g.edges.filter(
      (e) => (e[0] === TAG.claim || e[0] === TAG.revision) && claimsHot.has(String(e[1])),
    );
    if (!focus.length) focus = null;
  }
  const sys = multiway(focus ? hypergraph(focus, g.nextVertex) : g, state.rules, {
    maxStates: mintsFresh(state.rules) ? 60 : 90,
    maxDepth: mintsFresh(state.rules) ? 4 : 14,
  });
  state.mw = { ...sys, focus };
  if (!mintsFresh(state.rules)) state.deco = decoherence(state.space, state.rules);
  state.tab = 'multiway';
  log(
    `Multiway: ${sys.states.length} states, ${sys.branchStates.length} branch, ${sys.mergeStates.length} merge${
      sys.truncated ? ' (capped)' : ''
    }.`,
  );
  refresh();
}

async function askEnsemble() {
  if (state.busy) return;
  const ms = models(state.space).filter((m) => m.kind !== 'human');
  const cs = claims(state.space);
  const jobs = cs.flatMap((c) => ms.filter((m) => !hasJudged(state.space, c.id, m.id)).map((m) => ({ c, m })));
  if (!jobs.length) {
    log('Every model has already judged every claim.');
    refresh();
    return;
  }
  snapshot();
  let done = 0;
  let abstained = 0;
  for (const { c, m } of jobs) {
    state.busy = `${m.name} is reading ${c.id}… (${done + 1}/${jobs.length})`;
    renderStatus();
    const j = await judge(m.kind, c.text, state.space.modelConfig[m.id] ?? {});
    done++;
    if (!j) {
      abstained++;
      continue;
    }
    addJudgment(state.space, c.id, m.id, j);
    log(`${m.name} ${j.agree ? 'agrees with' : 'contests'} ${c.id}${j.revision ? ` → proposes “${j.revision}”` : ''}. ${j.reason}`);
    refresh();
  }
  state.busy = '';
  log(`Ensemble: ${done - abstained} judgments, ${abstained} abstentions. Pending tokens wait for the rules to admit them.`);
  refresh();
}

// ── render ───────────────────────────────────────────────────────────────────

function refresh() {
  const g = state.space.graph;
  canvas.setDescribe(describe());
  if (!mintsFresh(state.rules) && g.edges.length < 400) {
    state.deco = decoherence(state.space, state.rules, 16);
  } else state.deco = null;
  const cs = claims(state.space);
  const hulls = cs
    .filter((c) => c.ensemble.length >= 1)
    .map((c) => ({
      members: [c.id, ...c.ensemble],
      className: `ens${c.contests.length ? ' contested' : ''}${canvas.selected === c.id ? ' focus' : ''}`,
    }));
  const fresh = new Set((state.lastEvent?.produced ?? []).map(edgeKeyOf));
  canvas.setGraph(g, {
    hulls,
    fray: new Set([...(state.deco?.branchClaims ?? []), ...Object.keys(state.settled)]),
    // For non-terminating, minting rule sets nearly every match overlaps another, so "critical" carries no signal.
    critical: new Set(mintsFresh(state.rules) ? [] : (state.deco?.criticalVertices ?? []).map(String)),
    fresh,
  });
  renderStatus();
  renderPanel();
}

function renderStatus() {
  const g = state.space.graph;
  const verts = new Set(g.edges.flatMap(edgeMembers));
  const avail = state.rules.length ? evolveRulesAvailable() : 0;
  let verdict = '';
  const d = state.deco;
  if (mintsFresh(state.rules)) verdict = `<span class="chip warn">mints fresh vertices — no normal form, so no confluence verdict</span>`;
  else if (d && !d.allTerminated) verdict = `<span class="chip warn">did not terminate — no verdict</span>`;
  else if (d && d.branchClaims.length)
    verdict = `<span class="chip bad">decoherent: ${d.branchClaims.length} branch point${d.branchClaims.length > 1 ? 's' : ''} (${d.branchClaims.join(', ')})</span>`;
  else if (d && settledOnly().length)
    verdict = `<span class="chip bad">settled by ordering, not agreement: ${settledOnly().join(', ')}</span>`;
  else if (d) verdict = `<span class="chip good">causally invariant: every ordering reaches the same state</span>`;
  $('#status').innerHTML = `
    <span>${g.edges.length} hyperedges · ${verts.size} vertices · ${state.events.length} events · ${avail >= 999 * state.rules.length ? `${avail}+` : avail} rewrite${avail === 1 ? '' : 's'} available</span>
    ${verdict}
    ${state.busy ? `<span class="chip busy">${esc(state.busy)}</span>` : ''}`;
}

function settledOnly(): string[] {
  return Object.keys(state.settled).filter((c) => !state.deco?.branchClaims.includes(c));
}

function evolveRulesAvailable(): number {
  return state.rules.reduce((n, r) => n + findMatches(state.space.graph, r, 999).length, 0);
}

function renderPanel() {
  document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  const p = $('#panel');
  switch (state.tab) {
    case 'ensemble':
      p.innerHTML = inspectorHtml() + ensembleHtml();
      bindEnsemble();
      break;
    case 'rules':
      p.innerHTML = rulesHtml();
      bindRules();
      break;
    case 'causal':
      p.innerHTML = causalHtml();
      drawCausal();
      break;
    case 'multiway':
      p.innerHTML = multiwayHtml();
      drawMultiway();
      break;
    case 'data':
      p.innerHTML = dataHtml();
      bindData();
      break;
  }
}

// ── ensemble tab ─────────────────────────────────────────────────────────────

const STANDING_NOTE: Record<string, string> = {
  unwitnessed: 'no model has judged it',
  pending: 'judged, waiting to be admitted by the rules',
  'machine-witnessed': 'models agree, no human has witnessed it',
  'co-witnessed': 'witnessed by a human and models',
  contested: 'at least one model disagrees',
};

function inspectorHtml(): string {
  const id = canvas.selected;
  if (!id) return '';
  const s = state.space;
  const m = models(s).find((x) => x.id === id);
  const c = claims(s).find((x) => x.id === id);
  const name = (mid: string) => esc(s.labels[mid] ?? mid);
  let body = '';
  if (c) {
    const humans = models(s).filter((x) => x.kind === 'human');
    const outcomes = state.deco?.outcomes[c.id];
    const settled = !outcomes ? state.settled[c.id] : undefined;
    body = `
      <h3><span class="tagc">${c.id}</span> ${esc(c.text)}</h3>
      <p class="muted">by ${c.author ? name(c.author) : '?'} · <b class="st-${c.standing}">${c.standing}</b> — ${STANDING_NOTE[c.standing]}</p>
      ${outcomes ? `<div class="callout bad"><b>Branch point.</b> Different orderings of the same rewrites end with different content here:<ul>${outcomes
        .map((o) => `<li>“${esc(o.text)}” — ${o.count.toLocaleString()} of ${state.deco!.orderings[c.id].toLocaleString()} ${state.deco!.mode === 'exact' ? '' : 'sampled '}orderings</li>`)
        .join('')}</ul>No ordering can reconcile these; the models disagree on content, not on timing.</div>` : ''}
      ${settled ? `<div class="callout bad"><b>Settled by ordering, not agreement.</b> Before the last run this claim could end as ${settled
        .map((o) => `“${esc(o.text)}”`)
        .join(' or ')}. The run picked one history; the disagreement is still real. Undo and use <b>Multiway check</b> to see both.</div>` : ''}
      <dl>
        <dt>witnessed</dt><dd>${c.witnesses.map(name).join(', ') || '—'}</dd>
        <dt>contested</dt><dd>${c.contests.map(name).join(', ') || '—'}</dd>
        <dt>pending</dt><dd>${c.pending.map((p) => `${name(p.model)} ${p.agree ? '✓' : '✗'}`).join(', ') || '—'}</dd>
        <dt>revisions</dt><dd>${c.revisions.map((r) => `${name(r.model)}: “${esc(r.text)}”`).join('<br>') || '—'}</dd>
      </dl>
      ${humans
        .map(
          (h) => `<div class="row">
        <button data-human="${h.id}" data-agree="1" data-claim="${c.id}" ${hasJudged(s, c.id, h.id) ? 'disabled' : ''}>Agree as ${name(h.id)}</button>
        <button data-human="${h.id}" data-agree="0" data-claim="${c.id}" ${hasJudged(s, c.id, h.id) ? 'disabled' : ''}>Contest</button>
        <input data-rev="${c.id}" placeholder="optional revision…" ${hasJudged(s, c.id, h.id) ? 'disabled' : ''}/>
      </div>`,
        )
        .join('')}`;
  } else if (m) {
    const plug = PLUGS.find((p) => p.kind === m.kind)!;
    const cfg = s.modelConfig[m.id] ?? {};
    const persona = plug.personas?.find((x) => x.id === cfg.persona);
    body = `<h3>${GLYPH[m.kind]} ${esc(m.name)}</h3>
      <p class="muted">${esc(plug.label)} · ${plug.live ? '<b class="live">live</b>' : '<b class="sim">simulated</b>'}</p>
      <p>${esc(persona ? `${persona.label}: ${persona.blurb}` : plug.blurb)}</p>
      ${cfg.domain ? `<p class="muted">domain: ${esc(cfg.domain)}</p>` : ''}
      ${cfg.model ? `<p class="muted">model: ${esc(cfg.model)}</p>` : ''}
      <button id="rm-model" data-id="${m.id}">Remove from space</button>`;
  } else {
    const edges = s.graph.edges.filter((e) => e.map(String).includes(id));
    body = `<h3>${esc(s.labels[id] ?? id)}</h3><p class="muted">vertex ${esc(id)} · in ${edges.length} hyperedge(s)</p>
      <pre>${edges.map((e) => esc(formatEdge(e))).join('\n')}</pre>`;
  }
  return `<section class="inspector">${body}<button class="link" id="deselect">close</button></section>`;
}

function ensembleHtml(): string {
  const s = state.space;
  const ms = models(s);
  const cs = claims(s);
  const plugOpts = PLUGS.map((p) => `<option value="${p.kind}">${esc(p.label)}</option>`).join('');
  return `
  <section>
    <h4>Models in the space <span class="muted">(${ms.length})</span></h4>
    <ul class="roster">${ms
      .map((m) => {
        const cfg = s.modelConfig[m.id] ?? {};
        const live = PLUGS.find((p) => p.kind === m.kind)?.live;
        return `<li data-select="${m.id}"><span class="g">${GLYPH[m.kind]}</span>${esc(m.name)}<span class="muted">${esc(
          cfg.persona ?? cfg.model ?? m.kind,
        )}</span>${live ? '' : '<span class="sim">sim</span>'}</li>`;
      })
      .join('')}</ul>
    <details ${ms.length ? '' : 'open'}><summary>Plug in a model</summary>
      <div class="form">
        <select id="pk">${plugOpts}</select>
        <span id="pextra"></span>
        <input id="pname" placeholder="name"/>
        <button id="padd">Add model</button>
        <p class="muted" id="pblurb"></p>
      </div>
    </details>
  </section>
  <section>
    <h4>Claims <span class="muted">(${cs.length})</span></h4>
    <ul class="claims">${cs
      .map(
        (c) => `<li data-select="${c.id}" class="${state.deco?.branchClaims.includes(c.id) || state.settled[c.id] ? 'branch' : ''}">
        <span class="tagc">${c.id}</span><span class="ct">${esc(c.text)}</span>
        <span class="tally"><b class="ok">${c.witnesses.length}✓</b> <b class="no">${c.contests.length}✗</b>${
          c.pending.length ? ` <b class="pe">${c.pending.length}…</b>` : ''
        }${c.revisions.length ? ` <b class="rv">${c.revisions.length}↻</b>` : ''}</span>
        <span class="st st-${c.standing}">${c.standing}</span></li>`,
      )
      .join('')}</ul>
    <div class="form">
      <input id="ctext" placeholder="a claim, e.g. 3^4 = 81 or 'water boils at 100°C'"/>
      <select id="cauthor">${ms.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select>
      <button id="cadd">Add claim</button>
    </div>
  </section>
  <section class="howto">
    <h4>How it works</h4>
    <ol>
      <li><b>Ask the ensemble.</b> Each model reads each claim and writes a <i>pending</i> witness or contest token into H, plus a <i>revision</i> if it thinks the content is wrong.</li>
      <li><b>Run</b> the rewrite rules. They admit tokens and apply revisions, one local event at a time.</li>
      <li><b>Multiway check</b> evolves H under many orderings. Where all orderings agree the space is <i>causally invariant</i>. Where two models propose incompatible revisions, histories split and the claim frays as a <b>branch point</b>.</li>
    </ol>
  </section>
  <section>
    <h4>H-Space and J-space</h4>
    <p><a href='https://www.anthropic.com/research/global-workspace' target="_blank" rel="noopener">J-space</a> is the hidden workspace Anthropic found inside Claude: what one model has in mind but has not written down. H-Space is the space <i>between</i> models, where each one writes its judgments for the others to read. It does not read a model’s J-space, and it is not affiliated with Anthropic.</p>
  </section>
  <section><h4>Log</h4><ul class="log">${state.log.map((l) => `<li>${esc(l)}</li>`).join('') || '<li class="muted">nothing yet</li>'}</ul></section>`;
}

function bindEnsemble() {
  const p = $('#panel');
  p.querySelectorAll<HTMLElement>('[data-select]').forEach((li) =>
    li.addEventListener('click', () => {
      canvas.selected = li.dataset.select!;
      refresh();
      $('#panel').scrollTop = 0;
    }),
  );
  $('#deselect')?.addEventListener('click', () => {
    canvas.selected = null;
    renderPanel();
  });
  $('#rm-model')?.addEventListener('click', (e) => {
    snapshot();
    removeModel(state.space, (e.target as HTMLElement).dataset.id!);
    canvas.selected = null;
    refresh();
  });
  p.querySelectorAll<HTMLButtonElement>('[data-human]').forEach((b) =>
    b.addEventListener('click', () => {
      const claim = b.dataset.claim!;
      const rev = p.querySelector<HTMLInputElement>(`[data-rev="${claim}"]`)?.value.trim();
      snapshot();
      addJudgment(state.space, claim, b.dataset.human!, { agree: b.dataset.agree === '1', revision: rev || undefined, reason: 'human judgment' });
      log(`${state.space.labels[b.dataset.human!]} ${b.dataset.agree === '1' ? 'agrees with' : 'contests'} ${claim}${rev ? ` → “${rev}”` : ''}.`);
      refresh();
    }),
  );
  const pk = $<HTMLSelectElement>('#pk');
  const extra = () => {
    const plug = PLUGS.find((x) => x.kind === pk.value)!;
    $('#pblurb').textContent = plug.blurb;
    let h = '';
    if (plug.personas) h = `<select id="ppersona">${plug.personas.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')}</select>`;
    if (plug.kind === 'classifier') h = `<input id="pdomain" placeholder="domain keywords, comma separated"/>`;
    if (plug.kind === 'ollama') {
      h =
        state.ollama === null
          ? `<span class="muted">checking localhost:11434…</span>`
          : state.ollama.length
            ? `<select id="pmodel">${state.ollama.map((n) => `<option>${esc(n)}</option>`).join('')}</select>`
            : `<span class="muted">Ollama not reachable — the model will abstain.</span>`;
      if (state.ollama === null)
        ollamaAvailable().then((list) => {
          state.ollama = list ?? [];
          if (pk.value === 'ollama') extra();
        });
    }
    $('#pextra').innerHTML = h;
  };
  pk.addEventListener('change', extra);
  extra();
  $('#padd').addEventListener('click', () => {
    const kind = pk.value as ModelKind;
    const plug = PLUGS.find((x) => x.kind === kind)!;
    const cfg: Record<string, string> = {};
    const persona = $<HTMLSelectElement>('#ppersona')?.value;
    if (persona) cfg.persona = persona;
    const domain = $<HTMLInputElement>('#pdomain')?.value.trim();
    if (domain) cfg.domain = domain;
    const model = $<HTMLSelectElement>('#pmodel')?.value;
    if (model) cfg.model = model;
    const name =
      $<HTMLInputElement>('#pname').value.trim() ||
      plug.personas?.find((x) => x.id === persona)?.label ||
      (model ? model.split(':')[0] : plug.label.replace(/ \(.*\)/, ''));
    snapshot();
    const id = addModel(state.space, name, kind, cfg);
    log(`Plugged in ${name} (${plug.label}).`);
    canvas.selected = id;
    refresh();
  });
  $('#cadd').addEventListener('click', () => {
    const text = $<HTMLInputElement>('#ctext').value.trim();
    const author = $<HTMLSelectElement>('#cauthor').value;
    if (!text || !author) return;
    snapshot();
    const id = addClaim(state.space, text, author);
    log(`${state.space.labels[author]} claims ${id}: “${text}”.`);
    refresh();
  });
  $<HTMLInputElement>('#ctext').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#cadd').click();
  });
}

// ── rules tab ────────────────────────────────────────────────────────────────

function rulesHtml(): string {
  return `<section>
    <h4>Rewrite rules</h4>
    <p class="muted">SetReplace notation, one rule per line. Single letters (+digits) are variables, longer words are literal tags, and variables that only appear on the right are minted fresh.</p>
    <textarea id="rtext" spellcheck="false" rows="9">${esc(state.ruleText)}</textarea>
    <div class="row"><button id="rapply" class="primary">Apply rules</button></div>
    ${state.ruleErrors.length ? `<div class="callout bad">${state.ruleErrors.map(esc).join('<br>')}</div>` : ''}
    <h4>Parsed</h4>
    <pre>${state.rules.map((r) => esc(formatRule(r) + (r.fresh?.length ? `   fresh{${r.fresh.join(',')}}` : ''))).join('\n') || '—'}</pre>
    <h4>Critical pairs in the current H</h4>
    <pre>${
      criticalPairs(state.space.graph, state.rules)
        .slice(0, 30)
        .map((p) => `${p.ruleA} × ${p.ruleB} both consume ${formatEdge(p.edge)}`)
        .map(esc)
        .join('\n') || 'none: no two available rewrites compete for an edge'
    }</pre>
  </section>`;
}

function bindRules() {
  $('#rapply').addEventListener('click', () => {
    setRules($<HTMLTextAreaElement>('#rtext').value);
    state.mw = null;
    refresh();
  });
}

// ── causal tab ───────────────────────────────────────────────────────────────

function causalHtml(): string {
  const cg = causalGraph(state.events);
  const depth = cg.layer.length ? Math.max(...cg.layer) + 1 : 0;
  return `<section>
    <h4>Causal graph</h4>
    <p class="muted">One node per updating event, layered by causal time. Event B depends on A when B consumed a hyperedge that A produced. Time is derived from the log, not stored. ${state.events.length} events · ${cg.links.length} causal links · depth ${depth}.</p>
    <div id="cdag" class="dagbox"></div>
    <h4>Event log</h4>
    <ol class="events">${state.events
      .map((e, i) => [e, i] as const)
      .reverse()
      .slice(0, 80)
      .map(
        ([e, i]) =>
          `<li value="${i}"><b>${esc(e.ruleId)}</b> ${e.consumed.map((x) => esc(formatEdge(x))).join(' ')} → ${e.produced
            .map((x) => esc(formatEdge(x)))
            .join(' ')}${Object.keys(e.fresh).length ? ` <span class="muted">fresh ${esc(JSON.stringify(e.fresh))}</span>` : ''}</li>`,
      )
      .join('')}</ol>
  </section>`;
}

function drawCausal() {
  const cg = causalGraph(state.events);
  const rulesIds = [...new Set(state.events.map((e) => e.ruleId))];
  drawDag(
    $('#cdag'),
    state.events.map((e, i) => ({
      id: i,
      layer: cg.layer[i],
      label: String(i),
      title: `event ${i} · ${e.ruleId}\n${e.consumed.map(formatEdge).join(' ')} → ${e.produced.map(formatEdge).join(' ')}`,
      className: `r${rulesIds.indexOf(e.ruleId) % 6}`,
    })),
    cg.links.map((l) => ({ from: l.from, to: l.to, title: `via ${formatEdge(l.via)}` })),
    { emptyText: 'No events yet. Step or Run the rules.' },
  );
}

// ── multiway tab ─────────────────────────────────────────────────────────────

function multiwayHtml(): string {
  const mw = state.mw;
  const d = state.deco;
  if (!mw)
    return `<section><h4>Multiway system</h4><p class="muted">Press <b>Multiway check</b> to evolve H under every ordering of rewrites. States that different orderings reach are merged; where histories split and never re-merge, you have found a branch point.</p></section>`;
  const terminals = mw.states.filter((s) => s.terminal);
  return `<section>
    <h4>Multiway system</h4>
    <p class="muted">${mw.states.length} states · ${mw.edges.length} rewrites · <span class="bad">${mw.branchStates.length} split</span> · <span class="good">${mw.mergeStates.length} re-merge</span> · ${terminals.length} terminal${mw.truncated ? ' · <b>capped</b> (showing the first states only)' : ''}</p>
    ${mw.focus ? `<p class="callout">Focused on the contested neighbourhood (${mw.focus.length} hyperedges around the critical pairs). The rest of H is monotone and confluent, so it would only add a merging lattice.</p>` : ''}
    <div id="mdag" class="dagbox"></div>
    <p class="muted">Red: a state where histories split. Green: where they meet again. Ringed: terminal (normal form). Click a terminal state to adopt that history into H.</p>
    ${
      d
        ? `<h4>Confluence — ${d.mode === 'exact' ? 'exact' : `sampled over ${d.report?.trials} orderings`}</h4>
      <p>${d.normalForms} distinct normal form${d.normalForms === 1 ? '' : 's'}${d.allTerminated ? '' : ' (some runs hit the step bound)'}.
      ${d.mode === 'exact'
        ? '<span class="muted">The witness algebra is analysed exhaustively: admit rules commute with everything, so each claim\'s final content depends only on the order of its own revisions, and every such order is enumerated.</span>'
        : '<span class="muted">Custom rule set: verdict comes from random orderings to normal form, so a rare branch could be missed.</span>'}</p>
      ${Object.entries(d.outcomes)
        .map(
          ([c, outs]) =>
            `<div class="callout bad"><b>${c}</b> ends as ${outs.map((o) => `“${esc(o.text)}” (${o.count.toLocaleString()} of ${d.orderings[c].toLocaleString()})`).join(' or ')}</div>`,
        )
        .join('')}`
        : '<p class="muted">This rule set mints fresh vertices, so it has no normal form and no confluence verdict. States are merged up to isomorphism (relabelling minted vertices), which is why histories re-merge; the graph is depth-capped.</p>'
    }
  </section>`;
}

function drawMultiway() {
  const mw = state.mw;
  if (!mw) return;
  const split = new Set(mw.branchStates);
  const merge = new Set(mw.mergeStates);
  drawDag(
    $('#mdag'),
    mw.states.map((s) => ({
      id: s.id,
      layer: s.depth,
      label: '',
      title: `state ${s.id} · depth ${s.depth}${s.terminal ? ' · terminal' : ''}\n${s.graph.edges.map(formatEdge).join('\n')}`,
      className: `${split.has(s.id) ? 'split' : ''} ${merge.has(s.id) ? 'merge' : ''} ${s.terminal ? 'terminal' : ''}`,
    })),
    mw.edges.map((e) => ({ from: e.from, to: e.to, title: e.ruleId, className: `rule-${e.ruleId}` })),
    {
      onClick: (id) => {
        const s = mw.states[id];
        if (!s.terminal) return;
        snapshot();
        if (mw.focus) {
          const focusKeys = new Set(mw.focus.map(edgeKeyOf));
          const rest = state.space.graph.edges.filter((e) => !focusKeys.has(edgeKeyOf(e)));
          state.space.graph = hypergraph([...rest, ...s.graph.edges], state.space.graph.nextVertex);
        } else state.space.graph = s.graph;
        log(`Adopted multiway history → state ${id}.`);
        state.mw = null;
        state.tab = 'ensemble';
        refresh();
      },
    },
  );
}

// ── data tab ─────────────────────────────────────────────────────────────────

function exportJson() {
  return JSON.stringify(
    {
      format: 'hspace/v1',
      graph: state.space.graph,
      labels: state.space.labels,
      modelConfig: state.space.modelConfig,
      counters: state.space.counters,
      rules: state.ruleText,
      events: state.events,
    },
    null,
    1,
  );
}

function dataHtml(): string {
  return `<section>
    <h4>H as data</h4>
    <p class="muted">The whole space is one hypergraph plus a label map. Copy it out, edit it, paste it back. Also reads <code>alignment.hypergraph/v1</code> files.</p>
    <textarea id="json" spellcheck="false" rows="18">${esc(exportJson())}</textarea>
    <div class="row"><button id="jimport" class="primary">Load JSON</button><button id="jdownload">Download</button></div>
    <div id="jerr"></div>
  </section>`;
}

function bindData() {
  $('#jimport').addEventListener('click', () => {
    try {
      const j = JSON.parse($<HTMLTextAreaElement>('#json').value);
      if (!j.graph?.edges) throw new Error('missing graph.edges');
      snapshot();
      state.space = {
        graph: hypergraph(j.graph.edges, j.graph.nextVertex),
        labels: j.labels ?? {},
        modelConfig: j.modelConfig ?? {},
        counters: j.counters ?? {},
      };
      if (typeof j.rules === 'string') setRules(j.rules);
      else if (Array.isArray(j.rules)) setRules(j.rules.map((r: RewriteRule) => formatRule(r)).join('\n'));
      state.events = Array.isArray(j.events) ? j.events : [];
      state.mw = null;
      canvas.resetLayout();
      log('Loaded H from JSON.');
      refresh();
    } catch (e) {
      $('#jerr').innerHTML = `<div class="callout bad">${esc((e as Error).message)}</div>`;
    }
  });
  $('#jdownload').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([exportJson()], { type: 'application/json' }));
    a.download = 'h-space.json';
    a.click();
  });
}

// ── wiring ───────────────────────────────────────────────────────────────────

$('#scenario').addEventListener('change', (e) => loadScenario((e.target as HTMLSelectElement).value));
$('#ask').addEventListener('click', askEnsemble);
$('#step').addEventListener('click', stepOnce);
$('#run').addEventListener('click', () => runAll(false));
$('#shuffle').addEventListener('click', () => runAll(true));
$('#mw').addEventListener('click', multiwayCheck);
$('#fit').addEventListener('click', () => canvas.requestFit());
$('#undo').addEventListener('click', () => {
  const s = state.undo.pop();
  if (!s) return;
  state.space = s.space;
  state.events = s.events;
  state.settled = s.settled;
  state.lastEvent = null;
  state.mw = null;
  log('Undo.');
  refresh();
});
document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    state.tab = b.dataset.tab as Tab;
    renderPanel();
  }),
);

loadScenario(new URLSearchParams(location.search).get('s') ?? 'ensemble');
