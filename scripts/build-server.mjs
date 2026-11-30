import { build } from 'esbuild';

/**
 * Bundling backend TypeScript menjadi satu file JS per entri.
 * Dipakai untuk deployment ke perangkat ARM (HG680P/Armbian) yang tidak perlu
 * npm install / tsx di perangkat — cukup Node 20 + file hasil build.
 */
await build({
  entryPoints: ['server/src/index.ts', 'server/src/migrate.ts'],
  outdir: 'dist-server',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: ['node20'],
  packages: 'bundle',
  outExtension: { '.js': '.cjs' },
  logLevel: 'info',
});
