/**
 * ほとんど変わらないシート（periods・terms）の、実行をまたぐキャッシュ（MasterCache.gs・issue #114）の検証
 *
 *     node tools/sim-master-cache.js
 *
 * ここで一番大事なのは **古い時限・学期を使い続けないこと**。速くなることより重い。
 *   - 書き込みの判断（ロックの中）は必ずシートを読む（CLAUDE.md の 9）
 *   - プログラムから periods・terms を書いたら、反映（flush）のあとに世代を進めて捨てる
 *   - 世代が無ければ（トリガーが動いていない）持たない・使わない
 *   - 読んでいる最中に書き換えられても、古い中身を新しい世代で持たない
 *   - Date はシートから読んだときと同じ Date で返す
 *
 * gas-harness は Sheets.gs を差し替えて動くので、ここでは本物の Sheets.gs・MasterCache.gs・Identity.gs を
 * GAS のサービス（SpreadsheetApp・CacheService・LockService・PropertiesService）だけ偽物にして動かす。
 * 実 CacheService の挙動は GAS でしか確かめられない。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');

let pass = 0;
const failures = [];
function check(cond, label) {
  if (cond) { pass++; console.log('  ✓ ' + label); } else { failures.push(label); console.log('  ✗ ' + label); }
}
function section(t) { console.log('\n--- ' + t + ' ---'); }

// ── 偽物のスプレッドシート ──
const data = {};
let reads = {};
let log = [];   // flush・世代の書き換えの順番
function resetData() {
  data.periods = [['period', 'start_time', 'end_time', 'support_types', 'label'],
    ['1', '09:15', '10:45', '', ''], ['2', '11:00', '12:30', '', '']];
  data.terms = [['term_id', 'start_date', 'end_date', 'type'],
    ['2026-後期', new Date(Date.UTC(2026, 8, 18)), new Date(Date.UTC(2027, 0, 31)), 'semester']];
  data.courses = [['course_id', 'period'], ['C1', '1']];
  reads = {};
  log = [];
}
function sheet(name) {
  return {
    getDataRange() {
      return { getValues() { reads[name] = (reads[name] || 0) + 1; return data[name].map((r) => r.slice()); } };
    },
    getLastRow() { return data[name].length; },
    getLastColumn() { return data[name][0].length; },
    getRange(r, c, nr, nc) {
      return {
        getValues() { reads[name] = (reads[name] || 0) + 1; return data[name].slice(r - 1, r - 1 + nr).map((x) => x.slice(c - 1, c - 1 + nc)); },
        setValues(v) { v.forEach((row, i) => { const rr = r - 1 + i; data[name][rr] = data[name][rr] || []; row.forEach((x, j) => { data[name][rr][c - 1 + j] = x; }); }); return this; },
        setValue(x) { if (failWrite === name) throw new Error(name + ' write failed'); data[name][r - 1][c - 1] = x; return this; },
        setNumberFormat() { return this; },
      };
    },
    appendRow(row) { data[name].push(row.slice()); },
    deleteRow(r) { data[name].splice(r - 1, 1); },
    insertRowAfter() {},
  };
}
const cacheStore = new Map();
let cacheBroken = false;
let lockBroken = false;
let flushBroken = false;
let failWrite = null;   // このシートへの書き込みだけを失敗させる
const ctx = {
  console, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error,
  Date,
  Logger: { log() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => ({ SPREADSHEET_ID: 'main', CONTACTS_SPREADSHEET_ID: 'contacts' })[k] || null }) },
  SpreadsheetApp: {
    openById: () => ({ getSheetByName: (n) => (data[n] ? sheet(n) : null) }),
    flush() { if (flushBroken) throw new Error('flush failed'); log.push('flush'); },
  },
  LockService: { getScriptLock: () => ({ waitLock() { if (lockBroken) throw new Error('lock timeout'); }, releaseLock() { log.push('release'); } }) },
  CacheService: {
    getScriptCache: () => ({
      get(k) { if (cacheBroken) throw new Error('cache down'); return cacheStore.has(k) ? cacheStore.get(k) : null; },
      getAll(keys) {
        if (cacheBroken) throw new Error('cache down');
        const o = {}; keys.forEach((k) => { if (cacheStore.has(k)) o[k] = cacheStore.get(k); }); return o;
      },
      put(k, v) { if (cacheBroken) throw new Error('cache down'); if (k === 'identity:gen') log.push('gen'); cacheStore.set(k, String(v)); },
      remove(k) { cacheStore.delete(k); },
    }),
  },
};
vm.createContext(ctx);
['Constants.gs', 'Sheets.gs', 'MasterCache.gs', 'Identity.gs'].forEach((f) => {
  vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f });
});
const G = ctx;
const GEN = 'identity:gen';

// 「GAS の1回の実行」を始める（実行内の変数を空にする）
function newExecution() {
  vm.runInContext('SS_CACHE_ = {}; SHEET_OBJ_CACHE_ = {}; SHEET_DATA_CACHE_ = {}; LOCK_DEPTH_ = 0; MASTER_CACHE_DIRTY_ = false;', ctx);
}
function setup(withGen) {
  resetData();
  cacheStore.clear();
  cacheBroken = false;
  if (withGen) cacheStore.set(GEN, 'g1');
  newExecution();
}

// ── 1) 世代があれば、2回目の実行からシートを読まない ──
section('1) 世代があれば、periods・terms は実行をまたいで持つ');
setup(true);
const p1 = G.readRows_('periods');
newExecution();
const p2 = G.readRows_('periods');
check(reads.periods === 1, 'periods を読んだのは1回目の実行だけ');
check(JSON.stringify(p1) === JSON.stringify(p2) && p2.length === 2 && p2[0].start_time === '09:15', '2回目も同じ中身が返る');
newExecution();
G.readRows_('courses'); newExecution(); G.readRows_('courses');
check(reads.courses === 2, 'courses（よく変わるシート）は毎回読む');

// ── 2) Date の型 ──
section('2) Date はシートから読んだときと同じ Date で返す');
setup(true);
const t1 = G.readRows_('terms');
newExecution();
const t2 = G.readRows_('terms');
check(reads.terms === 1, 'terms も2回目は読まない');
check(t2[0].start_date instanceof Date && t2[0].start_date.getTime() === t1[0].start_date.getTime(), 'start_date は Date のまま・同じ日時');
check(typeof t2[0].term_id === 'string' && t2[0].term_id === '2026-後期', '文字列は文字列のまま');

// ── 3) 世代が無ければ持たない ──
section('3) 世代が無い（トリガーが止まっている）ときは持たない・使わない');
setup(false);
G.readRows_('periods'); newExecution(); G.readRows_('periods');
check(reads.periods === 2, '毎回シートを読む');
check(!cacheStore.has('master:periods'), 'キャッシュに書かない');
setup(true);
G.readRows_('periods');
cacheStore.delete(GEN);   // 世代が切れた
newExecution(); G.readRows_('periods');
check(reads.periods === 2, '世代が切れたら、残っている項目は使わない');

// ── 4) ロックの中は必ずシートを読む ──
section('4) ロックの中（書き込みの判断）は必ずシートを読む');
setup(true);
G.readRows_('periods');
newExecution();
G.withLock_(function () { G.readRows_('periods'); });
check(reads.periods === 2, 'ロックの中ではキャッシュを使わない');

// ── 5) 書いたら、flush のあとに世代を進める ──
section('5) プログラムから書いたら、反映のあとに世代を進めて捨てる');
setup(true);
G.readRows_('periods');
newExecution();
log = [];
G.updateRow_('periods', 'period', '1', { start_time: '09:00' });
check(cacheStore.get(GEN) !== 'g1', '世代が進む');
check(log.indexOf('flush') !== -1 && log.indexOf('flush') < log.indexOf('gen') && log.indexOf('gen') < log.indexOf('release'),
  '順番は flush → 世代を進める → ロックを外す');
newExecution();
const p3 = G.readRows_('periods');
check(p3[0].start_time === '09:00', '次の実行は新しい時刻を見る');
setup(true);
G.withLock_(function () {
  G.updateRow_('terms', 'term_id', '2026-後期', { type: 'semester' });
  check(cacheStore.get(GEN) === 'g1', '入れ子の withLock_ では、まだ世代を進めない（一番外で進める）');
});
check(cacheStore.get(GEN) !== 'g1', '一番外の withLock_ を出たら進む');
setup(true);
G.updateRow_('courses', 'course_id', 'C1', { period: '2' });
check(cacheStore.get(GEN) === 'g1', 'periods・terms 以外を書いても世代は進めない（本人確認のキャッシュを捨てない）');
setup(true);
let threw = false;
try { G.withLock_(function () { G.appendRow_('periods', { period: '3', start_time: '13:15', end_time: '14:45' }); throw new Error('途中で落ちた'); }); } catch (e) { threw = true; }
check(threw && cacheStore.get(GEN) !== 'g1', '書いたあとに落ちても世代を進める');
setup(false);
G.updateRow_('periods', 'period', '1', { start_time: '09:00' });
check(!cacheStore.has(GEN), '世代が無いときは作らない（作るのはトリガー側だけ）');

// ── 6) 読んでいる最中に書き換えられても、古い中身を新しい世代で持たない ──
section('6) 読んでいる最中に書き換えられても、古い中身を持ち続けない');
setup(true);
// 別の実行が、こちらの読み込みの最中に periods を書き換えて世代を進めたことにする
const realSheet = sheet;
let once = true;
ctx.SpreadsheetApp.openById = () => ({
  getSheetByName: (n) => {
    const s = realSheet(n);
    if (n !== 'periods') return s;
    const dr = s.getDataRange;
    s.getDataRange = function () {
      const r = dr.call(s);
      const gv = r.getValues;
      r.getValues = function () {
        const v = gv.call(r);   // 古い中身を読んだ
        if (once) { once = false; data.periods[1][1] = '08:50'; cacheStore.set(GEN, 'g2'); }   // その直後に別の実行が書いて世代を進めた
        return v;
      };
      return r;
    };
    return s;
  },
});
G.readRows_('periods');
newExecution();
const p4 = G.readRows_('periods');
check(p4[0].start_time === '08:50', '次の実行は、書き換えたあとの時刻を見る（古い中身は古い世代で置いたので使われない）');
ctx.SpreadsheetApp.openById = () => ({ getSheetByName: (n) => (data[n] ? sheet(n) : null) });

// ── 7) キャッシュが使えないときは、シートを読む ──
section('7) CacheService が失敗しても、シートを読んで動く');
setup(true);
cacheBroken = true;
const p5 = G.readRows_('periods');
check(p5.length === 2 && reads.periods === 1, 'キャッシュが落ちていてもシートから読める');
cacheBroken = false;
cacheStore.set('master:periods', '{壊れた');
newExecution();
const p6 = G.readRows_('periods');
check(p6.length === 2, '壊れた項目は読み直す');

// ── 8) ロックの外で直接書いたとき（Setup.js の migrate など） ──
section('8) ロックの外で SpreadsheetApp で直接書いて invalidateSheetCache_ を呼んだら、その場で世代を進める');
setup(true);
G.readRows_('periods');
newExecution();
log = [];
data.periods[1][1] = '09:05';   // migrate が SpreadsheetApp で直接書き換えた
G.invalidateSheetCache_('periods');
check(cacheStore.get(GEN) !== 'g1', 'ロックの外でも世代が進む（一番外の withLock_ を待たない）');
check(log.indexOf('flush') !== -1 && log.indexOf('flush') < log.indexOf('gen'), '反映（flush）のあとに世代を進める');
newExecution();
check(G.readRows_('periods')[0].start_time === '09:05', '次の実行は新しい時刻を見る');
setup(true);
G.readRows_('periods');
G.invalidateSheetCache_();   // withLock_ がロックを跨ぐたびに呼ぶもの（書いた印ではない）
G.invalidateSheetCache_('courses');
check(cacheStore.get(GEN) === 'g1', 'シート名なし・periods と terms 以外では世代を進めない');
setup(false);
data.periods[1][1] = '09:05';
G.invalidateSheetCache_('periods');
check(!cacheStore.has(GEN), 'ロックの外でも、世代が無いときは作らない（作るのはトリガー側だけ）');
setup(true);
G.readRows_('periods');
lockBroken = true;
G.invalidateSheetCache_('periods');
lockBroken = false;
check(!cacheStore.has(GEN), 'ロックが取れなければ世代を消す（古い時限を使い続けない）');
setup(true);
G.readRows_('periods');
newExecution();
flushBroken = true;
let flushErr = null;
try { G.invalidateSheetCache_('periods'); } catch (e) { flushErr = e; }
flushBroken = false;
check(flushErr && /flush failed/.test(flushErr.message), 'ロックの外で反映（flush）に失敗したら、呼び出し元に例外を返す');
check(log.indexOf('release') !== -1, '反映に失敗してもロックは外す');
check(!cacheStore.has(GEN), '反映に失敗したら世代を消す（反映できたか分からない）');
setup(true);
G.readRows_('periods');
newExecution();
flushBroken = true;
let flushErr2 = null;
try { G.withLock_(function () { G.invalidateSheetCache_('periods'); }); } catch (e) { flushErr2 = e; }
flushBroken = false;
check(flushErr2 && log.indexOf('release') !== -1 && !cacheStore.has(GEN), 'ロックの中で書いて反映に失敗しても、例外を返し・ロックを外し・世代を消す');
setup(true);
flushBroken = true;
try { G.withLock_(function () { G.invalidateSheetCache_('courses'); }); } catch (e) { /* 例外は返る */ }
flushBroken = false;
check(cacheStore.get(GEN) === 'g1', 'periods・terms を書いていなければ、反映に失敗しても世代は消さない');

// ── 9) Setup.js で periods・terms を直接書く関数は、シート名つきで捨てる ──
section('9) Setup.js で periods・terms を書き換える関数は、書いたあとと途中で失敗したときに捨てる');
{
  const setupSrc = fs.readFileSync(path.join(SRC, 'Setup.js'), 'utf8');
  const fns = setupSrc.split(/\nfunction /).slice(1);
  let checked = 0;
  fns.forEach(function (body) {
    const name = body.slice(0, body.indexOf('('));
    if (/^setup|^runSetup_|^writeTable_|^applyHeaderStyle_/.test(name)) return;   // 新しく作るDB（キャッシュはまだ無い）
    if (!/\.(setValues?|deleteRows?|insertRows?\w*|appendRow|clear\w*)\(/.test(body)) return;
    ['periods', 'terms'].forEach(function (sh) {
      if (body.indexOf("'" + sh + "'") === -1) return;
      checked++;
      check(body.indexOf("invalidateSheetCache_('" + sh + "')") !== -1, name + ' は ' + sh + " を書いたら invalidateSheetCache_('" + sh + "') を呼ぶ");
      // 途中で失敗したとき：公開する関数が guardDirectMasterWrite_ で包む（PR #144 のレビュー）
      const pub = name.replace(/_$/, '');
      const guard = new RegExp('function ' + pub + '\\(\\) \\{\\s*requireEditorRun_\\(\\);[^\\n]*\\s*return guardDirectMasterWrite_\\(\\[[^\\]]*\'' + sh + '\'[^\\]]*\\], ' + name + '\\);');
      check(/_$/.test(name) && guard.test(setupSrc), pub + ' は先に権限を確かめ、途中で失敗しても ' + sh + ' を捨てる（guardDirectMasterWrite_ で包む）');
    });
  });
  check(checked > 0, 'Setup.js の中に確かめる関数がある');
}

// ── 10) 移行が途中で失敗したとき（2つのシートを書き換える移行で、あとの courses の書き込みだけ失敗） ──
// 実際の移行は実行し終えて片付けた（PR #142）ので、Setup.js の書き方（先に権限 → guardDirectMasterWrite_ で包む）に
// そろえた例の移行で確かめる。中身は片付ける前の学期表記の統一（migrateTermNotation）と同じ。
section('10) 移行が途中で失敗しても、書き換えた terms を次の実行で古いまま返さない');
{
  const SAMPLE_MIGRATION = `
function sampleTermMigration() {
  requireEditorRun_();   // 権限は先に確かめる（拒否したときはキャッシュに触れない）
  return guardDirectMasterWrite_(['terms', 'courses'], sampleTermMigration_);   // 途中で失敗しても terms・courses のキャッシュを捨てる（MasterCache.gs）
}
function sampleTermMigration_() {
  requireEditorRun_();
  const ss = openMainDb_();

  // 1つの term_id を新表記へ。旧ダミー固有ラベル → 現在/次クォーター、Q数字 → 数字Q。
  const renameId_ = function (id) {
    var s = String(id == null ? '' : id);
    s = s.split('Q（実行期）').join('2Q'); // 旧ダミーの現在クォーター
    s = s.split('Q（次期）').join('3Q');   // 旧ダミーの次クォーター
    s = s.replace(/Q([1-4])/g, '$1Q');     // 2026-Q1 → 2026-1Q など（新表記は不変＝冪等）
    return s;
  };

  const fixColumn_ = function (sheetName, colName) {
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) return 0;
    const values = sheet.getDataRange().getValues();
    if (values.length < 2) return 0;
    const headers = values[0].map(function (h) { return String(h).trim(); });
    const ci = headers.indexOf(colName);
    if (ci === -1) return 0;
    var n = 0;
    for (var r = 1; r < values.length; r++) {
      const cur = String(values[r][ci]);
      if (!cur) continue;
      const nv = renameId_(cur);
      if (nv !== cur) { sheet.getRange(r + 1, ci + 1).setValue(nv); n++; }
    }
    return n;
  };

  const a = fixColumn_('terms', 'term_id');
  const b = fixColumn_('courses', 'quarter');
  invalidateSheetCache_('terms');   // Sheets.gs を経由しない書き換えなので、キャッシュを捨てる
  invalidateSheetCache_('courses'); // （terms はシート名を書かないと、実行をまたぐキャッシュ（MasterCache.gs）が残る）
  if (a + b === 0) Logger.log('   変更対象はありませんでした（既に新表記です）。');
}`;
  vm.runInContext('function requireEditorRun_() {}\n' + SAMPLE_MIGRATION, ctx, { filename: '例の移行' });
  setup(true);
  data.terms.push(['2026-Q1', new Date(Date.UTC(2026, 3, 1)), new Date(Date.UTC(2026, 5, 30)), 'quarter']);
  data.courses = [['course_id', 'quarter'], ['C1', '2026-Q1']];
  check(G.readRows_('terms').some(function (t) { return t.term_id === '2026-Q1'; }), '（前提）移行の前は 2026-Q1 をキャッシュに持つ');
  newExecution();
  failWrite = 'courses';
  let err = null;
  try { G.sampleTermMigration(); } catch (e) { err = e; }
  failWrite = null;
  check(err && /courses write failed/.test(err.message), '元の例外（courses の書き込みの失敗）を返す');
  check(data.terms[2][0] === '2026-1Q', '（前提）terms はシートの上で書き換わっている');
  newExecution();
  const ids = G.readRows_('terms').map(function (t) { return t.term_id; });
  check(ids.indexOf('2026-1Q') !== -1 && ids.indexOf('2026-Q1') === -1, '次の実行は書き換わった 2026-1Q を見る');

  setup(true);
  data.terms.push(['2026-Q1', new Date(Date.UTC(2026, 3, 1)), new Date(Date.UTC(2026, 5, 30)), 'quarter']);
  data.courses = [['course_id', 'quarter'], ['C1', '2026-Q1']];
  G.readRows_('terms');
  newExecution();
  failWrite = 'courses';
  flushBroken = true;
  let err2 = null;
  try { G.sampleTermMigration(); } catch (e) { err2 = e; }
  failWrite = null;
  flushBroken = false;
  check(err2 && /courses write failed/.test(err2.message) && !cacheStore.has(GEN), '捨てるときの反映にも失敗したら、世代を消し、元の例外を返す');

  // エディタの外から呼ばれて断ったときは、ロックもキャッシュも触らない（PR #144 のレビュー）
  setup(true);
  G.readRows_('terms');
  newExecution();
  log = [];
  vm.runInContext("function requireEditorRun_() { throw new Error('この関数はスクリプトエディタから実行してください。'); }", ctx);
  let denied = null;
  try { G.sampleTermMigration(); } catch (e) { denied = e; }
  vm.runInContext('function requireEditorRun_() {}', ctx);
  check(denied && /スクリプトエディタ/.test(denied.message) && cacheStore.get(GEN) === 'g1' && log.length === 0,
    'エディタの外からの呼び出しを断ったときは、ロックを取らず世代も進めない');

  setup(true);
  G.readRows_('periods');
  newExecution();
  let ran = false;
  G.guardDirectMasterWrite_(['periods'], function () { ran = true; });
  check(ran && cacheStore.get(GEN) === 'g1', 'うまく終わったときは包むほうでは捨てない（中の処理が書いたあとに自分で捨てる）');
}


// ── 結果 ──
console.log('\n=====================================');
if (failures.length) {
  console.log('❌ ' + failures.length + ' 件失敗（成功 ' + pass + ' 件）');
  failures.forEach((f) => console.log('   - ' + f));
  process.exitCode = 1;
} else {
  console.log('✅ 全 ' + pass + ' 件成功');
}
