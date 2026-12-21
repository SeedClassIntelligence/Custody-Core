// Trusted owner side. Fixed Google project and region.

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,writeFile,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

const exec = promisify(execFile);
export async function cloud(...words) {
  words.push('--project=custody-core','--quiet','--format=json');
  const account=process.env.PHANTOM_GOOGLE_ACCOUNT;
  if (!account || !/^[a-z0-9._+-]+@[a-z0-9.-]+$/i.test(account)) throw Error('Missing owner identity');
  if (words.some(arg=>!/^[a-zA-Z0-9._/=,-]+$/.test(arg))) throw Error('Invalid mailbox arguments');
  const system = {};
  for (const key of ['SystemRoot','WINDIR','APPDATA','LOCALAPPDATA','USERPROFILE','HOME','PATH','PATHEXT','TEMP','TMP','LANG'])
    if (process.env[key]) system[key] = process.env[key];
  const options = {timeout:120000,maxBuffer:128*1024,windowsHide:true,
    env:{...system,CLOUDSDK_CORE_ACCOUNT:account,CLOUDSDK_CORE_LOG_HTTP:'false',
      CLOUDSDK_CORE_DISABLE_USAGE_REPORTING:'true',CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK:'true'}};
  try {
    let file='gcloud', argv=words;
    if (process.platform==='win32') {
      const sdk=join(process.env.LOCALAPPDATA,'Google','Cloud SDK','google-cloud-sdk','bin','gcloud.cmd');
      if (/["%&!^|<>\r\n]/.test(sdk)) throw Error();
      file=join(process.env.SystemRoot,'System32','cmd.exe');
      argv=['/d','/s','/c','""'+sdk+'" '+words.join(' ')+'"'];
      options.windowsVerbatimArguments=true;
    }
    const {stdout}=await exec(file,argv,options);
    if (['create','delete','add-metadata'].includes(words[2]) || (words[2]==='subnets' && ['create','delete'].includes(words[3]))) return;
    return JSON.parse(stdout||'null');
  } catch (error) {
    // A new guest has no namespace until its first PUT, even when RUNNING.
    if (words[2]==='get-guest-attributes' && /HTTPError 404:.*Guest Attribute/i.test(error.stderr??'')) return [];
    throw Error('Google operation failed at '+words.slice(0,3).join(' '));
  }
}

export async function mailbox(name){
  const account = process.env.PHANTOM_GOOGLE_ACCOUNT;
  if (!account || !/^cc-phantom-[a-f0-9]{12}$/.test(name) || !/^[a-z0-9._+-]+@[a-z0-9.-]+$/i.test(account))
    throw Error('Specify the temporary VM name and an existing owner account');
  const dir = '.tools/phantom-google/'+name;
  const compute=(action,...args)=>cloud('compute','instances',action,name,'--zone=us-central1-a',...args);
  async function checkVM() {
    const vm = await compute('describe');
    const nic = vm.networkInterfaces?.[0];
    const meta = Object.fromEntries((vm.metadata?.items??[]).map(x=>[x.key,x.value]));
    if (vm.name!==name || !/^[0-9]{1,22}$/.test(vm.id) || vm.status!=='RUNNING' ||
        (vm.serviceAccounts?.length??0)!==0 || vm.networkInterfaces?.length!==1 ||
        !nic.network.endsWith('/projects/custody-core/global/networks/'+name) || nic.accessConfigs?.length ||
        nic.ipv6AccessConfigs?.length || vm.canIpForward ||
        meta['block-project-ssh-keys']!=='true' || meta['enable-guest-attributes']!=='true' ||
        vm.scheduling?.instanceTerminationAction!=='DELETE' ||
        !(Number(vm.scheduling.maxRunDuration?.seconds)>0 && Number(vm.scheduling.maxRunDuration.seconds)<=900) ||
        vm.disks?.length!==1 || !vm.disks[0].boot || !vm.disks[0].autoDelete)
      throw Error('Unexpected VM configuration');
    return {name,id:String(vm.id),zone:'us-central1-a',serviceAccounts:[],externalAddresses:[],
      network:name,termination:vm.scheduling.instanceTerminationAction,
      maxSeconds:Number(vm.scheduling.maxRunDuration.seconds),bootDiskAutoDelete:true};
  }
  await mkdir(dir,{recursive:true});
  const machine = await checkVM();
  const source = name+'/'+machine.id;
  const transport = {
    source,
    async send(stage,message) {
      const path = dir+'/'+stage+'.json';
      await writeFile(path,JSON.stringify(message),{flag:'wx',mode:0o600});
      try {
        await compute('add-metadata','--metadata-from-file=phantom-'+stage+'='+path);
      } finally { await unlink(path); }
    },
    async take(stage,stopped=()=>false) {
      const deadline=Date.now()+105000;
      while (Date.now()<deadline) {
        if (stopped()) return null;
        const rows=await compute('get-guest-attributes','--query-path=phantom/');
        const items = Array.isArray(rows)? rows : rows?.queryValue?.items;
        const item=items?.find(row=>row.namespace==='phantom' && row.key===stage);
        if (item) {
          if (typeof item.value!=='string' || item.value.length>4096) throw Error('Bad guest input');
          if ((await checkVM()).id!==machine.id) throw Error('Worker changed');
          return {source,message:JSON.parse(item.value)};
        }
        await wait(2500);
      }
      throw Error('Guest did not report '+stage);
    }
  };
  return {machine,transport,dir};
}
