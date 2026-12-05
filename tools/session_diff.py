"""세션 스냅숏 비교: 기존 기록 중 크기·수정시각이 바뀐 파일과 사라진 파일을 보여 준다(새 파일은 따로 센다)."""
import json, sys
a = json.load(open(sys.argv[1], encoding="utf-8"))
b = json.load(open(sys.argv[2], encoding="utf-8"))
changed = [p for p in a if p in b and a[p] != b[p]]
gone = [p for p in a if p not in b]
new = [p for p in b if p not in a]
print("바뀐 기존 기록", len(changed)); [print("  ", p) for p in changed]
print("사라진 기록", len(gone)); [print("  ", p) for p in gone[:20]]
print("새 기록", len(new))
