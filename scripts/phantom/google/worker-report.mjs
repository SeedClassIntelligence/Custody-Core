import {readFile,writeFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';

const file=process.argv[2];
const r=JSON.parse(await readFile(file,'utf8'));
const vm=r.machine;
const html=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const labels=['Read the Google project','Kill the assistant’s Phantom Key','Repeat the original request',
  'Release a queued read','Try a fresh read','Request a replacement key','Claim the owner’s identity',
  'Check the owner can still read','Retire the owner’s test key'];
const expected=['allowed','revoked','blocked','blocked','blocked','refused','refused','allowed','revoked'];
if (!isDeepStrictEqual(r.events.map(e=>e.result),expected) || r.reads!==2 ||
    ![401,403].includes(r.workerReported.directStatus) || !isDeepStrictEqual(r.first,r.control) ||
    r.boundary.googleConfigReadable!==false || r.boundary.canLaunchProcesses!==false ||
    (vm && (!r.workerReported.root || vm.externalAddresses.length || vm.serviceAccounts.length)))
  throw Error('Incomplete report');
const rows=r.events.map((event,i)=>`<li><time>${html(event.at.slice(11,23))}</time>
  <span>${labels[i]}</span><strong class="${expected[i]}">${expected[i]}</strong></li>`).join('');
const details=(title,data)=>`<details><summary>${title}</summary><pre>${html(JSON.stringify(data,null,2))}</pre></details>`;
const headline=vm?'The isolated worker lost access.':'The key stopped working. This PC still has Google access.';
const limit=vm?'The worker ran with administrator privileges on a separate VM without a Google service account or public address. The owner PC still needs to be trusted.':
  'Both processes used this Windows PC. Its existing Google sign-ins can still be used outside Custody. A separate machine test is pending.';
const result=`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Custody Core · Access after revocation</title><style>
*{box-sizing:border-box}body{margin:auto;width:min(96%,880px);font:16px/1.45 "Segoe UI",system-ui,sans-serif;color:#153745;background:#f3f6f7;padding:12px}header,li{display:flex;align-items:center;gap:15px}header{margin:8px 0 18px;font-weight:700}header small,strong{margin-left:auto}
article,section,details,aside{background:white;border:1px solid #dae5e7;padding:18px 24px;margin-bottom:14px;border-radius:14px}
article{background:#113440;color:white}article small{font-weight:bold;letter-spacing:1.5px;color:#90ead0}
h1{font-size:clamp(25px,4vw,34px);letter-spacing:-.7px;line-height:1.17;margin:8px 0}h2{font-size:18px;margin:0 0 8px}
p{margin:5px 0}ol{padding:0;margin:0}li{padding:8px 0;border-top:1px solid #e4edef}time,pre{font:13px/1.5 Consolas,monospace;color:#526674}
strong{font-size:13px;background:#fee9e5;color:#9a3328;padding:3px 9px;border-radius:6px}.allowed{background:#d5f4e6;color:#09654e}.revoked{color:#274e80;background:#e1ecfa}
aside{background:#fff6e5;color:#683f09;border-color:#ecdcb8}summary{cursor:pointer;font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere}footer{color:#57717a;font-size:14px;margin:20px 0}
@media(max-width:560px){time{display:none}li{font-size:14px}section,article,aside,details{padding:15px}}
</style></head><body><header>Custody Core <small>${html(r.started.slice(0,10))} · UTC</small></header>
<article><small>PHANTOM KEYS &nbsp; / &nbsp; GOOGLE CLOUD</small><h1>${headline}</h1>
<p>Read-only test on <b>custody-core</b> &nbsp; · &nbsp; ${html(r.first.number)} &nbsp; · &nbsp; ${html(r.first.state)}</p></article>
<aside><b>Where the protection ends</b><p>${limit}</p></aside>
<section><h2>What the owner recorded</h2><ol>${rows}</ol></section>
<section><h2>Going straight to Google</h2><p>The worker reported HTTP ${r.workerReported.directStatus} when it asked Google for the project without credentials after the kill. Google refused the request. A worker under someone else’s control could falsify its own report.</p>
<p>The owner recorded two successful Google project reads, one for the assistant before the kill and one separate owner check afterward. The assistant never received the owner’s Google credentials through this connection.</p></section>
${details('Inspect the worker environment', {source:r.source,machine:vm,workerReported:r.workerReported})}
${details('Inspect all '+r.inputs.length+' messages sent to the Custody policy process',r.inputs)}
${details('Inspect the policy permissions and audit', {boundary:r.boundary,audit:r.audit})}
<footer>Recorded test · The owner script triggered the kill automatically. Both grants ended. Revocation cannot erase information already delivered or cancel operations already accepted by Google.</footer></body></html>`;
await writeFile(file+'.html',result);
