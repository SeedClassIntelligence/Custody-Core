import { exercise } from './session.mjs';
import { readProject } from './owner.mjs';
import { render } from './report.mjs';
import { mkdir, writeFile } from 'node:fs/promises';

try {
  const report = await exercise(readProject);
  const dir = '.tools/phantom-google';
  await mkdir(dir,{recursive:true});
  const file = dir+'/'+report.runId+'.json';
  await writeFile(file, JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  const page = dir+'/'+report.runId+'.html';
  await writeFile(page, render(report),{flag:'wx',mode:0o600});
  console.table(report.events);
  console.log('Google project', report.providerReads[0]);
  console.log('Evidence', file);
  console.log('Open report', page);
} catch (e) {
  console.error('No verified result.', e.message);
  process.exitCode = 1;
}
