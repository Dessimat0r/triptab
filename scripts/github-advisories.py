#!/usr/bin/env python3
"""Query GitHub's public npm advisory database for every locked package/version.

This is an explicit operator check, not a build or CI dependency. It sends only
public package names and versions, never lockfile URLs, environment values, or
application data. A missing or failed page makes the scan incomplete.
"""
import argparse
import hashlib
import json
from pathlib import Path
import time
import urllib.parse
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lockfile", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    source = args.lockfile.read_bytes()
    packages = json.loads(source)["packages"]
    pairs = sorted({
        (path.rsplit("node_modules/", 1)[-1], value["version"])
        for path, value in packages.items()
        if "node_modules/" in path and isinstance(value.get("version"), str)
    })
    if not pairs:
        raise ValueError("No locked package versions")
    records, batches = {}, []
    for start in range(0, len(pairs), 40):
        terms = pairs[start:start + 40]
        url = "https://api.github.com/advisories?" + urllib.parse.urlencode({
            "ecosystem": "npm",
            "affects": ",".join(f"{name}@{version}" for name, version in terms),
            "per_page": 100,
        })
        found, pages, visited = [], 0, set()
        while url:
            if url in visited or not url.startswith("https://api.github.com/advisories?"):
                raise ValueError("Unexpected or repeated advisory page")
            visited.add(url)
            request = urllib.request.Request(url, headers={
                "Accept": "application/vnd.github+json",
                "User-Agent": "TripTab-Dependency-Audit",
            })
            with urllib.request.urlopen(request, timeout=25) as response:
                data = json.load(response)
                links = response.headers.get("Link", "")
                if not isinstance(data, list):
                    raise ValueError("Unexpected advisory response")
                for advisory in data:
                    key = advisory["ghsa_id"]
                    records[key] = {
                        field: advisory[field] for field in (
                            "ghsa_id", "severity", "summary", "html_url",
                            "withdrawn_at", "updated_at", "vulnerabilities",
                        )
                    }
                    found.append(key)
                pages += 1
                url = next((link.split(";")[0].strip()[1:-1]
                            for link in links.split(",") if 'rel="next"' in link), None)
        batches.append({"entries": len(terms), "pages": pages, "advisories": sorted(set(found))})
        print(f"Checked {min(start + 40, len(pairs))}/{len(pairs)} locked package versions", flush=True)
        time.sleep(0.25)
    active_count = sum(record["withdrawn_at"] is None for record in records.values())
    report = {
        "source": "https://api.github.com/advisories",
        "lockfileSha256": hashlib.sha256(source).hexdigest(),
        "queriedPackageVersions": len(pairs),
        "batches": batches,
        "advisories": list(records.values()),
        "activeReturnedAdvisoryCount": active_count,
        "withdrawnReturnedAdvisoryCount": len(records) - active_count,
    }
    # Only publish an output after all pages have been read. Never overwrite
    # a preceding scan with partial data or silently reuse it as a new result.
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(report, output, indent=2, sort_keys=True)
        output.write("\n")
    print(f"Complete: {len(pairs)} package versions, {len(records)} returned advisories "
          f"({active_count} not withdrawn, {len(records) - active_count} withdrawn)")


if __name__ == "__main__":
    main()
