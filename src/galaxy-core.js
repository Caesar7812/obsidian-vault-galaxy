/*
 * Vault Galaxy core: 3D 배치, 렌더링, 화면 구성.
 * 옵시디언 API에 의존하지 않아 플러그인과 미리보기 페이지가 같은 코드를 쓴다.
 * 네트워크 호출이 없다. 그래프 데이터는 호출하는 쪽이 넘긴다.
 *
 * graph = {
 *   nodes: [{ id, title, group, sub }],   // id는 볼트 기준 경로
 *   links: [[a, b], ...],                  // 노드 번호 쌍(방향 무시)
 *   semantic: [[a, b, score], ...],        // 의미 유사도 0~1, 없으면 []
 *   seed: Float32Array | null,             // 노드별 의미 공간 좌표 3개(없는 노드는 NaN)
 *   meta: { semanticDate, semanticNotes }
 * }
 */
const VaultGalaxyCore = (() => {
  'use strict';

  const PALETTE = ['#67e8f9', '#c4b5fd', '#fcd34d', '#f9a8d4', '#86efac', '#fdba74', '#a5b4fc', '#fca5a5', '#e2e8f0', '#5eead4'];
  const ROOT_GROUP = '(최상위)';
  const LABEL_FONT = '12px "Pretendard", "Malgun Gothic", system-ui, sans-serif';
  const LABEL_FONT_BOLD = '600 13px "Pretendard", "Malgun Gothic", system-ui, sans-serif';

  const prefersReducedMotion = () =>
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const hexToRgb = (hex) => {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  };
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  function el(tag, cls, parent, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }

  // ---------------------------------------------------------------- 그래프 정리
  function prepare(graph) {
    const nodes = graph.nodes;
    const n = nodes.length;
    const groupMap = new Map();
    for (const nd of nodes) {
      const name = nd.group || ROOT_GROUP;
      let g = groupMap.get(name);
      if (!g) groupMap.set(name, (g = { name, count: 0, subs: new Map() }));
      g.count++;
      const s = nd.sub || '';
      g.subs.set(s, (g.subs.get(s) || 0) + 1);
    }
    const groups = [...groupMap.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    groups.forEach((g, k) => {
      g.index = k;
      g.color = PALETTE[k % PALETTE.length];
      g.rgb = hexToRgb(g.color);
      g.subList = [...g.subs.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
      g.subIndex = new Map(g.subList.map((s, i) => [s, i]));
      g.hidden = false;
    });
    const groupOf = new Int32Array(n);
    const subOf = new Int32Array(n);
    nodes.forEach((nd, i) => {
      const g = groupMap.get(nd.group || ROOT_GROUP);
      groupOf[i] = g.index;
      subOf[i] = g.subIndex.get(nd.sub || '');
    });

    const valid = (a, b) => a !== b && a >= 0 && b >= 0 && a < n && b < n;
    const linkAdj = Array.from({ length: n }, () => []);
    const links = [];
    const seen = new Set();
    for (const [a, b] of graph.links || []) {
      if (!valid(a, b)) continue;
      const key = a < b ? a * n + b : b * n + a;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push([a, b]);
      linkAdj[a].push(b);
      linkAdj[b].push(a);
    }
    const semAdj = Array.from({ length: n }, () => []);
    const semantic = [];
    for (const [a, b, s] of graph.semantic || []) {
      if (!valid(a, b) || !(s > 0)) continue;
      semantic.push([a, b, s]);
      semAdj[a].push([b, s]);
      semAdj[b].push([a, s]);
    }
    semAdj.forEach((l) => l.sort((x, y) => y[1] - x[1]));
    const scores = semantic.map((e) => e[2]).sort((a, b) => a - b);
    const quantile = (q) => (scores.length ? scores[Math.min(scores.length - 1, Math.floor(q * scores.length))] : 0);

    const lower = nodes.map((nd) => (nd.title || '').toLowerCase());
    // 같은 제목(예: _현재상태)이 여러 개면 상위 폴더 이름을 붙여 구분한다.
    const titleCount = new Map();
    for (const nd of nodes) titleCount.set(nd.title, (titleCount.get(nd.title) || 0) + 1);
    const label = nodes.map((nd) => {
      if (titleCount.get(nd.title) < 2) return nd.title;
      const parts = nd.id.split('/');
      return parts.length > 1 ? parts[parts.length - 2] + ' › ' + nd.title : nd.title;
    });
    const lowerLabel = label.map((s) => s.toLowerCase());
    return {
      nodes, n, groups, groupOf, subOf, links, linkAdj, semantic, semAdj, lower: lowerLabel, label,
      semMin: scores.length ? scores[0] : 0,
      semMax: scores.length ? scores[scores.length - 1] : 1,
      semMedian: quantile(0.5),
      seed: graph.seed || null,
      meta: graph.meta || {},
    };
  }

  // ---------------------------------------------------------------- 3D 배치
  // d3-force 방식(속도 감쇠·alpha 냉각)을 3D로 옮겼다. 반발력은 Barnes-Hut 팔분트리로 근사한다.
  function makeCell(x0, y0, z0, size) {
    return { x0, y0, z0, size, kids: null, pts: null, mass: 0, cx: 0, cy: 0, cz: 0 };
  }
  function treeInsert(cell, i, depth, X, Y, Z) {
    if (!cell.kids) {
      if (!cell.pts) { cell.pts = [i]; return; }
      if (depth >= 16) { cell.pts.push(i); return; }
      const old = cell.pts;
      cell.pts = null;
      cell.kids = [null, null, null, null, null, null, null, null];
      for (const j of old) treeInsertKid(cell, j, depth, X, Y, Z);
    }
    treeInsertKid(cell, i, depth, X, Y, Z);
  }
  function treeInsertKid(cell, i, depth, X, Y, Z) {
    const h = cell.size / 2;
    const ox = X[i] >= cell.x0 + h ? 1 : 0;
    const oy = Y[i] >= cell.y0 + h ? 1 : 0;
    const oz = Z[i] >= cell.z0 + h ? 1 : 0;
    const k = ox | (oy << 1) | (oz << 2);
    let kid = cell.kids[k];
    if (!kid) kid = cell.kids[k] = makeCell(cell.x0 + ox * h, cell.y0 + oy * h, cell.z0 + oz * h, h);
    treeInsert(kid, i, depth + 1, X, Y, Z);
  }
  function treeMass(cell, X, Y, Z) {
    let m = 0, sx = 0, sy = 0, sz = 0;
    if (cell.pts) {
      for (const j of cell.pts) { m++; sx += X[j]; sy += Y[j]; sz += Z[j]; }
    } else {
      for (const kid of cell.kids) {
        if (!kid) continue;
        treeMass(kid, X, Y, Z);
        m += kid.mass; sx += kid.cx * kid.mass; sy += kid.cy * kid.mass; sz += kid.cz * kid.mass;
      }
    }
    cell.mass = m;
    cell.cx = sx / m; cell.cy = sy / m; cell.cz = sz / m;
  }

  class Layout {
    constructor(G) {
      this.G = G;
      const n = G.n;
      this.x = new Float32Array(n); this.y = new Float32Array(n); this.z = new Float32Array(n);
      this.vx = new Float32Array(n); this.vy = new Float32Array(n); this.vz = new Float32Array(n);
      this.alpha = 0;
      this.decay = 1 - Math.pow(0.001, 1 / 280);
      this.placeGroups();
      this.buildSprings();
      this.reset();
    }

    // 폴더(최상위)마다 은하 하나: 고리 위에 크기만큼 간격을 두고, 원반을 조금씩 기울인다.
    placeGroups() {
      const gs = this.G.groups;
      const gap = 260;
      gs.forEach((g) => { g.radius = 40 + 9 * Math.sqrt(g.count); });
      const circ = gs.reduce((s, g) => s + 2 * g.radius + gap, 0);
      const R = gs.length > 1 ? circ / (2 * Math.PI) : 0;
      let arc = 0;
      gs.forEach((g, k) => {
        arc += g.radius;
        const a = R ? arc / R : 0;
        arc += g.radius + gap;
        g.center = [R * Math.cos(a), ((k % 3) - 1) * 70, R * Math.sin(a)];
        const nrm = norm([0.5 * Math.sin(k * 1.7 + 0.4), 1, 0.5 * Math.cos(k * 2.3 + 1.1)]);
        const u = norm(cross(nrm, [0, 0, 1]));
        const v = cross(u, nrm);
        g.nrm = nrm; g.u = u; g.v = v;
        const S = g.subList.length;
        g.subCenters = g.subList.map((_, i) => {
          if (S === 1) return g.center.slice();
          const ang = i * 2.39996 + k;
          const r = g.radius * 0.62 * Math.sqrt((i + 0.5) / S);
          return add3(g.center, add3(scale3(u, r * Math.cos(ang)), scale3(v, r * Math.sin(ang))));
        });
      });
      this.worldR = gs.reduce((m, g) => Math.max(m, Math.hypot(...g.center) + g.radius), 100);
    }

    buildSprings() {
      const G = this.G;
      const deg = new Float32Array(G.n);
      for (const [a, b] of G.links) { deg[a]++; deg[b]++; }
      const semFloor = G.semMedian ? Math.max(G.semMin, G.semMedian - 0.08) : 1;
      const used = G.semantic.filter((e) => e[2] >= semFloor);
      for (const [a, b] of used) { deg[a] += 0.5; deg[b] += 0.5; }
      const m = G.links.length + used.length;
      this.sA = new Int32Array(m); this.sB = new Int32Array(m);
      this.sL = new Float32Array(m); this.sK = new Float32Array(m); this.sBias = new Float32Array(m);
      let e = 0;
      const put = (a, b, len, w) => {
        const da = Math.max(deg[a], 1), db = Math.max(deg[b], 1);
        this.sA[e] = a; this.sB[e] = b; this.sL[e] = len;
        this.sK[e] = w / Math.min(da, db);
        this.sBias[e] = da / (da + db);
        e++;
      };
      const same = (a, b) => G.groupOf[a] === G.groupOf[b];
      for (const [a, b] of G.links) same(a, b) ? put(a, b, 26, 1) : put(a, b, 160, 0.06);
      const span = Math.max(1e-6, G.semMax - semFloor);
      for (const [a, b, s] of used) {
        const t = clamp((s - semFloor) / span, 0, 1);
        same(a, b) ? put(a, b, 34, 0.25 + 0.6 * t) : put(a, b, 180, 0.03);
      }
    }

    reset() {
      const G = this.G, { x, y, z } = this;
      const seed = G.seed;
      for (let i = 0; i < G.n; i++) {
        const g = G.groups[G.groupOf[i]];
        const c = g.subCenters[G.subOf[i]];
        let a, b, h;
        if (seed && Number.isFinite(seed[i * 3])) {
          a = seed[i * 3] * 0.3; b = seed[i * 3 + 1] * 0.3; h = seed[i * 3 + 2] * 0.05;
        } else {
          a = gauss() * 0.3; b = gauss() * 0.3; h = gauss() * 0.05;
        }
        const r = g.radius;
        x[i] = c[0] + (g.u[0] * a + g.v[0] * b + g.nrm[0] * h) * r + gauss();
        y[i] = c[1] + (g.u[1] * a + g.v[1] * b + g.nrm[1] * h) * r + gauss();
        z[i] = c[2] + (g.u[2] * a + g.v[2] * b + g.nrm[2] * h) * r + gauss();
      }
      this.vx.fill(0); this.vy.fill(0); this.vz.fill(0);
      this.alpha = 1;
    }

    get running() { return this.alpha > 0.004; }
    get progress() { return clamp(1 - Math.log(Math.max(this.alpha, 0.004)) / Math.log(0.004), 0, 1); }

    tick() {
      const G = this.G, n = G.n, alpha = this.alpha;
      const { x, y, z, vx, vy, vz } = this;
      // 스프링(링크·의미 연결)
      const { sA, sB, sL, sK, sBias } = this;
      for (let e = 0; e < sA.length; e++) {
        const a = sA[e], b = sB[e];
        let dx = x[b] + vx[b] - x[a] - vx[a];
        let dy = y[b] + vy[b] - y[a] - vy[a];
        let dz = z[b] + vz[b] - z[a] - vz[a];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-3;
        const l = ((d - sL[e]) / d) * alpha * sK[e];
        dx *= l; dy *= l; dz *= l;
        const bb = sBias[e];
        vx[b] -= dx * bb; vy[b] -= dy * bb; vz[b] -= dz * bb;
        vx[a] += dx * (1 - bb); vy[a] += dy * (1 - bb); vz[a] += dz * (1 - bb);
      }
      this.repel(alpha);
      // 폴더 중심으로 당기고 원반 모양으로 납작하게
      for (let i = 0; i < n; i++) {
        const g = G.groups[G.groupOf[i]];
        const c = g.subCenters[G.subOf[i]];
        vx[i] += (c[0] - x[i]) * 0.025 * alpha;
        vy[i] += (c[1] - y[i]) * 0.025 * alpha;
        vz[i] += (c[2] - z[i]) * 0.025 * alpha;
        const nr = g.nrm, gc = g.center;
        const off = (x[i] - gc[0]) * nr[0] + (y[i] - gc[1]) * nr[1] + (z[i] - gc[2]) * nr[2];
        const f = off * 0.12 * alpha;
        vx[i] -= nr[0] * f; vy[i] -= nr[1] * f; vz[i] -= nr[2] * f;
      }
      for (let i = 0; i < n; i++) {
        vx[i] *= 0.6; vy[i] *= 0.6; vz[i] *= 0.6;
        x[i] += vx[i]; y[i] += vy[i]; z[i] += vz[i];
      }
      this.alpha += (0 - this.alpha) * this.decay;
    }

    repel(alpha) {
      const n = this.G.n, X = this.x, Y = this.y, Z = this.z, vx = this.vx, vy = this.vy, vz = this.vz;
      if (n < 2) return;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let i = 0; i < n; i++) {
        if (X[i] < x0) x0 = X[i]; if (X[i] > x1) x1 = X[i];
        if (Y[i] < y0) y0 = Y[i]; if (Y[i] > y1) y1 = Y[i];
        if (Z[i] < z0) z0 = Z[i]; if (Z[i] > z1) z1 = Z[i];
      }
      const root = makeCell(x0, y0, z0, Math.max(x1 - x0, y1 - y0, z1 - z0) + 1);
      for (let i = 0; i < n; i++) treeInsert(root, i, 0, X, Y, Z);
      treeMass(root, X, Y, Z);
      const strength = -42 * alpha, theta2 = 0.81, maxD2 = 420 * 420;
      const stack = [];
      for (let i = 0; i < n; i++) {
        const xi = X[i], yi = Y[i], zi = Z[i];
        let fx = 0, fy = 0, fz = 0;
        stack.length = 0;
        stack.push(root);
        while (stack.length) {
          const c = stack.pop();
          if (c.pts) {
            for (const j of c.pts) {
              if (j === i) continue;
              let dx = X[j] - xi, dy = Y[j] - yi, dz = Z[j] - zi;
              let d2 = dx * dx + dy * dy + dz * dz;
              if (d2 > maxD2) continue;
              if (d2 < 1e-6) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; dz = Math.random() - 0.5; d2 = 0.75; }
              if (d2 < 1) d2 = Math.sqrt(d2);
              const w = strength / d2;
              fx += dx * w; fy += dy * w; fz += dz * w;
            }
            continue;
          }
          const dx = c.cx - xi, dy = c.cy - yi, dz = c.cz - zi;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (c.size * c.size < theta2 * d2) {
            if (d2 < maxD2) {
              const w = (strength * c.mass) / Math.max(d2, 1);
              fx += dx * w; fy += dy * w; fz += dz * w;
            }
            continue;
          }
          for (const kid of c.kids) if (kid) stack.push(kid);
        }
        vx[i] += fx; vy[i] += fy; vz[i] += fz;
      }
    }
  }

  function gauss() {
    let u = 0, v = 0;
    while (!u) u = Math.random();
    while (!v) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function add3(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function scale3(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }

  // ---------------------------------------------------------------- 화면
  class GalaxyApp {
    constructor(container, graph, opts = {}) {
      this.opts = opts;
      this.root = el('div', 'vg-root', container);
      this.root.tabIndex = 0;
      this.canvas = el('canvas', 'vg-canvas', this.root);
      this.ctx = this.canvas.getContext('2d');
      this.state = { showLinks: true, showSemantic: false, rotate: !prefersReducedMotion(), threshold: 0.8 };
      this.cam = { yaw: 0.6, pitch: 0.5, dist: 2000, tx: 0, ty: 0, tz: 0 };
      this.hover = -1;
      this.sel = -1;
      this.nbr = new Set();
      this.dirty = true;
      this.W = 0; this.H = 0; this.dpr = 1;
      this.buildUI();
      this.bindEvents();
      this.setGraph(graph);
      this.loop = this.loop.bind(this);
      this.raf = requestAnimationFrame(this.loop);
    }

    // ---- 데이터
    setGraph(graph, { keepView = false } = {}) {
      const prevSel = this.sel >= 0 ? this.G.nodes[this.sel].id : null;
      const hiddenGroups = this.G ? new Set(this.G.groups.filter((g) => g.hidden).map((g) => g.name)) : new Set();
      const G = (this.G = prepare(graph));
      G.groups.forEach((g) => { g.hidden = hiddenGroups.has(g.name); });
      this.layout = new Layout(G);
      const n = G.n;
      this.SX = new Float32Array(n); this.SY = new Float32Array(n); this.SD = new Float32Array(n);
      this.SF = new Float32Array(n); this.SR = new Float32Array(n);
      this.vis = new Uint8Array(n);
      this.order = new Int32Array(n);
      this.baseR = new Float32Array(n);
      for (let i = 0; i < n; i++) this.baseR[i] = 2.4 + Math.sqrt(G.linkAdj[i].length) * 1.15;
      this.sprites = G.groups.map((g) => makeSprite(g.rgb));
      this.labelRank = Array.from({ length: n }, (_, i) => i).sort((a, b) => G.linkAdj[b].length - G.linkAdj[a].length).slice(0, 400);
      if (G.semantic.length) this.state.threshold = Math.round(clamp(G.semMedian, 0.5, 0.95) * 100) / 100;
      this.hover = -1;
      this.sel = -1;
      this.nbr = new Set();
      if (!keepView) this.fitView(false);
      this.syncControls();
      this.renderLegend();
      if (prevSel) {
        const i = G.nodes.findIndex((nd) => nd.id === prevSel);
        if (i >= 0) this.select(i, false);
      }
      this.renderPanel();
      this.updateStatus();
      this.dirty = true;
    }

    // ---- 화면 요소
    buildUI() {
      const bar = el('div', 'vg-toolbar', this.root);
      const search = el('div', 'vg-search', bar);
      this.searchInput = el('input', 'vg-input vg-glass', search);
      this.searchInput.type = 'search';
      this.searchInput.placeholder = '노트 검색';
      this.searchInput.setAttribute('aria-label', '노트 검색');
      this.results = el('ul', 'vg-results vg-glass', search);
      this.results.hidden = true;

      const toggle = (label, key, title) => {
        const b = el('button', 'vg-btn', bar, label);
        b.type = 'button';
        b.title = title;
        b.addEventListener('click', () => {
          this.state[key] = !this.state[key];
          this.syncControls();
          this.dirty = true;
        });
        return b;
      };
      this.btnLinks = toggle('링크', 'showLinks', '[[링크]] 연결선 전체 표시');
      this.btnSem = toggle('의미 연결', 'showSemantic', '내용이 비슷한 노트 연결선 전체 표시');
      this.rangeWrap = el('label', 'vg-range vg-glass', bar);
      el('span', '', this.rangeWrap, '유사도');
      this.range = el('input', '', this.rangeWrap);
      this.range.type = 'range';
      this.range.min = '0.5'; this.range.max = '0.98'; this.range.step = '0.01';
      this.rangeValue = el('span', 'vg-range-value', this.rangeWrap);
      this.range.addEventListener('input', () => {
        this.state.threshold = parseFloat(this.range.value);
        this.rangeValue.textContent = this.state.threshold.toFixed(2);
        this.refreshNeighbors();
        this.renderPanel();
        this.dirty = true;
      });
      this.btnRotate = toggle('자동 회전', 'rotate', '은하를 천천히 회전');
      const btn = (label, title, fn) => {
        const b = el('button', 'vg-btn', bar, label);
        b.type = 'button';
        b.title = title;
        b.addEventListener('click', fn);
        return b;
      };
      btn('전체 보기', '카메라를 처음 위치로', () => this.fitView(true));
      btn('다시 배치', '별 위치를 새로 계산', () => { this.layout.reset(); this.updateStatus(); this.dirty = true; });
      for (const a of this.opts.actions || []) btn(a.label, a.title || '', a.onClick);

      this.panel = el('aside', 'vg-panel vg-glass', this.root);
      const bottom = el('div', 'vg-bottom', this.root);
      this.legend = el('div', 'vg-legend', bottom);
      this.status = el('div', 'vg-status', bottom);
      el('div', 'vg-help', bottom, '드래그 회전 · 우클릭/Shift 드래그 이동 · 휠 확대 · 클릭 선택 · 더블클릭 열기 · Esc 해제');
    }

    syncControls() {
      const s = this.state, hasSem = this.G && this.G.semantic.length > 0;
      this.btnLinks.setAttribute('aria-pressed', String(s.showLinks));
      this.btnSem.setAttribute('aria-pressed', String(s.showSemantic && hasSem));
      this.btnSem.disabled = !hasSem;
      this.btnRotate.setAttribute('aria-pressed', String(s.rotate));
      this.rangeWrap.hidden = !hasSem;
      this.range.value = String(s.threshold);
      this.rangeValue.textContent = s.threshold.toFixed(2);
    }

    renderLegend() {
      this.legend.replaceChildren();
      for (const g of this.G.groups) {
        const b = el('button', 'vg-chip vg-glass', this.legend);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(!g.hidden));
        b.title = g.hidden ? '보이기' : '숨기기';
        const dot = el('span', 'vg-dot', b);
        dot.style.background = g.color;
        dot.style.boxShadow = '0 0 8px ' + g.color;
        el('span', '', b, g.name);
        el('span', 'vg-count', b, g.count.toLocaleString());
        b.addEventListener('click', () => {
          g.hidden = !g.hidden;
          if (this.sel >= 0 && this.G.groups[this.G.groupOf[this.sel]].hidden) this.select(-1);
          this.renderLegend();
          this.dirty = true;
        });
      }
    }

    updateStatus() {
      const G = this.G, L = this.layout;
      const parts = ['노트 ' + G.n.toLocaleString(), '링크 ' + G.links.length.toLocaleString()];
      if (G.semantic.length) {
        parts.push('의미 연결 ' + G.semantic.length.toLocaleString() + (G.meta.semanticDate ? ' (' + G.meta.semanticDate + ' 계산)' : ''));
      } else {
        parts.push('의미 데이터 없음');
      }
      if (L.running) parts.push('배치 중 ' + Math.round(L.progress * 100) + '%');
      this.status.textContent = parts.join(' · ');
    }

    renderPanel() {
      const p = this.panel, G = this.G, i = this.sel;
      if (i < 0) { p.classList.remove('is-open'); return; }
      p.classList.add('is-open');
      p.replaceChildren();
      const nd = G.nodes[i];
      const g = G.groups[G.groupOf[i]];
      const head = el('div', 'vg-panel-head', p);
      const dot = el('span', 'vg-dot', head);
      dot.style.background = g.color;
      dot.style.boxShadow = '0 0 8px ' + g.color;
      el('h3', 'vg-title', head, nd.title);
      const close = el('button', 'vg-icon-btn', head, '×');
      close.type = 'button';
      close.title = '선택 해제 (Esc)';
      close.setAttribute('aria-label', '선택 해제');
      close.addEventListener('click', () => this.select(-1));
      const dir = nd.id.includes('/') ? nd.id.slice(0, nd.id.lastIndexOf('/')) : '볼트 최상위';
      el('div', 'vg-path', p, dir);
      if (this.opts.onOpen) {
        const open = el('button', 'vg-btn vg-primary', p, '노트 열기');
        open.type = 'button';
        open.addEventListener('click', () => this.opts.onOpen(nd.id));
      }
      const scroll = el('div', 'vg-panel-scroll', p);
      const list = (title, items, empty) => {
        el('div', 'vg-section', scroll, title + ' ' + items.length);
        if (!items.length) { el('div', 'vg-empty', scroll, empty); return; }
        const ul = el('ul', 'vg-list', scroll);
        for (const [j, score, dim] of items.slice(0, 60)) {
          const li = el('li', '', ul);
          const b = el('button', 'vg-item' + (dim ? ' is-dim' : ''), li);
          b.type = 'button';
          const d = el('span', 'vg-dot', b);
          d.style.background = G.groups[G.groupOf[j]].color;
          el('span', 'vg-item-title', b, G.label[j]);
          if (score !== undefined) el('span', 'vg-score', b, score.toFixed(2));
          b.title = G.nodes[j].id;
          b.addEventListener('click', () => this.select(j, true));
          b.addEventListener('dblclick', () => this.opts.onOpen && this.opts.onOpen(G.nodes[j].id));
        }
      };
      const linked = G.linkAdj[i].map((j) => [j]).sort((a, b) => G.label[a[0]].localeCompare(G.label[b[0]]));
      list('링크된 노트', linked, '[[링크]]로 연결된 노트가 없습니다.');
      if (G.semantic.length) {
        const t = this.state.threshold;
        const sem = G.semAdj[i].map(([j, s]) => [j, s, s < t]);
        list('내용이 비슷한 노트', sem, '비슷한 노트를 찾지 못했습니다.');
        if (sem.some((e) => e[2])) el('div', 'vg-note', scroll, '흐린 항목은 유사도 기준(' + t.toFixed(2) + ')보다 낮아 선을 그리지 않습니다.');
      }
    }

    // ---- 선택·검색·카메라
    refreshNeighbors() {
      this.nbr = new Set();
      const i = this.sel;
      if (i < 0) return;
      for (const j of this.G.linkAdj[i]) this.nbr.add(j);
      for (const [j, s] of this.G.semAdj[i]) if (s >= this.state.threshold) this.nbr.add(j);
    }

    select(i, fly) {
      this.sel = i;
      this.refreshNeighbors();
      this.renderPanel();
      if (i >= 0 && fly) this.flyTo(i);
      this.dirty = true;
    }

    flyTo(i) {
      // 선택한 별과 이웃 대부분이 한 화면에 들어오도록 거리를 정한다.
      const L = this.layout;
      const ds = [];
      for (const j of this.nbr) ds.push(Math.hypot(L.x[j] - L.x[i], L.y[j] - L.y[i], L.z[j] - L.z[i]));
      ds.sort((a, b) => a - b);
      const reach = ds.length ? ds[Math.floor((ds.length - 1) * 0.8)] : 0;
      const dist = clamp(reach * 2.6, 180, L.worldR * 1.4);
      const to = { tx: L.x[i], ty: L.y[i], tz: L.z[i], dist };
      this.animateCam(to);
    }

    fitView(animate) {
      // 실제 별 위치의 중심과 90% 반경으로 화면을 맞춘다(멀리 떨어진 소수 별은 무시).
      const L = this.layout, G = this.G;
      let sx = 0, sy = 0, sz = 0, m = 0;
      for (let i = 0; i < G.n; i++) {
        if (G.groups[G.groupOf[i]].hidden) continue;
        sx += L.x[i]; sy += L.y[i]; sz += L.z[i]; m++;
      }
      if (!m) return;
      const c = [sx / m, sy / m, sz / m];
      const ds = [];
      for (let i = 0; i < G.n; i++) {
        if (G.groups[G.groupOf[i]].hidden) continue;
        ds.push(Math.hypot(L.x[i] - c[0], L.y[i] - c[1], L.z[i] - c[2]));
      }
      ds.sort((a, b) => a - b);
      const r = ds[Math.floor((ds.length - 1) * 0.9)] || L.worldR;
      const aspect = this.W && this.H ? Math.min(this.W, this.H) / Math.max(this.W, this.H) : 1;
      const to = { tx: c[0], ty: c[1], tz: c[2], dist: (r * 1.7) / Math.max(aspect, 0.4) };
      if (animate) this.animateCam(to);
      else Object.assign(this.cam, to);
      this.userMoved = false;
      this.dirty = true;
    }

    animateCam(to) {
      if (prefersReducedMotion()) { Object.assign(this.cam, to); this.dirty = true; return; }
      const c = this.cam;
      this.anim = { from: { tx: c.tx, ty: c.ty, tz: c.tz, dist: c.dist }, to, t0: performance.now(), dur: 650 };
    }

    runSearch() {
      const q = this.searchInput.value.trim().toLowerCase();
      const ul = this.results;
      ul.replaceChildren();
      this.searchHits = [];
      if (!q) { ul.hidden = true; return; }
      const G = this.G, hits = [];
      for (let i = 0; i < G.n; i++) {
        const t = G.lower[i];
        const k = t.indexOf(q);
        if (k < 0) continue;
        hits.push([i, (k === 0 ? 0 : 1) * 1000 - G.linkAdj[i].length]);
      }
      hits.sort((a, b) => a[1] - b[1]);
      this.searchHits = hits.slice(0, 8).map((h) => h[0]);
      if (!this.searchHits.length) {
        el('li', 'vg-empty', ul, '일치하는 노트가 없습니다.');
      }
      for (const i of this.searchHits) {
        const li = el('li', '', ul);
        const b = el('button', 'vg-item', li);
        b.type = 'button';
        const d = el('span', 'vg-dot', b);
        d.style.background = G.groups[G.groupOf[i]].color;
        el('span', 'vg-item-title', b, G.label[i]);
        b.title = G.nodes[i].id;
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => this.pickSearch(i));
      }
      ul.hidden = false;
    }

    pickSearch(i) {
      const g = this.G.groups[this.G.groupOf[i]];
      if (g.hidden) { g.hidden = false; this.renderLegend(); }
      this.results.hidden = true;
      this.searchInput.blur();
      this.select(i, true);
    }

    // ---- 입력
    bindEvents() {
      const cv = this.canvas;
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(this.root);
      cv.addEventListener('contextmenu', (e) => e.preventDefault());
      cv.addEventListener('pointerdown', (e) => {
        this.root.focus({ preventScroll: true });
        this.userMoved = true;
        this.drag = { x: e.clientX, y: e.clientY, moved: 0, pan: e.button === 2 || e.shiftKey };
        this.anim = null;
        cv.setPointerCapture(e.pointerId);
        cv.classList.add('is-dragging');
      });
      cv.addEventListener('pointermove', (e) => {
        const r = cv.getBoundingClientRect();
        const mx = e.clientX - r.left, my = e.clientY - r.top;
        if (this.drag) {
          const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
          this.drag.x = e.clientX; this.drag.y = e.clientY;
          this.drag.moved += Math.abs(dx) + Math.abs(dy);
          if (this.drag.pan) this.pan(dx, dy);
          else {
            this.cam.yaw -= dx * 0.005;
            this.cam.pitch = clamp(this.cam.pitch + dy * 0.005, -1.45, 1.45);
          }
          this.dirty = true;
          return;
        }
        const h = this.pick(mx, my);
        if (h !== this.hover) {
          this.hover = h;
          cv.classList.toggle('is-hover', h >= 0);
          this.dirty = true;
        }
      });
      const end = (e) => {
        if (!this.drag) return;
        const click = this.drag.moved < 5;
        this.drag = null;
        cv.classList.remove('is-dragging');
        if (cv.hasPointerCapture(e.pointerId)) cv.releasePointerCapture(e.pointerId);
        if (click && e.type === 'pointerup' && e.button === 0) {
          const r = cv.getBoundingClientRect();
          const i = this.pick(e.clientX - r.left, e.clientY - r.top);
          if (i >= 0 && (e.ctrlKey || e.metaKey) && this.opts.onOpen) this.opts.onOpen(this.G.nodes[i].id);
          else this.select(i, false);
        }
      };
      cv.addEventListener('pointerup', end);
      cv.addEventListener('pointercancel', end);
      cv.addEventListener('pointerleave', () => {
        if (this.hover >= 0 && !this.drag) { this.hover = -1; cv.classList.remove('is-hover'); this.dirty = true; }
      });
      cv.addEventListener('dblclick', (e) => {
        const r = cv.getBoundingClientRect();
        const i = this.pick(e.clientX - r.left, e.clientY - r.top);
        if (i >= 0 && this.opts.onOpen) this.opts.onOpen(this.G.nodes[i].id);
      });
      cv.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.anim = null;
        this.userMoved = true;
        this.cam.dist = clamp(this.cam.dist * Math.exp(e.deltaY * 0.0012), 40, this.layout.worldR * 6);
        this.dirty = true;
      }, { passive: false });
      this.root.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          if (!this.results.hidden) { this.results.hidden = true; return; }
          this.select(-1);
        }
      });
      this.searchInput.addEventListener('input', () => this.runSearch());
      this.searchInput.addEventListener('focus', () => this.runSearch());
      this.searchInput.addEventListener('blur', () => { this.results.hidden = true; });
      this.searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && this.searchHits && this.searchHits.length) this.pickSearch(this.searchHits[0]);
        e.stopPropagation();
        if (e.key === 'Escape') { this.searchInput.value = ''; this.results.hidden = true; this.searchInput.blur(); }
      });
    }

    pan(dx, dy) {
      const c = this.cam, k = c.dist / this.focal;
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
      const right = [cy, 0, -sy];
      const up = [-sy * sp, cp, -cy * sp];
      c.tx += (-right[0] * dx + up[0] * dy) * k;
      c.ty += (-right[1] * dx + up[1] * dy) * k;
      c.tz += (-right[2] * dx + up[2] * dy) * k;
    }

    pick(mx, my) {
      let best = -1, bestScore = Infinity;
      const { SX, SY, SR, SD, vis } = this;
      for (let i = 0; i < this.G.n; i++) {
        if (!vis[i]) continue;
        const dx = SX[i] - mx, dy = SY[i] - my;
        const d = Math.sqrt(dx * dx + dy * dy);
        const r = Math.max(SR[i], 2.5) + 5;
        if (d > r) continue;
        const score = d / r + SD[i] * 1e-5;
        if (score < bestScore) { bestScore = score; best = i; }
      }
      return best;
    }

    resize() {
      const r = this.root.getBoundingClientRect();
      const W = Math.max(1, Math.round(r.width)), H = Math.max(1, Math.round(r.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (W === this.W && H === this.H && dpr === this.dpr) return;
      this.W = W; this.H = H; this.dpr = dpr;
      this.canvas.width = Math.round(W * dpr);
      this.canvas.height = Math.round(H * dpr);
      this.focal = Math.max(W, H) * 0.75;
      this.root.classList.toggle('is-narrow', W < 900);
      this.stars = makeStarfield(W, H, dpr);
      this.dirty = true;
    }

    // ---- 그리기
    loop(ts) {
      this.raf = requestAnimationFrame(this.loop);
      if (!this.W || this.root.clientWidth === 0) return;
      const dt = this.lastTs ? Math.min(ts - this.lastTs, 50) : 16;
      this.lastTs = ts;
      let dirty = this.dirty;
      const L = this.layout;
      if (L.running) {
        const t0 = performance.now();
        do L.tick(); while (L.running && performance.now() - t0 < 12);
        this.updateStatus();
        // 배치가 끝났고 사용자가 화면을 움직이지 않았으면 결과에 맞춰 다시 맞춘다.
        if (!L.running && !this.userMoved && this.sel < 0) this.fitView(true);
        dirty = true;
      }
      if (this.anim) {
        const a = this.anim, t = clamp((ts - a.t0) / a.dur, 0, 1), e = easeInOut(t);
        for (const k of ['tx', 'ty', 'tz', 'dist']) this.cam[k] = a.from[k] + (a.to[k] - a.from[k]) * e;
        if (t >= 1) this.anim = null;
        dirty = true;
      }
      if (this.state.rotate && !this.drag && this.hover < 0) {
        this.cam.yaw += dt * 0.00005;
        dirty = true;
      }
      if (dirty) {
        this.dirty = false;
        const t0 = performance.now();
        this.render();
        this.root.dataset.renderMs = (performance.now() - t0).toFixed(1);
      }
    }

    render() {
      const { ctx, W, H, G, layout: L, cam } = this;
      const { SX, SY, SD, SF, SR, vis } = this;
      const n = G.n;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#02040a';
      ctx.fillRect(0, 0, W, H);
      if (this.stars) {
        const off = (((cam.yaw * 80) % W) + W) % W;
        ctx.globalAlpha = 0.9;
        ctx.drawImage(this.stars, -off, 0, W, H);
        ctx.drawImage(this.stars, W - off, 0, W, H);
        ctx.globalAlpha = 1;
      }

      // 투영
      const cyw = Math.cos(cam.yaw), syw = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
      // 정보 패널이 열려 있으면 패널을 뺀 영역의 가운데를 화면 중심으로 쓴다.
      const panelW = this.sel >= 0 && W >= 760 ? 324 : 0;
      const focal = this.focal, hw = (W - panelW) / 2, hh = H / 2;
      const project = (px, py, pz, out) => {
        px -= cam.tx; py -= cam.ty; pz -= cam.tz;
        const rx = px * cyw - pz * syw;
        const rz1 = px * syw + pz * cyw;
        const ry = py * cp - rz1 * sp;
        const rz = py * sp + rz1 * cp;
        const depth = rz + cam.dist;
        if (depth < 8) return false;
        const f = focal / depth;
        out[0] = hw + rx * f; out[1] = hh - ry * f; out[2] = depth; out[3] = f;
        return true;
      };
      const tmp = [0, 0, 0, 0];
      let m = 0;
      for (let i = 0; i < n; i++) {
        vis[i] = 0;
        if (G.groups[G.groupOf[i]].hidden) continue;
        if (!project(L.x[i], L.y[i], L.z[i], tmp)) continue;
        if (tmp[0] < -60 || tmp[0] > W + 60 || tmp[1] < -60 || tmp[1] > H + 60) {
          SX[i] = tmp[0]; SY[i] = tmp[1]; SD[i] = tmp[2]; SF[i] = tmp[3];
          vis[i] = 2; // 화면 밖: 선만 그린다
          continue;
        }
        SX[i] = tmp[0]; SY[i] = tmp[1]; SD[i] = tmp[2]; SF[i] = tmp[3];
        vis[i] = 1;
        this.order[m++] = i;
      }
      const fog = (d) => clamp(1.05 - ((d - cam.dist) / (L.worldR * 1.6)) * 0.9, 0.16, 1);

      ctx.globalCompositeOperation = 'lighter';
      // 성운: 폴더 은하마다 은은한 빛
      for (const g of G.groups) {
        if (g.hidden) continue;
        if (!project(g.center[0], g.center[1], g.center[2], tmp)) continue;
        const r = g.radius * 1.35 * tmp[3];
        if (r < 2) continue;
        const [cr, cg, cb] = g.rgb;
        const grad = ctx.createRadialGradient(tmp[0], tmp[1], 0, tmp[0], tmp[1], r);
        grad.addColorStop(0, 'rgba(' + cr + ',' + cg + ',' + cb + ',0.16)');
        grad.addColorStop(0.45, 'rgba(' + cr + ',' + cg + ',' + cb + ',0.05)');
        grad.addColorStop(1, 'rgba(' + cr + ',' + cg + ',' + cb + ',0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(tmp[0], tmp[1], r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 연결선
      const sel = this.sel, hasSel = sel >= 0, t = this.state.threshold;
      const stroke = (color, width, dash, drawFn) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.setLineDash(dash || []);
        ctx.beginPath();
        drawFn();
        ctx.stroke();
        ctx.setLineDash([]);
      };
      const seg = (a, b) => {
        if (!vis[a] || !vis[b] || (vis[a] === 2 && vis[b] === 2)) return;
        ctx.moveTo(SX[a], SY[a]);
        ctx.lineTo(SX[b], SY[b]);
      };
      if (this.state.showLinks) {
        stroke('rgba(147,197,253,' + (hasSel ? 0.035 : 0.085) + ')', 0.6, null, () => { for (const [a, b] of G.links) seg(a, b); });
      }
      if (this.state.showSemantic && G.semantic.length) {
        stroke('rgba(232,121,249,' + (hasSel ? 0.03 : 0.07) + ')', 0.6, null, () => {
          for (const [a, b, s] of G.semantic) if (s >= t) seg(a, b);
        });
      }
      if (hasSel && vis[sel]) {
        stroke('rgba(240,171,252,0.75)', 1.1, [4, 4], () => { for (const [j, s] of G.semAdj[sel]) if (s >= t) seg(sel, j); });
        stroke('rgba(191,219,254,0.85)', 1.3, null, () => { for (const j of G.linkAdj[sel]) seg(sel, j); });
      }

      // 별
      const ord = this.order.subarray(0, m);
      ord.sort((a, b) => SD[b] - SD[a]);
      for (let k = 0; k < m; k++) {
        const i = ord[k];
        const core = clamp(this.baseR[i] * SF[i], 0.55, 10);
        SR[i] = core;
        let glow = core * 3.6;
        let alpha = fog(SD[i]) * 0.62;
        if (hasSel && i !== sel && !this.nbr.has(i)) alpha *= 0.14;
        if (i === this.hover || i === sel) { glow *= 1.6; alpha = 1; }
        ctx.globalAlpha = alpha;
        ctx.drawImage(this.sprites[G.groupOf[i]], SX[i] - glow, SY[i] - glow, glow * 2, glow * 2);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      if (hasSel && vis[sel] === 1) {
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(SX[sel], SY[sel], SR[sel] + 7, 0, Math.PI * 2);
        ctx.stroke();
      }
      this.drawLabels();
    }

    drawLabels() {
      const { ctx, G, SX, SY, SR, SD, vis } = this;
      const boxes = [];
      const cand = [];
      const push = (i, strong) => { if (i >= 0 && vis[i] === 1) cand.push([i, strong]); };
      push(this.hover, true);
      push(this.sel, true);
      if (this.sel >= 0) {
        const nb = [...this.nbr].sort((a, b) => G.linkAdj[b].length - G.linkAdj[a].length);
        for (const j of nb.slice(0, 30)) push(j, false);
      } else {
        // 가까이 있는 별 → 연결 많은 별 순으로 이름 표시
        const near = [];
        for (let k = 0; k < this.labelRank.length; k++) {
          const i = this.labelRank[k];
          if (vis[i] === 1 && SR[i] > 1.4) near.push(i);
        }
        near.sort((a, b) => SR[b] - SR[a]);
        for (const i of near.slice(0, 26)) push(i, false);
      }
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.95)';
      ctx.shadowBlur = 4;
      const seen = new Set();
      for (const [i, strong] of cand) {
        if (seen.has(i)) continue;
        seen.add(i);
        ctx.font = strong ? LABEL_FONT_BOLD : LABEL_FONT;
        let text = G.label[i];
        if (text.length > 34) text = text.slice(0, 33) + '…';
        const w = ctx.measureText(text).width;
        const x = SX[i] + SR[i] + 6, y = SY[i];
        const box = [x - 2, y - 9, x + w + 2, y + 9];
        if (!strong && boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
        boxes.push(box);
        ctx.globalAlpha = strong ? 1 : clamp(1.15 - (SD[i] - this.cam.dist) / (this.layout.worldR * 2), 0.45, 0.92);
        ctx.fillStyle = strong ? '#ffffff' : '#dbe4f0';
        ctx.fillText(text, x, y);
      }
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
    }

    destroy() {
      cancelAnimationFrame(this.raf);
      if (this.ro) this.ro.disconnect();
      this.root.remove();
    }
  }

  function makeSprite([r, g, b]) {
    const s = 64, c = document.createElement('canvas');
    c.width = c.height = s;
    const x = c.getContext('2d');
    const grad = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.1, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.2, 'rgba(' + r + ',' + g + ',' + b + ',0.85)');
    grad.addColorStop(0.45, 'rgba(' + r + ',' + g + ',' + b + ',0.22)');
    grad.addColorStop(1, 'rgba(' + r + ',' + g + ',' + b + ',0)');
    x.fillStyle = grad;
    x.fillRect(0, 0, s, s);
    return c;
  }

  function makeStarfield(W, H, dpr) {
    const c = document.createElement('canvas');
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    const x = c.getContext('2d');
    x.scale(dpr, dpr);
    const count = Math.round((W * H) / 2600);
    for (let i = 0; i < count; i++) {
      const px = Math.random() * W, py = Math.random() * H;
      const big = Math.random() < 0.06;
      x.globalAlpha = big ? 0.55 + Math.random() * 0.35 : 0.15 + Math.random() * 0.35;
      x.fillStyle = Math.random() < 0.15 ? '#bfdbfe' : Math.random() < 0.1 ? '#fde68a' : '#ffffff';
      x.fillRect(px, py, big ? 1.6 : 1, big ? 1.6 : 1);
    }
    return c;
  }

  return { GalaxyApp, prepare, Layout };
})();

