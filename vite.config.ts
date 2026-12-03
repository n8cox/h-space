import { defineConfig } from 'vite';

// `base: './'` keeps the build portable: dist/ works from any sub-path (e.g. GitHub Pages).
export default defineConfig({ base: './', server: { port: 5181 } });
