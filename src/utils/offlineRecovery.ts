import {restoredFile, restoredZip, reviewFiles, sealFiles, unlockFiles} from './fileCustody';

const find=(id:string)=>document.getElementById(id)!;
const pass=find('pass') as HTMLInputElement;
const copy=find('copy') as HTMLInputElement;
const status=find('status');
const items=find('items');
const controls=find('controls');

function save(blob:Blob,name:string) {
  const a=document.createElement('a');
  a.download=name;
  a.href=URL.createObjectURL(blob);
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
function button(parent:HTMLElement,title:string,click:()=>void) {
  const b=document.createElement('button');
  b.textContent=title;
  b.onclick=click;
  parent.append(b);
}
function clear() {
  items.replaceChildren();
  controls.replaceChildren();
  status.textContent='';
}
async function open(sample:boolean) {
  clear();
  for(const el of document.querySelectorAll('button,input'))el.setAttribute('disabled','');
  status.textContent='Verifying the copy…';
  try {
    const secret=sample?'Sample files only.':pass.value;
    let file:Blob|undefined=copy.files?.[0];
    if(sample) {
      const fixtures=[new File(['Welcome back to your project.'],'welcome.txt'),new File(['This second file can stay in the backup.'],'notes.txt')];
      file=await sealFiles(reviewFiles(fixtures).entries,secret);
    }
    if(!file) throw Error('Choose a .ccfiles backup first.');
    const restored=await unlockFiles(file,secret);
    status.textContent=(sample?'Sample copy · ':'')+restored.length+' verified. Save one file or the whole folder.';
    for(const row of restored) {
      const li=document.createElement('li');
      li.textContent=row.path+' · '+row.size+' bytes';
      button(li,'Save this file',()=>{
        const one=restoredFile(restored,row.path);
        save(one.blob,one.name);
      });
      items.append(li);
    }
    button(controls,'Save all as ZIP',async()=>{
      try { save(await restoredZip(restored),'recovered.zip'); }
      catch { status.textContent='Could not prepare the ZIP. Try saving individual files.'; }
    });
    button(controls,'Close copy',()=>{clear();copy.value='';});
  } catch(err) {
    status.textContent=err instanceof Error?err.message:'Could not open the copy.';
  } finally {
    pass.value='';
    for(const el of document.querySelectorAll('button,input'))el.removeAttribute('disabled');
  }
}
copy.onchange=()=>{clear();pass.value='';};
find('demo').onclick=()=>open(true);
find('open').onclick=()=>open(false);
