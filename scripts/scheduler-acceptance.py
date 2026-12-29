"""Exercise the packed plugin with real DSH ACP, a fake lms and one loopback service."""

import argparse
import json
from pathlib import Path
import secrets
import sys
import tempfile
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance import CLI, MODELS, NEW, OLD, PROVIDER, MockAPI, MockServer, Trial, require

THIRD = "fixture/vision"
MANUAL = "fixture/manual"
# Synthetic MiB. The oldest idle instance (8) is too small to satisfy a 14 MiB deficit.
SIZES = {OLD: 8, NEW: 17, THIRD: 16, MANUAL: 3}
BUDGET = 30
PRESSURE = "Model loading was stopped due to insufficient system resources."


class SchedulerTrial(Trial):
    def __init__(self, root, cli, server):
        super().__init__(root, cli, server)
        # Disallow falling back to the installed lms, even if home lookup is broken.
        self.command[2] += '(deny process-exec (subpath "/Applications/LM Studio.app"))'
        stub = self.home / ".lmstudio/bin/lms"
        stub.parent.mkdir(parents=True)
        stub.write_text(f"""#!/usr/bin/python3 -IB
import http.client, json, sys
conn = http.client.HTTPConnection('127.0.0.1', {server.server_port}, timeout=5)
conn.request('POST', '{server.control}', json.dumps(sys.argv[1:]))
response = conn.getresponse()
body = response.read().decode()
if response.status != 200:
    sys.exit(json.loads(body))
print(body)
""")
        stub.chmod(0o700)
        self.env["PATH"] = f"{stub.parent}:{self.env['PATH']}"

    def patch(self, *args, **kwargs):
        patch = super().patch(*args, **kwargs)
        entries = json.loads(patch.read_text())
        config = next(e["config"] for e in entries if e["id"] == "lmstudio")
        config["scheduler"] = dict(enabled=True, waitSeconds=2, graceSeconds=0)
        if self.server.calibrated:
            config["scheduler"].update(budgetMiB=BUDGET, footprintsMiB=SIZES)
        config["overrides"][THIRD] = dict(contextWindow=32768, maxTokens=4096)
        patch.write_text(json.dumps(entries))
        return patch


class SchedulerServer(MockServer):
    def __init__(self):
        super().__init__()
        self.RequestHandlerClass = SchedulerAPI
        self.control = "/" + secrets.token_hex(24)
        for key in (THIRD, MANUAL):
            self.models.append(dict(key=key, type="llm", max_context_length=65536,
                                    capabilities=dict(vision=True, trained_for_tool_use=True)))
        self.reset(calibrated=False)

    def reset(self, calibrated):
        self.calibrated = calibrated
        self.events = []
        self.instances = {}
        self.block_load = self.fail_chat = False
        self.add(MANUAL, "user-manual", 8192, None)

    def add(self, key, identifier, window, ttl):
        self.instances[identifier] = dict(type="llm", modelKey=key, identifier=identifier,
            contextLength=window, deviceIdentifier=None, queued=0, status="idle",
            lastUsedTime=None, ttlMs=ttl, sizeBytes=SIZES[key] * 1048576)
        self.sync()

    def sync(self):
        for row in self.models:
            row["loaded_instances"] = [
                dict(id=i["identifier"], config=dict(context_length=i["contextLength"], parallel=1))
                for i in self.instances.values() if i["modelKey"] == row["key"]
            ]

    def command(self, args):
        if args[:2] == ["server", "status"]:
            return 200, dict(running=True, port=self.server_port)
        if args[0] == "ps":
            return 200, list(self.instances.values())
        if args[0] != "load" or "--estimate-only" in args:
            return 400, "Unsupported command"
        key = args[1]
        self.events.append(("load", key))
        identifier = args[args.index("--identifier") + 1]
        window = int(args[args.index("--context-length") + 1])
        ttl = int(args[args.index("--ttl") + 1])
        expected = MODELS[key][1] if key in MODELS else 32768
        if (identifier in self.instances or window != expected or ttl != 300
                or args[args.index("--parallel") + 1] != "1"):
            return 400, "Unexpected load options"
        if self.block_load:
            return 400, "Invalid model template"
        if SIZES[key] + sum(SIZES[i["modelKey"]] for i in self.instances.values()) > BUDGET:
            return 400, PRESSURE
        self.add(key, identifier, window, ttl * 1000)
        return 200, dict(identifier=identifier)


class SchedulerAPI(MockAPI):
    def do_POST(self):
        server = self.server
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == server.control:
            return self.respond(*server.command(body))
        if not self.authorized():
            return self.respond(401, {})
        if self.path == "/api/v1/models/unload":
            identifier = body.get("instance_id")
            row = server.instances.get(identifier)
            server.events.append(("unload", row["modelKey"] if row else "unknown"))
            if not row or row["modelKey"] == MANUAL or row["status"] != "idle" or row["queued"]:
                return self.respond(409, {})
            del server.instances[identifier]
            server.sync()
            return self.respond(200, dict(instance_id=identifier))
        if self.path != "/v1/chat/completions":
            server.events.append(("unexpected", self.path))
            return self.respond(404, {})
        row = server.instances.get(body["model"])
        server.events.append(("chat", row["modelKey"] if row else "not-loaded"))
        if not row:
            return self.respond(404, {})
        row["lastUsedTime"] = int(time.time() * 1000)
        if server.fail_chat:
            # Even a recognizable capacity error must never replay an inference request.
            return self.respond(400, dict(error=dict(message=PRESSURE)))
        if body.get("stream") is not True:
            return self.respond(400, {})
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for delta, reason in [(dict(role="assistant", content="OK"), None), ({}, "stop")]:
            event = dict(id="mock", object="chat.completion.chunk", model=row["identifier"],
                         choices=[dict(index=0, delta=delta, finish_reason=reason)])
            self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")


def verify(acp, server):
    group = next(g for g in acp.option("model")["options"] if g["group"] == PROVIDER)
    choices = {json.loads(o["value"])[1]: o["value"] for o in group["options"]}
    require(not server.events, "opening the picker triggered loading")

    def turn(key, expected, fail=False):
        server.events.clear()
        acp.select("model", choices[key])
        require(not server.events, "changing selection triggered loading")
        try:
            result = acp.call("session/prompt", sessionId=acp.session, prompt=[dict(type="text", text="OK")])
        except RuntimeError as error:
            if not fail or not str(error).startswith("ACP session/prompt:"):
                raise
        else:
            require((result.get("stopReason") == "end_turn") != fail, f"unexpected prompt result {result}")
        require(server.events == expected, f"{key}: expected {expected}, got {server.events}")

    turn(OLD, [("load", OLD), ("chat", OLD)])
    turn(OLD, [("chat", OLD)])
    turn(NEW, [("load", NEW), ("chat", NEW)])
    turn(OLD, [("chat", OLD)])
    turn(NEW, [("chat", NEW)])
    if not server.calibrated:
        print("PASS cold load, warm reuse and alternating models without needless eviction", flush=True)
        turn(THIRD, [("load", THIRD), ("unload", OLD), ("load", THIRD),
                     ("unload", NEW), ("load", THIRD), ("chat", THIRD)])
        print("PASS uncalibrated LRU, retry after each release, manual instance retained", flush=True)
        return
    turn(THIRD, [("load", THIRD), ("unload", NEW), ("load", THIRD), ("chat", THIRD)])
    print("PASS resource rejection, Best Fit over LRU, one completed inference", flush=True)

    server.block_load = True
    turn(NEW, [("load", NEW)], fail=True)
    server.block_load = False
    server.fail_chat = True
    turn(THIRD, [("chat", THIRD)], fail=True)
    server.fail_chat = False
    print("PASS no eviction for template failures, no replay of inference errors", flush=True)

    for row in server.instances.values():
        if row["modelKey"] == OLD:
            row["queued"] = 1
        if row["modelKey"] == THIRD:
            row["status"] = "processingPrompt"
    turn(NEW, [("load", NEW)], fail=True)
    require("user-manual" in server.instances, "manual model disappeared")
    print("PASS queued, busy and manual instances left untouched", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--cli", type=Path, default=CLI)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="dsh-scheduler-") as root, SchedulerServer() as server:
        trial = SchedulerTrial(Path(root), args.cli.resolve(strict=True), server)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            trial.install(args.package.resolve(strict=True))
            for calibrated in (False, True):
                server.reset(calibrated)
                with trial.acp() as acp:
                    verify(acp, server)
        except Exception as exc:
            raise SystemExit(f"FAIL {type(exc).__name__} {exc}; calls {server.events}".replace(server.key, "***"))
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
