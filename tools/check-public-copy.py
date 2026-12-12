#!/usr/bin/env python3
"""Verify public wording independently of release and download metadata."""

import argparse
import hashlib
from html.parser import HTMLParser
import io
import json
from pathlib import Path
import re
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
BASELINE = "tools/public-copy.sha256.json"

# Home's original fingerprint includes these four release fields verbatim.
# Keep every other character protected, including the host and image limits.
PHOTOSHOP_FIELDS = [
    ("href", "assets/photoshop/Gleitzsch-UXP-0.2.0.ccx"),
    ("href", "assets/photoshop/Gleitzsch-UXP-0.2.0.ccx.sha256"),
    ("text", "Version 0.2.0 · Photoshop 25+ · RGB 8-bit · Up to 24 MP"),
    ("href", "assets/photoshop/Gleitzsch-UXP-0.2.0-notices.txt"),
]


class PublicCopy(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.hidden = []

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.hidden.append(tag)
        if self.hidden:
            return
        attributes = dict(attrs)
        for key in ("alt", "aria-label", "title", "placeholder"):
            if attributes.get(key):
                self.parts.append((key, attributes[key]))
        if tag == "meta" and (
            attributes.get("name") == "description"
            or attributes.get("property") in {"og:title", "og:description", "og:image:alt"}
        ):
            self.parts.append(("meta", attributes.get("content", "")))
        if tag == "a" and attributes.get("href"):
            href = re.sub(
                r"^downloads/Gleitzsch-4\.\d+\.\d+-alpha-arm64\.apk(?=\.sha256$|$)",
                "downloads/Gleitzsch-<version>-alpha-arm64.apk",
                attributes["href"],
            )
            self.parts.append(("href", href))

    def handle_endtag(self, tag):
        if self.hidden and self.hidden[-1] == tag:
            self.hidden.pop()

    def handle_data(self, data):
        if not self.hidden and data.strip():
            self.parts.append(("text", " ".join(data.split())))


def check_photoshop(parts, read_bytes):
    """Canonicalize the four matching version slots and verify their linked files."""
    fields, versions = [], set()
    for index, (kind, value) in enumerate(parts):
        version = re.search(r"[0-9]+\.[0-9]+\.[0-9]+", value)
        if not version:
            continue
        original = (kind, value[:version.start()] + "0.2.0" + value[version.end():])
        if original in PHOTOSHOP_FIELDS:
            fields.append(original)
            versions.add(version.group())
            parts[index] = original
    if not fields:  # Older revisions predate the Photoshop download.
        return
    if fields != PHOTOSHOP_FIELDS or len(versions) != 1:
        raise SystemExit("Inconsistent Photoshop download metadata")

    version = versions.pop()
    stem = f"Gleitzsch-UXP-{version}"
    path = "assets/photoshop/" + stem
    try:
        data = read_bytes(path + ".ccx")
        checksum = f"{hashlib.sha256(data).hexdigest()}  {stem}.ccx\n"
        if read_bytes(path + ".ccx.sha256") != checksum.encode():
            raise SystemExit("Photoshop installer checksum mismatch")
        notices = read_bytes(path + "-notices.txt")
        if not notices.startswith(f"Gleitzsch UXP {version} for Adobe Photoshop\n".encode()):
            raise SystemExit("Photoshop notices version mismatch")
        with zipfile.ZipFile(io.BytesIO(data)) as package:
            members = package.namelist()
            if len(members) != len(set(members)) or package.testzip():
                raise SystemExit("Invalid Photoshop installer contents")
            manifest = json.loads(package.read("manifest.json"))
            if (
                not isinstance(manifest, dict)
                or manifest.get("version") != version
                or manifest.get("id") != "com.gleitzsch.echo.trial"
                or manifest.get("host") != {"app": "PS", "minVersion": "25.0.0"}
                or manifest.get("main") != "main.js"
                or not package.getinfo("main.js").file_size
            ):
                raise SystemExit("Photoshop installer does not match the advertised release")
    except (OSError, KeyError, ValueError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        raise SystemExit(f"Cannot verify Photoshop installer: {error}") from error


def local_bytes(name):
    return (ROOT / name).read_bytes()


def normalized(name, content, read_bytes=local_bytes):
    # Only existing release fields are variable; ordinary numbers stay protected.
    if name == "README.md":
        content = re.sub(r"\(version 4\.\d+\.\d+\)", "(version <version>)", content)
        content = re.sub(r"\*\*alpha 4\.\d+\.\d+ \(\d+\)\*\*", "**alpha <version> (<build>)**", content)
        return content.strip() + "\n"
    if name == "index.html":
        content = re.sub(r"Web 4\.\d+\.\d+\.", "Web <version>.", content)
    if name in {"index.html", "support.html"}:
        content = re.sub(
            r"Version 4\.\d+\.\d+ \(\d+\)(?: · \d+(?:\.\d+)? MB)? · Android",
            "Version <version> (<build>) · Android",
            content,
        )
    parser = PublicCopy()
    parser.feed(content)
    parser.close()
    if name == "index.html":
        check_photoshop(parser.parts, read_bytes)
    return json.dumps(parser.parts, ensure_ascii=False, separators=(",", ":")) + "\n"


def fingerprint(name, content, read_bytes=local_bytes):
    return hashlib.sha256(normalized(name, content, read_bytes).encode("utf-8")).hexdigest()


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def verify(revision=None):
    def read_bytes(name):
        return git("show", f"{revision}:{name}") if revision else local_bytes(name)

    def read(name):
        return read_bytes(name).decode("utf-8")

    baseline = json.loads(read(BASELINE))
    if baseline.get("schema") != 1 or not baseline.get("files"):
        raise SystemExit("Invalid public-copy baseline")
    if revision:
        names = git("ls-tree", "--name-only", revision).decode("utf-8").splitlines()
    else:
        names = [path.name for path in ROOT.iterdir() if path.is_file()]
    public = {name for name in names if name.endswith(".html") or name == "README.md"}
    expected = baseline["files"]
    failures = [f"Public page set changed: {sorted(public ^ expected.keys())}"] if public != expected.keys() else []
    for name in sorted(public & expected.keys()):
        if fingerprint(name, read(name), read_bytes) != expected[name]:
            failures.append(f"Public wording changed: {name}")
    if failures:
        raise SystemExit("\n".join(failures) + "\nKeep release changes within metadata. Editorial changes require an explicit owner request and a reviewed baseline update.")
    print(f"Verified protected public wording in {len(public)} files" + (f" at {revision}." if revision else "."))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", help="Check a committed tree instead of working files")
    verify(parser.parse_args().revision)
