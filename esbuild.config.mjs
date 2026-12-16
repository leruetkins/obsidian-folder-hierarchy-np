import esbuild from 'esbuild';
import process from 'node:process';

const production = process.argv[2] === 'production';

await esbuild.build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: ['obsidian', 'electron', '@codemirror/autocomplete', '@codemirror/collab', '@codemirror/commands', '@codemirror/language', '@codemirror/lint', '@codemirror/search', '@codemirror/state', '@codemirror/view', '@lezer/common', '@lezer/highlight'],
  format: 'cjs',
  target: 'es2022',
  sourcemap: production ? false : 'inline',
  treeShaking: true,
  logLevel: 'info',
  outfile: 'main.js'
});
