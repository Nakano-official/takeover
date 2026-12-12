/**
 * 公開デモをまとめて書き出す：いちばん上は main、開いている PR は /pr/<番号>/（issue #120）
 *
 * ■ CI（.github/workflows/demo-site.yml）では3つのジョブに分けて使う
 *     node tools/demo-site/build-all.js --list 全PR.json 載せるPR.json
 *       → 載せる PR を選んで書き出す（番号の正しいもの・新しい順に 20 件まで）。ジョブの matrix はこの番号で作る
 *     （PR ごとのジョブが、その PR のブランチで build.js を回して dist/ を成果物にする。ここは通らない）
 *     node tools/demo-site/build-all.js --assemble 載せるPR.json PRのサイトの置き場 [結果.json]
 *       → dist/（main の build.js の結果）に、置き場/<番号>/site/ の PR のデモを pr/<番号>/ として足し、一覧を書く。
 *         置き場/<番号>/source.json（PR のジョブが添える出所）が選んだ番号・コミットと合わないものは載せない
 *     （公開のあと、comment-prs.js が各 PR にデモのリンクのコメントを付ける・書き換える）
 *
 * ■ 手元で試すとき（1回で全部）
 *     node tools/demo-site/build-all.js prs.json
 *     → main（今のチェックアウト）の build.js を回し、PR ごとに git worktree で取り出してその PR の build.js を回す
 *
 * prs.json は [{ "number": 123, "title": "…", "ref": "refs/pull/123/head", "sha": "（PR の先頭のコミット）" }, …]。
 * sha は CI で使う（PR のジョブはこのコミットを取り出す）。ref は手元で試すときだけ使う（手元にある git の参照なら何でもよい。ブランチ名を書けばよい）。
 *
 * ■ 気をつけること
 *   - PR の中身（build.js）は信用しない。CI では書き込み権限の無い別のジョブで回し、出てきたファイルも
 *     ふつうのファイルだけを、決まった大きさまで写す（シンボリックリンクは写さない）
 *   - 1つの PR が作れなくても（古いブランチで build.js が無い・落ちる・3分で終わらない）全体は止めず、一覧に「作れませんでした」と出す
 *   - PR のデモも誰でも見られる（マージ前の画面も公開される）。載るのは架空データ（demo-data.js）だけ
 *   - favicon.png（本番の Web アプリも使う）はいちばん上（main）のものだけ。PR の側では置き換わらない
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const DIST = path.join(__dirname, 'dist');
const MAX_PRS = 20;   // 一度に載せる PR の数の上限（作り直しが長くなりすぎないように）
const PR_BUILD_TIMEOUT_MS = 3 * 60 * 1000;   // 1つの PR の build.js の時間の上限。超えたら作れなかった扱いにして次へ（ふだんは数秒）
const PR_SITE_MAX_FILES = 5000;   // 1つの PR のデモに写すファイルの数の上限（main はおよそ 200）
const PR_SITE_MAX_BYTES = 50 * 1024 * 1024;   // 同じく大きさの上限（main はおよそ 8MB）

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function readPrs(file) {
  if (!file) return [];
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(list)) throw new Error(file + ' が配列ではありません。');
  const seen = {};
  return list.filter(function (p) {
    const n = Number(p && p.number);
    if (!Number.isInteger(n) || n <= 0 || seen[n]) return false;
    if (typeof p.ref !== 'string' || !p.ref || p.ref.charAt(0) === '-') return false;   // git のオプションと取り違えない
    seen[n] = true;
    return true;
  }).sort(function (a, b) { return b.number - a.number; })   // 新しい PR から
    .slice(0, MAX_PRS)
    .map(function (p) {
      const sha = /^[0-9a-f]{40}$/.test(p.sha || '') ? p.sha : '';   // CI では PR の先頭のコミット。手元では無くてよい
      return { number: Number(p.number), title: String(p.title || ''), ref: p.ref, sha: sha };
    });
}

function run(cmd, args, cwd, timeoutMs) {
  return execFileSync(cmd, args, {
    cwd: cwd, stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { TZ: 'Asia/Tokyo' }),
    timeout: timeoutMs || 0, killSignal: 'SIGKILL',   // 0 は上限なし（main の build.js と git）
  });
}

/** 手元：1つの PR を git worktree で取り出してその PR の build.js を回し、dist/pr/<番号>/ に載せる。作れたら true */
function buildPr(pr, workRoot) {
  const wt = path.join(workRoot, 'pr-' + pr.number);
  try {
    run('git', ['worktree', 'add', '--detach', '--force', wt, pr.ref], ROOT);
    const builder = path.join(wt, 'tools', 'demo-site', 'build.js');
    if (!fs.existsSync(builder)) throw new Error('この PR のブランチには tools/demo-site/build.js がありません（古いブランチ）');
    try {
      run(process.execPath, [builder], wt, PR_BUILD_TIMEOUT_MS);
    } catch (e) {
      if (e.code === 'ETIMEDOUT' || e.signal === 'SIGKILL') throw new Error('build.js が ' + (PR_BUILD_TIMEOUT_MS / 60000) + ' 分で終わりませんでした');
      throw e;
    }
    placePrSite(pr, path.join(wt, 'tools', 'demo-site', 'dist'));
    return true;
  } catch (e) {
    const msg = (e.stderr && String(e.stderr).trim()) || e.message;
    console.warn('⚠️ PR #' + pr.number + ' のデモは作れませんでした：' + msg.split('\n').slice(-3).join(' / '));
    return false;
  } finally {
    try { run('git', ['worktree', 'remove', '--force', wt], ROOT); } catch (e) { /* 作る前に落ちたときは無い */ }
  }
}

/** 書き出された PR のデモ（src）を dist/pr/<番号>/ に写し、印を付ける。だめなら例外 */
function placePrSite(pr, src) {
  if (!isRealDir(src) || !isRealFile(path.join(src, 'index.html'))) throw new Error('書き出したデモ（index.html）が見つかりません');
  const out = path.join(DIST, 'pr', String(pr.number));
  fs.rmSync(out, { recursive: true, force: true });
  try {
    copyPlainFiles(src, out, { files: 0, bytes: 0 });
    fs.rmSync(path.join(out, 'favicon.png'), { force: true });   // アイコンは main のもの（../../favicon.png）を使う
    markPrDemo(out, pr);
  } catch (e) {
    fs.rmSync(out, { recursive: true, force: true });   // 途中まで写したものは載せない
    throw e;
  }
  console.log('✅ PR #' + pr.number + ' のデモ → pr/' + pr.number + '/');
}

function isRealDir(p) { try { return fs.lstatSync(p).isDirectory(); } catch (e) { return false; } }
function isRealFile(p) { try { return fs.lstatSync(p).isFile(); } catch (e) { return false; } }

/** ふつうのファイルとフォルダだけを写す（シンボリックリンクなどは飛ばす）。数と大きさの上限を超えたら例外 */
function copyPlainFiles(src, dest, count) {
  fs.mkdirSync(dest, { recursive: true });
  fs.readdirSync(src, { withFileTypes: true }).forEach(function (ent) {
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    const st = fs.lstatSync(from);
    if (st.isDirectory()) { copyPlainFiles(from, to, count); return; }
    if (!st.isFile()) return;   // シンボリックリンク・特殊なファイルは載せない
    count.files += 1;
    count.bytes += st.size;
    if (count.files > PR_SITE_MAX_FILES || count.bytes > PR_SITE_MAX_BYTES) {
      throw new Error('デモが大きすぎます（' + PR_SITE_MAX_FILES + ' ファイル・' + (PR_SITE_MAX_BYTES / 1024 / 1024) + 'MB まで）');
    }
    fs.copyFileSync(from, to);
  });
}

/** PR のデモの各画面に「PR #◯ のデモ」と分かる印を付け、アイコンを main のものにする */
function markPrDemo(dir, pr) {
  // 画面のヘッダーが position:sticky; top:0 なので、帯は固定せず文書の流れに置く（重なってメニューを隠さない）
  const banner = '<div style="padding:6px 12px;background:#fff4e5;' +
    'border-bottom:1px solid #f0c890;color:#5c3b00;font:13px/1.5 sans-serif">' +
    'マージ前の <strong>PR #' + pr.number + '</strong> のデモです（' + escapeHtml(pr.title) + '）。' +
    '<a href="' + '{{TOP}}' + 'pr/index.html" style="color:inherit">開いている PR の一覧</a>・' +
    '<a href="' + '{{TOP}}' + 'index.html" style="color:inherit">main のデモ</a></div>';
  walkHtml(dir, function (file, depth) {
    const top = '../'.repeat(depth + 2);   // dist/pr/<番号>/ からの深さ + 2（pr/<番号>）
    let html = fs.readFileSync(file, 'utf8');
    html = html.replace(/href="((?:\.\.\/)*)favicon\.png"/g, function (_, up) { return 'href="' + up + '../../favicon.png"'; });
    html = html.replace(/<body([^>]*)>/i, function (m) { return m + banner.split('{{TOP}}').join(top); });
    fs.writeFileSync(file, html);
  });
}

function walkHtml(dir, fn, depth) {
  depth = depth || 0;
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (ent) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkHtml(p, fn, depth + 1);
    else if (/\.html$/.test(ent.name)) fn(p, depth);
  });
}

/** dist/pr/index.html（開いている PR の一覧）を書き、いちばん上の一覧からつなぐ */
function writePrIndex(results) {
  const styles = fs.readFileSync(path.join(ROOT, 'src', 'shared-styles.html'), 'utf8');
  const items = results.length ? results.map(function (r) {
    const t = 'PR #' + r.pr.number + '　' + escapeHtml(r.pr.title);
    return r.ok
      ? '<li><a href="' + r.pr.number + '/index.html">' + t + '</a></li>'
      : '<li>' + t + '（デモを作れませんでした）</li>';
  }).join('\n') : '<li>いま開いている PR はありません。</li>';
  const html = '<!doctype html>\n<html lang="ja">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="robots" content="noindex">\n' +
    '<link rel="icon" type="image/png" href="../favicon.png">\n<title>開いている PR のデモ</title>\n' + styles +
    '\n<style>main{max-width:860px;margin:0 auto;padding:24px 16px 48px}h1{font-size:22px}li{margin:6px 0}</style>\n' +
    '</head>\n<body>\n<main>\n<h1>開いている PR のデモ</h1>\n' +
    '<p>マージ前の画面です。架空のデータで動かしています。ボタンを押しても保存されません。' +
    'PR を更新・マージすると作り直されます（マージした PR のデモは消えます）。</p>\n' +
    '<ul>\n' + items + '\n</ul>\n<p><a href="../index.html">main のデモに戻る</a></p>\n</main>\n</body>\n</html>\n';
  fs.mkdirSync(path.join(DIST, 'pr'), { recursive: true });
  fs.writeFileSync(path.join(DIST, 'pr', 'index.html'), html);

  const top = path.join(DIST, 'index.html');
  const link = '<p class="lead"><a href="pr/index.html">開いている PR のデモ（マージ前の画面）</a>' +
    (results.length ? '：' + results.filter(function (r) { return r.ok; }).length + ' 件' : '') + '</p>';
  const before = fs.readFileSync(top, 'utf8');
  // 印ごと書き換える（同じ dist/ を組み立て直しても前のリンクが重ならない）
  const slot = /<!--PR_DEMOS-->(?:[\s\S]*?<!--\/PR_DEMOS-->)?/;
  if (!slot.test(before)) throw new Error('index.html に <!--PR_DEMOS--> がありません（tools/demo-site/index.html を確かめてください）');
  fs.writeFileSync(top, before.replace(slot, function () { return '<!--PR_DEMOS-->' + link + '<!--/PR_DEMOS-->'; }));
}

/** CI：載せる PR を選んで書き出す（matrix の番号と、一覧に出す題名の元） */
function listMain(inFile, outFile) {
  const prs = readPrs(inFile).filter(function (p) { return p.sha; });   // CI ではコミットで取り出すので、無いものは載せない
  fs.writeFileSync(outFile, JSON.stringify(prs));
  console.log('載せる PR：' + (prs.map(function (p) { return '#' + p.number; }).join(' ') || 'なし'));
}

/** CI：dist/（main）に、PR ごとのジョブが作ったデモ（sitesDir/<番号>/）を足す */
function assembleMain(listFile, sitesDir, resultsFile) {
  if (!isRealFile(path.join(DIST, 'index.html'))) throw new Error('dist/index.html がありません（main のデモを先に置いてください）');
  const prs = readPrs(listFile);
  fs.rmSync(path.join(DIST, 'pr'), { recursive: true, force: true });
  const results = prs.map(function (pr) {
    try {
      const dir = path.join(sitesDir || '', String(pr.number));
      checkSource(pr, dir);   // 選んだ PR の番号・コミットで作ったものか（取り違えを載せない）
      placePrSite(pr, path.join(dir, 'site'));
      return { pr: pr, ok: true };
    } catch (e) {
      console.warn('⚠️ PR #' + pr.number + ' のデモは載せられませんでした：' + e.message);
      return { pr: pr, ok: false };
    }
  });
  writePrIndex(results);
  report(results);
  if (resultsFile) {   // PR へのコメント（comment-prs.js）に渡す
    fs.writeFileSync(resultsFile, JSON.stringify(results.map(function (r) { return { number: r.pr.number, sha: r.pr.sha, ok: r.ok }; })));
  }
}

/**
 * PR のジョブが成果物に添えた出所（<番号>/source.json）が、選んだときの番号・コミットと合うか確かめる。合わなければ例外。
 * 置き場は PR ごとのフォルダ <番号>/{site/, source.json}。別の PR の成果物と取り違えたら、ここで止まる（PR #140 のレビュー）
 */
function checkSource(pr, dir) {
  const file = path.join(dir, 'source.json');
  if (!isRealFile(file) || fs.lstatSync(file).size > 1024) throw new Error('出所（source.json）がありません');
  let src;
  try { src = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error('出所（source.json）が読めません'); }
  if (!pr.sha || !src || src.number !== pr.number || src.sha !== pr.sha) {
    throw new Error('出所が選んだ PR と合いません（' + JSON.stringify(src && { number: src.number, sha: src.sha }) + '）');
  }
}

/** 手元：1回で全部作る */
function localMain(listFile) {
  const prs = readPrs(listFile);
  run(process.execPath, [path.join(__dirname, 'build.js')], ROOT);   // いちばん上（main）。dist/ を作り直す
  console.log('✅ main のデモ → dist/');
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-pr-'));
  const results = prs.map(function (pr) { return { pr: pr, ok: buildPr(pr, workRoot) }; });
  fs.rmSync(workRoot, { recursive: true, force: true });
  writePrIndex(results);
  report(results);
}

function report(results) {
  console.log('✅ 開いている PR のデモ ' + results.filter(function (r) { return r.ok; }).length + ' / ' + results.length + ' 件 → dist/pr/index.html');
}

function main(argv) {
  if (argv[0] === '--list') {
    if (!argv[1] || !argv[2]) throw new Error('使い方：build-all.js --list 全PR.json 載せるPR.json');
    return listMain(argv[1], argv[2]);
  }
  if (argv[0] === '--assemble') {
    if (!argv[1] || !argv[2]) throw new Error('使い方：build-all.js --assemble 載せるPR.json PRのサイトの置き場 [結果.json]');
    return assembleMain(argv[1], argv[2], argv[3]);
  }
  return localMain(argv[0]);
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { readPrs, escapeHtml };
