// 빌드: src/galaxy-core.js + src/plugin.js → dist/main.js. 외부 패키지 없이 이어 붙인다.
// node build.mjs            → dist/ 생성
// node build.mjs --install  → dist/ 생성 후 볼트 플러그인 폴더로 복사(semantic.json 포함)
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, 'dist');
mkdirSync(dist, { recursive: true });

const core = readFileSync(join(root, 'src', 'galaxy-core.js'), 'utf8');
const plugin = readFileSync(join(root, 'src', 'plugin.js'), 'utf8');
writeFileSync(join(dist, 'main.js'), "'use strict';\n" + core + '\n' + plugin, 'utf8');
copyFileSync(join(root, 'src', 'styles.css'), join(dist, 'styles.css'));
copyFileSync(join(root, 'manifest.json'), join(dist, 'manifest.json'));
copyFileSync(join(root, 'tools', 'build_semantic.py'), join(dist, 'build_semantic.py'));
console.log('빌드 완료: ' + dist);

if (process.argv.includes('--install')) {
  const vault = process.env.VAULT_PATH;
  if (!vault) throw new Error('VAULT_PATH 환경 변수에 옵시디언 볼트 경로를 지정하세요.');
  if (!existsSync(join(vault, '.obsidian'))) throw new Error('볼트 설정 폴더 없음: ' + vault);
  const target = join(vault, '.obsidian', 'plugins', 'vault-galaxy');
  mkdirSync(target, { recursive: true });
  for (const f of ['main.js', 'styles.css', 'manifest.json', 'build_semantic.py']) copyFileSync(join(dist, f), join(target, f));
  // 의미 데이터는 처음 설치할 때만 넣는다. 이후에는 옵시디언의 "의미 다시 계산" 결과를 보존한다.
  const sem = join(root, 'out', 'semantic.json');
  if (existsSync(sem) && !existsSync(join(target, 'semantic.json'))) copyFileSync(sem, join(target, 'semantic.json'));
  console.log('설치 완료: ' + target);
}

