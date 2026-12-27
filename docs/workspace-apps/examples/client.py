"""Run through the local synthetic server exercise, using Python 3.10+ and no SDK."""

import json
import os
import re
import urllib.error
import urllib.request
import uuid

from webhook import verify_event

ENDPOINT = os.environ["APPS_EXAMPLE_ENDPOINT"]
VERSION = "2025-06-18"
if not re.fullmatch(r"http://127\.0\.0\.1:\d+/mcp/apps/[a-f0-9-]{36}", ENDPOINT):
    raise RuntimeError("Use the loopback fixture.")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def send(token, method, **params):
    message = {"jsonrpc": "2.0", "method": method, "params": params}
    if not method.startswith("notifications/"):
        message["id"] = str(uuid.uuid4())
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "Authorization": "Bearer " + token,
    }
    if method != "initialize":
        headers["MCP-Protocol-Version"] = VERSION
    request = urllib.request.Request(ENDPOINT, json.dumps(message).encode(), headers)
    try:
        with opener.open(request, timeout=5) as response:
            if "id" not in message:
                return {}
            reply = json.load(response)
    except urllib.error.HTTPError as error:
        if error.code == 401:
            return None
        raise
    if reply["id"] != message["id"] or "error" in reply:
        raise RuntimeError("Invalid RPC result")
    return reply["result"]


def connect(token):
    greeting = send(token, "initialize", protocolVersion=VERSION, capabilities={},
                    clientInfo={"name": "leave-example", "version": "1.0.0"})
    assert greeting["protocolVersion"] == VERSION
    send(token, "notifications/initialized")
    names = [item["name"] for item in send(token, "tools/list")["tools"]]

    def call(name, **arguments):
        return send(token, "tools/call", name=name, arguments=arguments)

    return names, call


names, writer = connect(os.environ["APPS_EXAMPLE_WRITER"])
assert "request_leave" in names and "files_read" not in names
items = writer("list_requests")["structuredContent"]["result"]["items"]
args = {"title": "Example time off", "days": 1, "requestKey": str(uuid.uuid4())}
pending = writer("request_leave", **args)["structuredContent"]
assert pending["status"] == "approval"
again = writer("request_leave", **args)["structuredContent"]
assert pending["receiptId"] == again["receiptId"]
assert writer("list_requests")["structuredContent"]["result"]["items"] == items
assert writer("request_leave", **{**args, "days": 2})["isError"]
names, reader = connect(os.environ["APPS_EXAMPLE_READER"])
assert "request_leave" not in names
assert reader("request_leave", **{**args, "requestKey": str(uuid.uuid4())})["isError"]
assert send(os.environ["APPS_EXAMPLE_EXPIRED"], "tools/list") is None
fixture = json.loads(os.environ["APPS_EXAMPLE_SIGNED"])
body = fixture["body"].encode()
verify_event(fixture["secret"], fixture["headers"], body)
for data, offset in [(body + b" ", 0), (body, 600)]:
    try:
        verify_event(fixture["secret"], fixture["headers"], data, offset)
    except ValueError:
        continue
    raise RuntimeError("Invalid delivery accepted")
print("read / pending / retry / changed / denied / expired / signature OK")
