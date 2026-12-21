import { defineConfig } from 'vite';

export default defineConfig({
  // Emscripten finds its .wasm next to the module, which pre-bundling would break.
  optimizeDeps: { exclude: ['@mujoco/mujoco'], include: ['three', 'three/addons/controls/OrbitControls.js'] },
  worker: { format: 'es' },
  build: { target: 'es2023', chunkSizeWarningLimit: 900 },
});
