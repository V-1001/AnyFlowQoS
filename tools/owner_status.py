"""Update the public-facing owner list status after a successful weekly build."""
import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

START = "<!-- owner-status:start -->"
END = "<!-- owner-status:end -->"
DATA = Path("root/usr/share/anyflowqos/worldwide")


def refresh(root, now):
    data = root / DATA
    meta = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    db = (data / "world.db").read_bytes()
    digest = hashlib.sha256(db).hexdigest()
    header = json.loads(db[:256])
    if (len(db) != meta["size"] or digest != meta["sha256"] or
            header["format"] != "AFQ4-1" or header["ranges"] != meta["ranges"] or
            header["version"] != meta["version"] or header["ranges"] < 100000):
        raise ValueError("Owner database validation failed")
    page = root / "README.md"
    text = page.read_text(encoding="utf-8")
    if text.count(START) != 1 or text.count(END) != 1:
        raise ValueError("Expected one owner status block")
    before, rest = text.split(START)
    old, after = rest.split(END)
    previous = json.loads(old.split("<!-- owner-history ", 1)[1].split(" -->", 1)[0])
    now = now.astimezone(timezone.utc)
    if previous["sha256"] != digest:
        previous = {"sha256": digest, "changed": now.date().isoformat()}
    next_run = now.replace(hour=6, minute=17, second=0, microsecond=0)
    next_run += timedelta(days=(1 - now.weekday()) % 7)
    if next_run <= now:
        next_run += timedelta(days=7)
    label = "First added to GitHub" if previous.get("initial") else "Last database change"
    block = f"""
<!-- owner-history {json.dumps(previous)} -->

| Last successful check (UTC) | {label} | IPv4 networks | Next scheduled check (UTC) |
|---|---|---:|---|
| {now:%Y-%m-%d %H:%M} | {previous['changed']} | {meta['ranges']:,} | Tue, {next_run:%Y-%m-%d %H:%M} |
"""
    page.write_bytes((before + START + block + END + after).encode("utf-8"))


if __name__ == "__main__":
    refresh(Path.cwd(), datetime.now(timezone.utc))
