import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Relative URLs let the build run from any folder, such as a GitHub Pages project.
export default defineConfig({ base: './', plugins: [react()] });
