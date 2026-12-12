import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

/** A page that mounts the real screens with canned answers (mockSupabase.ts) instead of a login, for scripts/layout-check.ts. Not part of the app. */
export default defineConfig({
  root: path.resolve(__dirname),
  plugins: [react(), tailwindcss()],
  resolve: { alias: [{ find: /^(\.\.?\/)+auth\/supabase$/, replacement: path.resolve(__dirname, 'mockSupabase.ts') }] },
  server: { port: Number(process.env.LAYOUT_PORT || 5199), strictPort: true, fs: { allow: [path.resolve(__dirname, '..', '..')] } }
});
