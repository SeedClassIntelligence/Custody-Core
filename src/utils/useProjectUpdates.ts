import { useEffect, useState } from 'react';
import { authFetch } from '../auth/supabase';

// Fetch supports the bearer header. Never put the access token in a stream URL.
export function useProjectUpdates(projectId?: string) {
  const [revision, setRevision] = useState('');
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!projectId) return;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    let current: AbortController | undefined;
    let failures = 0;
    const connect = async () => {
      clearTimeout(retry);
      current?.abort();
      const request = current = new AbortController();
      const timeout = setTimeout(() => request.abort(), 35_000);
      let received = false;
      try {
        const response = await authFetch('/api/v1/projects/' + projectId + '/events/stream', { signal: request.signal });
        if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw Error();
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!request.signal.aborted) {
          const { value, done } = await reader.read();
          if (done || request.signal.aborted) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop()!;
          for (const frame of frames) {
            if (!/^data: \d+$/.test(frame)) continue;
            setRevision(projectId + '/' + frame.slice(6));
            setLive(true);
            received = true;
            failures = 0;
          }
        }
        if (!received || request.signal.aborted) throw Error();
      } catch {
        if (stopped || current !== request) return;
        setLive(false);
        // Refresh through the ordinary API even if a proxy cannot stream.
        setRevision('retry/' + Date.now());
        failures++;
      } finally {
        clearTimeout(timeout);
      }
      if (!stopped && current === request) retry = setTimeout(connect, failures ? Math.min(30000, 2000 * 2 ** failures) : 250);
    };
    const resume = () => { if (!document.hidden) void connect(); };
    setLive(false);
    void connect();
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      stopped = true;
      clearTimeout(retry);
      current?.abort();
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [projectId]);
  return { revision, live };
}
