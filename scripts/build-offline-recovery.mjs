import {build} from 'vite';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Produce one portable HTML file with no remote scripts, fonts, service or keys.
const root=fileURLToPath(new URL('../',import.meta.url));
const out=process.argv[2]??path.join(root,'dist','recover-files.html');
const result=await build({root,configFile:false,publicDir:false,build:{
  write:false,minify:true,lib:{entry:path.join(root,'src/utils/offlineRecovery.ts'),formats:['iife'],name:'CustodyRecovery'}
}});
const outputs=(Array.isArray(result)?result:[result]).flatMap(r=>r.output);
if(outputs.length!==1 || outputs[0].type!=='chunk') throw Error('Recovery must be a single offline file.');
const js=outputs[0].code.replace(/<\/script/gi,'<\\/script');
const page=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>Recover files · Custody Core</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#0e141a;color:#edf4f6;font:16px/1.55 system-ui}main{width:min(680px,92%);margin:6vh auto}
header,li,footer{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}header{border-bottom:1px solid #33424a;padding:12px 0;font-weight:700}
small{font-size:12px;color:#80e0cc;letter-spacing:.08em}h1{font-size:clamp(31px,5vw,46px);line-height:1.12;letter-spacing:-.04em;margin:36px 0 10px}p{color:#b8c6ce}
section{border:1px solid #384751;border-radius:18px;background:#172129;padding:22px;margin:24px 0}
input,button{font:inherit;padding:11px 14px;border:1px solid #52616c;border-radius:9px;color:inherit;background:#121a20}input{width:100%;margin:6px 0 16px}
button{cursor:pointer;font-size:14px;font-weight:650}button:hover{border-color:#a7f2df}button:disabled{opacity:.6}#open,li button{background:#9eedda;color:#122a27;border-color:transparent}
li{border-top:1px solid #35424a;padding:14px 0;overflow-wrap:anywhere}ul{padding:0}#status{color:#9eedda}label,aside{font-size:14px;color:#b7c7d3}
</style><main><header>Custody Core <small>OFFLINE RECOVERY</small></header>
<h1>Bring back your files</h1><p>Open a locked .ccfiles copy right here on your computer. Your files and passphrase stay in this browser. Git bundles use a separate recovery process.</p>
<section><label>Encrypted copy<input type="file" accept=".ccfiles" id="copy"></label>
<label>Passphrase<input type="password" id="pass" autocomplete="off"></label>
<footer><button id="open">Open my copy</button><button id="demo">Try two sample files</button></footer></section>
<p role="status" id="status"></p><ul id="items"></ul><footer id="controls"></footer>
<aside>Saved files are readable. Use a private folder. Close this tab to clear the open copy.</aside></main>
<script>${js}</script></html>`;
await fs.mkdir(path.dirname(out),{recursive:true});
await fs.writeFile(out,page);
