#!/usr/bin/env python3
"""Verify public wording independently of release and download metadata."""

import argparse
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
BASELINE = "tools/public-copy.sha256.json"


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


def normalized(name, content):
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
    return json.dumps(parser.parts, ensure_ascii=False, separators=(",", ":")) + "\n"


def fingerprint(name, content):
    return hashlib.sha256(normalized(name, content).encode("utf-8")).hexdigest()


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT).decode("utf-8")


def verify(revision=None):
    def read(name):
        return git("show", f"{revision}:{name}") if revision else (ROOT / name).read_text()

    baseline = json.loads(read(BASELINE))
    if baseline.get("schema") != 1 or not baseline.get("files"):
        raise SystemExit("Invalid public-copy baseline")
    if revision:
        names = git("ls-tree", "--name-only", revision).splitlines()
    else:
        names = [path.name for path in ROOT.iterdir() if path.is_file()]
    public = {name for name in names if name.endswith(".html") or name == "README.md"}
    expected = baseline["files"]
    failures = [f"Public page set changed: {sorted(public ^ expected.keys())}"] if public != expected.keys() else []
    for name in sorted(public & expected.keys()):
        if fingerprint(name, read(name)) != expected[name]:
            failures.append(f"Public wording changed: {name}")
    if failures:
        raise SystemExit("\n".join(failures) + "\nKeep release changes within metadata. Editorial changes require an explicit owner request and a reviewed baseline update.")
    print(f"Verified protected public wording in {len(public)} files" + (f" at {revision}." if revision else "."))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", help="Check a committed tree instead of working files")
    verify(parser.parse_args().revision)
