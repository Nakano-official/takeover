/**
 * 開いている PR に、その PR のデモのリンクをコメントで知らせる（issue #120・PR #140）
 *
 *     GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo node tools/demo-site/comment-prs.js 結果.json https://…/takeover/
 *
 * 結果.json は build-all.js --assemble が書く [{ "number": 140, "sha": "…", "ok": true }, …]。
 * .github/workflows/demo-site.yml の comment ジョブが、Pages に出したあとで回す（PR の中身は動かさないジョブ）。
 *
 * ■ しくみ
 *   PR ごとにコメントは1つだけ。このスクリプトが付けたコメント（github-actions の印つき）があれば書き換え、無ければ付ける。
 *   中身が同じなら何もしない（作り直しのたびに全部の PR を書き換えない）。
 *   1つの PR で失敗しても、ほかの PR は続ける（最後に失敗があれば終了コード 1）。
 */
const fs = require('fs');

const MARKER = '<!-- demo-site:pr-link -->';
const BOT_LOGIN = 'github-actions[bot]';

/** コメントの本文。PR の題名など PR の側が書いたものは入れない */
function commentBody(r, baseUrl) {
  const base = baseUrl.replace(/\/?$/, '/');
  const short = '`' + String(r.sha || '').slice(0, 7) + '`';
  const lines = [MARKER];
  if (r.ok) {
    lines.push('**この PR のデモ：** ' + base + 'pr/' + r.number + '/');
    lines.push('');
    lines.push('この PR の ' + short + ' で作った画面です（架空データ）。push するたびに作り直して、このコメントを書き換えます。');
  } else {
    lines.push('**この PR のデモは作れませんでした**（' + short + '）。');
    lines.push('');
    lines.push('Actions の demo-site の build-pr を見てください。push するたびに作り直して、このコメントを書き換えます。');
  }
  lines.push('');
  lines.push('main のデモ：' + base + '　開いている PR の一覧：' + base + 'pr/index.html');
  return lines.join('\n');
}

/** このスクリプトが前に付けたコメントを探す（ほかの人のコメントは触らない） */
function findOwn(comments) {
  return comments.find(function (c) {
    return c && c.user && c.user.login === BOT_LOGIN && typeof c.body === 'string' && c.body.indexOf(MARKER) === 0;
  }) || null;
}

/** 何をするか：'create' / 'update' / 'skip' */
function plan(existing, body) {
  if (!existing) return { action: 'create' };
  if (existing.body === body) return { action: 'skip', id: existing.id };
  return { action: 'update', id: existing.id };
}

async function api(fetchFn, token, method, url, payload) {
  const res = await fetchFn(url, {
    method: method,
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (!res.ok) throw new Error(method + ' ' + url + ' → ' + res.status);
  return res.status === 204 ? null : res.json();
}

async function listComments(fetchFn, token, apiBase, repo, number) {
  const all = [];
  for (let page = 1; page <= 30; page++) {
    const got = await api(fetchFn, token, 'GET', apiBase + '/repos/' + repo + '/issues/' + number + '/comments?per_page=100&page=' + page);
    all.push.apply(all, got);
    if (got.length < 100) break;
  }
  return all;
}

async function commentAll(opts) {
  const fetchFn = opts.fetch || fetch;
  const apiBase = opts.apiBase || 'https://api.github.com';
  let failed = 0;
  for (const r of opts.results) {
    if (!Number.isInteger(r.number) || r.number <= 0) continue;
    try {
      const body = commentBody(r, opts.baseUrl);
      const p = plan(findOwn(await listComments(fetchFn, opts.token, apiBase, opts.repo, r.number)), body);
      if (p.action === 'create') {
        await api(fetchFn, opts.token, 'POST', apiBase + '/repos/' + opts.repo + '/issues/' + r.number + '/comments', { body: body });
      } else if (p.action === 'update') {
        await api(fetchFn, opts.token, 'PATCH', apiBase + '/repos/' + opts.repo + '/issues/comments/' + p.id, { body: body });
      }
      console.log('PR #' + r.number + '：' + { create: 'コメントを付けた', update: 'コメントを書き換えた', skip: '変わりなし' }[p.action]);
    } catch (e) {
      failed++;
      console.warn('⚠️ PR #' + r.number + ' にコメントできませんでした：' + e.message);
    }
  }
  return failed;
}

async function main(argv) {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo || !argv[0] || !/^https:\/\//.test(argv[1] || '')) {
    throw new Error('使い方：GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo node comment-prs.js 結果.json https://…/');
  }
  const results = JSON.parse(fs.readFileSync(argv[0], 'utf8'));
  if (!Array.isArray(results)) throw new Error(argv[0] + ' が配列ではありません。');
  const failed = await commentAll({ token: token, repo: repo, results: results, baseUrl: argv[1] });
  if (failed) process.exitCode = 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(function (e) { console.error(e.message); process.exitCode = 1; });
}

module.exports = { MARKER, BOT_LOGIN, commentBody, findOwn, plan, commentAll };
