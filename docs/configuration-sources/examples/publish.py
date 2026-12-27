#!/usr/bin/env python3
"""Publish the adjacent synthetic skill using only the Python standard library."""
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
import uuid

origin, source_id = sys.argv[1:]
if not re.fullmatch(r"https://[A-Za-z0-9.-]+(:[0-9]+)?|http://127\.0\.0\.1:[0-9]+", origin):
    raise SystemExit("Use an HTTPS origin or an isolated loopback test server.")
server = urlsplit(origin)
connection = http.client.HTTPSConnection if server.scheme == "https" else http.client.HTTPConnection
base = f"/api/v1/configuration-sources/{uuid.UUID(source_id)}"
token = os.environ["EDUCUP_SOURCE_TOKEN"]
if not re.fullmatch(r"ecs_[a-zA-Z0-9_-]+", token):
    raise SystemExit("Expected a publisher token.")


def request(path, payload=None, key=None):
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    if key:
        headers["Idempotency-Key"] = key
    client = connection(server.hostname, server.port, timeout=30)
    try:
        body = None if payload is None else json.dumps(payload).encode()
        client.request("GET" if body is None else "POST", base + "/" + path, body, headers)
        response = client.getresponse()
        if not 200 <= response.status < 300:
            raise SystemExit(f"{path} failed with HTTP {response.status}. See the recovery guide.")
        return json.load(response)
    finally:
        client.close()


folder = Path(__file__).parent
data = (folder / "skill.bundle").read_bytes()
digest = "sha256:" + hashlib.sha256(data).hexdigest()
manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
if manifest["resources"][0]["digest"] != digest:
    raise SystemExit("Package mismatch.")
manifest["baseRevision"] = request("status")["revision"]
plan = request("plan", manifest)
if plan["conflicts"] or plan["requiredApprovals"]:
    raise SystemExit("Resolve conflicts or use the review workflow in the guide.")
if digest in plan["missingBlobs"]:
    request("uploads", {"planId": plan["planId"], "digest": digest,
                        "content": base64.b64encode(data).decode("ascii")})
apply = {k: plan[k] for k in ("planId", "manifestDigest", "baseRevision")}
print(json.dumps(request("apply", apply, plan["planId"])))
