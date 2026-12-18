import JSZip from 'jszip';
// Portable, browser-only snapshots. No dependency on the server backup vault or its keys.
// CCF1 | 16 byte salt | 12 byte nonce | AES-GCM(manifest length, manifest, file bytes) | tag
const encoder = new TextEncoder();
const magic = encoder.encode('CCF1');
const maxFiles = 5000;
const maxBytes = 100 * 1024 * 1024;
const maxManifest = 4 * 1024 * 1024;
export const maxArchive = maxBytes + maxManifest + 52;
export const limits = 'Up to 5,000 files and 100 MB per copy.';
type Entry = {path:string; size:number};
type Source = Entry & {file:File};

function validPath(path:string) {
  return typeof path === 'string' && path.length <= 1024 && path.split('/').every(part =>
    part && part.length <= 255 && !/[. ]$/.test(part) &&
    !/^(?:con|aux|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) &&
    !/[\x00-\x1f<>:"\\|?*\u202a-\u202e\u2066-\u2069]/.test(part));
}
function validate(entries:Entry[]) {
  if (!Array.isArray(entries) || !entries.length || entries.length > maxFiles) throw Error(limits);
  let total=0;
  const names = new Set<string>();
  const directories = new Set<string>();
  for (const {path,size} of entries) {
    if (!validPath(path) || !Number.isSafeInteger(size) || size<0) throw Error('An unsafe filename or size was found. Rename it before continuing.');
    const name = path.normalize('NFC').toLowerCase();
    const parts = name.split('/');
    if (names.has(name) || directories.has(name)) throw Error('Some paths overlap. Choose the parent folder instead.');
    let parent='';
    for (const segment of parts.slice(0,-1)) {
      parent = parent ? parent+'/'+segment : segment;
      if(names.has(parent)) throw Error('A folder and file have conflicting names.');
      directories.add(parent);
    }
    names.add(name);
    total+=size;
    if (total>maxBytes) throw Error(limits);
  }
  return total;
}

export function reviewFiles(files:File[]) {
  const entries:Source[]=[];
  const excluded:string[]=[];
  const workspaces:File[]=[];
  let privateRecords=0;
  let generated=0;
  for (const file of files) {
    const path=file.webkitRelativePath || file.name;
    if (/(^|\/)\.srt1(\/|$)/i.test(path)) {
      privateRecords++;
      if (/^[^/]+\/\.srt1\/workcells\/[^/]+\/workspace\.json$/i.test(path)) workspaces.push(file);
    } else if (/(^|\/)(node_modules|\.git|\.next|\.cache|__pycache__|\.venv)(\/|$)/i.test(path)) {
      generated++;
    } else if (/(^|\/)(\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.pypirc|\.git-credentials|\.netrc|id_(rsa|dsa|ecdsa|ed25519).*|credentials(?:\.json)?|.*\.(pem|p12|pfx|key|ccfiles))(\/|$)/i.test(path)) {
      excluded.push(path);
    } else entries.push({file,path,size:file.size});
  }
  return {entries,excluded,generated,privateRecords,workspaces,bytes:entries.length ? validate(entries) : 0};
}

async function derive(pass:string, header:Uint8Array<ArrayBuffer>) {
  const base=await crypto.subtle.importKey('raw',encoder.encode(pass),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',salt:header.slice(4,20),iterations:600000,hash:'SHA-256'},
    base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
function cipher(header:Uint8Array<ArrayBuffer>){
  return {name:'AES-GCM',iv:header.slice(20),additionalData:header,tagLength:128};
}
export async function sealFiles(entries:Source[],pass:string) {
  if(pass.trim().length<16) throw Error('Use at least 16 characters.');
  const total=validate(entries);
  const index=encoder.encode(JSON.stringify(entries.map(({path,size})=>({path,size}))));
  if(index.length>maxManifest) throw Error('Too many long file names. Choose a smaller folder.');
  const header=crypto.getRandomValues(new Uint8Array(32));
  header.set(magic);
  const plain=new Uint8Array(4+index.length+total);
  new DataView(plain.buffer).setUint32(0,index.length);
  plain.set(index,4);
  let offset=4+index.length;
  try {
    for(const {file,size} of entries){
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(bytes.length!==size) throw Error('A file changed during copying. Select the folder again.');
      plain.set(bytes,offset);
      offset+=size;
    }
    const key=await derive(pass,header);
    const ciphertext=await crypto.subtle.encrypt(cipher(header),key,plain);
    return new Blob([header,ciphertext],{type:'application/octet-stream'});
  } finally {plain.fill(0);}
}
export async function unlockFiles(blob:Blob,pass:string){
  if(blob.size<52 || blob.size>maxArchive) throw Error('Choose a valid Custody Core .ccfiles copy.');
  const buffer=await blob.arrayBuffer();
  const header=new Uint8Array(buffer,0,32);
  if(magic.some((v,i)=>header[i]!==v)) throw Error('Choose a Custody Core .ccfiles copy.');
  const key=await derive(pass,header);
  const plain=await crypto.subtle.decrypt(cipher(header),key,new Uint8Array(buffer,32))
    .catch(()=>{throw Error('The passphrase is incorrect or this copy has changed. Nothing was restored.');});
  try {
    const len=new DataView(plain).getUint32(0);
    if(len>maxManifest || len+4>plain.byteLength) throw Error('Invalid index.');
    const entries:Entry[]=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(plain,4,len)));
    if(validate(entries)+len+4!==plain.byteLength) throw Error('Incomplete copy.');
    let offset=len+4;
    return entries.map(({path,size})=>{
      const data=new Uint8Array(plain.slice(offset,offset+size));
      offset+=size;
      return {path,size,data};
    });
  } finally {new Uint8Array(plain).fill(0);}
}

export function restoredFile(entries:Awaited<ReturnType<typeof unlockFiles>>,path:string) {
  validate(entries);
  const entry=entries.find(f=>f.path===path);
  if(!entry || entry.data.byteLength!==entry.size) throw Error('Choose a file in this verified copy.');
  return {name:entry.path.split('/').pop()!,blob:new Blob([entry.data],{type:'application/octet-stream'})};
}

export async function restoredZip(entries:Awaited<ReturnType<typeof unlockFiles>>) {
  validate(entries);

  const zip=new JSZip();
  for(const {path,data} of entries) zip.file(path,data,{createFolders:false});
  return zip.generateAsync({type:'blob',compression:'STORE'});
}
