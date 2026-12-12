/**
 * 公開デモに開いている PR のデモを並べる（issue #120・tools/demo-site/build-all.js）の検証 — Node 上で実行する
 *
 *     node tools/sim-demo-prs.js
 *
 * 守りたいこと：
 *   1. PR の一覧は番号の正しいものだけを、新しい順・上限の数まで使う。git のオプションに見える参照は使わない
 *   2. いちばん上（main）と /pr/<番号>/ の両方ができ、PR の一覧（pr/index.html）から開ける
 *   3. 1つの PR が作れなくても、全体は止まらず、一覧に「作れませんでした」と出る
 *   4. PR の題名は画面にそのまま埋めない（HTML として読まれない）
 *   5. アイコン（本番の Web アプリも使う favicon.png）は main のものだけ。PR のデモは ../../favicon.png を指す
 *   6. 作業用の git worktree を残さない
 *   7. CI の組み立て（--list・--assemble）：載せる PR はコミットのあるものだけ。PR のジョブが作ったデモは
 *      出所（source.json）が選んだ番号・コミットと合うものだけを、ふつうのファイルに限って写す
 *      （シンボリックリンクは写さない・合わない・無ければ「作れませんでした」）
 *   8. PR へのコメント（comment-prs.js）：PR ごとに1つ。自分のコメントだけを書き換え、同じ中身なら何もしない。PR の題名は入れない
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { readPrs } = require('./demo-site/build-all');
const comment = require('./demo-site/comment-prs');

let fails = 0;
function check(label, ok, detail) {
  console.log((ok ? '  ✓ ' : '  ✗ ') + label + (ok || !detail ? '' : ' — ' + detail));
  if (!ok) fails++;
}
// Windows では、開発者モードでないとシンボリックリンクを作れない（EPERM）。作れないときは、その確かめだけ飛ばす
// （手元の run-all.js が Windows で止まらないように。GitHub Actions の Linux では必ず作れる）
let symlinkSkipped = false;
function trySymlink(target, link) {
  try { fs.symlinkSync(target, link); return true; } catch (e) {
    if (e.code === 'EPERM' && process.platform === 'win32') { symlinkSkipped = true; return false; }
    throw e;
  }
}

const ROOT = path.join(__dirname, '..');
const DIST = path.join(__dirname, 'demo-site', 'dist');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-demo-prs-'));

console.log('\n[1] PR の一覧の読み方');
const listFile = path.join(tmp, 'list.json');
const many = [];
for (let i = 1; i <= 25; i++) many.push({ number: i, title: 't' + i, ref: 'HEAD' });
fs.writeFileSync(listFile, JSON.stringify(many.concat([
  { number: 0, title: 'x', ref: 'HEAD' }, { number: 'abc', title: 'x', ref: 'HEAD' },
  { number: 30, title: 'x', ref: '--upload-pack=evil' }, { number: 31, title: 'x', ref: '' },
  { number: 25, title: '重複', ref: 'HEAD' },
])));
const prs = readPrs(listFile);
check('上限の 20 件まで', prs.length === 20, prs.length);
check('新しい（番号の大きい）順', prs[0].number === 25 && prs[19].number === 6, prs.map(function (p) { return p.number; }).join(','));
check('番号が正しくないもの・- で始まる参照・空の参照は使わない',
  prs.every(function (p) { return p.number >= 1 && p.number <= 25 && p.ref === 'HEAD'; }));
check('同じ番号は1つだけ', prs.filter(function (p) { return p.number === 25; }).length === 1 && prs[0].title === 't25');
check('一覧が無ければ PR は無し', readPrs(undefined).length === 0);

console.log('\n[2] まとめて書き出す（いまのコミットを PR #901 として・存在しない参照を PR #902 として）');
const runFile = path.join(tmp, 'run.json');
fs.writeFileSync(runFile, JSON.stringify([
  { number: 901, title: '<img src=x onerror=alert(1)> の題名', ref: 'HEAD' },
  { number: 902, title: '作れない PR', ref: 'refs/heads/no-such-branch-for-sim' },
]));
const res = spawnSync(process.execPath, [path.join(__dirname, 'demo-site', 'build-all.js'), runFile],
  { cwd: ROOT, encoding: 'utf8', env: Object.assign({}, process.env, { TZ: 'Asia/Tokyo' }) });
check('全体は成功する（1つ作れなくても止まらない）', res.status === 0, (res.stderr || '') + (res.stdout || ''));

const read = function (p) { try { return fs.readFileSync(path.join(DIST, p), 'utf8'); } catch (e) { return ''; } };
const top = read('index.html');
const prIndex = read('pr/index.html');
check('いちばん上（main）の一覧ができる', /<h1>支援室シフト管理 デモ<\/h1>/.test(top));
check('いちばん上の一覧から PR の一覧へつながる', top.split('href="pr/index.html"').length === 2);
check('PR #901 のデモができる', fs.existsSync(path.join(DIST, 'pr', '901', 'staff', 'home.html')) && read('pr/901/index.html').length > 0);
check('PR の一覧から PR #901 を開ける', prIndex.indexOf('href="901/index.html"') !== -1);
check('作れなかった PR #902 は一覧に「作れませんでした」と出る', /PR #902[^<]*（デモを作れませんでした）/.test(prIndex) && !fs.existsSync(path.join(DIST, 'pr', '902')));
check('PR の題名は HTML として埋めない（一覧）', prIndex.indexOf('<img src=x') === -1 && prIndex.indexOf('&lt;img src=x') !== -1);
const prHome = read('pr/901/staff/home.html');
check('PR のデモの各画面に「PR #901 のデモ」の印がある', prHome.indexOf('<strong>PR #901</strong>') !== -1);
check('PR の題名は HTML として埋めない（画面の印）', prHome.indexOf('<img src=x') === -1 && prHome.indexOf('&lt;img src=x') !== -1);
check('印から PR の一覧・main のデモへ戻れる', prHome.indexOf('href="../../../pr/index.html"') !== -1 && prHome.indexOf('href="../../../index.html"') !== -1);

console.log('\n[3] アイコン・後片付け');
check('アイコンは main のものだけ（PR の側には置かない）', fs.existsSync(path.join(DIST, 'favicon.png')) && !fs.existsSync(path.join(DIST, 'pr', '901', 'favicon.png')));
check('PR のデモの画面は main のアイコンを指す', prHome.indexOf('href="../../../favicon.png"') !== -1 && read('pr/901/index.html').indexOf('href="../../favicon.png"') !== -1);
const wts = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
check('作業用の git worktree が残っていない', wts.split('\n').filter(function (l) { return /^worktree /.test(l); }).length === 1, wts);

console.log('\n[4] CI の組み立て（--list・--assemble）');
const SHA = 'a'.repeat(40);
const allFile = path.join(tmp, 'all.json');
const pickFile = path.join(tmp, 'pick.json');
fs.writeFileSync(allFile, JSON.stringify([
  { number: 911, title: '<b>題名</b>', ref: 'refs/pull/911/head', sha: SHA },
  { number: 912, title: '作れなかった', ref: 'refs/pull/912/head', sha: 'b'.repeat(40) },
  { number: 913, title: 'コミットが無い', ref: 'refs/pull/913/head' },
  { number: 914, title: 'コミットがおかしい', ref: 'refs/pull/914/head', sha: 'HEAD; rm -rf /' },
]));
const buildAll = path.join(__dirname, 'demo-site', 'build-all.js');
const lst = spawnSync(process.execPath, [buildAll, '--list', allFile, pickFile], { cwd: ROOT, encoding: 'utf8' });
const picked = lst.status === 0 ? JSON.parse(fs.readFileSync(pickFile, 'utf8')) : [];
check('--list はコミットのある PR だけを選ぶ', picked.map(function (p) { return p.number; }).join(',') === '912,911', (lst.stderr || '') + JSON.stringify(picked));
check('--list はコミットをそのまま渡す', picked.length === 2 && picked[1].sha === SHA);

// main のデモは [2] で dist/ にできている。PR のジョブの成果物の代わりに置き場を作る（<番号>/site/ と <番号>/source.json）
const sites = path.join(tmp, 'sites');
function prArtifact(root, number, sha, files) {
  const dir = path.join(root, String(number));
  Object.keys(files).forEach(function (f) {
    fs.mkdirSync(path.dirname(path.join(dir, 'site', f)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'site', f), files[f]);
  });
  if (sha !== null) fs.writeFileSync(path.join(dir, 'source.json'), JSON.stringify({ number: number, sha: sha }));
  return dir;
}
const d911 = prArtifact(sites, 911, SHA, {
  'index.html': '<html><body><a href="favicon.png">x</a></body></html>',
  'staff/home.html': '<html><head><link rel="icon" href="../favicon.png"></head><body>home</body></html>',
  'favicon.png': 'PR が置き換えようとしたアイコン',
});
fs.writeFileSync(path.join(tmp, 'secret.txt'), 'このフォルダの外のファイル');
const linked = [trySymlink(path.join(tmp, 'secret.txt'), path.join(d911, 'site', 'leak.txt')),
  trySymlink(tmp, path.join(d911, 'site', 'leakdir'))].every(Boolean);
prArtifact(sites, 999, 'c'.repeat(40), { 'index.html': 'x' });   // 選んでいない番号
const resultsFile = path.join(tmp, 'results.json');
const asm = spawnSync(process.execPath, [buildAll, '--assemble', pickFile, sites, resultsFile], { cwd: ROOT, encoding: 'utf8' });
check('--assemble は成功する（作れなかった PR があっても止まらない）', asm.status === 0, (asm.stderr || '') + (asm.stdout || ''));
const prIndex2 = read('pr/index.html');
check('PR #911 のデモが載る', read('pr/911/staff/home.html').indexOf('<strong>PR #911</strong>') !== -1);
check('成果物の無い PR #912 は一覧に「作れませんでした」と出る', /PR #912[^<]*（デモを作れませんでした）/.test(prIndex2) && !fs.existsSync(path.join(DIST, 'pr', '912')));
check('選んでいない番号（#999）は載せない', !fs.existsSync(path.join(DIST, 'pr', '999')));
check('前の組み立ての PR（#901）は残らない', !fs.existsSync(path.join(DIST, 'pr', '901')));
if (linked) check('シンボリックリンクは写さない', !fs.existsSync(path.join(DIST, 'pr', '911', 'leak.txt')) && !fs.existsSync(path.join(DIST, 'pr', '911', 'leakdir')));
check('出所（source.json）は公開するサイトに載せない', !fs.existsSync(path.join(DIST, 'pr', '911', 'source.json')));
check('PR の側のアイコンは載せない', !fs.existsSync(path.join(DIST, 'pr', '911', 'favicon.png')) && read('pr/911/staff/home.html').indexOf('href="../../../favicon.png"') !== -1);
check('PR の題名は HTML として埋めない（組み立て）', prIndex2.indexOf('<b>題名</b>') === -1 && prIndex2.indexOf('&lt;b&gt;題名') !== -1);
const results = fs.existsSync(resultsFile) ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')) : [];
check('結果をコメント用に書き出す', JSON.stringify(results) === JSON.stringify([{ number: 912, sha: 'b'.repeat(40), ok: false }, { number: 911, sha: SHA, ok: true }]), JSON.stringify(results));

// 出所が合わないもの（PR #140 のレビュー）：取り違えたデモを、そのコミットのデモとして載せない
function assembleWith(label, setupFn) {
  const root = fs.mkdtempSync(path.join(tmp, 'src-'));
  setupFn(root);
  const out = path.join(root, 'results.json');
  const r = spawnSync(process.execPath, [buildAll, '--assemble', pickFile, root, out], { cwd: ROOT, encoding: 'utf8' });
  const res = r.status === 0 ? JSON.parse(fs.readFileSync(out, 'utf8')) : [];
  const ok911 = res.filter(function (x) { return x.number === 911; })[0];
  check(label, r.status === 0 && ok911 && ok911.ok === false && !fs.existsSync(path.join(DIST, 'pr', '911')) &&
    /PR #911[^<]*（デモを作れませんでした）/.test(read('pr/index.html')), r.stderr + JSON.stringify(res));
}
assembleWith('別のコミットで作ったデモは載せない', function (root) { prArtifact(root, 911, 'd'.repeat(40), { 'index.html': 'x' }); });
assembleWith('別の番号の出所が付いたデモは載せない', function (root) {
  const dir = prArtifact(root, 911, SHA, { 'index.html': 'x' });
  fs.writeFileSync(path.join(dir, 'source.json'), JSON.stringify({ number: 912, sha: SHA }));
});
assembleWith('出所の無いデモは載せない', function (root) { prArtifact(root, 911, null, { 'index.html': 'x' }); });
assembleWith('出所がシンボリックリンクなら載せない', function (root) {
  const dir = prArtifact(root, 911, null, { 'index.html': 'x' });
  const real = path.join(root, 'real.json');
  fs.writeFileSync(real, JSON.stringify({ number: 911, sha: SHA }));
  trySymlink(real, path.join(dir, 'source.json'));   // 作れないときは「出所の無いデモ」と同じになる（載せないことは変わらない）
});
assembleWith('出所が読めないデモは載せない', function (root) {
  const dir = prArtifact(root, 911, null, { 'index.html': 'x' });
  fs.writeFileSync(path.join(dir, 'source.json'), '{');
});

const big = path.join(tmp, 'big');
const dBig = prArtifact(big, 911, SHA, { 'index.html': 'x' });
const fd = fs.openSync(path.join(dBig, 'site', 'huge.bin'), 'w');
fs.ftruncateSync(fd, 51 * 1024 * 1024);
fs.closeSync(fd);
const asmBig = spawnSync(process.execPath, [buildAll, '--assemble', pickFile, big], { cwd: ROOT, encoding: 'utf8' });
check('大きすぎるデモは載せない（途中まで写したものも残さない）', asmBig.status === 0 && !fs.existsSync(path.join(DIST, 'pr', '911')) &&
  /PR #911[^<]*（デモを作れませんでした）/.test(read('pr/index.html')), asmBig.stderr);
const again = spawnSync(process.execPath, [buildAll, '--assemble', pickFile, sites], { cwd: ROOT, encoding: 'utf8' });
check('同じ dist/ を組み立て直しても、いちばん上の PR へのリンクは1つ', again.status === 0 && read('index.html').split('href="pr/index.html"').length === 2, again.stderr);

if (symlinkSkipped) console.log('  （この Windows ではシンボリックリンクを作れないので、シンボリックリンクの確かめは飛ばした。Linux・macOS・開発者モードの Windows では確かめる）');
console.log('\n[4b] ワークフローのジョブのつながり（.github/workflows/demo-site.yml）');
// 前のジョブが飛ばされる（if で動かない）と、if の無い後ろのジョブは成功していても一緒に飛ばされる。
// PR が無いとき build-pr が飛ばされ、deploy まで飛ばされて main のデモが出なかった（2026-12-12・#140 のマージ後）。
// 飛ばされうるジョブの後ろ（間接も）のジョブは、自分の if で !cancelled() と前の結果を見ること
{
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'demo-site.yml'), 'utf8');
  const body = wf.slice(wf.indexOf('\njobs:\n') + 7);
  const jobs = {};
  body.split(/\n(?=  [a-z][\w-]*:\n)/).forEach(function (block) {
    const m = block.match(/^\s*([a-z][\w-]*):\n/);
    if (!m) return;
    const needsM = block.match(/\n    needs: (?:\[([^\]]*)\]|([\w-]+))/);
    const needs = needsM ? (needsM[1] || needsM[2]).split(',').map(function (x) { return x.trim(); }).filter(Boolean) : [];
    const ifM = block.match(/\n    if: ([^\n]*)/);
    jobs[m[1]] = { needs: needs, cond: ifM ? ifM[1] : '' };
  });
  const skippable = function (name, seen) {
    seen = seen || {};
    if (seen[name]) return false;
    seen[name] = true;
    const j = jobs[name];
    if (!j) return false;
    if (j.cond) return true;
    return j.needs.some(function (n) { return skippable(n, seen); });
  };
  check('ワークフローのジョブを読めた', ['build-main', 'build-pr', 'publish', 'deploy', 'comment'].every(function (n) { return jobs[n]; }), Object.keys(jobs));
  Object.keys(jobs).forEach(function (name) {
    const j = jobs[name];
    if (!j.needs.some(function (n) { return skippable(n); })) return;
    check(name + ' は前のジョブが飛ばされても動くよう、自分の if で !cancelled() を見る',
      /!cancelled\(\)/.test(j.cond), j.cond || '(if が無い)');
  });
}

console.log('\n[5] PR へのコメント（comment-prs.js）');
const BASE = 'https://example.github.io/takeover';
const okBody = comment.commentBody({ number: 911, sha: SHA, ok: true }, BASE);
check('コメントに PR のデモのリンクとコミットが入る', okBody.indexOf(BASE + '/pr/911/') !== -1 && okBody.indexOf('`aaaaaaa`') !== -1 && okBody.indexOf(comment.MARKER) === 0);
const ngBody = comment.commentBody({ number: 912, sha: 'b'.repeat(40), ok: false }, BASE + '/');
check('作れなかった PR にはそう書く（リンクは出さない）', ngBody.indexOf('作れませんでした') !== -1 && ngBody.indexOf('/pr/912/') === -1);
check('自分（github-actions）の印つきコメントだけを見つける', comment.findOwn([
  { id: 1, user: { login: 'someone' }, body: comment.MARKER + ' まね' },
  { id: 2, user: { login: comment.BOT_LOGIN }, body: 'ほかのボットのコメント' },
  { id: 3, user: { login: comment.BOT_LOGIN }, body: comment.MARKER + '\n前の中身' },
]).id === 3);
check('無ければ付ける・同じなら何もしない・違えば書き換える',
  comment.plan(null, 'a').action === 'create' && comment.plan({ id: 3, body: 'a' }, 'a').action === 'skip' && comment.plan({ id: 3, body: 'b' }, 'a').action === 'update');

const calls = [];
const store = { 911: [{ id: 50, user: { login: comment.BOT_LOGIN }, body: comment.MARKER + '\n古い中身' }], 912: [], 913: [{ id: 70, user: { login: comment.BOT_LOGIN }, body: comment.commentBody({ number: 913, sha: SHA, ok: true }, BASE) }] };
function fakeFetch(url, opt) {
  calls.push(opt.method + ' ' + url.replace('https://api.github.com', ''));
  const m = url.match(/issues\/(\d+)\/comments/);
  if (opt.method === 'GET') {
    if (m && m[1] === '914') return Promise.resolve({ ok: false, status: 404 });
    return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve(store[m[1]] || []); } });
  }
  return Promise.resolve({ ok: true, status: 201, json: function () { return Promise.resolve({}); } });
}
comment.commentAll({ fetch: fakeFetch, token: 't', repo: 'o/r', baseUrl: BASE, results: [
  { number: 911, sha: SHA, ok: true }, { number: 912, sha: SHA, ok: false }, { number: 913, sha: SHA, ok: true }, { number: 914, sha: SHA, ok: true },
] }).then(function (failed) {
  check('前のコメントは書き換える（#911）', calls.indexOf('PATCH /repos/o/r/issues/comments/50') !== -1);
  check('無ければ付ける（#912）', calls.indexOf('POST /repos/o/r/issues/912/comments') !== -1);
  check('同じ中身なら書かない（#913）', calls.filter(function (c) { return /913|\/70$/.test(c) && c.indexOf('GET') !== 0; }).length === 0);
  check('1つの PR で失敗してもほかは続け、失敗を数える（#914）', failed === 1, failed);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\n' + (fails ? '❌ ' + fails + ' 件失敗' : '✅ すべて成功'));
  process.exitCode = fails ? 1 : 0;
});
