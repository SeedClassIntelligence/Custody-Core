// @vitest-environment jsdom
import React from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {AuthGate} from '../src/auth/AuthGate';

const mock=vi.hoisted(()=>({getSession:vi.fn(),fetch:vi.fn(),subscribe:vi.fn()}));
vi.mock('../src/auth/supabase',()=>({
  supabase:{auth:{getSession:mock.getSession,onAuthStateChange:mock.subscribe}},
  initialLink:()=>null,recoveryUser:null,
  authFetch:mock.fetch
}));
const saved={user:{id:'test-owner',email:'owner@example.test'},access_token:'local-fixture'};
const session=(value:typeof saved|null)=>({data:{session:value},error:null});
const status=(verified:boolean)=>Response.json({verified,enrolled:true,needs_reset:false});
let notify:(event:string,session?:typeof saved|null)=>void;
const open=()=>render(<AuthGate>{auth=><div>Workspace for {auth.email}</div>}</AuthGate>);
beforeEach(()=>{
  mock.subscribe.mockImplementation(fn=>{notify=fn;return {data:{subscription:{unsubscribe:vi.fn()}}};});
  mock.getSession.mockResolvedValue(session(saved));
  mock.fetch.mockImplementation(async()=>status(true));
});
afterEach(()=>{cleanup();vi.resetAllMocks();});

it('recovers a saved session when the tab returns, checking the server first',async()=>{
  mock.getSession.mockResolvedValue(session(null));
  open();
  await screen.findByRole('heading',{name:'Sign in'});
  mock.getSession.mockResolvedValue(session(saved));
  fireEvent(window,new Event('focus'));
  await screen.findByText(/Workspace for/);
  expect(mock.fetch.mock.calls[0][0]).toBe('/api/v1/mfa/status');
});
it('refreshes an old code screen after another tab verifies the same login',async()=>{
  mock.fetch.mockResolvedValueOnce(status(false));
  open();
  await screen.findByRole('button',{name:'Verify'});
  expect(screen.queryByText(/Workspace for/)).toBeNull();
  act(()=>notify('TOKEN_REFRESHED',saved));
  await screen.findByText(/Workspace for/);
});
it('discards a delayed successful verification after sign-out',async()=>{
  let finish!:(response:Response)=>void;
  mock.fetch.mockImplementationOnce(()=>new Promise<Response>(done=>{finish=done;}));
  open();
  await waitFor(()=>expect(mock.fetch).toHaveBeenCalled());
  mock.getSession.mockResolvedValue(session(null));
  act(()=>notify('SIGNED_OUT',null));
  await act(async()=>{finish(status(true));});
  expect(screen.queryByText(/Workspace for/)).toBeNull();
  expect(screen.getByRole('heading',{name:'Sign in'})).toBeDefined();
});
it('offers a retry after a temporary session read failure',async()=>{
  mock.getSession.mockResolvedValueOnce({error:new Error('offline'),data:{session:null}});
  open();
  fireEvent.click(await screen.findByRole('button',{name:'Try again'}));
  await screen.findByText(/Workspace for/);
});
it('does not replace an authenticator when a status response is incomplete',async()=>{
  mock.fetch.mockResolvedValueOnce(Response.json({}));
  open();
  await screen.findByRole('alert');
  expect(mock.fetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Workspace for/)).toBeNull();
});
it('does not call Supabase from within its own sign-in callback',async()=>{
  mock.getSession.mockResolvedValue(session(null));
  open();
  await screen.findByRole('heading',{name:'Sign in'});
  const before=mock.getSession.mock.calls.length;
  mock.getSession.mockResolvedValue(session(saved));
  act(()=>notify('SIGNED_IN',saved));
  expect(mock.getSession.mock.calls.length).toBe(before);
  await screen.findByText(/Workspace for/);
});
it('explains when there is no saved sign-in without posting a password',async()=>{
  mock.getSession.mockResolvedValue(session(null));
  open();
  fireEvent.click(await screen.findByRole('button',{name:'Check for a saved sign-in'}));
  await screen.findByText(/no saved sign-in/);
  expect(mock.fetch).not.toHaveBeenCalled();
});
it('keeps a pending enrollment stable when focus returns',async()=>{
  mock.fetch.mockImplementation(async path=>path.endsWith('/status')
    ? Response.json({verified:false,enrolled:false,needs_reset:false})
    : Response.json({secret:'fixture',otpauth_uri:''}));
  open();
  await screen.findByRole('button',{name:'Confirm and continue'});
  fireEvent(window,new Event('focus'));
  await waitFor(()=>expect(mock.fetch.mock.calls.length).toBeGreaterThanOrEqual(3));
  expect(mock.fetch.mock.calls.filter(([path])=>path.endsWith('/enroll'))).toHaveLength(1);
});
it('applies the latest server decision when verification changes mid-request',async()=>{
  let finish!:(response:Response)=>void;
  mock.fetch.mockImplementationOnce(()=>new Promise<Response>(done=>{finish=done;}));
  open();
  await waitFor(()=>expect(mock.fetch).toHaveBeenCalled());
  act(()=>notify('TOKEN_REFRESHED',saved));
  await act(async()=>{finish(status(false));});
  await screen.findByText(/Workspace for/);
  expect(mock.fetch).toHaveBeenCalledTimes(2);
});
it('locks a stale dashboard when a resumed session still needs its code',async()=>{
  open();
  await screen.findByText(/Workspace for/);
  mock.fetch.mockResolvedValueOnce(status(false));
  fireEvent(window,new Event('pageshow'));
  await screen.findByRole('button',{name:'Verify'});
  expect(screen.queryByText(/Workspace for/)).toBeNull();
});
