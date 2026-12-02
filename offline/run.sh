#!/usr/bin/env bash
set -euo pipefail

if [[ -e /work/build || -e /work/inputs || -e /project/dist || -e /project/lib || -e /project/node_modules ]]; then
  printf 'Offline test requires a fresh container without previous build outputs.\n' >&2
  exit 1
fi
mkdir -p /work /project/results
node /project/offline/network-check.mjs
mkdir /work/inputs
for file in sources.tar.gz emsdk.tar.gz manifest.json sdk-files.json; do
  ln -s "/opt/inputs/$file" "/work/inputs/$file"
done
tar --no-same-owner -xzf /opt/inputs/sources.tar.gz -C /work/inputs
tar --no-same-owner -xzf /opt/inputs/emsdk.tar.gz -C /work/inputs
cd /project
export npm_config_offline=true
npm ci --offline --ignore-scripts --no-audit --no-fund
export AXIOM_DIST_DIR=/project/dist
bash scripts/build-offline.sh /work/inputs /work/build
npm run check
npm test
npm run test:browser
npm run prepack
npm pack --ignore-scripts --json > results/pack.json
archive=$(node -p "require('./results/pack.json')[0].filename")
npm run test:package -- "./$archive"
cp /work/network.json /project/results/network.json
node -e 'let fs=require("node:fs"); fs.writeFileSync("results/offline-complete.json", JSON.stringify({completed:true,node:process.version,networkMode:"none",freshBuild:"/work/build",npmInstall:"offline",tests:["node","browser","package"]},null,2))'
printf 'OFFLINE_RESTORE_ACCEPTED\n'
