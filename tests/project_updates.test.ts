import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { streamProjectUpdates } from '../server/projectUpdates';

afterEach(() => vi.useRealTimers());

it('shares one subscription per project, sends revisions only and releases the last watcher', async () => {
  vi.useFakeTimers();
  let seq = 1;
  const query = vi.fn(async () => ({ rows: [{ seq, payload: 'private' }] }));
  const client = () => {
    const response = Object.assign(new EventEmitter(), {
      set: vi.fn(), flushHeaders: vi.fn(), write: vi.fn(), end: vi.fn(() => response.emit('close'))
    });
    streamProjectUpdates({ query } as any, 'project', response as any);
    return response;
  };
  const first = client();
  await vi.advanceTimersByTimeAsync(0);
  const second = client();
  expect(first.write.mock.calls).toEqual([['data: 1\n\n']]);
  expect(second.write.mock.calls).toEqual(first.write.mock.calls);
  await vi.advanceTimersByTimeAsync(1000);
  expect(query).toHaveBeenCalledTimes(2);
  expect(first.write).toHaveBeenCalledTimes(1);
  first.emit('close');
  seq = 5;
  await vi.advanceTimersByTimeAsync(1000);
  expect(second.write).toHaveBeenLastCalledWith('data: 5\n\n');
  expect(first.write).toHaveBeenCalledTimes(1);
  second.emit('close');
  await vi.advanceTimersByTimeAsync(30000);
  expect(query).toHaveBeenCalledTimes(3);
});

it('closes idle streams so normal access checks run again', async () => {
  vi.useFakeTimers();
  const response = Object.assign(new EventEmitter(), {
    set: vi.fn(), flushHeaders: vi.fn(), write: vi.fn(), end: vi.fn(() => response.emit('close'))
  });
  streamProjectUpdates({ query: async () => ({ rows: [] }) } as any, 'another-project', response as any);
  await vi.advanceTimersByTimeAsync(25000);
  expect(response.end).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
