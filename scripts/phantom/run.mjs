// Owner-side test harness. Only Gate talks to the separate Custody policy process.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export class Gate {
  wire = [];
  constructor(mode = 'simulation') {
    const file = fileURLToPath(new URL('./gate.mjs', import.meta.url));
    const args = ['--permission', '--allow-fs-read='+file, file];
    if (mode === 'google-project-read') args.push('--google-project-read');
    this.child = spawn(process.execPath, args, {
      env: {}, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
    });
    this.lines = createInterface({ input: this.child.stdout })[Symbol.asyncIterator]();
    this.child.on('error', () => this.close());
    this.child.stdin.on('error', () => this.close());
  }
  // The harness deliberately serializes calls, including retries, on one pipe.
  async send(message) {
    const line = JSON.stringify(message);
    this.wire.push({ toCustody: line });
    if (!this.child.stdin.writable) throw Error('Gate unavailable');
    this.child.stdin.write(line + '\n');
    const answer = await this.lines.next();
    if (answer.done) throw Error('Gate unavailable');
    this.wire.push({ fromCustody: answer.value });
    return JSON.parse(answer.value);
  }
  close() {
    if (!this.child.killed) this.child.kill();
  }
}

export function checkBoundary(data, markers) {
  const bytes = JSON.stringify(data);
  return markers.filter(marker => bytes.includes(marker)).length;
}

const secret = () => 'fake-provider-' + randomBytes(32).toString('hex');
const accounts = { Laptop: 'Studio', Desktop: 'Business' };

// This fake provider requires a matching bearer value. Audit every arrival,
// including an unsuccessful one, so a rejected call cannot masquerade as no call.
function provider() {
  const keys = new Map();
  const arrivals = [];
  return {
    arrivals,
    issue(account) {
      const key = secret();
      keys.set(account, key);
      return key;
    },
    request(account, key, prompt) {
      const accepted = keys.has(account) && keys.get(account) === key && !!prompt;
      arrivals.push({ account, accepted });
      if (!accepted) throw Error('Provider rejected the call');
    },
    valid(account, key) { return keys.has(account) && keys.get(account) === key; }
  };
}

export async function startRun() {
  const gate = new Gate();
  const id = randomUUID();
  const events = [];
  const started = Date.now();
  const log = (device, label, outcome) => events.push({ device, label, outcome, elapsed: Date.now()-started });
  const bindings = {};
  let finished = false;
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const watchdog = setTimeout(() => gate.close(), 10_000);
  watchdog.unref();
  try {
    for (const device of Object.keys(accounts)) {
      const account = accounts[device];
      const { grant } = await gate.send({ action: 'issue', device, account });
      if (!grant) throw Error('Missing grant');
      bindings[device] = { device, account, grant };
    }
    // Create canaries only after the gate has started. Keep old values for the leak check.
    const mock = provider();
    const keys = { Laptop: mock.issue('Studio'), Desktop: mock.issue('Business') };
    const markers = Object.values(keys);
    const prompt = 'private-demo-' + randomUUID();
    const agent = [];
    async function check(device) {
      const reply = await gate.send({ action: 'check', ...bindings[device], request: randomUUID() });
      return reply.result;
    }
    async function dispatch(device, label) {
      const decision = await check(device);
      if (decision === 'allowed') mock.request(accounts[device], keys[device], prompt);
      agent.push({ device, grant: bindings[device].grant, result: decision });
      log(device, label, decision);
      return decision;
    }
    function report(phase) {
      const data = { id, started, phase, events, arrivals: mock.arrivals, wire: gate.wire, agent };
      const gateHits = checkBoundary(gate.wire, markers);
      const promptHits = checkBoundary(gate.wire, [prompt]);
      const reportHits = checkBoundary(data, markers.concat(prompt));
      const detectorOK = markers.every(key => checkBoundary({ test: key }, markers) === 1);
      if (gateHits || promptHits || reportHits || !detectorOK) throw Error('Boundary check failed');
      // Never return a contaminated transcript, even on a failing run.
      return structuredClone({ ...data, proof: { keys: markers.length, gateHits, promptHits, reportHits, detectorOK } });
    }
    for (const device of Object.keys(accounts)) {
      if (await dispatch(device, 'First request') !== 'allowed') throw Error('Initial access failed');
    }
    // The original request starts with permission. Its continuation MUST check again.
    if (await check('Laptop') !== 'allowed') throw Error('Renewal cannot start');
    const pending = (async () => {
      log('Laptop', 'Renewal started · one request waiting', 'pending');
      await barrier;
      keys.Laptop = mock.issue('Studio');
      markers.push(keys.Laptop);
      if (!mock.valid('Studio', keys.Laptop) || mock.valid('Studio', markers[0])) throw Error('Rotation failed');
      log('Laptop', 'Provider issued a fresh key', 'renewed');
      return dispatch('Laptop', 'Waiting request resumed');
    })();
    clearTimeout(watchdog);
    return {
      initial: report('renewing'),
      close: () => gate.close(),
      async finish(kill) {
        if (finished) throw Error('Run already ended');
        finished = true;
        const timeout = setTimeout(() => gate.close(), 10_000);
        try {
          if (kill) {
            const reply = await gate.send({ action: 'kill', ...bindings.Laptop });
            if (reply.result !== 'revoked') throw Error('Revocation not confirmed');
            log('Laptop', 'Owner killed access', reply.result);
          } else log('Laptop', 'Owner kept access', 'kept');
          const before = mock.arrivals.length;
          // Only resume once the revocation has been acknowledged by the other process.
          release();
          const resumed = await pending;
          const retry = await dispatch('Laptop', 'New attempt after renewal');
          const after = mock.arrivals.length;
          const desktop = await dispatch('Desktop', 'Independent request');
          const snapshot = await gate.send({ action: 'inspect' });
          const expected = kill ? 'blocked' : 'allowed';
          if (resumed !== expected || retry !== expected || desktop !== 'allowed' ||
              after-before !== (kill ? 0 : 2) || mock.arrivals.length !== after+1 ||
              snapshot.audit.filter(e => e.result === 'blocked').length !== (kill ? 2 : 0) ||
              snapshot.grants.find(g => g.device === 'Laptop')?.revoked !== kill ||
              snapshot.grants.find(g => g.device === 'Desktop')?.revoked !== false)
            throw Error('Unexpected outcome');
          return report(kill ? 'killed' : 'kept');
        } finally { clearTimeout(timeout); gate.close(); }
      }
    };
  } catch (error) { clearTimeout(watchdog); gate.close(); throw error; }
}
