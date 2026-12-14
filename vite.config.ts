import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig(({ command }) => ({
  resolve:
    command === 'serve'
      ? {
          alias: [
            {
              // In dev mode, load live TypeScript source directly with instant HMR
              find: '../dist/venny.esm.js',
              replacement: resolve(__dirname, 'src/index.ts'),
            },
          ],
        }
      : undefined,
  server: {
    open: '/demo/',
  },
  plugins: [
    {
      name: 'redirect-root-to-demo',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url === '/' || req.url === '/index.html') {
            res.statusCode = 302;
            res.setHeader('Location', '/demo/');
            res.end();
            return;
          }
          next();
        });
      },
    },
  ],
}));
