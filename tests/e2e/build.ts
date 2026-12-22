import { execFileSync } from 'node:child_process';

/** Builds the page once. Every worker then serves it from its own server (setup.ts). */
export default () => { execFileSync('bunx', ['--bun', 'vite', 'build', '--logLevel', 'warn', '--outDir', 'node_modules/.e2e'], { stdio: 'inherit' }); };
