"""Run the packaged plugin with DSH on macOS. All inference and cloud traffic is mocked."""

import argparse
import contextlib
import http.server
import json
from pathlib import Path
import queue
import secrets
import subprocess
import tempfile
import threading
import time

CLI = Path("/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh")
PROVIDER = "mac-local"
OLD = "local/qwen3.8-27b"
NEW = "local/qwen4-35b-a3b"
CLOUD = "deepseek-flash"
MODELS = {
    OLD: ("Qwen3.8-27B", 65536, ["off", "low", "medium", "xhigh"]),
    NEW: ("Qwen4-35B-A3B", 16384, ["off", "low", "high", "xhigh"]),
}
# Valid one-pixel PNG for transport verification only.
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def catalog():
    return [
        dict(type="llm", key=key, display_name=name, format="mlx", loaded_instances=[],
             max_context_length=262144 if key == OLD else 1048576,
             capabilities=dict(vision=True, trained_for_tool_use=True,
                               reasoning=dict(default="off", allowed_options=levels)))
        for key, (name, _, levels) in MODELS.items()
    ] + [dict(type="embedding", key="test-embedding", display_name="Embedding"),
         dict(type="decision", key="test-decision", display_name="Decision")]


class MockServer(http.server.ThreadingHTTPServer):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), MockAPI)
        self.origin = f"http://127.0.0.1:{self.server_port}"
        self.key = secrets.token_hex(24)
        self.marker = secrets.token_hex(10)
        self.calls = []
        self.models = catalog()
        self.discovery = 0
        self.offline = False
        self.read_file = False


class MockAPI(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def respond(self, code, value):
        blob = json.dumps(value).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(blob)))
        self.end_headers()
        self.wfile.write(blob)

    def authorized(self):
        return self.headers.get("Authorization") == "Bearer " + self.server.key

    def do_GET(self):
        if not self.authorized():
            return self.respond(401, {})
        if self.path != "/api/v1/models":
            return self.respond(404, {})
        self.server.discovery += 1
        if self.server.offline:
            return self.respond(503, {})
        self.respond(200, dict(models=self.server.models))

    def do_POST(self):
        s = self.server
        if not self.authorized():
            return self.respond(401, {})
        if self.path not in ("/v1/chat/completions", "/cloud/v1/chat/completions"):
            return self.respond(404, {})
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        s.calls.append(body)
        if s.offline and not self.path.startswith("/cloud/"):
            return self.respond(503, {})
        if not body.get("stream") or body.get("model") not in (*MODELS, CLOUD):
            return self.respond(400, {})

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def chunk(delta, reason=None):
            item = dict(id="mock", object="chat.completion.chunk", model=body["model"],
                        choices=[dict(index=0, delta=delta, finish_reason=reason)])
            if reason:
                item["usage"] = dict(prompt_tokens=123, completion_tokens=3, total_tokens=126)
            self.wfile.write(("data: " + json.dumps(item) + "\n\n").encode())

        scripted = getattr(s, 'tool_script', ())
        if len(s.calls) <= len(scripted):
            name, args = scripted[len(s.calls)-1]
            call = dict(index=0, id=f"tool{len(s.calls)}", type="function",
                        function=dict(name=name, arguments=json.dumps(args)))
            chunk(dict(role="assistant", tool_calls=[call]))
            chunk({}, "tool_calls")
        elif s.read_file and len(s.calls) == 1:
            call = dict(index=0, id="tool001", type="function",
                        function=dict(name="read", arguments=json.dumps(dict(file_path="probe.txt"))))
            chunk(dict(role="assistant", tool_calls=[call]))
            chunk({}, "tool_calls")
        else:
            chunk(dict(role="assistant", content="OK"))
            chunk({}, "stop")
        self.wfile.write(b"data: [DONE]\n\n")


class Trial:
    def __init__(self, root, cli, server):
        self.server = server
        self.home = root / "home"
        self.dsh = self.home / ".dsh"
        self.work = root / "work"
        self.dsh.mkdir(parents=True)
        self.work.mkdir()
        (self.work / "probe.txt").write_text(server.marker)
        (self.dsh / ".credentials.yaml").write_text(
            f"version: 1\nrefs:\n  MAC_LOCAL_LMS_KEY: '{server.key}'\n")
        (self.dsh / ".credentials.yaml").chmod(0o600)
        self.env = dict(HOME=str(self.home), DSH_HOME=str(self.dsh), TMPDIR=str(root) + "/",
                        PATH=f"{cli.parents[2] / 'bin'}:/opt/homebrew/bin:/usr/bin:/bin",
                        LANG="en_US.UTF-8", DO_NOT_TRACK="1", NO_PROXY="localhost,127.0.0.1",
                        HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1",
                        npm_config_offline="true", npm_config_ignore_scripts="true")
        # The child must not reach real LM Studio, DeepSeek or the user's real profiles.
        rule = (f'(version 1)(allow default)(deny network-outbound)'
                f'(allow network-outbound (remote ip "localhost:{server.server_port}"))'
                f'(deny file-read* file-write* (subpath "{Path.home()}/.dsh")'
                f' (subpath "{Path.home()}/.lmstudio"))')
        self.command = ["/usr/bin/sandbox-exec", "-p", rule, cli]

    def run(self, *args, env=None):
        result = subprocess.run([*self.command, *args], env=env or self.env, cwd=self.work,
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=35)
        require(result.returncode == 0, f"DSH {args[0]} failed: {result.stderr[-650:]}")
        return result.stdout.strip()

    def install(self, package):
        for profile in ("test-desktop", "headless", "acp"):
            if profile == "test-desktop":
                self.run(profile, "--from-default-profile", "web", "--dump-config")
            else:
                self.run(profile, "--dump-config")
            self.run("plugin", "--profile", profile, "add", "--offline", "--ignore-scripts", package)
            config = self.run(profile, "--dump-config")
            require("- id: lmstudio\n" in config, f"plugin missing from {profile} bundle")
        print("PASS installed in isolated web-equivalent, headless and ACP profiles", flush=True)

    def patch(self, cloud=False, acp=False, overrides=None):
        model, provider = (CLOUD, "deepseek-official") if cloud else (OLD, PROVIDER)
        data = [
            dict(id="lmstudio", config=dict(
                baseURL=self.server.origin + "/v1", apiKeyEnv="MAC_LOCAL_LMS_KEY",
                overrides=overrides or {k: dict(name=n, contextWindow=w, maxTokens=4096)
                                        for k, (n, w, _) in MODELS.items()})),
            dict(id="session-title-llm", disabled=True),
            dict(id="session-telemetry-otel", disabled=True),
            dict(id="llm-deepseek", disabled=True),
            dict(id="llm-deepseek-account", disabled=True),
            dict(id="agent-default-model", config=dict(provider=provider, model=model)),
        ]
        if cloud:
            data.append(dict(id="llm-pi-ai", config=dict(providers={
                "deepseek-official": dict(api="openai-completions", displayName="Cloud mock",
                                          apiKeyEnv="MAC_LOCAL_LMS_KEY",
                                          baseURL=self.server.origin + "/cloud/v1",
                                          models=[dict(id=CLOUD, name="Mock cloud", input=["text"],
                                                       contextWindow=65536, maxTokens=4096)])})))
        if acp:
            data.append(dict(id="acp", config=dict(provider=provider, model=model)))
        patch = self.home / "overlay.yml"
        patch.write_text(json.dumps(data))
        return patch

    def headless(self, cloud):
        s = self.server
        s.calls.clear()
        s.read_file = not cloud
        # DSH headless disables the local credential store. Test the env fallback here.
        env = dict(self.env, MAC_LOCAL_LMS_KEY=s.key)
        result = self.run("headless", "--patch", self.patch(cloud),
                          "--permission-mode", "read-only", "--approval-policy", "never",
                          "Run the local test.", env=env)
        require(result == "OK", "stream result mismatch")
        models = [call["model"] for call in s.calls]
        if cloud:
            require(models == [CLOUD], f"cloud default changed: {models}")
            state = "offline" if s.offline else "online"
            print(f"PASS mock DeepSeek default preserved with local service {state}", flush=True)
        else:
            require(models == [OLD, OLD], f"expected tool roundtrip: {models}")
            results = [m for m in s.calls[-1]["messages"] if m["role"] == "tool"]
            require(s.marker in json.dumps(results), "read tool missed the isolated file")
            print("PASS local recovery and read tool roundtrip", flush=True)
        s.read_file = False

    def offline(self):
        s = self.server
        s.offline = True
        self.headless(cloud=True)
        s.calls.clear()
        before = s.discovery
        result = subprocess.run([*self.command, "headless", "--patch", self.patch(), "Check offline"],
                                env=dict(self.env, MAC_LOCAL_LMS_KEY=s.key), cwd=self.work,
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=30)
        require(s.discovery > before and result.returncode != 0 and not s.calls,
                "an unavailable LM Studio must fail closed")
        print("PASS unavailable catalog fails closed", flush=True)
        s.offline = False

    @contextlib.contextmanager
    def acp(self, overrides=None):
        with tempfile.TemporaryFile() as log, subprocess.Popen(
                [*self.command, "acp", "--patch", self.patch(acp=True, overrides=overrides)], cwd=self.work, env=self.env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True) as proc:
            try:
                yield ACP(proc, self.work)
            except Exception:
                log.seek(0)
                print(log.read().decode(errors="replace")[-650:].replace(self.server.key, "***"))
                raise
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


class ACP:
    def __init__(self, process, work):
        self.process = process
        self.messages = queue.Queue()
        self.seq = 0
        self.updates = []
        threading.Thread(target=self.receive, daemon=True).start()
        response = self.call("initialize", protocolVersion=1, clientCapabilities={})
        caps = response.get("agentCapabilities", {}).get("promptCapabilities", {})
        require(caps.get("image"), "ACP did not advertise image input at initialization")
        opened = self.call("session/new", cwd=str(work), mcpServers=[])
        self.session = opened["sessionId"]
        self.options = opened["configOptions"]

    def receive(self):
        for line in self.process.stdout:
            try:
                self.messages.put(json.loads(line))
            except ValueError:
                continue
        self.messages.put(None)

    def call(self, method, **params):
        self.seq += 1
        msg = dict(jsonrpc="2.0", id=self.seq, method=method, params=params)
        self.process.stdin.write(json.dumps(msg) + "\n")
        self.process.stdin.flush()
        self.updates.clear()
        deadline = time.monotonic() + 20
        while True:
            obj = self.messages.get(timeout=max(deadline - time.monotonic(), 0))
            require(obj, "ACP process stopped")
            if obj.get("id") == self.seq:
                require("error" not in obj, f"ACP {method}: {obj.get('error')}")
                return obj["result"]
            self.updates.append(obj.get("params", {}).get("update", {}))

    def option(self, name):
        return next(item for item in self.options if item["id"] == name)

    def select(self, name, value):
        if self.option(name)["currentValue"] != value:
            result = self.call("session/set_config_option", sessionId=self.session,
                               configId=name, value=value)
            self.options = result["configOptions"]
        require(self.option(name)["currentValue"] == value, f"selection failed: {name}={value}")

    def prompt(self, server, key, level, size, cap, image=False):
        server.calls.clear()
        prompt = [dict(type="text", text="OK")]
        if image:
            prompt.append(dict(type="image", mimeType="image/png", data=PNG))
        result = self.call("session/prompt", sessionId=self.session, prompt=prompt)
        require(result.get("stopReason") == "end_turn", "incomplete ACP stream")
        sizes = [u["size"] for u in self.updates if u.get("sessionUpdate") == "usage_update"]
        require(sizes and sizes[-1] == size, f"{key}: wrong context {sizes}")
        require(len(server.calls) == 1, f"{key}: expected one completion")
        body = server.calls[0]
        # DSH reserves extra input space for image turns in small contexts.
        # Verify the exact configured limit on text, and its upper bound on images.
        limit = body.get("max_tokens", 0)
        require(body["model"] == key and (0 < limit <= cap if image else limit == cap),
                f"{key}: wrong model or output cap ({limit})")
        expected = "none" if level == "off" else level
        require(body.get("reasoning_effort") == expected, f"{key}: wrong wire effort {level}")
        require(body.get("tools"), f"{key}: tools missing")
        if image:
            parts = [part for m in body["messages"] if isinstance(m.get("content"), list)
                     for part in m["content"] if part["type"] == "image_url"]
            require(parts and parts[-1]["image_url"]["url"] == "data:image/png;base64," + PNG,
                    f"{key}: image missing")

    def verify(self, server):
        group = next(g for g in self.option("model")["options"] if g["group"] == PROVIDER)
        require(group["name"] == "LM Studio", "provider display name")
        choices = {}
        for item in group["options"]:
            provider, key = json.loads(item["value"])
            require(provider == PROVIDER and key in MODELS and key not in choices, "unexpected model")
            require(item["name"] == MODELS[key][0], "model display name")
            choices[key] = item["value"]
        require(set(choices) == set(MODELS), "missing model")
        require(self.option("model")["currentValue"] == choices[OLD], "existing default changed")
        # Send a short first turn before switching to the smaller model. A broken
        # per-model compaction policy would prevent the next prompt from reaching it.
        self.prompt(server, OLD, "off", 65536, 4096)
        for key in (NEW, OLD):
            _, size, levels = MODELS[key]
            self.select("model", choices[key])
            options = [o["value"] for o in self.option("reasoning_effort")["options"]]
            require(set(options) == set(levels), f"{key}: unexpected effort list {options}")
            for level in levels:
                self.select("reasoning_effort", level)
                self.prompt(server, key, level, size, 4096, image=level == "xhigh")
            print(f"PASS {key} {levels}, {size}/4096, tools, images, streamed replies", flush=True)


def check_loaded(trial):
    s = trial.server
    s.models[0]["loaded_instances"] = [dict(id=OLD, config=dict(context_length=32768))]
    custom = {OLD: dict(name="Loaded", contextWindow=65536, maxTokens=2048, defaultEffort="low"),
              NEW: dict(enabled=False)}
    with trial.acp(custom) as acp:
        group = next(g for g in acp.option("model")["options"] if g["group"] == PROVIDER)
        require([o["name"] for o in group["options"]] == ["Loaded"], "rename/hide overrides")
        require(acp.option("reasoning_effort")["currentValue"] == "low", "default effort override")
        acp.prompt(s, OLD, "low", 32768, 2048)
    s.models = catalog()
    print("PASS loaded instance caps context, name, visibility, default effort and output override",
          flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path, help="locally packed .tgz")
    parser.add_argument("--cli", type=Path, default=CLI)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="dsh-acceptance-") as root, MockServer() as server:
        trial = Trial(Path(root), args.cli.resolve(strict=True), server)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            trial.install(args.package.resolve(strict=True))
            with trial.acp() as acp:
                acp.verify(server)
            require(server.discovery, "missing authenticated catalog discovery")
            check_loaded(trial)
            trial.headless(cloud=True)
            trial.offline()
            trial.headless(cloud=False)
        except Exception as exc:
            raise SystemExit(f"FAIL {type(exc).__name__} {exc}".replace(server.key, "***"))
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
