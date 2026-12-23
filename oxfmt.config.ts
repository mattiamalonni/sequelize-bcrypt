import { defineConfig } from 'oxfmt';

export default defineConfig({
  printWidth: 100,
  singleQuote: true,
  sortPackageJson: false,
  ignorePatterns: ['dist/**'],
});
