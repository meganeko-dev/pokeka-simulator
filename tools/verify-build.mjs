// 配信するHTMLと同じビルドの情報だけを埋め込む。ブランチ名・環境変数一覧は出力しない。
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const { VERCEL_ENV: env, VERCEL_GIT_COMMIT_SHA: sha, VERCEL_GIT_COMMIT_REF: ref } = process.env;
const commit = /^[a-f0-9]{40}$/.test(sha) ? sha : 'unknown';
const stage = env === 'preview' ? 'preview' : env === 'production' && ref === 'main' ? 'main' : 'unknown';
mkdirSync('dist',{recursive:true});
cpSync('js','dist/js',{recursive:true});
writeFileSync('dist/index.html',readFileSync('index.html','utf8').replace('<head>',
  '<head>\n<meta name="verify-build" content="'+stage+' '+commit+'">'));

// モデルCPUの遅延読み込み用。訓練スクリプトや対戦データは配信しない。
for (const file of [
  'ml/browser.mjs', 'ml/features.mjs', 'ml/model.mjs', 'ml/features2.mjs', 'ml/energy-pay.mjs',
  'ml/v2b.json', 'ml/m035.json', 'ml/d005-2.json',
  'decision-env/action-candidates.mjs', 'decision-env/effect-candidates.mjs',
  'decision-env/observation-core.mjs', 'decision-env/selection.mjs',
]) cpSync('tools/' + file, 'dist/tools/' + file);
