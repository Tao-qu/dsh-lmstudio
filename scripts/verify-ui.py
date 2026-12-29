"""Test a local tarball in a temporary DSH Web profile with a mock LM Studio.

Run python3 -B scripts/verify-ui.py path/to/package.tgz [--screenshots DIR].
Requires the macOS DSH app, Chrome and the Playwright JS package on NODE_PATH.
"""

import argparse
import json
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time

from acceptance import CLI, MockServer, Trial, require


class ChangingCatalog(list):
    """Toggle a text-only model when the browser test creates a marker in its sandbox."""

    def __init__(self, trial):
        super().__init__(trial.server.models)
        self.marker = trial.work / "add-model"

    def __iter__(self):
        yield from super().__iter__()
        if self.marker.exists():
            yield dict(type="llm", key="local/new-entry", display_name="New entry", loaded_instances=[])


def check(trial, package, screenshots):
    trial.server.models = ChangingCatalog(trial)
    trial.run("web", "--dump-config")
    trial.run("plugin", "--profile", "web", "add", "--offline", "--ignore-scripts", package)
    # Start without the shared Trial fixture's preconfigured address, key or overrides.
    (trial.dsh / ".credentials.yaml").unlink()
    trial.command[2] += '(deny process-exec (subpath "/Applications/LM Studio.app"))'
    stub = trial.home / ".lmstudio/bin/lms"
    stub.parent.mkdir(parents=True)
    stub.write_text('#!/bin/sh\necho "Unexpected lms call" >&2\n: > "$HOME/lms-called"\nexit 1\n')
    stub.chmod(0o700)
    settings = [
        dict(id="session-title-llm", disabled=True),
        dict(id="session-telemetry-otel", disabled=True),
        dict(id="llm-deepseek", disabled=True),
        dict(id="llm-deepseek-account", disabled=True),
        dict(id="ui-settings-models", config=dict(credentialOnboarding=False)),
        # macOS resolves Documents independently of HOME.
        dict(id="workspace-controller", config=dict(documentsDirectory=str(trial.work))),
    ]
    path = trial.dsh / "profiles/web/cordis.patch.yml"
    path.write_text(json.dumps(settings))
    for phase in ("install", "restart"):
        before = trial.server.discovery
        visit(trial, phase, screenshots)
        require(trial.server.discovery > before, "mock service not contacted")
        require(not trial.server.calls, "UI should never start inference")
        require(not (trial.home / "lms-called").exists(), "UI unexpectedly ran lms")
        patch = path.read_text()
        require(trial.server.key not in patch, "a credential leaked into the patch")
        require(trial.server.origin in patch, "updated address did not persist")
        require("12288" in patch, "updated context length did not persist")
        require("protect" in patch, "model-specific eviction policy did not persist")


def visit(trial, phase, screenshots):
    command = [*trial.command, "web", "--host", "127.0.0.1", "--port", "0", "--no-open"]
    with tempfile.TemporaryFile() as log, subprocess.Popen(
            command, env=trial.env, cwd=trial.work, stdin=subprocess.DEVNULL,
            stdout=log, stderr=subprocess.STDOUT) as process:
        try:
            deadline = time.monotonic() + 25
            while time.monotonic() < deadline and process.poll() is None:
                log.seek(0)
                url = re.search(rb"dsh web: (http://127[.]0[.]0[.]1:\d+\S*)\s", log.read())
                if url:
                    # The page URL can contain a one-time key. Never pass it on the command line.
                    browser = ["node", Path(__file__).with_suffix(".mjs")]
                    if screenshots:
                        screenshots.mkdir(parents=True, exist_ok=True)
                        browser.append(screenshots.resolve())
                    payload = dict(url=url[1].decode(), phase=phase, origin=trial.server.origin)
                    if phase == "install":
                        payload["key"] = trial.server.key
                    subprocess.run(browser, input=json.dumps(payload).encode(), cwd=trial.work,
                                   timeout=90, check=True)
                    return
                time.sleep(.1)
            raise RuntimeError("DSH web did not start in time")
        finally:
            process.terminate()
            try:
                process.wait(timeout=4)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--cli", type=Path, default=CLI)
    parser.add_argument("--screenshots", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="dsh-ui-") as root, MockServer() as server:
        trial = Trial(Path(root), args.cli.resolve(strict=True), server)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            check(trial, args.package.resolve(strict=True), args.screenshots)
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
