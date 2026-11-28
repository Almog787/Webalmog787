import { defineConfig, type Plugin, type ResolvedConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { AssetPack, type AssetPackConfig } from '@assetpack/core';
import { pixiPipes } from '@assetpack/core/pixi';

function assetpackPlugin(): Plugin {
  const apConfig: AssetPackConfig = {
    entry: './raw-assets',
    pipes: [
      ...pixiPipes({
        cacheBust: true,
        resolutions: { default: 1 },
        texturePacker: {
          texturePacker: { nameStyle: 'short', removeFileExtension: true },
        },
        compression: { jpg: false, png: true, webp: true, avif: false },
        manifest: { output: 'manifest.json', createShortcuts: true, trimExtensions: true },
      }),
    ],
  };

  let mode: ResolvedConfig['command'];
  let ap: AssetPack | undefined;

  return {
    name: 'vite-plugin-assetpack',
    configResolved(resolvedConfig) {
      mode = resolvedConfig.command;
      if (!apConfig.output && resolvedConfig.publicDir) {
        const publicDir = resolvedConfig.publicDir.replace(process.cwd(), '');
        apConfig.output = `.${publicDir}/assets/`;
      }
    },
    async buildStart() {
      if (mode === 'serve') {
        if (!ap) {
          ap = new AssetPack(apConfig);
          await ap.run();
          void ap.watch();
        }
      } else {
        await new AssetPack(apConfig).run();
      }
    },
    async buildEnd() {
      if (ap) {
        await ap.stop();
        ap = undefined;
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [tailwindcss(), assetpackPlugin()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
