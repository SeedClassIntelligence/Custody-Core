// @vitest-environment jsdom
import React from 'react';
import {it,expect,vi,afterEach} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {IsolatedPanel} from '../src/components/IsolatedPanel';

const send=vi.hoisted(()=>vi.fn());
vi.mock('../src/auth/supabase',()=>({authFetch:send}));
afterEach(()=>{cleanup();send.mockReset();});

it('sends the selected session ID and shows the kill separately from removal',async()=>{
  const now=new Date().toISOString();
  const running={id:'run-1',phase:'running',machine:'worker',expires_at:now,revoked_at:null,events:[]};
  const stopped={...running,revoked_at:now,events:[{name:'killed',at:now}]};
  const response=(environment:unknown)=>new Response(JSON.stringify({enabled:true,environment}));
  let killed=false;
  send.mockImplementation(async(path,init)=>{
    if(init.method==='POST'){
      expect(path).toBe('/api/v1/projects/p/isolated/run-1/kill');
      killed=true;
    }
    return response(killed?stopped:running);
  });
  render(<IsolatedPanel project="p"/>);
  fireEvent.click(await screen.findByText('Kill Phantom Key'));
  expect(await screen.findByText('Killed')).toBeDefined();
  expect(screen.getByText('Running')).toBeDefined();
  expect(screen.queryByText('Start isolated assistant')).toBeNull();
  cleanup();
  render(<IsolatedPanel project="p"/>);
  expect(await screen.findByText('Killed')).toBeDefined();
  expect(screen.queryByText('Kill Phantom Key')).toBeNull();
});
it('never shows a confirmed kill on connection failure',async()=>{
  send.mockImplementation(async(_path,init)=>{
    if (init.method==='POST') throw Error('offline');
    return new Response(JSON.stringify({enabled:true,environment:{
      id:'run-1',phase:'running',expires_at:new Date().toISOString(),events:[]
    }}));
  });
  render(<IsolatedPanel project="p"/>);
  fireEvent.click(await screen.findByText('Kill Phantom Key'));
  expect(await screen.findByText('Unconfirmed')).toBeDefined();
  expect(screen.getByText('Kill Phantom Key')).toBeDefined();
  expect(screen.queryByText('Killed')).toBeNull();
});
