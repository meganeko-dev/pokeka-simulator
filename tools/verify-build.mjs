// 配信するHTMLと同じビルドの情報だけを埋め込む。ブランチ名・環境変数一覧は出力しない。
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const { VERCEL_ENV: env, VERCEL_GIT_COMMIT_SHA: sha, VERCEL_GIT_COMMIT_REF: ref } = process.env;
const commit = /^[a-f0-9]{40}$/.test(sha) ? sha : 'unknown';
const stage = env === 'preview' ? 'preview' : env === 'production' && ref === 'main' ? 'main' : 'unknown';
mkdirSync('dist',{recursive:true});
cpSync('js','dist/js',{recursive:true});
writeFileSync('dist/index.html',readFileSync('index.html','utf8').replace('<head>',
  '<head>\n<meta name="verify-build" content="'+stage+' '+commit+'">'));
