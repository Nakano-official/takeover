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
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { readPrs } = require('./demo-site/build-all');

let fails = 0;
function check(label, ok, detail) {
  console.log((ok ? '  ✓ ' : '  ✗ ') + label + (ok || !detail ? '' : ' — ' + detail));
  if (!ok) fails++;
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
check('いちばん上の一覧から PR の一覧へつながる', top.indexOf('href="pr/index.html"') !== -1 && top.indexOf('<!--PR_DEMOS-->') === -1);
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

fs.rmSync(tmp, { recursive: true, force: true });
console.log('\n' + (fails ? '❌ ' + fails + ' 件失敗' : '✅ すべて成功'));
process.exitCode = fails ? 1 : 0;
