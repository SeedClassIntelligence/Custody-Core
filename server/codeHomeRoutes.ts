import express from 'express';
import { creatorOf } from './auth';
import { getDbPool, insertEvent } from './db';
import { CodeHome, HomeError, homeError } from './codeHome';
import { declineReview, validateReview } from './promotion';

export const codeHomeRouter = express.Router({mergeParams:true});
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

codeHomeRouter.all('/:rid/code-home/:action', async (req,res)=>{
  const db=getDbPool();
  if(!db)return res.status(503).json({error:'Database not connected.'});
  const actor=creatorOf(res);
  if(actor.role!=='owner')return res.status(403).json({error:'Only the owner can use these controls.'});
  const project=String((req.params as any).id),repo=req.params.rid;
  if(!uuid.test(project)||!uuid.test(repo))return res.status(404).json({error:'No such repository.'});
  res.set('Cache-Control','no-store');
  const action=req.params.action;
  let home:CodeHome|undefined;
  let started=false;
  try {
    home=await CodeHome.open(db,actor.id,project,repo);
    if(req.method==='GET'){
      if(action==='status'){
        const s=await home.snapshot();
        const ci=await home.checks(s.sha,s.checks).catch(e=>({error:homeError(e).message}));
        return res.json({...s,ci});
      }
      if(action==='reviews')return res.json(await home.pulls());
      if(action==='review')return res.json(await home.inspect(Number(req.query.number)));
      if(action==='branches')return res.json(await home.branches());
      if(action==='access')return res.json(await home.access());
    }
    if(req.method!=='POST'||!req.is('application/json')||!['protect','auto-delete','clean','merge','reject','retry'].includes(action))
      throw new HomeError('Invalid Code Home request.',400);
    const b=req.body??{};
    if(!/^[a-f0-9]{40}$/.test(String(b.sha)) || typeof b.sha!=='string')throw new HomeError('Refresh to select a version.',400);
    if(action==='protect' && (typeof b.check?.name!=='string'||b.check.name.length>255||!Number.isSafeInteger(b.check.app)))throw new HomeError('Choose a test.',400);
    if(action==='clean' && (typeof b.name!=='string'||b.name.length>500||typeof b.archive!=='boolean'))throw new HomeError('Choose a branch and cleanup option.',400);
    if(['merge','reject'].includes(action)&&(!Number.isSafeInteger(b.number)||typeof b.base!=='string'||!/^[a-f0-9]{40}$/.test(b.base)))throw new HomeError('Choose a review.',400);
    await home.log('requested',{operation:action,sha:b.sha,number:Number.isSafeInteger(b.number)?b.number:undefined});
    started=true;
    if(action==='retry'){
      if(!Number.isSafeInteger(b.number)||b.number<1||!Number.isSafeInteger(b.job)||b.job<1)throw new HomeError('Choose a failed job.',400);
      return res.json(await home.retry(b.number,b.sha,b.job));
    }
    if(action==='protect')return res.json(await home.protect(b.sha,{name:b.check.name,app:b.check.app}));
    if(action==='auto-delete'){await home.autoDelete(b.sha);return res.json({enabled:true});}
    if(action==='clean')return res.json(await home.clean(b.name,b.sha,b.archive));
    let finish:((commit:string)=>Promise<unknown>)|undefined;
    const result=await home.decide({number:b.number,head:b.sha,base:b.base},action==='merge',async link=>{
      if(link.promotion)finish=await validateReview(db,actor.id,project,repo,link);
    });
    if(result.merged && result.commit){
      if(finish)await finish(result.commit);
      if(result.link?.restore)await insertEvent({
        project_id:project,actor_type:'creator',actor_id:actor.id,action:'repository.restored',subject_type:'repository',subject_id:repo,
        payload:{repository:home.t.full_name,restored_commit:result.link.restore,previous_head:b.base,new_head:result.commit,number:b.number}
      });
    }else if(result.link?.promotion){
      await declineReview(db,actor.id,project,repo,result.link);
    }
    return res.json(result);
  }catch(e){
    const problem=homeError(e);
    if(started && home) {
      try{await home.log('not_confirmed',{operation:action,reason:problem.message});}
      catch {return res.status(500).json({error:'Could not record this result. Refresh and verify the repository before retrying.'});}
    }
    return res.status(problem.status).json({error:problem.message});
  }
});
