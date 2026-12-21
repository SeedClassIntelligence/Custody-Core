// Local protocol check only. An empty environment is not machine isolation.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {exerciseWorker} from './exercise-worker.mjs';
import {readProject} from './owner.mjs';
import {mkdir,writeFile} from 'node:fs/promises';

const worker = spawn(process.platform==='win32'?'python':'python3',[
  '-I','-S',fileURLToPath(new URL('./worker.py',import.meta.url)),'--pipe'
],{env:{},windowsHide:true,stdio:['pipe','pipe','ignore']});
const exit = once(worker,'exit').catch(()=>[-1]);
worker.stdin.on('error',()=>worker.kill());
const lines = createInterface({input:worker.stdout})[Symbol.asyncIterator]();
const source = 'local pipe / same computer';
const timer = setTimeout(()=>worker.kill(),145_000);
try {
  const report = await exerciseWorker({
    source,
    async send(stage,data){ worker.stdin.write(JSON.stringify(data)+'\n'); },
    async take(stage){
      const {value} = await lines.next();
      if (!value || value.length>4096) throw Error('Missing or oversized worker message');
      const data = JSON.parse(value);
      if (data.stage!==stage) throw Error('Unexpected step');
      return {source,message:data.message};
    }
  }, readProject);
  if ((await exit)[0] !== 0) throw Error('Worker failed');
  const dir='.tools/phantom-google';
  await mkdir(dir,{recursive:true});
  await writeFile(dir+'/pipe.json',JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.table(report.events);
  console.log(source,report.workerReported);
} finally {
  clearTimeout(timer);
  worker.kill();
}
