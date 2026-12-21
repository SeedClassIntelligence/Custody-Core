import {randomBytes} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {cloud} from './mailbox.mjs';

const zone='--zone=us-central1-a', region='--region=us-central1';
const call=(...args)=>cloud('compute',...args);
const same=(url,tail)=>url?.endsWith('/projects/custody-core/'+tail);

// Only this process chooses the name, image, attached files and network. No guest,
// browser or service payload is ever interpolated into a command or script.
export function environment() {
  const name='cc-phantom-'+randomBytes(6).toString('hex');
  const dir='.tools/phantom-google/'+name;
  const net='global/networks/'+name;
  let network=false, subnet=false, created=false, attempted=false;
  const status=async extra=>{
    await writeFile(dir+'/lifecycle.json',JSON.stringify({name,network,subnet,created,...extra},null,2));
  };
  return {name,dir,
    async provision(live) {
      await mkdir(dir,{recursive:true});
      const project=await call('project-info','describe');
      if (project.name!=='custody-core' || (project.commonInstanceMetadata?.items??[]).some(x=>
        !['enable-oslogin','block-project-ssh-keys','enable-oslogin-2fa','disable-legacy-endpoints'].includes(x.key)))
        throw Error('Check project metadata before creating an isolated machine');
      const worker=await readFile(new URL('./worker.py',import.meta.url),'utf8');
      await writeFile(dir+'/worker.py',worker.replaceAll('\r\n','\n'),{flag:'wx'});
      let files='startup-script='+dir+'/worker.py';
      // Optional owner-reviewed single-file Python assistant. Never execute it on the owner.
      {
        const source=await readFile(process.env.PHANTOM_AGENT_FILE || new URL("./status_agent.py",import.meta.url));
        if (!source.length || source.length>64000) throw Error('Invalid assistant bundle');
        await writeFile(dir+'/assistant.py',source,{flag:'wx',mode:0o600});
        files+=',assistant='+dir+'/assistant.py';
      }
      await live();
      attempted=true;
      await call('networks','create',name,'--subnet-mode=custom');
      network=true; await status({});
      await live();
      await call('networks','subnets','create',name,'--network='+name,region,
        '--range=10.244.221.0/28','--enable-private-ip-google-access');
      subnet=true; await status({});
      await live();
      await call('instances','create',name,zone,'--machine-type=e2-micro','--image-family=debian-12',
        '--image-project=debian-cloud','--boot-disk-size=10GB','--boot-disk-type=pd-standard',
        '--network='+name,'--subnet='+name,'--no-address','--no-service-account','--no-scopes',
        '--no-restart-on-failure','--max-run-duration=900s','--instance-termination-action=DELETE',
        '--metadata=enable-guest-attributes=true,block-project-ssh-keys=true,serial-port-enable=false',
        '--metadata-from-file='+files,'--labels=purpose=phantom-assistant');
      created=true; await status({});
      await live();
    },
    async cleanup() {
      if (!attempted) return;
      const list=async (...args)=>{
        const rows=await call(...args,'list','--filter=name='+name);
        if (!Array.isArray(rows) || rows.some(x=>x.name!==name)) throw Error('Unexpected resource');
        return rows;
      };
      const [vm]=await list('instances');
      if (vm) {
        if (!network || vm.labels?.purpose!=='phantom-assistant' || vm.disks?.length!==1 ||
            !vm.disks[0].autoDelete || !same(vm.disks[0].source,'zones/us-central1-a/disks/'+name) ||
            !same(vm.networkInterfaces?.[0]?.network,net)) throw Error('Resource changed');
        await call('instances','delete',name,zone);
      }
      created=false;
      const [sub]=await list('networks','subnets');
      if (sub) {
        if (!network || !same(sub.network,net)) throw Error('Network mismatch');
        await call('networks','subnets','delete',name,region);
      }
      subnet=false;
      if (network) await call('networks','delete',name);
      network=false;
      const remaining={};
      for (const path of [['instances'],['disks'],['networks','subnets'],['networks']])
        remaining[path.at(-1)]=(await list(...path)).length;
      await status({remaining,verifiedAt:new Date().toISOString()});
      if (Object.values(remaining).some(Boolean)) throw Error('Resource cleanup incomplete');
    }
  };
}
