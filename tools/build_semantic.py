"""Vault Galaxy — vault-search 인덱스로 노트 간 의미 유사도를 계산해 semantic.json을 만든다.

- 인덱스(%LOCALAPPDATA%/vault-search/index.db)는 읽기 전용으로 연다. 원본 인덱스와 볼트는 바꾸지 않는다.
- 네트워크 호출이 없다. 임베딩을 새로 만들지 않고 이미 저장된 벡터만 쓴다.
- 결과: 노트 경로 목록, 노트별 상위 K개 의미 이웃(중복 제거), 의미 공간 주성분 3개(배치 초기값).
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

import numpy as np

_LOCAL = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".local" / "share")
DEFAULT_DB = Path(os.environ.get("VAULT_SEARCH_DB", Path(_LOCAL) / "vault-search" / "index.db"))


def load_vectors(db: Path) -> tuple[list[str], np.ndarray]:
    if not db.exists():
        raise FileNotFoundError(f"의미 검색 인덱스 없음: {db}")
    uri = db.resolve().as_uri()
    try:
        # 일반 읽기 전용: 갱신 중인 WAL 내용까지 일관되게 읽는다.
        rows = _read(uri + "?mode=ro")
    except sqlite3.OperationalError:
        # 인덱스 폴더에 쓸 권한이 없는 환경: 마지막 체크포인트 기준으로 읽는다(최근 몇 건은 빠질 수 있음).
        rows = _read(uri + "?immutable=1")
    if not rows:
        raise RuntimeError("인덱스에 벡터가 없습니다")
    paths = sorted({p for p, _ in rows})
    pos = {p: i for i, p in enumerate(paths)}
    dim = len(rows[0][1]) // 4
    mat = np.zeros((len(paths), dim), np.float32)
    for p, v in rows:
        mat[pos[p]] += np.frombuffer(v, dtype=np.float32)
    mat /= np.linalg.norm(mat, axis=1, keepdims=True).clip(min=1e-9)
    return paths, mat


def _read(uri: str) -> list:
    con = sqlite3.connect(uri, uri=True, timeout=30)
    try:
        return con.execute("SELECT path, vec FROM chunks WHERE vec IS NOT NULL").fetchall()
    finally:
        con.close()


def neighbors(mat: np.ndarray, k: int, floor: float) -> list[list]:
    n = len(mat)
    best: dict[tuple[int, int], float] = {}
    for start in range(0, n, 1024):
        sims = mat[start:start + 1024] @ mat.T
        for r in range(len(sims)):
            i = start + r
            row = sims[r]
            row[i] = -1.0
            top = np.argpartition(-row, min(k, n - 1))[:k]
            for j in top:
                s = float(row[j])
                if s < floor:
                    continue
                key = (i, int(j)) if i < j else (int(j), i)
                if s > best.get(key, -1.0):
                    best[key] = s
    return [[a, b, round(s, 3)] for (a, b), s in sorted(best.items())]


def principal_axes(mat: np.ndarray) -> list[float]:
    centered = mat - mat.mean(axis=0, keepdims=True)
    _, _, vt = np.linalg.svd(centered, full_matrices=False)
    coords = centered @ vt[:3].T
    coords /= coords.std(axis=0, keepdims=True).clip(min=1e-9)
    return [round(float(v), 3) for v in coords.reshape(-1)]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--db", type=Path, default=DEFAULT_DB)
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parent / "semantic.json")
    ap.add_argument("--k", type=int, default=8, help="노트마다 남길 의미 이웃 수")
    ap.add_argument("--floor", type=float, default=0.5, help="이보다 낮은 유사도는 버린다")
    args = ap.parse_args()

    t0 = time.time()
    paths, mat = load_vectors(args.db)
    edges = neighbors(mat, args.k, args.floor)
    data = {
        "version": 1,
        "source": "vault-search (bge-m3, 로컬)",
        "generated": time.strftime("%Y-%m-%d %H:%M"),
        "k": args.k,
        "floor": args.floor,
        "paths": paths,
        "pos": principal_axes(mat),
        "edges": edges,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.out.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, args.out)
    scores = np.array([e[2] for e in edges]) if edges else np.zeros(1)
    print(f"노트 {len(paths)} · 의미 연결 {len(edges)} · 유사도 중앙값 {np.median(scores):.3f} "
          f"(10% {np.quantile(scores, 0.1):.3f}, 90% {np.quantile(scores, 0.9):.3f}) · {time.time() - t0:.1f}초")
    print(f"저장: {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

