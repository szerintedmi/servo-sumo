import { defineConfig } from 'vite';

export default defineConfig({
  // Emscripten finds its .wasm next to the module, which pre-bundling would break.
  optimizeDeps: { exclude: ['@mujoco/mujoco'], include: ['three', 'three/addons/controls/OrbitControls.js'] },
  worker: { format: 'es' },
  // `bun run dev:server` next to `bun run dev`.
  server: { proxy: { '/api': 'http://localhost:8790', '/auth': 'http://localhost:8790' } },
  build: { target: 'es2023', chunkSizeWarningLimit: 900 },
});
