"""Build the offline AnyFlowQoS IPv4 owner directory (all source owners)."""
import argparse
import base64
import csv
import gzip
import hashlib
import io
import json
import struct
import tarfile
import urllib.request
from pathlib import Path

SOURCE = "DB-IP IP to ASN Lite + Route Views via @ip-location-db/asn (CC BY 4.0)"
HEADER = 256


def latest():
    with urllib.request.urlopen("https://registry.npmjs.org/@ip-location-db%2fasn/latest", timeout=60) as response:
        package = json.load(response)
    url = package["dist"]["tarball"]
    if not url.startswith("https://registry.npmjs.org/"):
        raise ValueError("Unexpected package host")
    with urllib.request.urlopen(url, timeout=120) as response:
        archive = response.read()
    digest = base64.b64encode(hashlib.sha512(archive).digest()).decode()
    if package["dist"]["integrity"] != "sha512-" + digest:
        raise ValueError("Upstream package integrity check failed")
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        member = next(m for m in tar if m.name in ("package/asn-ipv4-num.csv", "package/asn-ipv4-num.csv.gz"))
        data = tar.extractfile(member).read()
        if member.name.endswith(".gz"):
            data = gzip.decompress(data)
    return data, package["version"]


def build(data, version, out):
    ranges = []
    names = bytearray()
    offsets = {}
    for first, last, asn, name in csv.reader(io.StringIO(data.decode("utf-8-sig"))):
        lo, hi, number = int(first), int(last), int(asn)
        if not 0 <= lo <= hi <= 0xffffffff or not 0 <= number <= 0xffffffff:
            raise ValueError("Invalid IPv4 range or ASN")
        name = " ".join(name.split()) or f"AS{number}"
        ranges.append((lo, hi, number, name))
    # Earlier ranges retain precedence on an overlap; preserve every uncovered tail.
    records = bytearray()
    end = -1
    for lo, hi, asn, name in sorted(ranges):
        lo = max(lo, end + 1)
        if lo > hi:
            continue
        key = (asn, name)
        if key not in offsets:
            offsets[key] = len(names)
            names.extend(f"{asn}\t{name}\n".encode())
        records.extend(struct.pack(">III", lo, hi, offsets[key]))
        end = hi
    count = len(records) // 12
    if count < 100000:
        raise ValueError("Incomplete worldwide source")
    header = {"format":"AFQ4-1", "version":version, "ranges":count, "source":SOURCE}
    encoded = json.dumps(header, ensure_ascii=True, separators=(",", ":")).encode()
    if len(encoded) >= HEADER:
        raise ValueError("Header too long")
    database = encoded.ljust(HEADER-1) + b"\n" + records + names
    out.mkdir(parents=True, exist_ok=True)
    (out / "world.db").write_bytes(database)
    manifest = dict(header, size=len(database), sha256=hashlib.sha256(database).hexdigest())
    manifest.update(license="https://creativecommons.org/licenses/by/4.0/",
                    notices="../licenses/THIRD-PARTY.md",
                    attribution=["DB-IP (https://db-ip.com)", "Route Views (https://www.routeviews.org/)",
                                 "Number Resource Organization (https://www.nro.net/)"],
                    changes="Normalized organization names and encoded IPv4 ranges for offline lookup.")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2)+"\n", encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=Path("root/usr/share/anyflowqos/worldwide"))
    parser.add_argument("--csv-gz", type=Path)
    parser.add_argument("--version")
    args = parser.parse_args()
    if args.csv_gz and not args.version:
        parser.error("--csv-gz requires --version")
    data, version = (gzip.decompress(args.csv_gz.read_bytes()), args.version) if args.csv_gz else latest()
    build(data, version, args.out)
