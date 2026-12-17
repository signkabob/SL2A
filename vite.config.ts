import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// ---------------------------------------------------------------------------
// GitHub Pages serves a project site from a SUBPATH:
//     https://<user>.github.io/<REPO_NAME>/
// so every asset URL must be prefixed with `/<REPO_NAME>/`.
//
// >>> CHANGE THIS if you fork / rename the repository. <<<
// It must match the repository name exactly (case-sensitive).
// For a user/org site (repo named <user>.github.io) use '/'.
// ---------------------------------------------------------------------------
const REPO_NAME = 'SL2A';

export default defineConfig({
  plugins: [react()],
  // Used for dev, preview AND build, so local URLs mirror production:
  //   npm run dev  ->  http://localhost:5173/SL2A/
  base: `/${REPO_NAME}/`,
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
});
