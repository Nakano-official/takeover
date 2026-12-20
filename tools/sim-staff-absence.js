/**
 * 職員が、電話などで受けた欠勤を代わりに登録する（issue #67）の検証
 *
 *     node tools/sim-staff-absence.js
 *
 *   - 休む人はそのコマの担当だけ（サーバーで確かめる）。学生は使えない
 *   - 登録したあとの流れ（代行の募集・締切・候補0人）は、学生が出したときと同じ
 *   - だれが登録したかは列を増やさず、職員スペースへの知らせに「登録: 職員名（職員が代わりに登録）」と書く
 *   - 休む本人へ DM で「職員が、あなたの欠勤を登録しました」と知らせる
 * Notify.gs も本物を読み込み、Chat API だけ偽物（fakeChat）にして文面を見る。
 */
const { Harness } = require('./gas-harness');

const posts = [];
const h = new Harness();
h.stub({
  UrlFetchApp: {
    fetch: function (url, o) { posts.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '' }; },
    fetchAll: function (reqs) { return reqs.map(function (r) { posts.push(JSON.parse(r.payload).text); return { getResponseCode: () => 200, getContentText: () => '' }; }); },
  },
  ScriptApp: { getService: function () { return { getUrl: function () { return 'https://script.google.com/macros/s/X/exec'; } }; } },
});
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs', 'Notify.gs']);
const G = h.G;
const T = h.time;
h.fakeChat();

function setup(startInMin) {
  h.reset();
  posts.length = 0;
  h.chat.log.length = 0;
  h.props.CHAT_WEBHOOK_URL = 'https://chat.googleapis.com/v1/spaces/STAFF/messages?key=k&token=t';
  h.props.APP_URL = 'https://script.google.com/macros/s/X/exec';
  const D = T.dayJp();
  h.add('periods', { period: '3', start_time: T.hhmmIn(startInMin), end_time: T.hhmmIn(startInMin + 90) });
  [['S1', '欠勤 一郎', ''], ['S2', '相方 二郎', ''], ['S3', '候補 三郎', D + '3'], ['S4', '外の 四郎', '']].forEach(function (p, i) {
    h.add('staffs', { staff_id: p[0], name: p[1], role: '学生', skills: 'テイク', available_slots: p[2] });
    h.add('contacts', { staff_id: p[0], name: p[1], account: 'Y25900' + (i + 1) });
  });
  h.add('staffs', { staff_id: 'T1', name: '支援室 職員', role: '職員' });
  h.add('contacts', { staff_id: 'T1', name: '支援室 職員', account: 'SHIENSHITSU' });
  h.add('courses', { course_id: 'C001', quarter: '2026-前期', day: D, period: '3', support_type: 'テイク',
    user_student: '利用学生', staff_a_id: 'S1', staff_b_id: 'S2' });
  asStaff();
}
const asStaff = () => h.setUser({ staff_id: 'T1', name: '支援室 職員', role: '職員' });
const dmTo = (n) => h.chat.log.filter((x) => x.email === 'y25900' + n + '@mail.ryukoku.ac.jp').map((x) => x.text);
const errOf = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
const today = T.today();

console.log('===== 職員が代わりに欠勤を登録する（#67）=====');

h.section('1) 休む人の候補（そのコマの担当）');
setup(90);
let t = G.getAbsenceTargets('C001', today);
h.check(t.length === 2 && t[0].staff_id === 'S1' && t[0].name === '欠勤 一郎' && t[1].staff_id === 'S2', '★そのコマの担当（2人）を名前つきで返す');
h.check(t.every((p) => p.already === false), 'まだだれも登録していない');

h.section('2) 代わりに登録する');
let r = G.submitAbsenceByStaff('C001', today, 'S1', true);
const v = h.row('vacancies', 'vacancy_id', r.vacancy_id);
h.check(v && v.absent_staff_id === 'S1', '★欠勤した人は選んだ担当（職員ではない）');
h.check(r.candidates.length === 1 && dmTo(3).some((x) => /代行のお願いです/.test(x)), '★学生が出したときと同じく、候補へ代行を依頼する');
const staffPost = posts.filter((x) => /欠員が発生しました/.test(x))[0] || '';
h.check(/登録: 支援室 職員（職員が代わりに登録）/.test(staffPost), '★職員スペースへの知らせに、だれが代わりに登録したかを書く');
h.check(dmTo(1).some((x) => /職員（支援室 職員）が、あなたの欠勤を登録しました/.test(x) && /シフト確認: /.test(x)), '★休む本人へ DM で知らせる（リンク付き）');
h.check(r.absentNotice && r.absentNotice.sent === true, '本人へ知らせたかを画面へ返す');
t = G.getAbsenceTargets('C001', today);
h.check(t[0].already === true && t[1].already === false, '登録した人は「もう登録済み」になる');
h.check(/既に登録されています/.test(errOf(() => G.submitAbsenceByStaff('C001', today, 'S1', true))), '同じ欠勤を二重に登録しない');

h.section('2b) ★決着した欠勤も、もう一度は出せない（issue #94）');
[['補充済', 'S3'], ['1人テイク', ''], ['職員対応', ''], ['休講', '']].forEach(function (pair) {
  setup(90);
  const first = G.submitAbsenceByStaff('C001', today, 'S1', true);
  const row = h.row('vacancies', 'vacancy_id', first.vacancy_id);
  row.result = pair[0]; row.substitute_staff_id = pair[1];
  h.chat.log.length = 0; posts.length = 0;
  const before = h.db.vacancies.length;
  const tt = G.getAbsenceTargets('C001', today);
  h.check(tt[0].already === true && tt[1].already === false, pair[0] + '：決着したあとも「もう登録済み」と出す（相方は選べる）');
  const msg = errOf(() => G.submitAbsenceByStaff('C001', today, 'S1', true));
  h.check(/既に登録されています/.test(msg) && /再オープン/.test(msg), '★' + pair[0] + '：もう一度は登録しない（再オープンへ案内する）');
  h.setUser({ staff_id: 'S1', name: '欠勤 一郎', role: '学生' });
  h.check(/既に登録されています/.test(errOf(() => G.submitAbsence('C001', today))), pair[0] + '：学生本人が出しても同じく止める');
  asStaff();
  h.check(h.db.vacancies.length === before && dmTo(3).length === 0 && posts.length === 0, pair[0] + '：欠員は増えず、候補にも職員スペースにも何も届かない');
});
setup(90);
G.submitAbsenceByStaff('C001', today, 'S1', true);
h.check(/既に登録されています。$/.test(errOf(() => G.submitAbsenceByStaff('C001', today, 'S1', true))), 'まだ決着していないときは、今まで通りの言葉');
h.check(G.submitAbsenceByStaff('C001', today, 'S2', true).vacancy_id, '相方の欠勤は別に出せる（2人とも休む）');

h.section('3) 守り');
h.check(/担当ではありません/.test(errOf(() => G.submitAbsenceByStaff('C001', today, 'S4', true))), '★担当でない人は選べない');
h.check(/休む人を選んで/.test(errOf(() => G.submitAbsenceByStaff('C001', today, '', true))), '休む人が空なら弾く');
h.check(/過去の日付/.test(errOf(() => G.submitAbsenceByStaff('C001', T.dateIn(-7), 'S2', true))), '過ぎた日は弾く（学生と同じ）');
h.setUser({ staff_id: 'S3', name: '候補 三郎', role: '学生' });
h.check(/職員権限/.test(errOf(() => G.submitAbsenceByStaff('C001', today, 'S2', true))), '★学生は使えない');
h.check(/職員権限/.test(errOf(() => G.getAbsenceTargets('C001', today))), '学生は候補の一覧も見られない');

h.section('4) 授業が終わってから・候補0人でも、学生と同じ流れ');
setup(-100);
r = G.submitAbsenceByStaff('C001', today, 'S2', true);
h.check(r.lateAbsence === true && r.candidates.length === 0, '授業が終わってからは募集しない');
h.check(posts.some((x) => /授業が終わってからの欠勤連絡/.test(x) && /登録: 支援室 職員（職員が代わりに登録）/.test(x)), '★職員スペースへの知らせにも、代わりに登録したことを書く');
setup(90);
h.row('staffs', 'staff_id', 'S3').available_slots = '';
r = G.submitAbsenceByStaff('C001', today, 'S1', true);
h.check(r.recruitClosed === true && posts.some((x) => /補充候補がいませんでした/.test(x) && /職員が代わりに登録/.test(x)), '候補0人のときも同じ');

h.section('5) 学生が自分で出すときは今まで通り');
setup(90);
h.setUser({ staff_id: 'S1', name: '欠勤 一郎', role: '学生' });
r = G.submitAbsence('C001', today);
h.check(r.candidates.length === 1, '学生の欠勤連絡は今まで通り募集する');
h.check(!posts.some((x) => /職員が代わりに登録/.test(x)), '★学生が自分で出したときは「代わりに登録」と書かない');
h.check(!dmTo(1).some((x) => /あなたの欠勤を登録しました/.test(x)), '本人への「職員が登録しました」は送らない');
h.check(/担当ではありません/.test(errOf(() => { h.setUser({ staff_id: 'S4', name: '外の 四郎', role: '学生' }); G.submitAbsence('C001', today); })),
  '学生は自分の担当のコマしか出せない（今まで通り）');

h.section('6) ★確かめてから書くまでを1つのロックの中で（学生と職員が同時に出しても1件だけ・PR #84 のレビュー）');
setup(90);
(function () {
  const ctx = h.context;
  const realLock = ctx.withLock_;
  const realRead = ctx.readRows_;
  const realAppend = ctx.appendRowWithId_;
  let depth = 0;
  let lockNo = 0;
  const ev = [];
  ctx.withLock_ = function (fn) { depth++; if (depth === 1) lockNo++; try { return fn(); } finally { depth--; } };
  ctx.readRows_ = function (s) { if (s === 'vacancies') ev.push({ what: 'read', depth: depth, lock: lockNo }); return realRead(s); };
  ctx.appendRowWithId_ = function (s, a, b, c) { if (s === 'vacancies') ev.push({ what: 'append', depth: depth, lock: lockNo }); return realAppend(s, a, b, c); };
  try {
    G.submitAbsenceByStaff('C001', today, 'S1', true);
  } finally {
    ctx.withLock_ = realLock; ctx.readRows_ = realRead; ctx.appendRowWithId_ = realAppend;
  }
  const app = ev.filter((e) => e.what === 'append')[0];
  const readBefore = ev.slice(0, ev.indexOf(app)).filter((e) => e.what === 'read').pop();
  h.check(app && app.depth > 0, '欠員の行はロックの中で書く');
  h.check(readBefore && readBefore.depth > 0 && readBefore.lock === app.lock, '★二重の登録を確かめる読み取りも、同じロックの中');
})();

h.section('7) ★登録の結果に、通知を実際に送れたかを出す（PR #84 のレビュー）');
const { loadPage } = require('./page-vm');
const home = loadPage('home', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
let txt = home.ctx.staffAbsenceNotifyText({ staff: false, candidates: [{ name: '候補 三郎', sent: true }, { name: '候補 四郎', sent: false }], errors: [] });
h.check(/送れた人：1 人/.test(txt) && /届かなかった人：候補 四郎/.test(txt), '★候補のうち、届いた人数と届かなかった人を出す');
h.check(/職員スペースへ知らせられませんでした/.test(txt), '★職員スペースへ送れなかったことを出す');
txt = home.ctx.staffAbsenceNotifyText({ staff: true, candidates: [{ name: '候補 三郎', sent: true }], errors: [] });
h.check(!/届かなかった/.test(txt) && !/職員スペース/.test(txt), '全部届いたときは警告を出さない');
h.check(/送れませんでした/.test(home.ctx.staffAbsenceNotifyText({ error: '通信できません' })), '通知そのものが失敗したときも出す');

process.exitCode = h.report();
