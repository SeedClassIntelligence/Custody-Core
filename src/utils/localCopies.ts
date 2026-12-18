// Optional secondary copies on this browser. Only ciphertext and receipt metadata are stored.
export type Receipt={id:string; created:number; count:number; bytes:number};
type Copy=Receipt & {blob:Blob};
async function transact<T>(mode:IDBTransactionMode, run:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const open=indexedDB.open('custody-core.encrypted-files',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('copies',{keyPath:'id'});
    open.onsuccess=()=>resolve(open.result);
    open.onerror=()=>reject(open.error);
  });
  try {
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction('copies',mode);
      const request=run(tx.objectStore('copies'));
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error);
    });
  } finally {db.close();}
}
export function addCopy(copy:Copy){return transact('readwrite',s=>s.add(copy));}
export function getCopy(id:string):Promise<Copy|undefined>{return transact('readonly',s=>s.get(id));}
export function removeCopy(id:string){return transact('readwrite',s=>s.delete(id));}
export async function listCopies():Promise<Receipt[]>{
  const items:Copy[]=await transact('readonly',s=>s.getAll());
  return items.map(({id,count,created,bytes})=>({id,count,created,bytes})).sort((a,b)=>b.created-a.created);
}
