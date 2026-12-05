"""미리보기용 데이터(preview/data.js)를 만든다. 옵시디언 없이 화면을 시험할 때만 쓴다.

볼트 노트와 [[링크]]를 옵시디언과 비슷한 규칙(파일명 우선)으로 읽고, out/semantic.json이 있으면 합친다.
결과에는 노트 제목이 들어가므로 로컬에서만 쓰고 공유하지 않는다(.gitignore 처리).
"""
import json
import os
import re
import sys
from pathlib import Path

if not os.environ.get("VAULT_PATH"):
    sys.exit("VAULT_PATH 환경 변수에 옵시디언 볼트 경로를 지정하세요.")
VAULT = Path(os.environ["VAULT_PATH"])
ROOT = Path(__file__).resolve().parent.parent
LINK = re.compile(r"!?\[\[([^\]\|#\^]+)")


def main():
    files = []
    for root, dirs, names in os.walk(VAULT):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for f in names:
            if f.endswith(".md"):
                files.append((Path(root) / f).relative_to(VAULT).as_posix())
    files.sort()
    index = {p: i for i, p in enumerate(files)}
    by_name = {}
    for p in files:
        by_name.setdefault(Path(p).stem.lower(), []).append(p)
    lower_paths = {p[:-3].lower(): p for p in files}

    links = []
    for i, p in enumerate(files):
        text = (VAULT / p).read_text(encoding="utf-8", errors="replace")
        for m in LINK.finditer(text):
            t = m.group(1).strip()
            if t.lower().endswith(".md"):
                t = t[:-3]
            if not t:
                continue
            target = lower_paths.get(t.lower())
            if not target:
                cands = by_name.get(Path(t).name.lower())
                target = min(cands, key=len) if cands else None
            if target and target != p:
                links.append([i, index[target]])

    nodes = []
    for p in files:
        parts = p.split("/")
        nodes.append({"id": p, "title": Path(p).stem,
                      "group": parts[0] if len(parts) > 1 else "",
                      "sub": parts[1] if len(parts) > 2 else ""})

    semantic, seed, meta = [], None, {}
    sem_path = ROOT / "out" / "semantic.json"
    if sem_path.exists():
        sem = json.loads(sem_path.read_text(encoding="utf-8"))
        mp = [index.get(p, -1) for p in sem["paths"]]
        semantic = [[mp[a], mp[b], s] for a, b, s in sem["edges"] if mp[a] >= 0 and mp[b] >= 0]
        seed = [None] * (len(files) * 3)
        for k, a in enumerate(mp):
            if a >= 0:
                seed[a * 3:a * 3 + 3] = sem["pos"][k * 3:k * 3 + 3]
        meta = {"semanticDate": sem.get("generated"), "semanticNotes": len(sem["paths"])}

    data = {"nodes": nodes, "links": links, "semantic": semantic, "seed": seed, "meta": meta}
    out = ROOT / "preview" / "data.js"
    out.write_text("window.PREVIEW_DATA = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(f"노트 {len(nodes)} · 링크 {len(links)} · 의미 {len(semantic)} → {out}")


if __name__ == "__main__":
    main()

