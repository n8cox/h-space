/**
 * Layered DAG drawing for the causal graph and the multiway states graph.
 * Layers run top → bottom (causal time / multiway depth); one barycenter pass
 * reduces crossings so regular structure reads as regular.
 */

const NS = 'http://www.w3.org/2000/svg';

export type DagNode = { id: number; layer: number; label: string; title: string; className?: string };
export type DagEdge = { from: number; to: number; title?: string; className?: string };

export function drawDag(
  host: HTMLElement,
  nodes: DagNode[],
  edges: DagEdge[],
  opts: { onClick?: (id: number) => void; emptyText?: string } = {},
): void {
  host.replaceChildren();
  if (!nodes.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = opts.emptyText ?? 'Nothing yet.';
    host.appendChild(p);
    return;
  }
  const layers = new Map<number, DagNode[]>();
  for (const n of nodes) {
    const l = layers.get(n.layer) ?? [];
    l.push(n);
    layers.set(n.layer, l);
  }
  const order = new Map<number, number>();
  const sorted = [...layers.keys()].sort((a, b) => a - b);
  for (const l of sorted) layers.get(l)!.forEach((n, i) => order.set(n.id, i));
  const preds = new Map<number, number[]>();
  for (const e of edges) preds.set(e.to, [...(preds.get(e.to) ?? []), e.from]);
  for (const l of sorted.slice(1)) {
    const row = layers.get(l)!;
    const bary = (n: DagNode) => {
      const ps = preds.get(n.id) ?? [];
      return ps.length ? ps.reduce((s, p) => s + (order.get(p) ?? 0), 0) / ps.length : order.get(n.id)!;
    };
    row.sort((a, b) => bary(a) - bary(b));
    row.forEach((n, i) => order.set(n.id, i));
  }

  const widest = Math.max(...[...layers.values()].map((r) => r.length));
  const W = Math.max(host.clientWidth - 8, 240);
  const gapX = Math.max(26, Math.min(70, W / (widest + 1)));
  const gapY = 46;
  const width = Math.max(W, gapX * (widest + 1));
  const height = gapY * (sorted.length + 0.6);
  const pos = new Map<number, [number, number]>();
  sorted.forEach((l, li) => {
    const row = layers.get(l)!;
    const rowW = gapX * (row.length - 1);
    row.forEach((n, i) => pos.set(n.id, [width / 2 - rowW / 2 + i * gapX, 22 + li * gapY]));
  });

  const svg = document.createElementNS(NS, 'svg');
  // Scale to the panel instead of scrolling sideways; hover titles keep the detail.
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', '100%');
  svg.style.maxHeight = `${Math.max(240, Math.min(height, 600))}px`;
  svg.classList.add('dag');
  for (const e of edges) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) continue;
    const path = document.createElementNS(NS, 'path');
    const my = (a[1] + b[1]) / 2;
    path.setAttribute('d', `M${a[0]},${a[1]}C${a[0]},${my} ${b[0]},${my} ${b[0]},${b[1]}`);
    path.setAttribute('class', `dag-edge ${e.className ?? ''}`);
    if (e.title) {
      const t = document.createElementNS(NS, 'title');
      t.textContent = e.title;
      path.appendChild(t);
    }
    svg.appendChild(path);
  }
  for (const n of nodes) {
    const [x, y] = pos.get(n.id)!;
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('transform', `translate(${x},${y})`);
    g.setAttribute('class', `dag-node ${n.className ?? ''}`);
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('r', '9');
    g.appendChild(c);
    const tx = document.createElementNS(NS, 'text');
    tx.setAttribute('text-anchor', 'middle');
    tx.setAttribute('dy', '0.35em');
    tx.textContent = n.label;
    g.appendChild(tx);
    const t = document.createElementNS(NS, 'title');
    t.textContent = n.title;
    g.appendChild(t);
    if (opts.onClick) {
      g.style.cursor = 'pointer';
      g.addEventListener('click', () => opts.onClick!(n.id));
    }
    svg.appendChild(g);
  }
  host.appendChild(svg);
}
