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

function hull(points: [number, number][]): [number, number][] {
  if (points.length < 3) return points;
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Rounded blob around a set of points (a padded convex hull, drawn with a thick stroke). */
function blobPath(points: [number, number][]): string {
  if (!points.length) return '';
  if (points.length === 1) {
    const [x, y] = points[0];
    return `M${x - 0.1},${y}L${x + 0.1},${y}`;
  }
  const h = hull(points);
  return `M${h.map((q) => q.join(',')).join('L')}Z`;
}

function jagged(cx: number, cy: number, r: number, t: number): string {
  const n = 18;
  const pts: string[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = r + (i % 2 ? 5 : -3) + Math.sin(t * 3 + i * 1.7) * 2.5;
    pts.push(`${(cx + Math.cos(a) * rr).toFixed(1)},${(cy + Math.sin(a) * rr).toFixed(1)}`);
  }
  return `M${pts.join('L')}Z`;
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
    const defs = el('defs');
    defs.innerHTML = `
      <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0,0L10,5L0,10z" fill="context-stroke"/></marker>
      <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
        <feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
    this.svg.appendChild(defs);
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
    const gHull = el('g');
    const gEdge = el('g');
    const gNode = el('g');
    v.append(gHull, gEdge, gNode);
    const D = this.describe;

    for (const h of this.overlay.hulls) {
      const pts = h.members.filter((m) => this.nodes.has(m)).map((m) => this.pos(m));
      if (pts.length < 2) continue;
      gHull.appendChild(el('path', { d: blobPath(pts), class: `ohull ${h.className}` }));
    }

    this.graph.edges.forEach((e, idx) => {
      const tag = edgeTag(e);
      const ms = edgeMembers(e);
      const fresh = this.overlay.fresh.has(keyOf(e));
      const cls = `edge ${tag ? `t-${tag}` : 'generic'}${fresh ? ' fresh' : ''}`;
      if (tag === 'model') return; // drawn as the model node itself
      const hue = (idx * 47) % 360;
      const style = tag ? '' : `--hue:${hue}`;
      const pts = ms.map((m) => this.pos(m));
      if (pts.length >= 3) {
        gHull.appendChild(el('path', { d: blobPath(pts), class: `ehull ${cls}`, style }));
      }
      if (pts.length === 1) {
        const [x, y] = pts[0];
        gEdge.appendChild(el('circle', { cx: x, cy: y, r: 17 + (idx % 3) * 3, class: `${cls} unary`, style }));
        return;
      }
      for (let i = 0; i + 1 < pts.length; i++) {
        let [x1, y1] = pts[i];
        let [x2, y2] = pts[i + 1];
        if (ms[i] === ms[i + 1]) {
          gEdge.appendChild(el('path', { d: `M${x1},${y1}c30,-40 -30,-40 0,0`, class: cls, style }));
          continue;
        }
        const dx = x2 - x1;
        const dy = y2 - y1;
        const d = Math.hypot(dx, dy) || 1;
        const r1 = D.kindOf(ms[i]) === 'vertex' ? 6 : 14;
        const r2 = D.kindOf(ms[i + 1]) === 'vertex' ? 7 : 16;
        x1 += (dx / d) * r1;
        y1 += (dy / d) * r1;
        x2 -= (dx / d) * r2;
        y2 -= (dy / d) * r2;
        const arrow = tag !== 'claim';
        gEdge.appendChild(el('line', { x1, y1, x2, y2, class: cls, style, ...(arrow ? { 'marker-end': 'url(#arrow)' } : {}) }));
      }
    });

    for (const n of this.nodes.values()) {
      const kind = D.kindOf(n.id);
      const g = el('g', {
        class: `node k-${kind}${this.selected === n.id ? ' selected' : ''}${this.overlay.critical.has(n.id) ? ' critical' : ''}`,
        transform: `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`,
        'data-id': n.id,
      });
      const label = D.label(n.id);
      if (this.overlay.fray.has(n.id)) {
        g.appendChild(el('path', { d: jagged(0, 0, 24, t), class: 'fray' }));
        const ft = el('text', { y: -30, class: 'fray-label', 'text-anchor': 'middle' });
        ft.textContent = 'branch point';
        g.appendChild(ft);
      }
      if (kind === 'model') {
        g.appendChild(el('circle', { r: 15, class: 'body' }));
        const gl = el('text', { class: 'glyph', 'text-anchor': 'middle', dy: '0.35em' });
        gl.textContent = D.glyph?.(n.id) ?? '◆';
        g.appendChild(gl);
        const tx = el('text', { y: 30, class: 'name', 'text-anchor': 'middle' });
        tx.textContent = label;
        g.appendChild(tx);
      } else if (kind === 'claim') {
        g.appendChild(el('rect', { x: -13, y: -13, width: 26, height: 26, rx: 4, class: 'body', transform: 'rotate(45)' }));
        const tx = el('text', { class: 'glyph', 'text-anchor': 'middle', dy: '0.35em' });
        tx.textContent = n.id;
        g.appendChild(tx);
      } else if (kind === 'content') {
        const txt = label.length > 26 ? `${label.slice(0, 25)}…` : label;
        const w = Math.max(30, txt.length * 6.6 + 14);
        g.appendChild(el('rect', { x: -w / 2, y: -10, width: w, height: 20, rx: 10, class: 'body' }));
        const tx = el('text', { class: 'content-text', 'text-anchor': 'middle', dy: '0.35em' });
        tx.textContent = txt;
        g.appendChild(tx);
      } else {
        g.appendChild(el('circle', { r: 5.5, class: 'body' }));
        if (this.nodes.size <= 60) {
          const tx = el('text', { x: 8, y: -8, class: 'vlabel' });
          tx.textContent = label;
          g.appendChild(tx);
        }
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
