import fs from 'node:fs';

const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const tauri = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8')).version;
const cargo = fs.readFileSync('src-tauri/Cargo.toml', 'utf8').match(/^version = "([^"]+)"/m)?.[1];
if (version !== tauri || version !== cargo)
  throw new Error('Package, Tauri and Cargo versions must match.');
if (process.env.REPLACE_LATEST === 'true') {
  if (process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('Rebuild from main only.');
} else if (process.env.GITHUB_REF_NAME && process.env.GITHUB_REF_NAME !== `v${version}`) {
  throw new Error(`Build releases from tag v${version}, not a branch.`);
}
console.log(`Release version verified: v${version}`);
