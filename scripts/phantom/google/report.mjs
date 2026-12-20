// Offline report. No scripts, third-party assets, login, or provider callbacks.
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const pretty = obj => '<pre>'+esc(JSON.stringify(obj,null,2))+'</pre>';
export function render(r) {
  const rows = r.events.map(e=>'<li><time>'+esc(e.at.slice(11,23))+'</time><b>Key '+esc(e.device)+
    '</b><span>'+esc(e.action)+'</span><strong class="'+esc(e.result)+'">'+esc(e.result)+'</strong></li>').join('');
  const inputs = r.transcript.filter(row=>row.toCustody).map(row=>row.toCustody);
  const reads = r.providerReads;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Google Cloud · Phantom Key evidence</title>
<style>
*{box-sizing:border-box}body{margin:0;font:15px/1.5 "Segoe UI",system-ui,sans-serif;background:#f2f6f7;color:#142d39}
main,header>div{width:min(940px,93%);margin:auto}header{background:#fff;border-bottom:1px solid #d6e3e5}
header>div,li,.line{display:flex;align-items:center;gap:15px}header>div{height:62px;font-weight:700;font-size:17px}
small,time{font:12px/1.5 Consolas,monospace;color:#576c77}header small{margin-left:auto}
svg{width:29px}h1{letter-spacing:-1px;font-size:clamp(25px,4vw,36px);line-height:1.2;margin:10px 0}
h2{font-size:18px;margin:0 0 10px}p,ol{margin:0;padding:0}article,section,details{border-radius:15px;margin:16px 0;padding:22px 26px;background:white;border:1px solid #d8e4e7}
article{background:#102e39;color:white;margin-top:25px;border:none}article p{color:#d0e6eb}
label{color:#88f0cf;letter-spacing:1.3px;font-size:12px;font-weight:bold}
.line{margin-top:18px;border-top:1px solid #37535f;padding-top:16px;justify-content:space-between;flex-wrap:wrap}
.line span{color:#8ce8c7}li{padding:11px 0;border-top:1px solid #e5edee;font-size:14px}
li:last-child{padding-bottom:0}li strong{margin-left:auto;font-size:12px;border-radius:6px;padding:3px 10px;text-transform:capitalize}
.blocked{background:#ffeded;color:#a82f35}.revoked{background:#e7ecf0;color:#475567}.allowed{background:#def8ee;color:#0b6950}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}.cols section{margin:0;min-width:0}
section p,details p,footer{color:#45606c;font-size:14px}.cols h2{color:#086b59}
summary{cursor:pointer;font-weight:650}details p{margin-top:12px}pre{font:13px/1.5 Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;background:#f2f6f7;padding:12px;border-radius:8px}
footer{margin:22px 0 32px;overflow-wrap:anywhere}
@media(max-width:610px){.cols{grid-template-columns:1fr}li{display:grid;grid-template-columns:1fr auto;gap:3px 6px}time{grid-row:2;grid-column:2;text-align:right;font-size:11px}li span{grid-row:2}article,section,details{padding:16px}.line{gap:6px}header>div{gap:7px;font-size:15px}header small{font-size:11px}}
</style></head>
<body><header><div><svg viewBox="0 0 32 34" aria-hidden="true"><path fill="#12434b" d="M16 1 30 6v10Q30 28 16 33Q2 28 2 16V6z"/><path stroke="#94ffdb" stroke-width="3" fill="none" d="m9 16 5 5 9-10"/></svg>Custody Core<small>${esc(r.started.slice(0,10))} · UTC</small></div></header>
<main>
<article><label>PHANTOM KEYS &nbsp; / &nbsp; GOOGLE CLOUD</label>
<h1>Key A stopped. Key B still worked.</h1>
<p>Two real project reads, one before and one after revocation. Both attempts with the revoked key stopped before the Google CLI ran.</p>
<div class="line"><b>${esc(reads[0].project)} &nbsp; · &nbsp; ${esc(reads[0].number)}</b><span>● ${esc(reads[0].state)} &nbsp; · &nbsp; Read only</span></div></article>
<section><h2>What happened</h2><ol>${rows}</ol></section>
<div class="cols"><section><h2>What Custody received</h2><p>The policy process received ${inputs.length} messages with these fields across the run. <b>${esc(r.fields.join(', '))}</b>. The account field was an alias. No Google password, API key or access token appeared.</p></section>
<section><h2>What stayed with Google’s CLI</h2><p>The CLI used its existing sign-in. The separate Custody process could neither read the Google credential database nor launch the CLI. Both temporary grants were revoked. Your Google account remains connected.</p></section></div>
<details><summary>Inspect all ${inputs.length} messages sent to Custody</summary><p>Only the temporary grant identifiers have been replaced by grant-A and grant-B.</p>${pretty(inputs)}</details>
<details><summary>Inspect the separate process permissions and final audit</summary>${pretty(r.boundary)}${pretty(r.transcript.at(-1).fromCustody)}</details>
<details><summary>Compare the two Google Cloud results</summary><p>Filtered project details returned to the local owner connector. These results were kept out of the policy messages.</p>${pretty(reads)}</details>
<footer>Recorded local pilot · Two temporary grants under one Google identity. This tested the connector on this computer. It does not restrict other programs with direct Google access or establish isolation on a compromised machine.<br><small>Run ${esc(r.runId)}</small></footer>
</main></body></html>`;
}
