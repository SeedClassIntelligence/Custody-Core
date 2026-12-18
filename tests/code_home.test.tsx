// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodeHomePanel } from '../src/components/CodeHomePanel';
import { authFetch } from '../src/auth/supabase';

vi.mock('../src/auth/supabase',()=>({authFetch:vi.fn()}));
const project={id:'p',repositories:[{id:'r',github_repo_id:'1',full_name:'example/shop'}]} as any;
const head='c'.repeat(40),base='b'.repeat(40);
function harness(){
  const requests:Array<{url:string;body:any}>=[];
  let failed=true,verified=false,merged=false;
  const ok={name:'test',app:15368,state:'success',actions:true};
  vi.mocked(authFetch).mockImplementation(async(url,init)=>{
    const route=url.split('code-home/')[1];
    if(init?.body)requests.push({url:route,body:JSON.parse(String(init.body))});
    let data:any;
    switch(route){
      case 'status':data={verified,requiresPR:verified,force:verified,deletion:verified,checks:verified?[ok]:[],branch:'main',sha:base,ci:{state:'passed',results:[ok],missing:[]}};break;
      case 'protect': verified=true;data={verified};break;
      case 'reviews':data=merged?[]:[{number:7,title:'Fix the checkout',base:'main',author:'dev'}];break;
      case 'review?number=7':data={number:7,title:'Fix the checkout',head,base,author:'dev',files:[{name:'cart.ts',added:2,removed:1,patch:'+ new price'}],blocks:failed?['Price check failed']:[],ci:{state:failed?'failed':'passed',results:failed?[{...ok,state:'failure'}]:[ok],missing:[]}};break;
      case 'merge':merged=true;data={merged,commit:head};break;
      case 'access':data=[{login:'alex',write:true,role:'maintain'}];break;
      case 'branches':data=[{name:'in-use',active:true,sha:head},{name:'draft',ahead:1,sha:head}];break;
      case 'clean':data={tag:'archive/draft'};break;
      default:throw new Error('Unexpected '+url);
    }
    return Response.json(data);
  });
  render(<CodeHomePanel project={project}/>);
  const user=userEvent.setup();
  const press=async(name:string|RegExp)=>user.click(await screen.findByRole('button',{name}));
  return {press,requests,pass:()=>{failed=false;}};
}
afterEach(()=>{cleanup();vi.resetAllMocks()});
describe('Owner controls in Code Home',()=>{
  it('shows exact protections before saving and verifies them after confirmation',async()=>{
    const {press,requests}=harness();
    await press(/Protect my code/);
    expect(requests).toHaveLength(0);
    await press('Require review and tests');
    expect(await screen.findByText(/Protection verified · main/)).toBeTruthy();
    expect(requests).toEqual([{url:'protect',body:{sha:base,check:{name:'test',app:15368}}}]);
  });
  it('explains a failed test, refreshes it and requires an explicit decision on the reviewed version',async()=>{
    const {press,pass,requests}=harness();
    await press('Review changes');await press(/Review #7/);
    expect((await screen.findByRole('button',{name:'Approve and merge'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Price check failed')).toBeTruthy();
    pass();await press(/Refresh/);
    await screen.findByText(/Checks passed/);
    await press('Approve and merge');
    expect(requests).toHaveLength(0);
    await press('Approve and merge');
    expect(await screen.findByText(/Merged and verified/)).toBeTruthy();
    await waitFor(()=>expect(requests).toEqual([{url:'merge',body:{number:7,sha:head,base}}]));
  });
  it('keeps active work, offers a verified archive and explains access',async()=>{
    const {press,requests}=harness();
    await press('Clean up');
    await screen.findByText('in-use');
    await press('Archive and remove');
    await press('Cancel');
    expect(requests).toHaveLength(0);
    await press('Archive and remove');await press('Archive and remove');
    await screen.findByText(/Verified archive/);
    expect(requests[0].body).toEqual({name:'draft',sha:head,archive:true});
    await press('Access');await screen.findByText(/Can submit code/);
  });
});
