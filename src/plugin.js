/* Vault Galaxy 플러그인 연결부. 네트워크 호출이 없다. 노트·링크는 옵시디언에서 직접 읽는다. */
const obsidian = require('obsidian');

const VIEW_TYPE_GALAXY = 'vault-galaxy-view';
const SEMANTIC_FILE = 'semantic.json';

class GalaxyView extends obsidian.ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.galaxy = null;
  }
  getViewType() { return VIEW_TYPE_GALAXY; }
  getDisplayText() { return '은하 그래프'; }
  getIcon() { return 'sparkles'; }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass('vg-host');
    const graph = await this.plugin.buildGraph();
    this.galaxy = new VaultGalaxyCore.GalaxyApp(this.contentEl, graph, {
      onOpen: (path) => this.plugin.openNote(path),
      actions: [
        { label: '새로고침', title: '노트와 링크를 다시 읽습니다', onClick: () => this.refresh() },
        { label: '의미 다시 계산', title: '로컬 의미 검색 인덱스로 비슷한 노트를 다시 계산합니다', onClick: () => this.plugin.rebuildSemantic() },
      ],
    });
  }

  async refresh() {
    if (!this.galaxy) return;
    this.galaxy.setGraph(await this.plugin.buildGraph(), { keepView: true });
  }

  async onClose() {
    if (this.galaxy) this.galaxy.destroy();
    this.galaxy = null;
  }
}

module.exports = class VaultGalaxyPlugin extends obsidian.Plugin {
  async onload() {
    this.registerView(VIEW_TYPE_GALAXY, (leaf) => new GalaxyView(leaf, this));
    this.addRibbonIcon('sparkles', '은하 그래프 열기', () => this.activate());
    this.addCommand({ id: 'open', name: '은하 그래프 열기', callback: () => this.activate() });
    this.addCommand({
      id: 'rebuild-semantic',
      name: '의미 연결 다시 계산 (로컬 인덱스)',
      callback: () => this.rebuildSemantic(),
    });
  }

  async activate() {
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(VIEW_TYPE_GALAXY)[0];
    if (!leaf) {
      leaf = ws.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE_GALAXY, active: true });
    }
    ws.revealLeaf(leaf);
  }

  pluginFile(name) {
    return obsidian.normalizePath(this.manifest.dir + '/' + name);
  }

  async loadSemantic() {
    const p = this.pluginFile(SEMANTIC_FILE);
    try {
      if (!(await this.app.vault.adapter.exists(p))) return null;
      return JSON.parse(await this.app.vault.adapter.read(p));
    } catch (e) {
      console.error('[vault-galaxy] semantic.json 읽기 실패', e);
      new obsidian.Notice('의미 연결 파일을 읽지 못했습니다. 링크만 표시합니다.');
      return null;
    }
  }

  async buildGraph() {
    const files = this.app.vault.getMarkdownFiles();
    const index = new Map(files.map((f, i) => [f.path, i]));
    const nodes = files.map((f) => {
      const parts = f.path.split('/');
      return {
        id: f.path,
        title: f.basename,
        group: parts.length > 1 ? parts[0] : '',
        sub: parts.length > 2 ? parts[1] : '',
      };
    });
    const links = [];
    const resolved = this.app.metadataCache.resolvedLinks;
    for (const src in resolved) {
      const a = index.get(src);
      if (a === undefined) continue;
      for (const dst in resolved[src]) {
        const b = index.get(dst);
        if (b !== undefined && b !== a) links.push([a, b]);
      }
    }
    let semantic = [];
    let seed = null;
    let meta = {};
    const sem = await this.loadSemantic();
    if (sem && Array.isArray(sem.paths)) {
      const map = sem.paths.map((p) => (index.has(p) ? index.get(p) : -1));
      for (const [i, j, s] of sem.edges || []) {
        const a = map[i], b = map[j];
        if (a >= 0 && b >= 0) semantic.push([a, b, s]);
      }
      if (Array.isArray(sem.pos) && sem.pos.length === sem.paths.length * 3) {
        seed = new Float32Array(files.length * 3).fill(NaN);
        map.forEach((a, k) => {
          if (a < 0) return;
          seed[a * 3] = sem.pos[k * 3];
          seed[a * 3 + 1] = sem.pos[k * 3 + 1];
          seed[a * 3 + 2] = sem.pos[k * 3 + 2];
        });
      }
      meta = { semanticDate: sem.generated, semanticNotes: sem.paths.length };
    }
    return { nodes, links, semantic, seed, meta };
  }

  openNote(path) {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof obsidian.TFile) this.app.workspace.getLeaf('tab').openFile(f);
  }

  rebuildSemantic() {
    if (!obsidian.Platform.isDesktopApp) {
      new obsidian.Notice('의미 연결 계산은 PC 앱에서만 됩니다.');
      return;
    }
    if (this.rebuilding) {
      new obsidian.Notice('이미 계산 중입니다.');
      return;
    }
    const { execFile } = require('child_process');
    const path = require('path');
    const dir = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir);
    const script = path.join(dir, 'build_semantic.py');
    const out = path.join(dir, SEMANTIC_FILE);
    this.rebuilding = true;
    new obsidian.Notice('의미 연결을 계산합니다. 보통 10초 안팎 걸립니다.');
    execFile(
      'python',
      [script, '--out', out],
      { windowsHide: true, timeout: 10 * 60 * 1000, env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }) },
      (err, stdout, stderr) => {
        this.rebuilding = false;
        if (err) {
          console.error('[vault-galaxy] 의미 연결 계산 실패', err, stderr);
          const last = String(stderr || err.message).trim().split('\n').pop();
          new obsidian.Notice('의미 연결 계산 실패: ' + last, 12000);
          return;
        }
        new obsidian.Notice('의미 연결을 새로 계산했습니다.\n' + String(stdout).trim().split('\n')[0], 8000);
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_GALAXY)) {
          if (leaf.view instanceof GalaxyView) leaf.view.refresh();
        }
      }
    );
  }
};

