/**
 * The H canvas — a force-laid SVG view of the shared hypergraph.
 *
 * Layout is behaviour, not authorship: positions come from springs along each
 * hyperedge and repulsion between vertices. Tags (lowercase literals such as
 * `claim`, `witness`) style an edge; they are never drawn as vertices.
 */

import type { Hyperedge, Hypergraph, VertexId } from '../engine/types';

const NS = 'http://www.w3.org/2000/svg';

export type NodeKind = 'model' | 'claim' | 'content' | 'vertex';

export type Overlay = {
  /** n-ary ensemble hulls drawn beside H (claim + agreeing models). */
  hulls: { members: string[]; className: string; label?: string }[];
  /** Vertices to fray (branch points). */
  fray: Set<string>;
  /** Vertices that sit on a critical pair. */
  critical: Set<string>;
  /** Edge keys produced by the most recent event. */
  fresh: Set<string>;
};

export type Describe = {
  kindOf: (v: string) => NodeKind;
  label: (v: string) => string;
  glyph?: (v: string) => string;
  /** Claim standing (contested, co-witnessed, …) for the standing ring. */
  standing?: (v: string) => string | undefined;
};

type Node = { id: string; x: number; y: number; vx: number; vy: number; pinned: boolean };

const isLiteral = (a: VertexId) => typeof a === 'string' && /^[a-z][a-z-]+$/.test(a);

export function edgeTag(e: Hyperedge): string | null {
  return isLiteral(e[0]) ? String(e[0]) : null;
}

export function edgeMembers(e: Hyperedge): string[] {
  return e.filter((a) => !isLiteral(a)).map(String);
}

const keyOf = (e: Hyperedge) => e.map(String).join('\u0000');

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

// ── Fabricant look (ported from ALIGNMENT v3.2's HypergraphCanvas) ──────────
// Relations first, vertices incidental: small glowing bodies with labels above,
// bowed cubic edges with layered-stroke glow (no SVG filters), soft n-ary washes.
export const LOOK = {
  KEPT: '#7fb2ff',
  ASIDE: '#c47a9a',
  EDGE: '#5aad6a',
  FLUX: '#c9b896',
  INFER: '#e8c98a',
  TRAP: '#e8a0a0',
  CONTESTED: '#e08a6a',
  WITNESS: '#9ad0c0',
  LABEL: '#eef5ff',
  HALO: '#05070c',
};

/** Cubic bezier bowed perpendicular to the run. */
function bezier(ax: number, ay: number, bx: number, by: number, bow = 0.14): string {
  const dx = bx - ax;
  const dy = by - ay;
  const d = Math.hypot(dx, dy) || 1;
  const nx = -dy / d;
  const ny = dx / d;
  const off = d * bow;
  const c1x = ax + dx * 0.28 + nx * off;
  const c1y = ay + dy * 0.28 + ny * off;
  const c2x = ax + dx * 0.72 + nx * off;
  const c2y = ay + dy * 0.72 + ny * off;
  return `M ${ax.toFixed(1)} ${ay.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${bx.toFixed(1)} ${by.toFixed(1)}`;
}

/** Arrowhead at the far end, set back from the target body. */
function arrowD(ax: number, ay: number, bx: number, by: number, back: number): string {
  const ang = Math.atan2(by - ay, bx - ax);
  const tipX = bx - Math.cos(ang) * back;
  const tipY = by - Math.sin(ang) * back;
  const w = 4.2;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const lx = tipX - c * 8 + Math.cos(ang + Math.PI / 2) * w;
  const ly = tipY - s * 8 + Math.sin(ang + Math.PI / 2) * w;
  const rx = tipX - c * 8 + Math.cos(ang - Math.PI / 2) * w;
  const ry = tipY - s * 8 + Math.sin(ang - Math.PI / 2) * w;
  return `M ${tipX.toFixed(1)} ${tipY.toFixed(1)} L ${lx.toFixed(1)} ${ly.toFixed(1)} L ${rx.toFixed(1)} ${ry.toFixed(1)} Z`;
}

/** Rounded closed hull around a point cloud — the wash for an n-ary act. */
function hullD(pts: [number, number][], pad = 34): string {
  if (!pts.length) return '';
  if (pts.length === 1) {
    const [x, y] = pts[0];
    return `M ${x - pad} ${y} A ${pad} ${pad} 0 1 0 ${x + pad} ${y} A ${pad} ${pad} 0 1 0 ${x - pad} ${y} Z`;
  }
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const ring = [...pts]
    .sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx))
    .map(([x, y]) => {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy) || 1;
      return [x + (dx / d) * pad, y + (dy / d) * pad];
    });
  let d = `M ${ring[0][0].toFixed(1)} ${ring[0][1].toFixed(1)}`;
  for (let i = 0; i < ring.length; i++) {
    const cur = ring[i];
    const nxt = ring[(i + 1) % ring.length];
    d += ` Q ${cur[0].toFixed(1)} ${cur[1].toFixed(1)}, ${((cur[0] + nxt[0]) / 2).toFixed(1)} ${((cur[1] + nxt[1]) / 2).toFixed(1)}`;
  }
  return `${d} Z`;
}

/** Edge colour and dash by tag, in the v3.2 palette. */
function edgeStyle(tag: string | null): { col: string; dash?: string; op: number; arrow: boolean; bow: number; w: number } {
  switch (tag) {
    case 'witness': return { col: LOOK.WITNESS, op: 0.85, arrow: true, bow: 0.14, w: 1.5 };
    case 'contest': return { col: LOOK.CONTESTED, op: 0.85, arrow: true, bow: 0.14, w: 1.6 };
    case 'pending-witness': return { col: LOOK.WITNESS, dash: '4 5', op: 0.5, arrow: true, bow: 0.14, w: 1.2 };
    case 'pending-contest': return { col: LOOK.CONTESTED, dash: '4 5', op: 0.5, arrow: true, bow: 0.14, w: 1.2 };
    case 'revision': return { col: LOOK.ASIDE, dash: '6 5', op: 0.7, arrow: true, bow: -0.14, w: 1.3 };
    case 'by': return { col: LOOK.FLUX, dash: '1 5', op: 0.35, arrow: false, bow: 0.1, w: 1 };
    case 'claim': return { col: LOOK.INFER, op: 0.6, arrow: false, bow: 0.08, w: 1.4 };
    default: return { col: LOOK.EDGE, op: 0.8, arrow: true, bow: 0.14, w: 1.5 };
  }
}

export class HCanvas {
  svg: SVGSVGElement;
  private view: SVGGElement;
  private nodes = new Map<string, Node>();
  private graph: Hypergraph = { edges: [], nextVertex: 1 };
  private describe: Describe;
  private overlay: Overlay = { hulls: [], fray: new Set(), critical: new Set(), fresh: new Set() };
  private alpha = 1;
  private dirty = true;
  private fitRequested = 0;
  private lastFrame = 0;
  /** Frames actually drawn — exposed for profiling idle cost. */
  frames = 0;
  private zoom = 1;
  private pan = { x: 0, y: 0 };
  private drag: { id?: string; sx: number; sy: number; px: number; py: number; moved: boolean } | null = null;
  private t0 = performance.now();
  selected: string | null = null;
  onSelect: (id: string | null) => void = () => {};

  constructor(host: HTMLElement, describe: Describe) {
    this.describe = describe;
    this.svg = el('svg', { class: 'hcanvas' });
    this.view = el('g');
    this.svg.appendChild(this.view);
    host.appendChild(this.svg);
    this.bindPointer();
    const tick = (now: number) => {
      const moving = this.alpha >= 0.005;
      if (moving) this.simulate();
      if (this.fitRequested && (!moving || this.alpha < 0.05 || now - this.fitRequested > 3000)) {
        this.fitRequested = 0;
        this.fit();
        this.dirty = true;
      }
      // Redraw only when something changed. Branch-point fraying is the one idle
      // animation, and it runs at ~20 fps instead of every frame.
      const animate = this.overlay.fray.size > 0 && now - this.lastFrame > 50;
      if (moving || this.dirty || this.drag || animate) {
        this.render();
        this.dirty = false;
        this.lastFrame = now;
        this.frames++;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  setDescribe(d: Describe) {
    this.describe = d;
  }

  setGraph(graph: Hypergraph, overlay: Partial<Overlay> = {}) {
    this.graph = graph;
    this.overlay = { hulls: [], fray: new Set(), critical: new Set(), fresh: new Set(), ...overlay };
    const ids = new Set<string>();
    for (const e of graph.edges) for (const m of edgeMembers(e)) ids.add(m);
    const { width, height } = this.size();
    for (const id of ids) {
      if (this.nodes.has(id)) continue;
      // Seed a new vertex beside a neighbour that already has a position.
      let sx = width / 2 + (Math.random() - 0.5) * 80;
      let sy = height / 2 + (Math.random() - 0.5) * 80;
      for (const e of graph.edges) {
        const ms = edgeMembers(e);
        if (!ms.includes(id)) continue;
        const known = ms.map((m) => this.nodes.get(m)).find(Boolean);
        if (known) {
          sx = known.x + (Math.random() - 0.5) * 60;
          sy = known.y + (Math.random() - 0.5) * 60;
          break;
        }
      }
      this.nodes.set(id, { id, x: sx, y: sy, vx: 0, vy: 0, pinned: false });
    }
    for (const id of [...this.nodes.keys()]) if (!ids.has(id)) this.nodes.delete(id);
    if (this.selected && !ids.has(this.selected)) this.selected = null;
    this.alpha = Math.max(this.alpha, 0.6);
    this.dirty = true;
  }

  resetLayout() {
    this.nodes.clear();
    this.pan = { x: 0, y: 0 };
    this.zoom = 1;
    this.setGraph(this.graph, this.overlay);
    this.alpha = 1;
  }

  private size() {
    const r = this.svg.getBoundingClientRect();
    return { width: r.width || 800, height: r.height || 600 };
  }

  private simulate() {
    if (this.alpha < 0.005) return;
    const ns = [...this.nodes.values()];
    const { width, height } = this.size();
    const cx = width / 2;
    const cy = height / 2;
    const a = this.alpha;
    for (let i = 0; i < ns.length; i++) {
      for (let j = i + 1; j < ns.length; j++) {
        const p = ns[i];
        const q = ns[j];
        let dx = q.x - p.x;
        let dy = q.y - p.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = Math.random() - 0.5;
          dy = Math.random() - 0.5;
          d2 = 1;
        }
        if (d2 > 250000) continue;
        const f = (5200 / d2) * a;
        const d = Math.sqrt(d2);
        p.vx -= (dx / d) * f;
        p.vy -= (dy / d) * f;
        q.vx += (dx / d) * f;
        q.vy += (dy / d) * f;
      }
    }
    for (const e of this.graph.edges) {
      const ms = edgeMembers(e).map((m) => this.nodes.get(m)!).filter(Boolean);
      const tag = edgeTag(e);
      const L = tag === 'claim' ? 52 : tag === 'by' ? 150 : tag === 'revision' ? 90 : 120;
        const k = tag === 'by' ? 0.01 : 0.04;
      for (let i = 0; i + 1 < ms.length; i++) {
        const p = ms[i];
        const q = ms[i + 1];
        if (p === q) continue;
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = (d - L) * k * a;
        p.vx += (dx / d) * f;
        p.vy += (dy / d) * f;
        q.vx -= (dx / d) * f;
        q.vy -= (dy / d) * f;
      }
    }
    for (const n of ns) {
      n.vx += (cx - n.x) * 0.004 * a;
      n.vy += (cy - n.y) * 0.004 * a;
      if (n.pinned) {
        n.vx = n.vy = 0;
        continue;
      }
      n.vx *= 0.82;
      n.vy *= 0.82;
      n.x += Math.max(-30, Math.min(30, n.vx));
      n.y += Math.max(-30, Math.min(30, n.vy));
    }
    this.alpha *= 0.985;
  }

  private pos(id: string): [number, number] {
    const n = this.nodes.get(id);
    return n ? [n.x, n.y] : [0, 0];
  }

  private render() {
    const t = (performance.now() - this.t0) / 1000;
    const v = this.view;
    v.setAttribute('transform', `translate(${this.pan.x},${this.pan.y}) scale(${this.zoom})`);
    v.replaceChildren();
    const gWash = el('g', { 'pointer-events': 'none' });
    const gEdge = el('g', { 'pointer-events': 'none' });
    const gNode = el('g');
    v.append(gWash, gEdge, gNode);
    const D = this.describe;
    const radius = (id: string) => {
      const k = D.kindOf(id);
      return k === 'model' ? 9 : k === 'claim' ? 6.5 : k === 'content' ? 6 : 5;
    };

    // Ensemble washes — ONE n-ary wash per claim and the models that stand with it.
    for (const h of this.overlay.hulls) {
      const pts = h.members.filter((m) => this.nodes.has(m)).map((m) => this.pos(m));
      if (pts.length < 2) continue;
      const contested = h.className.includes('contested');
      const live = h.className.includes('focus');
      const col = contested ? LOOK.CONTESTED : LOOK.WITNESS;
      gWash.appendChild(
        el('path', {
          d: hullD(pts, 30),
          fill: col,
          'fill-opacity': live ? 0.12 : 0.045,
          stroke: col,
          'stroke-width': contested ? 1.8 : 1.4,
          'stroke-opacity': live ? 0.55 : 0.22,
          ...(live ? {} : { 'stroke-dasharray': '4 5' }),
          class: `ohull ${h.className}`,
        }),
      );
    }

    this.graph.edges.forEach((e) => {
      const tag = edgeTag(e);
      if (tag === 'model') return; // drawn as the model body itself
      const ms = edgeMembers(e);
      const fresh = this.overlay.fresh.has(keyOf(e));
      const st = edgeStyle(tag);
      const pts = ms.map((m) => this.pos(m));
      const g = el('g', { class: `edge ${tag ? `t-${tag}` : 'generic'}${fresh ? ' fresh' : ''}` });
      if (pts.length >= 3 && !tag) {
        // Membership of an n-ary relation is a soft wash, not a box.
        g.appendChild(el('path', { d: hullD(pts, 16), fill: st.col, 'fill-opacity': 0.04, stroke: st.col, 'stroke-opacity': 0.16, 'stroke-width': 1 }));
      }
      if (pts.length === 1) {
        const [x, y] = pts[0];
        g.appendChild(el('circle', { cx: x, cy: y, r: 15, fill: 'none', stroke: st.col, 'stroke-opacity': 0.5, 'stroke-dasharray': '2 3' }));
        gEdge.appendChild(g);
        return;
      }
      const glow = fresh ? 1.8 : 1;
      for (let i = 0; i + 1 < pts.length; i++) {
        const [x1, y1] = pts[i];
        const [x2, y2] = pts[i + 1];
        const d = ms[i] === ms[i + 1] ? `M ${x1} ${y1} c 30 -40 -30 -40 0 0` : bezier(x1, y1, x2, y2, i % 2 ? -st.bow : st.bow);
        const dash: Record<string, string> = st.dash ? { 'stroke-dasharray': st.dash } : {};
        const base = { d, fill: 'none', stroke: st.col, 'stroke-linecap': 'round' };
        g.appendChild(el('path', { ...base, 'stroke-width': st.w + 4.5 * glow, 'stroke-opacity': st.op * 0.11 * glow }));
        g.appendChild(el('path', { ...base, 'stroke-width': st.w + 1.7 * glow, 'stroke-opacity': st.op * 0.26 * glow }));
        g.appendChild(el('path', { ...base, ...dash, 'stroke-width': st.w * glow, 'stroke-opacity': Math.min(1, st.op * glow) }));
        if (st.arrow && ms[i] !== ms[i + 1]) {
          g.appendChild(el('path', { d: arrowD(x1, y1, x2, y2, radius(ms[i + 1]) + 7), fill: st.col, 'fill-opacity': 0.66 }));
        }
      }
      gEdge.appendChild(g);
    });

    const showVertexLabels = this.nodes.size <= 60;
    for (const n of this.nodes.values()) {
      const kind = D.kindOf(n.id);
      const standing = D.standing?.(n.id);
      const selected = this.selected === n.id;
      const g = el('g', {
        class: `node k-${kind}${selected ? ' selected' : ''}${this.overlay.critical.has(n.id) ? ' critical' : ''}`,
        transform: `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`,
        'data-id': n.id,
        ...(standing ? { 'data-standing': standing } : {}),
      });
      const r = radius(n.id);
      const col =
        kind === 'model' ? LOOK.KEPT : standing === 'contested' ? LOOK.CONTESTED : kind === 'content' ? LOOK.FLUX : LOOK.INFER;
      const fillOp = standing === 'unwitnessed' || standing === 'pending' ? 0.55 : 0.92;
      // Hit target, halo, body, thin ring — v3.2's vertex.
      g.appendChild(el('circle', { r: r + 10, fill: 'transparent' }));
      g.appendChild(el('circle', { r: r + 4, fill: col, 'fill-opacity': fillOp * 0.16 }));
      g.appendChild(el('circle', { r, fill: col, 'fill-opacity': fillOp, class: 'body' }));
      const ringR = r + (selected ? 8 : 5);
      g.appendChild(
        el('circle', { r: ringR, fill: 'none', stroke: selected ? LOOK.INFER : col, 'stroke-opacity': selected ? 0.7 : 0.22, 'stroke-width': selected ? 1.6 : 1 }),
      );
      let top = ringR;
      // Standing ring for claims: witnessed in teal, contested in coral.
      const standCol =
        standing === 'contested' ? LOOK.CONTESTED : standing === 'co-witnessed' || standing === 'machine-witnessed' ? LOOK.WITNESS : null;
      if (standCol) {
        top = ringR + 4;
        g.appendChild(
          el('circle', { r: top, fill: 'none', stroke: standCol, 'stroke-opacity': 0.7, 'stroke-width': standing === 'contested' ? 1.8 : 1.3 }),
        );
      }
      if (this.overlay.critical.has(n.id)) {
        top += 4;
        g.appendChild(el('circle', { r: top, fill: 'none', stroke: LOOK.INFER, 'stroke-opacity': 0.5, 'stroke-dasharray': '2 3' }));
      }
      if (this.overlay.fray.has(n.id)) {
        // A branch point frays: two counter-turning dashed rings in the contested colour.
        const off = (t * 14) % 20;
        top += 7;
        g.appendChild(el('circle', { r: top, fill: LOOK.CONTESTED, 'fill-opacity': 0.06, stroke: LOOK.CONTESTED, 'stroke-opacity': 0.75, 'stroke-width': 1.6, 'stroke-dasharray': '2 3', 'stroke-dashoffset': off, class: 'fray' }));
        top += 5;
        g.appendChild(el('circle', { r: top, fill: 'none', stroke: LOOK.CONTESTED, 'stroke-opacity': 0.35, 'stroke-width': 1, 'stroke-dasharray': '6 4', 'stroke-dashoffset': -off }));
      }
      const label = D.label(n.id);
      const showLabel = kind !== 'vertex' || showVertexLabels;
      if (showLabel) {
        const txt = label.length > 34 ? `${label.slice(0, 32)}…` : label;
        const tx = el('text', {
          y: -top - 7,
          'text-anchor': 'middle',
          fill: LOOK.LABEL,
          'fill-opacity': kind === 'vertex' || kind === 'claim' ? 0.62 : standing === 'unwitnessed' ? 0.62 : 1,
          'font-size': kind === 'vertex' || kind === 'claim' ? 11 : 13,
          'font-weight': selected ? 600 : 450,
          stroke: LOOK.HALO,
          'stroke-width': 3,
          'stroke-opacity': 0.6,
          'paint-order': 'stroke',
          class: kind === 'vertex' || kind === 'claim' ? 'vlabel' : 'name',
        });
        tx.textContent = txt;
        g.appendChild(tx);
      }
      if (this.overlay.fray.has(n.id)) {
        const ft = el('text', { x: top + 6, y: 3.5, 'text-anchor': 'start', class: 'fray-label' });
        ft.textContent = 'BRANCH POINT';
        g.appendChild(ft);
      }
      const title = el('title');
      title.textContent = `${n.id}${label !== n.id ? ` — ${label}` : ''}`;
      g.appendChild(title);
      gNode.appendChild(g);
    }
  }

  private toWorld(clientX: number, clientY: number): [number, number] {
    const r = this.svg.getBoundingClientRect();
    return [(clientX - r.left - this.pan.x) / this.zoom, (clientY - r.top - this.pan.y) / this.zoom];
  }

  private bindPointer() {
    this.svg.addEventListener('pointerdown', (ev) => {
      const target = (ev.target as Element).closest('[data-id]');
      const id = target?.getAttribute('data-id') ?? undefined;
      this.drag = { id, sx: ev.clientX, sy: ev.clientY, px: this.pan.x, py: this.pan.y, moved: false };
      if (id) this.nodes.get(id)!.pinned = true;
      this.svg.setPointerCapture(ev.pointerId);
    });
    this.svg.addEventListener('pointermove', (ev) => {
      if (!this.drag) return;
      const dx = ev.clientX - this.drag.sx;
      const dy = ev.clientY - this.drag.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) this.drag.moved = true;
      if (this.drag.id) {
        const n = this.nodes.get(this.drag.id);
        if (n) [n.x, n.y] = this.toWorld(ev.clientX, ev.clientY);
        this.alpha = Math.max(this.alpha, 0.3);
      } else {
        this.pan = { x: this.drag.px + dx, y: this.drag.py + dy };
      }
    });
    this.svg.addEventListener('pointerup', () => {
      if (!this.drag) return;
      const { id, moved } = this.drag;
      if (id) {
        const n = this.nodes.get(id);
        if (n) n.pinned = moved; // a dragged vertex stays where you put it
      }
      if (!moved) {
        this.selected = id ?? null;
        this.onSelect(this.selected);
      }
      this.drag = null;
    });
    this.svg.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const r = this.svg.getBoundingClientRect();
        const mx = ev.clientX - r.left;
        const my = ev.clientY - r.top;
        const z = Math.min(4, Math.max(0.2, this.zoom * Math.exp(-ev.deltaY * 0.0015)));
        this.pan = { x: mx - ((mx - this.pan.x) * z) / this.zoom, y: my - ((my - this.pan.y) * z) / this.zoom };
        this.zoom = z;
        this.dirty = true;
      },
      { passive: false },
    );
  }

  /** Fit once the layout has settled, so a still-moving vertex does not set the zoom. */
  requestFit() {
    this.fitRequested = performance.now();
  }

  /** Fit the whole graph in view now. */
  fit() {
    const ns = [...this.nodes.values()];
    if (!ns.length) return;
    const xs = ns.map((n) => n.x);
    const ys = ns.map((n) => n.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const { width, height } = this.size();
    const z = Math.min(1.3, Math.max(0.2, Math.min(width / (x1 - x0 + 160), height / (y1 - y0 + 160))));
    this.zoom = z;
    this.pan = { x: width / 2 - ((x0 + x1) / 2) * z, y: height / 2 - ((y0 + y1) / 2) * z };
    this.dirty = true;
  }
}

export { keyOf as edgeKeyOf };
