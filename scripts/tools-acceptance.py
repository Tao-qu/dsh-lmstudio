"""Offline large-catalog regression with disposable ACP and headless profiles on macOS."""
import argparse
import json
from pathlib import Path
import tempfile
import threading
from acceptance import CLI, MockServer, Trial, require

FINDER = 'lmstudio_find_tools'
TARGET = 'novel_fixture_17'
# Disposable host-native tools with no filesystem, network, or process access.
FIXTURE = """
import {defineTool} from '@deepseek-ai/dsh-tools'
export const inject = ['tools']
export function apply(ctx) {
  for(let i=0;i<48;i++){
    const name='novel_fixture_'+i
    ctx.tools.register(defineTool({
      name,description:'sample catalog entry '+i,parameters:{},
      output:{schema:{type:'string'},render:(_,value)=>[{type:'text',text:value}]},
      execute:async()=> 'executed-'+name
    }))
  }
}
"""


class RouterTrial(Trial):
    def patch(self, *args, **kwargs):
        file = super().patch(*args, **kwargs)
        rows = json.loads(file.read_text())
        rows[0]['config']['dailyTools'] = True
        rows.append(dict(insert=[dict(id='test-tools', name='test-tools')]))
        file.write_text(json.dumps(rows))
        return file

    def fixture(self):
        for profile in ['acp', 'headless']:
            root = self.dsh / 'profiles' / profile / 'node_modules' / 'test-tools'
            root.mkdir()
            (root / 'package.json').write_text(json.dumps(
                dict(name='test-tools', main='index.js', type='module', version='1.0.0')))
            (root / 'index.js').write_text(FIXTURE)


def names(body):
    return {t['function']['name'] for t in body.get('tools', [])}


def run(trial, server):
    trial.fixture()
    with trial.acp() as client:
        def send(text, actions=()):
            server.calls.clear()
            server.tool_script = actions
            result = client.call('session/prompt', sessionId=client.session,
                                 prompt=[dict(type='text', text=text)])
            require(result['stopReason'] == 'end_turn', 'ACP did not finish')
            require(len(server.calls) == len(actions)+1, 'incorrect number of tool steps')
            return list(server.calls)
        baseline = names(send('hello')[0])
        require(FINDER in baseline and TARGET not in baseline, 'not filtered')
        blocked = send('hello', [(TARGET, {})])
        require('executed-'+TARGET not in json.dumps(blocked[-1]), 'undeclared tool ran')
        calls = send('hello', [(FINDER, dict(query=TARGET)), (TARGET, {})])
        require(TARGET not in names(calls[0]) and names(calls[1]) == baseline | {TARGET},
                'expected exactly one discovered tool')
        require('executed-'+TARGET in json.dumps(calls[-1]), 'native execution failed')
        require(TARGET in names(send('继续')[0]), 'follow-up lost target')
        require(names(send('hello')[0]) == baseline, 'previous tools leaked')
        complete = names(send('完整工具')[0])
        require(TARGET in complete and FINDER not in complete, 'explicit full list unavailable')
    server.tool_script = []
    trial.headless(cloud=True)
    cloud = names(server.calls[-1])
    require(FINDER not in cloud and TARGET in cloud, 'cloud catalog changed')
    print('PASS hidden call rejected, discovery, original execution, follow-up, reset, full list and cloud')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('package', type=Path)
    parser.add_argument('--cli', type=Path, default=CLI)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as root, MockServer() as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            test = RouterTrial(Path(root), args.cli.resolve(), server)
            test.install(args.package.resolve(strict=True))
            run(test, server)
        finally:
            server.shutdown()
