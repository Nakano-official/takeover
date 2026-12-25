/**
 * 操作ごとの API の呼び出し回数を数える（検証ではなく、表を出すだけ）
 *
 *     node tools/count-api.js             # 操作ごとの合計の表
 *     node tools/count-api.js --detail    # 呼び出しの内訳と、読んだシートの順番も出す
 *     N_EXTRA=100 node tools/count-api.js # 足す架空の学生の数（候補の人数・既定 50）
 *     node tools/count-api.js --check     # 主な操作のシートの回数が上限（下の BUDGET）を超えたら失敗する
 *                                         # （tools/sim-api-budget.js が run-all からこれを呼ぶ・issue #114 の項目1）
 *
 * ■ なぜ数えるのか
 *   GAS の遅さは、データの量よりも呼び出しの回数で決まる（シートを開く・読む・書くが1回 0.2〜0.4 秒・2026-10-28 実測）。
 *   呼び出しを減らす手を入れたあと（実行内キャッシュ backlog 10-10・本人確認キャッシュ D48 など）に、
 *   今どうなっているかを同じ物差しで見られるようにする。
 *
 * ■ どう数えるか
 *   本物の src/*.gs をそのまま動かす。`Sheets.gs`（実行内キャッシュ・ロック）・`Identity.gs`（本人確認キャッシュ）・
 *   `Notify.gs`（Chat の送信）も本物を使い、GAS のサービス（SpreadsheetApp・PropertiesService・CacheService・
 *   LockService・UrlFetchApp）だけを「呼ばれた回数を数える偽物」にする。Chat API は gas-harness の fakeChat() を使う。
 *   データは公開デモの架空データ（help-shots/demo-data.js）に、架空の学生を足したもの。
 *   本人確認キャッシュは、トリガーが入っている本番と同じく「動いている」状態で数える。
 *
 * ■ 気をつけること
 *   - 1つの操作を「GAS の1回の実行」として数える（実行内キャッシュは操作ごとに空にする）
 *   - 回数だけで、時間は測らない。時間は本番で測る（memory: GASの遅さは呼び出し回数）
 *   - Chat API の要求は fetchAll で同時に送るので、人数が増えても待ち時間はまとめた回数ぶんしか増えない
 */
const path = require('path');
const fs = require('fs');
const DEMO = require('./help-shots/demo-data');

// ── 時刻を demo-data の NOW に固定する（render.js と同じ）──
function fixedDate(RealDate, nowMs) {
  function FakeDate() {
    const args = Array.prototype.slice.call(arguments);
    const d = args.length ? new (Function.prototype.bind.apply(RealDate, [null].concat(args)))() : new RealDate(nowMs);
    Object.setPrototypeOf(d, FakeDate.prototype);
    return d;
  }
  FakeDate.prototype = Object.create(RealDate.prototype);
  FakeDate.prototype.constructor = FakeDate;
  FakeDate.now = function () { return nowMs; };
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  FakeDate.fixedClock = true;   // ハーネスが昼12時に止め直さないように（gas-harness.js の fixedClock）
  return FakeDate;
}
const NOW_MS = DEMO.NOW.getTime();
global.Date = fixedDate(Date, NOW_MS);
const { Harness, SRC_DIR } = require('./gas-harness');

const DETAIL = process.argv.indexOf('--detail') !== -1;
const CHECK = process.argv.indexOf('--check') !== -1;
// 上限を見るときは人数を固定する（人数を変えると、比べる物差しが変わる）
const N_EXTRA = CHECK ? 50 : Number(process.env.N_EXTRA || 50);

/**
 * 主な操作の、シートの呼び出し回数の上限（--check・issue #114）。
 * 2026-12-12 の main の回数から始め、#144（periods・terms のキャッシュ）で減った分を 2026-12-22 に実際の回数まで下げた。
 * シフト確認は 2026-12-26 に、ふだん（キャッシュあり）とキャッシュが切れたときの2行に分けた。
 * **増えたら失敗**して、遅くなる変更に PR の時点で気づけるようにする。
 *   - 減らす変更を入れたら、ここも新しい回数に下げる（下げないと、あとで元に戻っても気づけない）
 *   - どうしても増やすときは、増やす理由を PR に書いてから上げる
 * 操作の名前（表の右の列）の頭で引く。名前を変えたらここも直す（見つからない上限も失敗にする）
 */
const BUDGET = [
  ['画面を開く（doGet・本人確認キャッシュあり）', 0],
  ['画面を開く（doGet・本人確認キャッシュなし）', 6],
  ['シフト確認の中身（getTimetable）', 7],   // ふだん。名前の頭で引くので、下の「キャッシュが切れたとき」とは別の行
  ['シフト確認の中身（getTimetable・キャッシュが切れたとき）', 15],
  ['欠勤連絡を出す（submitAbsence', 21],
  ['回答の画面の中身（getVacancyForRespond）', 9],
  ['承諾する（respondToVacancy', 22],
  ['欠員一覧（getOpenVacancies）', 7],
  ['欠員補充管理の中身（getVacanciesForManage）', 12],
  ['締切の確認（closeExpiredRecruits・ふだん＝10分ごと）', 5],   // 1日 144 回まわるので、1回増えると 144 回増える
  ['マイページの中身（getMyProfile）', 6],
  ['スタッフ名簿の中身（getStaffRoster）', 8],
];

// ── 数える ──
let C = {};
let SHEETS = [];
const inc = (k, n) => { C[k] = (C[k] || 0) + (n === undefined ? 1 : n); };

const h = new Harness();

// メモリ上のシート（h.db）を、Spreadsheet の形で見せる
function valuesOf(name) {
  const hd = h.headers[name];
  return [hd.slice()].concat(h.db[name].map((r) => hd.map((x) => (r[x] === undefined ? '' : r[x]))));
}
function writeValues(name, r, c, vals) {
  const hd = h.headers[name];
  vals.forEach((row, i) => {
    const rr = r + i;
    if (rr === 1) { row.forEach((v, j) => { hd[c - 1 + j] = v; }); return; }
    while (h.db[name].length < rr - 1) h.db[name].push(h.blank(name));
    const o = h.db[name][rr - 2];
    row.forEach((v, j) => { o[hd[c - 1 + j]] = v; });
  });
}
function sheetObj(name) {
  const range = (r, c, nr, nc) => ({
    getValues() { inc('シート: 読む'); SHEETS.push(name); return valuesOf(name).slice(r - 1, r - 1 + nr).map((x) => x.slice(c - 1, c - 1 + nc)); },
    getValue() { inc('シート: 読む'); SHEETS.push(name); return (valuesOf(name)[r - 1] || [])[c - 1]; },
    setValues(v) { inc('シート: 書く'); writeValues(name, r, c, v); return this; },
    setValue(v) { inc('シート: 書く'); writeValues(name, r, c, [[v]]); return this; },
    setNumberFormat() { inc('シート: 書く'); return this; },
  });
  return {
    getName() { return name; },
    getDataRange() { return { getValues() { inc('シート: 読む'); SHEETS.push(name); return valuesOf(name); } }; },
    getRange(r, c, nr, nc) { return range(r, c, nr || 1, nc || 1); },
    getLastRow() { inc('シート: 行数を調べる'); return h.db[name].length + 1; },
    getLastColumn() { inc('シート: 列数を調べる'); return h.headers[name].length; },
    deleteRow(n) { inc('シート: 書く'); h.db[name].splice(n - 2, 1); },
  };
}
const okRes = () => ({ getResponseCode() { return 200; }, getContentText() { return ''; } });

h.stub({
  Date: fixedDate(h.value('Date'), NOW_MS),
  SpreadsheetApp: {
    openById() {
      inc('シート: 開く');
      return { getSheetByName(n) { inc('シート: シートを取る'); return h.db[n] ? sheetObj(n) : null; } };
    },
    flush() { inc('シート: 反映（flush）'); },
  },
  LockService: { getScriptLock() { return { waitLock() { inc('ロック'); }, tryLock() { inc('ロック'); return true; }, releaseLock() {} }; } },
  ScriptApp: {
    getService() { return { getUrl() { return 'https://example.invalid/app/exec'; } }; },
    getOAuthToken() { return 'token'; },
    getProjectTriggers() { return []; },
  },
  HtmlService: {
    // 返した画面のファイル名を持たせる。doGet が「登録がありません」などへ分岐していないかを確かめるため（PR #139 のレビュー）
    createTemplateFromFile(file) {
      return { evaluate() { const o = { templateFile: file, setTitle() { return o; }, setFaviconUrl() { return o; }, addMetaTag() { return o; }, setXFrameOptionsMode() { return o; } }; return o; } };
    },
    createHtmlOutputFromFile(name) {
      const text = fs.readFileSync(path.join(SRC_DIR, name + '.html'), 'utf8');
      return { getContent() { return text; } };
    },
    XFrameOptionsMode: { DEFAULT: 'DEFAULT', ALLOWALL: 'ALLOWALL' },
  },
  // 職員スペースへの Webhook（学生への DM は下の chatApiFetchAll_ で数える）
  UrlFetchApp: {
    fetch() { inc('職員スペース（Webhook）'); return okRes(); },
    fetchAll(reqs) { inc('職員スペース（Webhook）', reqs.length); return reqs.map(okRes); },
  },
});

const ctx = h.context;
const realProps = ctx.PropertiesService.getScriptProperties;
ctx.PropertiesService.getScriptProperties = function () {
  const p = realProps();
  return {
    getProperty(k) { inc('プロパティ'); return p.getProperty(k); },
    setProperty(k, v) { inc('プロパティ'); return p.setProperty(k, v); },
    deleteProperty(k) { inc('プロパティ'); return p.deleteProperty(k); },
  };
};
const realCache = ctx.CacheService.getScriptCache;
ctx.CacheService.getScriptCache = function () {
  const c = realCache();
  return {
    get(k) { inc('キャッシュ'); return c.get(k); },
    getAll(k) { inc('キャッシュ'); return c.getAll(k); },
    put(k, v, t) { inc('キャッシュ'); return c.put(k, v, t); },
    putAll(o, t) { inc('キャッシュ'); Object.keys(o).forEach((k) => c.put(k, o[k], t)); },
    remove(k) { inc('キャッシュ'); return c.remove(k); },
    removeAll(ks) { inc('キャッシュ'); ks.forEach((k) => c.remove(k)); },
  };
};
// 本物をすべて読み込む（Sheets.gs もハーネスの差し替えではなく本物を使う）
const files = fs.readdirSync(SRC_DIR).filter((f) => /\.(gs|js)$/.test(f) && f !== 'E2E.gs' && f !== 'Tests.gs');
const first = ['Constants.gs', 'Util.gs', 'Sheets.gs'];
h.load(first.concat(files.filter((f) => first.indexOf(f) === -1)));
const G = h.G;

h.fakeChat();
const fakeChatFetch = ctx.chatApiFetchAll_;
ctx.chatApiFetchAll_ = function (reqs) {
  if (reqs.length) { inc('Chat API: まとめて送る回数'); inc('Chat API: 要求', reqs.length); }
  return fakeChatFetch(reqs);
};

// ── データ ──
DEMO.seed(h);
for (let i = 1; i <= N_EXTRA; i++) {
  const id = 'X' + String(i).padStart(3, '0');
  h.add('staffs', { staff_id: id, name: '架空 ' + i, role: '学生', skills: 'テイク', available_slots: '木4,月1', assist_slots: '',
    slots_updated_at: '2026-09-15 20:00:00' });
  h.add('contacts', { staff_id: id, name: '架空 ' + i, account: 'Y259' + String(i).padStart(3, '0'), phone: '' });
}
// スクリプトプロパティ（seed の h.reset() が消すので、そのあとに入れる）。公開 URL も保存済み＝ふだんの状態
h.props.SPREADSHEET_ID = 'main';
h.props.CONTACTS_SPREADSHEET_ID = 'contacts';
h.props.APP_URL = 'https://example.invalid/app/exec';
h.props.CHAT_WEBHOOK_URL = 'https://chat.googleapis.com/v1/spaces/STAFF/messages?key=k&token=t';
// ふだんの状態：全員が支援室との DM を承認している
h.db.contacts.forEach((c) => {
  const e = G.emailOfAccount_(c.account);
  h.chat.spaces[e] = 'spaces/DM-' + e.split('@')[0];
  h.chat.accepted[e] = true;
});
const N_STUDENTS = h.db.staffs.filter((s) => s.role === '学生').length;
const students = () => h.db.staffs.filter((s) => s.role === '学生').map((s) => s.staff_id);

// ── 1回の実行として数える ──
function resetExec() {
  ctx.SS_CACHE_ = {};
  ctx.SHEET_OBJ_CACHE_ = {};
  ctx.SHEET_DATA_CACHE_ = {};
  ctx.LOCK_DEPTH_ = 0;
}
function as(staffId) {
  const s = h.row('staffs', 'staff_id', staffId);
  h.setUser({ staff_id: staffId, name: s.name, role: s.role, email: G.emailOfAccount_(h.row('contacts', 'staff_id', staffId).account) });
  h.deployerEmail = 'shienshitsu@mail.ryukoku.ac.jp';
}
const results = [];
/**
 * 1つの操作を数える。opts.ok(戻り値) が文字列を返したら、その操作は成り立たなかった（例外と同じく失敗にする）。
 * 成り立たなかった操作の回数は、表に出しても意味が無い（拒否された経路の回数になる・PR #77 のレビュー）
 */
function run(label, who, fn, opts) {
  opts = opts || {};
  if (!who) { results.push({ label: label, counts: {}, sheets: [], err: opts.skip || '測れる人がいません' }); return null; }
  as(who);
  // cold：その人の本人確認がキャッシュに無い。emptyCache：本人確認だけ載っていて、ほかのキャッシュ
  // （periods・terms の MasterCache、授業の無い日の計算結果 D53 など）が空＝世代が切れた・シートを直した直後
  if (opts.cold || opts.emptyCache) { h.cache.clear(); G.keepIdentityCacheAlive(); }
  if (!opts.cold) { resetExec(); try { G.getCurrentUser_(); } catch (e) { /* キャッシュに載せる */ } }
  // warm：同じ操作を数えずに1回先に済ませ、キャッシュが載ったふだんの状態で数える。読むだけの操作にしか使わない
  if (opts.warm) { resetExec(); try { fn(); } catch (e) { /* 数えるほうで同じ例外が出る */ } }
  if (opts.editor) h.deployerEmail = h.email;   // GAS エディタから実行（requireEditorRun_）
  resetExec();
  C = {};
  SHEETS = [];
  let err = '';
  let ret = null;
  try { ret = fn(); } catch (e) { err = e.message; }
  if (!err && opts.ok) err = opts.ok(ret) || '';
  results.push({ label: label, counts: C, sheets: SHEETS, err: err });
  C = {};
  SHEETS = [];
  return err ? null : ret;
}
// DM の状態を聞いた結果が、全員「承認済み」で返ったか（Chat API の失敗は state: 'error' で返るので、件数だけでは分からない）
const allJoined = (ids) => (r) => {
  const bad = ids.filter((id) => !r || !r[id] || r[id].state !== 'joined');
  return bad.length ? 'DM の状態が承認済みで返らなかった人が ' + bad.length + ' 人（例：' + bad[0] + ' → ' +
    JSON.stringify(r && r[bad[0]]) + '）' : '';
};
const okFlag = (name) => (r) => (r && r.ok === true ? '' : name + ' が成り立ちませんでした：' + JSON.stringify(r).slice(0, 120));

// 本番はトリガーが入っていて、本人確認キャッシュ（D48）が動いている
G.keepIdentityCacheAlive();
const STU = 'S02';
const STAFF = 'T01';
const DM_MAX = h.value('DM_STATES_MAX');   // 名簿の「DM の承認を確かめる」が1回に聞ける人数

// 本人確認が壊れて別の画面（登録がありません・はじめに・準備中など）へ分岐すると、少ない回数で終わって上限を通ってしまう。
// シフト確認（home）が返ったことを確かめてから数える
const openedHome = (r) => (r && r.templateFile === 'home' ? '' : 'シフト確認の画面が返りませんでした：' + (r && r.templateFile));
run('画面を開く（doGet・本人確認キャッシュあり）', STU, () => G.doGet({ parameter: { page: 'home' } }), { ok: openedHome });
run('画面を開く（doGet・本人確認キャッシュなし）', STU, () => G.doGet({ parameter: { page: 'home' } }), { cold: true, ok: openedHome });
// シフト確認はいちばんよく開く画面なので、ふだん（キャッシュが載っている）と、キャッシュが切れたときの両方を数える。
// 以前は直前の「本人確認キャッシュなし」がキャッシュを空にしたまま数えていて、ふだんより 8 回多い 15 回を上限にしていた
run('シフト確認の中身（getTimetable）', STU, () => G.getTimetable(null), { warm: true });
run('シフト確認の中身（getTimetable・キャッシュが切れたとき）', STU, () => G.getTimetable(null), { emptyCache: true });
run('DM の帯の確認（getMyDmStatus・承認済み）', STU, () => G.getMyDmStatus(),
  { ok: (r) => (r && r.state === 'joined' ? '' : 'DM の状態が承認済みになりません：' + JSON.stringify(r)) });
// 欠勤連絡の結果（欠員 ID・候補）を、続く回答・承諾に使う
const absence = run('欠勤連絡を出す（submitAbsence・木4 に空きのある候補へ）', 'S01', () => G.submitAbsence('C40', DEMO.WEEK.木, false),
  { ok: (r) => (r && r.vacancy_id && !r.recruitClosed && (r.candidates || []).length ? '' : '代行の募集になりませんでした') });
if (absence) results[results.length - 1].label = '欠勤連絡を出す（submitAbsence・候補 ' + absence.candidates.length + '人）';
const cand = absence ? String(absence.candidates[0].staff_id) : '';
const vNew = absence ? absence.vacancy_id : '';
run('回答の画面の中身（getVacancyForRespond）', cand, () => G.getVacancyForRespond(vNew),
  { skip: '欠勤連絡が成り立たなかったので測れません' });
run('承諾する（respondToVacancy・先着で確定）', cand, () => G.respondToVacancy(vNew, '承諾'),
  { skip: '欠勤連絡が成り立たなかったので測れません', ok: (r) => (r && r.ok && r.confirmed ? '' : '先着で確定しませんでした：' + JSON.stringify(r).slice(0, 120)) });
run('欠員一覧（getOpenVacancies）', STU, () => G.getOpenVacancies());
run('欠員補充管理の中身（getVacanciesForManage）', STAFF, () => G.getVacanciesForManage());
run('欠員補充管理の DM の確認（getDmStates・3人）', STAFF, () => G.getDmStates(['S01', 'S02', 'S03']), { ok: allJoined(['S01', 'S02', 'S03']) });
// V005 は水2（中村が欠勤・相方は田中 S03）。相方は選べないので、空きのある小林 S06 を確定する
run('職員が代行者を確定（confirmSubstitute）', STAFF, () => G.confirmSubstitute('V005', 'S06'), { ok: okFlag('確定') });
run('締切の確認（closeExpiredRecruits・閉じる欠員あり）', STAFF, () => G.closeExpiredRecruits(),
  { ok: (r) => (r && r.notified.length && !r.errors.length ? '' : '締切で閉じる欠員がありませんでした：' + JSON.stringify(r)) });
run('締切の確認（closeExpiredRecruits・ふだん＝10分ごと）', STAFF, () => G.closeExpiredRecruits(),
  { ok: (r) => (r && !r.notified.length && !r.errors.length ? '' : 'ふだんの状態になっていません：' + JSON.stringify(r)) });
run('本人確認キャッシュの延長（keepIdentityCacheAlive・15分ごと）', STAFF, () => G.keepIdentityCacheAlive());
run('マイページの中身（getMyProfile）', STU, () => G.getMyProfile());
run('マイページを保存（updateMyProfile）', STU, () => G.updateMyProfile(
  { phone: '090-0000-1002', skills: ['テイク'], slotsByType: { 'テイク': ['月1', '水2', '水3', '木4'], '介助': [] } }));
run('スタッフ名簿の中身（getStaffRoster）', STAFF, () => G.getStaffRoster());
// 名簿の画面と同じく、本人の確認が済んだ学生に聞く（roster.html の checkDm）。
// 1回に聞けるのは DM_MAX 人まで（画面も同じ上限）。超えるときは先頭の DM_MAX 人で数える
// 連絡先の行が無い学生（名簿の「ログイン不可」）は画面でも聞かないので外す（isUnconfirmedContact_ は行が無いと false を返す）
const confirmedStudents = students().filter((id) => {
  const c = h.row('contacts', 'staff_id', id);
  return !!c && !G.isUnconfirmedContact_(c);
});
const dmIds = confirmedStudents.slice(0, DM_MAX);
run('名簿の DM の承認を確かめる（getDmStates・' + dmIds.length + '人' + (confirmedStudents.length > DM_MAX ? '・上限で打ち切り' : '') + '）',
  STAFF, () => G.getDmStates(dmIds), { ok: allJoined(dmIds) });
run('スタッフの登録（registerStaff・19人）', STAFF, () => G.registerStaff(Array.from({ length: 19 }, (_, i) => (
  { account: 'Y26' + String(9000 + i), family_name: '新人', given_name: '架空' + i }))),
  { ok: (r) => (r && r.ok && (r.registered || []).length === 19 ? '' : '19人が登録されませんでした：' + JSON.stringify(r).slice(0, 120)) });
run('一括の DM（sendDmAnnouncement・全員）', STAFF, () => G.sendDmAnnouncement(),
  { editor: true, ok: (r) => (r && r.sent > 0 && !r.failed.length ? '' : '一括の DM が全員に届きませんでした：' + JSON.stringify(r).slice(0, 120)) });

// ── 表を出す ──
const sum = (o, prefix) => Object.keys(o).filter((k) => k.indexOf(prefix) === 0).reduce((a, k) => a + o[k], 0);
console.log('API の呼び出し回数（1回の実行あたり・学生 ' + N_STUDENTS + ' 人の架空データ）');
console.log('シート＝開く・シートを取る・読む・行数を調べる・書く・反映の合計（1回 0.2〜0.4 秒・2026-10-28 実測）\n');
console.log(['シート', 'プロパティ', 'キャッシュ', 'Chat要求', 'Webhook', '操作'].join('\t'));
let failed = 0;
results.forEach((r) => {
  const c = r.counts;
  console.log([sum(c, 'シート'), c['プロパティ'] || 0, c['キャッシュ'] || 0, c['Chat API: 要求'] || 0,
    c['職員スペース（Webhook）'] || 0, r.label + (r.err ? '  ⚠ ' + r.err : '')].join('\t'));
  if (r.err) failed++;
  if (DETAIL) {
    Object.keys(c).forEach((k) => console.log('\t\t' + k + ': ' + c[k]));
    if (r.sheets.length) console.log('\t\t読んだシート: ' + r.sheets.join(' '));
  }
});
const perDay = (min) => Math.round(24 * 60 / min);
const CHECK_MIN = h.value('RECRUIT_DEADLINE_CHECK_INTERVAL_MIN');
const idle = results.filter((r) => r.label.indexOf('ふだん＝10分ごと') !== -1)[0];
console.log('\nトリガー（1日あたり）：締切の確認 ' + perDay(CHECK_MIN) + ' 回 × シート ' +
  sum(idle.counts, 'シート') + ' ＝ 約 ' + perDay(CHECK_MIN) * sum(idle.counts, 'シート') + ' 回');
if (failed) {
  console.log('\n⚠ 動かなかった操作があります（' + failed + ' 件）。数え方かデータを直してください。');
  process.exitCode = 1;
}
if (CHECK) {
  console.log('\nシートの回数の上限（--check）');
  let over = 0;
  BUDGET.forEach((b) => {
    const r = results.filter((x) => x.label.indexOf(b[0]) === 0)[0];
    if (!r) { console.log('  ❌ 見つからない操作：' + b[0] + '（名前を変えたら BUDGET も直す）'); over++; return; }
    if (r.err) { console.log('  ❌ ' + b[0] + '：動かなかった（' + r.err + '）'); over++; return; }
    const n = sum(r.counts, 'シート');
    if (n > b[1]) { console.log('  ❌ ' + r.label + '：' + n + ' 回（上限 ' + b[1] + '）。--detail で読んだシートを見る'); over++; }
    else if (n < b[1]) console.log('  ✅ ' + r.label + '：' + n + ' 回（上限 ' + b[1] + '。減ったので BUDGET を ' + n + ' に下げてよい）');
    else console.log('  ✅ ' + r.label + '：' + n + ' 回');
  });
  if (over) process.exitCode = 1;
}
