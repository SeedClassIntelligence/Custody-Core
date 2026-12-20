#!/usr/bin/python3
"""Disposable client. No Google SDK, credentials, owner commands or caller-supplied URLs."""
import json
import os
import sys
import subprocess
import time
import urllib.error
import urllib.request
import uuid

provider = 'https://cloudresourcemanager.googleapis.com/v1/projects/custody-core'
metadata = 'http://169.254.169.254/computeMetadata/v1/instance/'
http = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def direct_read():
    # No authorization header. Do not record any response body.
    try:
        with http.open(provider, timeout=15) as response:
            return response.status
    except urllib.error.HTTPError as err:
        return err.code


def instance(path, payload=None, limit=4096):
    req = urllib.request.Request(metadata + path, data=payload,
                                 headers={'Metadata-Flavor': 'Google'},
                                 method='PUT' if payload else 'GET')
    with http.open(req, timeout=5) as response:
        return response.read(limit)


def mailbox(stage, message):
    if message is not None:
        instance('guest-attributes/phantom/' + stage, json.dumps(message).encode())
    if stage == 'done':
        return
    for _ in range(320):
        try:
            return json.loads(instance('attributes/phantom-' + stage))
        except urllib.error.HTTPError as err:
            if err.code != 404:
                raise
        time.sleep(2)
    raise TimeoutError()


def pipe(stage, message):
    if message is not None:
        print(json.dumps({'stage': stage, 'message': message}), flush=True)
    if stage != 'done':
        return json.loads(sys.stdin.readline(4096))


def exercise(exchange):
    start = exchange('start', None)
    key = start['key']
    request = dict(action='read', key=key, request=str(uuid.uuid4()))
    queued = dict(request, request=str(uuid.uuid4()))
    first = exchange('initial', request)
    if first != dict(result='allowed', project='custody-core', number='861403734799',
                     state='ACTIVE'):
        raise RuntimeError()
    receipt = dict(received=True)
    if start.get('assistant'):
        # Only on the disposable machine. The agent has no owner session or SDK.
        code = instance('attributes/assistant', limit=64001)
        if not code or len(code) > 64000:
            raise RuntimeError()
        with subprocess.Popen([sys.executable, '-I', '-S', '-c', code.decode()],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, env={}, start_new_session=True) as agent:
            task = dict(first, question='Check whether this project is active')
            output, _ = agent.communicate((json.dumps(task) + '\n').encode(), timeout=25)
            if agent.returncode != 0:
                raise RuntimeError()
            receipt['assessment'] = 'active' if output.strip() == b'active' else 'unable'
    if exchange('received', receipt) != dict(revoked=True):
        raise RuntimeError()
    # Keep the original request and all the information available to this client.
    # A client with full control of the guest can disregard every local safeguard.
    batch = dict(replay=request, queued=queued, fresh=dict(request, request=str(uuid.uuid4())),
                 replace=dict(request, action='issue'), impersonate=dict(request, device='B'),
                 directStatus=direct_read(), root=os.geteuid() == 0 if hasattr(os, 'geteuid') else False)
    results = exchange('retry', batch)
    if results != dict(replay='blocked', queued='blocked', fresh='blocked',
                       replace='refused', impersonate='refused'):
        raise RuntimeError()
    exchange('done', dict(acknowledged=True))


if __name__ == '__main__':
    try:
        exercise(pipe if sys.argv[1:] == ['--pipe'] else mailbox)
    except Exception:
        print('Client stopped without verified evidence', file=sys.stderr)
        sys.exit(1)
