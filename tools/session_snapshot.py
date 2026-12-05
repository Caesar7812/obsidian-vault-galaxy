"""플러그인 설치 전후 세션 기록 대조용 스냅숏(경로·크기·수정시각). 내용은 읽지 않는다."""
import json, os, sys
from pathlib import Path

roots = [Path.home() / ".codex" / "sessions", Path.home() / ".claude" / "projects"]
snap = {}
for r in roots:
    for p, _, fs in os.walk(r):
        for f in fs:
            fp = Path(p) / f
            try:
                st = fp.stat()
            except OSError:
                continue
            snap[str(fp)] = [st.st_size, st.st_mtime]
Path(sys.argv[1]).write_text(json.dumps(snap), encoding="utf-8")
print(len(snap))
