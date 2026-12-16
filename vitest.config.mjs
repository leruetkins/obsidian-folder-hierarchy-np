import { fileURLToPath } from 'node:url';
export default {
  resolve: { alias: { obsidian: fileURLToPath(new URL('./tests/obsidian-mock.ts', import.meta.url)) } },
};
