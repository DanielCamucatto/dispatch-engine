// End-to-end assertions against a running release (see run.sh). Node 22, no dependencies.
//   node check.mjs <apiUrl> <providerUrl> <namespace> <release>
import { execFileSync } from 'node:child_process';

const [api, provider, ns, release] = process.argv.slice(2);
const CAMPAIGNS = 4;
const PER_CAMPAIGN = 5000;
const TOTAL = CAMPAIGNS * PER_CAMPAIGN;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function workerReplicas() {
  const out = execFileSync('kubectl', [
    '-n',
    ns,
    'get',
    'deploy',
    `${release}-dispatch-engine-worker`,
    '-o',
    'jsonpath={.status.readyReplicas}',
  ]);
  return Number(out.toString() || 0);
}

async function post(i) {
  const body = {
    name: `e2e ${i}`,
    channel: 'sms',
    content: { text: 'Hi {{name}}' },
    recipients: Array.from({ length: PER_CAMPAIGN }, (_, n) => ({
      to: `+5511${String(i)}${String(n).padStart(7, '0')}`,
      variables: { name: `User ${n}` },
    })),
  };
  const res = await fetch(`${api}/campaigns`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': `e2e-${Date.now()}-${i}` },
    body: JSON.stringify(body),
  });
  if (res.status !== 201) throw new Error(`POST /campaigns → ${res.status} ${await res.text()}`);
  return (await res.json()).id;
}

const ids = [];
for (let i = 0; i < CAMPAIGNS; i++) ids.push(await post(i));
log(`created ${CAMPAIGNS} campaigns, ${TOTAL} messages`);

let maxWorkers = 0;
const deadline = Date.now() + 10 * 60_000;
for (;;) {
  const counts = await Promise.all(
    ids.map(async (id) => (await (await fetch(`${api}/campaigns/${id}`)).json()).messages),
  );
  const sent = counts.reduce((sum, c) => sum + (c.sent ?? 0), 0);
  const failed = counts.reduce((sum, c) => sum + (c.failed ?? 0), 0);
  maxWorkers = Math.max(maxWorkers, workerReplicas());
  log(`sent ${sent}/${TOTAL}, failed ${failed}, workers ready ${workerReplicas()} (max ${maxWorkers})`);
  if (failed > 0) throw new Error(`${failed} messages failed`);
  if (sent === TOTAL) break;
  if (Date.now() > deadline) throw new Error('timed out waiting for every message to be sent');
  await sleep(5000);
}

const stats = (await (await fetch(`${provider}/admin/stats`)).json())['sms-alpha'] ?? {};
log('provider stats', JSON.stringify(stats));
const failures = [];
if (stats.uniqueSent !== TOTAL) failures.push(`provider saw ${stats.uniqueSent} unique messages, expected ${TOTAL}`);
if (stats.sent !== TOTAL) failures.push(`provider sent ${stats.sent} times, expected ${TOTAL} (no duplicates)`);
if (maxWorkers < 2) failures.push(`workers never scaled out (max ready replicas ${maxWorkers})`);
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
log(`✓ ${TOTAL} messages sent exactly once; workers scaled to ${maxWorkers}`);
