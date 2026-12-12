/**
 * 公開デモをまとめて書き出す：いちばん上は今のチェックアウト（main）、開いている PR は /pr/<番号>/（issue #120）
 *
 *     node tools/demo-site/build-all.js prs.json
 *     → tools/demo-site/dist/（いちばん上 = main）・dist/pr/<番号>/（PR ごと）・dist/pr/index.html（PR の一覧）
 *
 * prs.json は [{ "number": 123, "title": "…", "ref": "refs/demo-pr/123" }, …]。
 * .github/workflows/demo-site.yml が GitHub から開いている PR を読んで作る（このリポジトリの中のブランチの PR だけ）。
 * ref は手元にある git の参照（ブランチ・コミット）なら何でもよい。手元で試すときはブランチ名を書けばよい。
 *
 * ■ しくみ
 *   PR ごとに git worktree でそのコミットを取り出し、**その PR の** build.js を回して dist/ を写す。
 *   画面も架空データも PR の側のものになるので、マージした後の見え方がそのまま出る。
 *   1つの PR が作れなくても（古いブランチで build.js が無い・落ちる・3分で終わらない）全体は止めず、一覧に「作れませんでした」と出す。
 *
 * ■ 気をつけること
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
    .map(function (p) { return { number: Number(p.number), title: String(p.title || ''), ref: p.ref }; });
}

function run(cmd, args, cwd, timeoutMs) {
  return execFileSync(cmd, args, {
    cwd: cwd, stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { TZ: 'Asia/Tokyo' }),
    timeout: timeoutMs || 0, killSignal: 'SIGKILL',   // 0 は上限なし（main の build.js と git）
  });
}

/** 1つの PR のデモを dist/pr/<番号>/ に書き出す。作れたら true */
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
    const out = path.join(DIST, 'pr', String(pr.number));
    fs.rmSync(out, { recursive: true, force: true });
    fs.cpSync(path.join(wt, 'tools', 'demo-site', 'dist'), out, { recursive: true });
    fs.rmSync(path.join(out, 'favicon.png'), { force: true });   // アイコンは main のもの（../../favicon.png）を使う
    markPrDemo(out, pr);
    console.log('✅ PR #' + pr.number + ' のデモ → pr/' + pr.number + '/');
    return true;
  } catch (e) {
    const msg = (e.stderr && String(e.stderr).trim()) || e.message;
    console.warn('⚠️ PR #' + pr.number + ' のデモは作れませんでした：' + msg.split('\n').slice(-3).join(' / '));
    return false;
  } finally {
    try { run('git', ['worktree', 'remove', '--force', wt], ROOT); } catch (e) { /* 作る前に落ちたときは無い */ }
  }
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
  const after = before.replace('<!--PR_DEMOS-->', function () { return link; });
  if (after === before) throw new Error('index.html に <!--PR_DEMOS--> がありません（tools/demo-site/index.html を確かめてください）');
  fs.writeFileSync(top, after);
}

function main() {
  const prs = readPrs(process.argv[2]);
  run(process.execPath, [path.join(__dirname, 'build.js')], ROOT);   // いちばん上（main）。dist/ を作り直す
  console.log('✅ main のデモ → dist/');
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-pr-'));
  const results = prs.map(function (pr) { return { pr: pr, ok: buildPr(pr, workRoot) }; });
  fs.rmSync(workRoot, { recursive: true, force: true });
  writePrIndex(results);
  console.log('✅ 開いている PR のデモ ' + results.filter(function (r) { return r.ok; }).length + ' / ' + results.length + ' 件 → dist/pr/index.html');
}

if (require.main === module) main();

module.exports = { readPrs, escapeHtml };
