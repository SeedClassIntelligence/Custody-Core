import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {readAssignment} from '../src/components/FolderAssignments';
import {reviewFiles,sealFiles,unlockFiles,restoredFile,restoredZip} from '../src/utils/fileCustody';

function file(path:string,content:string|Uint8Array<ArrayBuffer>='') {
  const f=new File([content],path.split('/').pop()!);
  Object.defineProperty(f,'webkitRelativePath',{value:path});
  return f;
}
const pass='example long test string';
describe('local file custody',()=>{
  it('keeps SRT-1 state out of project copies and previews only limited assignment metadata',async()=>{
    const workspace=file('project/.srt1/workcells/task/workspace.json',JSON.stringify({
      workspace_kind:'workcell_browser_ide',queue_seed_id:'queue_1',workcell_id:'cell_1',
      allowed_paths:['one.py'],restricted_paths:['private'],launch_commands:['untrusted'],repo_path:'private'
    }));
    const review=reviewFiles([file('project/one.py'),workspace,file('project/.srt1/workcells/task/chat.jsonl')]);
    expect(review.entries.map(e=>e.path)).toEqual(['project/one.py']);
    expect(review.privateRecords).toBe(2);
    expect(review.workspaces).toEqual([workspace]);
    expect(await readAssignment(workspace)).toEqual({seed:'queue_1',cell:'cell_1',included:1,restricted:1});
    await expect(readAssignment(file('workspace.json','{}'))).rejects.toThrow();
  });
  it('saves one exact file from a locked folder without unpacking its neighbors',async()=>{
    const sealed=await sealFiles(reviewFiles([file('demo/a/name.txt','first'),file('demo/b/name.txt','second')]).entries,pass);
    const entries=await unlockFiles(sealed,pass);
    const one=restoredFile(entries,'demo/b/name.txt');
    expect(one.name).toBe('name.txt');
    expect(await one.blob.text()).toBe('second');
    expect(()=>restoredFile(entries,'../name.txt')).toThrow();
  });
  it('round trips nested paths, Unicode, binary and empty files through the downloaded archive and ZIP',async()=>{
    const fixtures=[file('My project/src/δ.txt','hello'),file('My project/image.png',new Uint8Array([255,0,6])),file('My project/data/empty')];
    const {entries}=reviewFiles(fixtures);
    const archive=await sealFiles(entries,pass);
    expect(await archive.text()).not.toContain('My project');
    const restored=await unlockFiles(new Blob([await archive.arrayBuffer()]),pass);
    const zip=await JSZip.loadAsync(await (await restoredZip(restored)).arrayBuffer(),{checkCRC32:true});
    expect(Object.keys(zip.files)).toEqual(fixtures.map(f=>f.webkitRelativePath));
    for(const f of fixtures)expect(await zip.file(f.webkitRelativePath)!.async('uint8array')).toEqual(new Uint8Array(await f.arrayBuffer()));
  });
  it('blocks bad passphrases and altered or truncated copies',async()=>{
    const source=reviewFiles([new File(['a document'],'notes.txt')]).entries;
    const blob=await sealFiles(source,pass);
    const bytes=new Uint8Array(await blob.arrayBuffer());
    const other=new Uint8Array(await (await sealFiles(source,pass)).arrayBuffer());
    expect(Array.from(other.slice(4,20))).not.toEqual(Array.from(bytes.slice(4,20)));
    expect(Array.from(other.slice(20,32))).not.toEqual(Array.from(bytes.slice(20,32)));
    await expect(unlockFiles(blob,pass+'!')).rejects.toThrow();
    await expect(unlockFiles(blob.slice(0,-1),pass)).rejects.toThrow();
    bytes[35]^=1;
    await expect(unlockFiles(new Blob([bytes]),pass)).rejects.toThrow();
    await expect(sealFiles(source,'short')).rejects.toThrow();
  });
  it('shows exclusions before reading contents',()=>{
    const {entries,excluded,generated}=reviewFiles(['app/index.ts','app/.env.local','app/.ssh/config','app/cert.pem','app/.git/config','app/node_modules/lib/index.js'].map(p=>file(p)));
    expect(entries.map(e=>e.path)).toEqual(['app/index.ts']);
    expect(excluded.length).toBe(3);
    expect(generated).toBe(2);
  });
  it('rejects unsafe, colliding, and oversize selections',()=>{
    for(const p of ['../escape','a/../b','a\\b','C:/windows','a/CON','foo./test','/root'])expect(()=>reviewFiles([file(p)])).toThrow();
    expect(()=>reviewFiles([file('A'),file('a')])).toThrow();
    expect(()=>reviewFiles([file('folder/path'),file('folder')])).toThrow();
    const large=file('large');
    Object.defineProperty(large,'size',{value:101*1024*1024});
    expect(()=>reviewFiles([large])).toThrow();
  });
});
