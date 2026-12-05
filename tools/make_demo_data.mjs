// Builds demo/data.js: a synthetic vault with fictional English note titles for the public live demo.
// The output is deterministic, so the demo looks the same on every build.
// Usage: node tools/make_demo_data.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

let state = 20261206;
function random() {
  state = (state * 1664525 + 1013904223) >>> 0;
  return state / 4294967296;
}
function pick(list) {
  return list[Math.floor(random() * list.length)];
}

const galaxies = {
  Projects: {
    'Home Planner': ['floor plan import', 'furniture catalog', 'drag and snap', 'room measurements', 'family feedback'],
    'PDF Toolkit': ['OCR pipeline', 'redaction rules', 'batch export', 'page thumbnails', 'print layout'],
    'Usage Widget': ['quota polling', 'reset timers', 'tray layout', 'multi account view'],
    'Vault Galaxy': ['Barnes-Hut layout', 'semantic edges', 'camera controls', 'label ranking'],
  },
  Research: {
    'Local LLMs': ['embedding models', 'quantization', 'context windows', 'eval prompts', 'GPU memory'],
    'Agent Workflows': ['task handoff', 'review loops', 'tool permissions', 'memory notes', 'failure recovery'],
    'Search': ['hybrid retrieval', 'chunking', 'reranking', 'vector index'],
  },
  Learning: {
    'Course Design': ['learning objectives', 'case studies', 'quiz bank', 'feedback survey'],
    'Writing': ['outline patterns', 'editing checklist', 'headline drafts', 'style guide'],
    'Video': ['shot list', 'subtitle timing', 'thumbnail tests', 'script beats'],
  },
  Reading: {
    'Books': ['systems thinking', 'deep work', 'decision journals', 'habit loops', 'craft of writing'],
    'Papers': ['attention mechanisms', 'retrieval augmentation', 'graph layout', 'human feedback'],
  },
  Journal: {
    'Weekly Review': ['wins', 'blockers', 'next bets', 'energy log'],
    'Ideas': ['side project seeds', 'automation wishlist', 'teaching formats', 'tool gaps'],
  },
};

const suffixes = ['notes', 'draft', 'checklist', 'log', 'summary', 'questions', 'experiment', 'v2', 'retro', 'plan'];
const nodes = [];
const clusters = [];
for (const [group, subs] of Object.entries(galaxies)) {
  for (const [sub, topics] of Object.entries(subs)) {
    const hub = nodes.length;
    const members = [hub];
    nodes.push({ id: group + '/' + sub + '/' + sub + '.md', title: sub, group, sub });
    for (const topic of topics) {
      const count = 3 + Math.floor(random() * 6);
      const used = new Set();
      for (let k = 0; k < count; k++) {
        let title = topic.charAt(0).toUpperCase() + topic.slice(1) + ' ' + pick(suffixes);
        if (used.has(title)) title += ' ' + (used.size + 1);
        used.add(title);
        members.push(nodes.length);
        nodes.push({ id: group + '/' + sub + '/' + title + '.md', title, group, sub, topic });
      }
    }
    clusters.push({ hub, members });
  }
}

const linkKeys = new Set();
const links = [];
function addLink(a, b) {
  const key = Math.min(a, b) + ',' + Math.max(a, b);
  if (a === b || linkKeys.has(key)) return;
  linkKeys.add(key);
  links.push([a, b]);
}
for (const cluster of clusters) {
  for (const member of cluster.members.slice(1)) {
    if (random() < 0.7) addLink(cluster.hub, member);
    if (random() < 0.5) addLink(member, pick(cluster.members));
  }
}
for (let k = 0; k < 90; k++) addLink(pick(pick(clusters).members), pick(pick(clusters).members));

const semantic = [];
for (const cluster of clusters) {
  for (const member of cluster.members) {
    const topic = nodes[member].topic;
    for (const other of cluster.members) {
      if (member < other && topic && nodes[other].topic === topic && random() < 0.6) {
        semantic.push([member, other, +(0.72 + random() * 0.22).toFixed(3)]);
      }
    }
    const other = pick(cluster.members);
    if (other !== member && random() < 0.35) {
      semantic.push([Math.min(member, other), Math.max(member, other), +(0.55 + random() * 0.2).toFixed(3)]);
    }
  }
}
for (let k = 0; k < 120; k++) {
  const a = Math.floor(random() * nodes.length);
  const b = Math.floor(random() * nodes.length);
  if (nodes[a].group !== nodes[b].group) semantic.push([Math.min(a, b), Math.max(a, b), +(0.5 + random() * 0.15).toFixed(3)]);
}

const data = {
  nodes: nodes.map(({ id, title, group, sub }) => ({ id, title, group, sub })),
  links,
  semantic,
  seed: null,
  meta: { semanticDate: 'demo', semanticNotes: nodes.length },
};
mkdirSync(join(repo, 'demo'), { recursive: true });
writeFileSync(join(repo, 'demo', 'data.js'), 'window.PREVIEW_DATA = ' + JSON.stringify(data) + ';\n', 'utf8');
console.log('notes ' + nodes.length + ' / links ' + links.length + ' / semantic ' + semantic.length);
