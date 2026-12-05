# Vault Galaxy

**Your Obsidian vault as a 3D galaxy.** Every top-level folder becomes a galaxy, every note a star. White lines are your `[[links]]`; pink lines connect notes that *mean* similar things, even when you never linked them.

**[Live demo](https://caesar7812.github.io/obsidian-vault-galaxy/demo/)** (fictional demo vault, runs in the browser, nothing to install)

![Vault Galaxy overview](docs/overview.png)

![Selecting a note shows its links and its closest notes by meaning](docs/note-panel.png)

## Why

Obsidian's built-in graph shows only the links you wrote by hand. In a vault that several AI agents write into every day, the interesting connections are the ones nobody linked yet. Vault Galaxy puts both on the same map, so you can see which project notes, research notes and meeting notes are about the same thing.

## What it does

- **Two kinds of edges.** Explicit `[[links]]` and semantic neighbours (top 8 per note, cosine similarity 0.5 or higher) from local embeddings. A slider sets how similar two notes must be before a line is drawn.
- **Folder-aware 3D layout.** A Barnes-Hut force simulation (O(n log n) repulsion) with separate springs for links and for semantic edges. Notes in the same folder settle into one galaxy, and the first three principal components of the embedding space seed the starting positions.
- **Fast to explore.** Search by title, click a star to see linked and similar notes, double-click to open the note in Obsidian, hide or show galaxies, auto-rotate.
- **Local only.** No external libraries and no network calls. Rendering is plain Canvas 2D. Semantic data is read from an existing local index (Ollama `bge-m3` embeddings) opened read-only, so the plugin never re-embeds or uploads your notes.

## How it is built

| File | Role |
|---|---|
| `src/galaxy-core.js` | Graph model, 3D layout (Barnes-Hut + link and semantic springs), camera, rendering, UI |
| `src/plugin.js` | Obsidian bridge: reads notes and links, opens notes, recomputes semantic edges |
| `tools/build_semantic.py` | Reads stored embeddings and writes semantic neighbours and seed positions to `semantic.json` |
| `tools/export_preview.py` | Exports your own vault for the browser preview (stays local, git-ignored) |
| `tools/make_demo_data.mjs` | Generates the fictional demo vault used by the live demo |
| `build.mjs` | Concatenates the sources into `dist/` with no bundler; `--install` copies them into a vault |

The core is framework-free so the same code runs inside Obsidian and as a standalone web page. The UI text is currently in Korean.

## Quick start

```
set VAULT_PATH=D:\Notes\MyVault
python tools/build_semantic.py --out out/semantic.json
node build.mjs --install
```

Enable **Vault Galaxy** under Settings → Community plugins, then open it from the ribbon or the command palette.

To rebuild the demo data: `node tools/make_demo_data.mjs`.

## Built with AI agents

Built by a working team at a Korean education and publishing company, with AI coding agents doing most of the implementation and review. The vault it was made for is the shared memory those agents write to.

---

## 한국어 안내

옵시디언 노트를 3D 은하로 보여 주는 로컬 전용 플러그인입니다. 최상위 폴더마다 은하 하나가 생기고, 별 하나가 노트 하나입니다.
흰 선은 [[링크]], 분홍 선은 내용이 비슷한 노트(의미 연결)입니다.

- 외부 라이브러리·네트워크 호출이 없습니다. 화면은 Canvas 2D로 직접 그립니다.
- 의미 연결은 기존 vault-search 인덱스(Ollama bge-m3, %LOCALAPPDATA%/vault-search/index.db)를 읽기 전용으로 열어 계산합니다. 임베딩을 새로 만들지 않습니다.

## 구성

| 파일 | 역할 |
|---|---|
| src/galaxy-core.js | 3D 배치(Barnes-Hut 반발력 + 링크·의미 스프링), 렌더링, 화면 |
| src/plugin.js | 옵시디언 연결부(노트·링크 읽기, 노트 열기, 의미 재계산 명령) |
| src/styles.css | 화면 스타일 |
| tools/build_semantic.py | 의미 이웃(노트당 상위 8개, 유사도 0.5 이상)과 초기 좌표 계산 → semantic.json |
| tools/export_preview.py | 옵시디언 없이 시험할 preview/data.js 생성(노트 제목 포함, git 제외) |
| build.mjs | dist/ 생성, `--install`이면 볼트 플러그인 폴더로 복사 |

## 사용

볼트 위치는 `VAULT_PATH` 환경 변수로 지정합니다. 예: `set VAULT_PATH=D:\\Notes\\MyVault`

```
python tools/build_semantic.py --out out/semantic.json   # 의미 연결 계산(약 6초)
node build.mjs --install                                 # 빌드 후 볼트에 설치
```

옵시디언에서 설정 → 커뮤니티 플러그인 → Vault Galaxy를 켜고, 왼쪽 반짝이 아이콘이나 명령 팔레트의 "은하 그래프 열기"로 엽니다.
노트가 늘면 화면의 "의미 다시 계산" 버튼(또는 명령 "의미 연결 다시 계산")을 누릅니다. vault-search 인덱스가 먼저 갱신되어 있어야 새 노트가 반영됩니다.

## 미리보기

`python tools/export_preview.py` 후 저장소 폴더를 로컬 서버로 열고 `/preview/index.html`을 봅니다.

## License

MIT
