"""Use the unmodified body and lowercase HTTP header names."""

import base64
import binascii
import hashlib
import hmac
import json
import re
import time


def verify_event(secret, headers, body, clock_offset_for_test=0):
    event_id, stamp = headers["webhook-id"], headers["webhook-timestamp"]
    if not event_id or not re.fullmatch(r"[0-9]{1,12}", stamp) or len(body) > 65536:
        raise ValueError("invalid event")
    if abs(int(time.time()) + clock_offset_for_test - int(stamp)) > 300:
        raise ValueError("stale event")
    if not secret.startswith("whsec_"):
        raise ValueError("missing signing secret")
    key = base64.b64decode(secret[6:], validate=True)
    if len(key) < 16:
        raise ValueError("invalid signing secret")
    signed = f"{event_id}.{stamp}.".encode() + body
    expected = hmac.digest(key, signed, hashlib.sha256)
    for signature in headers["webhook-signature"].split():
        if not signature.startswith("v1,"):
            continue
        try:
            actual = base64.b64decode(signature[3:], validate=True)
        except binascii.Error:
            continue
        if hmac.compare_digest(actual, expected):
            event = json.loads(body.decode("utf-8"))
            if event.get("version") != 1 or event.get("id") != event_id:
                raise ValueError("unsupported event")
            # Check the org and app and claim event_id transactionally before doing work.
            return event
    raise ValueError("invalid signature")
