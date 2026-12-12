/**
 * 卒業・退職した学生スタッフ（D72・issue #135・#116）の検証 — Node 上で実行する
 *
 *     node tools/sim-graduation.js
 *
 * 守りたいこと：
 *   1. 「卒業」は職員でも学生スタッフでもない（canActAsStaff_ / worksAsStudent_ がどちらも false）
 *   2. 卒業した人はログインできない（連絡先が残っていても getCurrentUser_ が null）
 *   3. 代行の候補・シフト入力の担当の選択肢から外れる。新しく担当にはできないが、もとからの担当のコマは直せる
 *   4. 職員だけが卒業にできる。区分「学生」だけ。まだ終わっていない学期の担当・今日以降の代行がある人は止める
 *   5. 取り消すと「学生」に戻る。どちらも本人確認のキャッシュの世代（D48）を進める
 *   6. 名簿：学生・職員の数に入れず、卒業した人の数を別に返す。欠けていること（issues）を並べない
 *   7. 名簿の画面：区分「卒業した人」・年度の「この年度を卒業にする…」・最初はチェックを入れない
 */
const { Harness } = require('./gas-harness');

const h = new Harness();
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs', 'Input.gs',
  'Profile.gs', 'Roster.gs', 'StaffAdmin.gs', 'code.js', 'Identity.gs', 'Graduation.gs']);
const G = h.G;
const T = h.time;
const errOf = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

// 平日の授業がある日（土日に実行してもシフト入力が曜日で止めないように）
var DAY = [1, 2, 3].filter(function (n) { return '月火水木金'.indexOf(T.dayJp(n)) !== -1; })[0];
var genBumps = 0;
const realAdvance = h.context.advanceIdentityGen_;
h.context.advanceIdentityGen_ = function () { genBumps++; return realAdvance.apply(null, arguments); };

function setup() {
  h.reset();
  genBumps = 0;
  const D = T.dayJp(DAY);
  h.add('periods', { period: '3', start_time: '13:15', end_time: '14:45' });
  h.add('terms', { term_id: '2026-後期', system: 'semester', start_date: T.dateIn(-60), end_date: T.dateIn(60) });
  h.add('terms', { term_id: '2026-前期', system: 'semester', start_date: T.dateIn(-240), end_date: T.dateIn(-120) });
  [
    ['S1', '欠勤 一郎', '学生', 'テイク', '3', 'Y240001'],
    ['S2', '相方 二郎', '学生', 'テイク', '3', 'Y240002'],
    ['G1', '卒業 三郎', '学生', 'テイク', '3', 'Y220001'],   // これから卒業にする人（空きコマも業務も残っている）
    ['G2', '前期 四郎', '学生', 'テイク', '3', 'Y220002'],   // 前期（終わった学期）のコマだけ担当
    ['A1', '管理 太郎', '管理者', 'テイク', '3', 'Y230001'],
    ['T1', '職員 花子', '職員', '', '', 'SHIENSHITSU'],
  ].forEach(function (s) {
    h.add('staffs', { staff_id: s[0], name: s[1], role: s[2], skills: s[3], available_slots: s[4] ? D + s[4] : '' });
    h.add('contacts', { staff_id: s[0], name: s[1], account: s[5], phone: '090-0000-0000', confirmed_at: '2026-10-01 10:00:00' });
  });
  h.add('courses', { course_id: 'C001', quarter: '2026-後期', day: D, period: '3', support_type: 'テイク',
    user_student: '利用 学生', staff_a_id: 'S1', staff_b_id: 'S2' });
  h.add('courses', { course_id: 'C900', quarter: '2026-前期', day: D, period: '3', support_type: 'テイク',
    user_student: '利用 学生', staff_a_id: 'G2', staff_b_id: '' });
  h.add('vacancies', { vacancy_id: 'V001', course_id: 'C001', date: T.dateIn(DAY), absent_staff_id: 'S1' });
  h.cache.clear();
}
function as(id) {
  const s = h.row('staffs', 'staff_id', id);
  h.setUser({ staff_id: id, name: s.name, role: s.role, email: String(h.row('contacts', 'staff_id', id).account).toLowerCase() + '@mail.ryukoku.ac.jp' });
}
const role = (id) => h.row('staffs', 'staff_id', id).role;
const course = () => h.row('courses', 'course_id', 'C001');
const ids = (list) => list.map((c) => c.staff_id).sort().join(',');

console.log('===== 卒業・退職した学生スタッフ（D72・issue #135・#116）=====');

h.section('1) 役割の判定');
h.check(!G.canActAsStaff_('卒業') && !G.worksAsStudent_('卒業') && !G.isStaffOnly_('卒業'), '「卒業」は職員でも学生スタッフでもない');
h.check(G.isGraduated_(' 卒業 ') && !G.isGraduated_('学生') && !G.isGraduated_(''), 'isGraduated_（前後の空白は見ない）');

h.section('2) 職員が卒業にする');
setup();
as('S2');
h.check(/職員権限/.test(errOf(() => G.markGraduated(['G1']))) && role('G1') === '学生', '学生は卒業にできない');
as('T1');
var res = G.markGraduated(['G1', 'G2', ' G1 ']);
h.check(res.marked.map((m) => m.staff_id).sort().join(',') === 'G1,G2' && role('G1') === '卒業' && role('G2') === '卒業',
  '★卒業にする（同じ人を2回送っても1回だけ）・終わった学期だけの担当は止めない');
h.check(genBumps === 1, '★本人確認のキャッシュの世代を進める（D48）');
h.check(!!h.row('staffs', 'staff_id', 'G1') && h.row('contacts', 'staff_id', 'G1').account === 'Y220001' &&
  h.row('contacts', 'staff_id', 'G1').phone === '090-0000-0000', '★名簿の行と連絡先（学籍番号・電話）は消さない');
h.check(h.row('courses', 'course_id', 'C900').staff_a_id === 'G2', '過去のコマの担当はそのまま（記録に名前を出す）');

h.section('3) 卒業にしない人');
setup();
as('T1');
res = G.markGraduated(['S1', 'A1', 'T1', 'NOPE']);
const why = (id) => (res.skipped.filter((s) => s.staff_id === id)[0] || {}).why || '';
h.check(res.marked.length === 0 && role('S1') === '学生' && role('A1') === '管理者' && role('T1') === '職員', '★誰も書き換えない');
h.check(/コマの担当/.test(why('S1')), '★まだ終わっていない学期のコマの担当：' + why('S1'));
h.check(/区分が「管理者」/.test(why('A1')) && /区分が「職員」/.test(why('T1')), '★管理者・職員はこの画面から卒業にできない');
h.check(/名簿にいません/.test(why('NOPE')), '名簿にいない ID');
h.check(genBumps === 0, '何も変えなければ世代を進めない');
// 今日以降の代行
setup();
h.row('vacancies', 'vacancy_id', 'V001').substitute_staff_id = 'G1';
as('T1');
res = G.markGraduated(['G1']);
h.check(res.marked.length === 0 && /代行に決まっています/.test(res.skipped[0].why), '★今日以降の代行に決まっている人は止める');
h.row('vacancies', 'vacancy_id', 'V001').date = T.dateIn(-3);
res = G.markGraduated(['G1']);
h.check(res.marked.length === 1, '過ぎた代行だけなら卒業にできる');
// 単発のコマ・学期が分からないコマ
setup();
h.add('courses', { course_id: 'C010', quarter: '2026-前期', date: T.dateIn(5), day: T.dayJp(5), period: '3', support_type: 'テイク', staff_a_id: 'G1' });
as('T1');
h.check(/コマの担当/.test(G.markGraduated(['G1']).skipped[0].why), '★今日以降の単発のコマ（D27）の担当は止める');
setup();
h.add('courses', { course_id: 'C011', quarter: '2099-謎', day: T.dayJp(DAY), period: '3', support_type: 'テイク', staff_b_id: 'G1' });
as('T1');
h.check(G.markGraduated(['G1']).marked.length === 0, '学期が分からないコマの担当は、終わっていない側に倒して止める');
setup();
as('T1');
h.check(/選んでください/.test(errOf(() => G.markGraduated([]))) && /不正/.test(errOf(() => G.markGraduated('G1'))), '空・配列でないものは止める');

h.section('4) 卒業した人はログインできない・候補や選択肢から外れる');
setup();
as('T1');
G.markGraduated(['G1']);
h.cache.clear();
h.setEmail('y220001@mail.ryukoku.ac.jp');
h.check(G.getCurrentUser_() === null, '★卒業した人は連絡先が残っていても未登録（「登録がありません」）');
h.setEmail('y240002@mail.ryukoku.ac.jp');
h.check(G.getCurrentUser_() && G.getCurrentUser_().staff_id === 'S2', 'ほかの学生はそのまま入れる');
h.check(ids(G.findCandidates_(course(), ['S1', 'S2'], T.dateIn(DAY))) === 'A1,G2', '★代行の候補から外れる（空きコマが残っていても。G2 は学生のまま）');
as('T1');
const sids = (G.getInputData('').staff || []).map((s) => s.staff_id).sort().join(',');
h.check(sids.split(',').indexOf('G1') === -1 && sids.split(',').indexOf('S1') !== -1, '★シフト入力の担当の選択肢から外れる：' + sids);
const payload = (a, b) => ({ quarter: '2026-後期', day: T.dayJp(DAY), period: '3', support_type: 'テイク',
  user_student: '利用 学生', staff_a_id: a, staff_b_id: b });
h.check(/卒業した人は担当にできません：卒業 三郎/.test(errOf(() => G.validateCoursePayload_(payload('G1', ''), ''))),
  '★卒業した人を新しく担当にはできない');
setup();
h.row('courses', 'course_id', 'C900').staff_a_id = 'G1';
as('T1');
G.markGraduated(['G1']);
h.check(errOf(() => G.validateCoursePayload_(Object.assign(payload('G1', ''), { quarter: '2026-前期' }), 'C900')) === '',
  '★もとから担当だったコマ（過ぎた学期）を直すときは止めない');

h.section('5) 取り消す');
setup();
as('T1');
G.markGraduated(['G1']);
genBumps = 0;
var un = G.unmarkGraduated('G1');
h.check(un.ok && un.name === '卒業 三郎' && role('G1') === '学生' && genBumps === 1, '★「学生」に戻し、世代を進める');
h.check(/なっていません/.test(errOf(() => G.unmarkGraduated('G1'))) && /なっていません/.test(errOf(() => G.unmarkGraduated('A1'))),
  '卒業になっていない人は取り消せない');
as('S2');
h.check(/職員権限/.test(errOf(() => G.unmarkGraduated('G1'))), '学生は取り消せない');

h.section('6) 名簿');
setup();
as('T1');
G.markGraduated(['G1']);
var ro = G.getStaffRoster();
var g1 = ro.rows.filter((r) => r.staff_id === 'G1')[0];
var s1 = ro.rows.filter((r) => r.staff_id === 'S1')[0];
h.check(g1 && g1.isGraduated === true && g1.isStudent === false && g1.canGraduate === false && g1.issues.length === 0,
  '★卒業した人の行：学生に数えず、欠けていることも並べない');
h.check(s1 && s1.canGraduate === true && ro.rows.filter((r) => r.staff_id === 'A1')[0].canGraduate === false,
  '卒業にできるのは区分「学生」だけ（管理者は出さない）');
h.check(ro.summary.graduated === 1 && ro.summary.students === 4 && ro.summary.staffMembers === 1 && ro.summary.total === 5,
  '★数：学生 4・職員 1・全 5、卒業 1 は別に数える：' + JSON.stringify(ro.summary));
h.check(ro.rows[ro.rows.length - 1].staff_id === 'G1', '卒業した人は最後に並べる');

h.section('7) 名簿の画面');
{
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'roster.html'), 'utf8');
  h.check(/<option value="graduated">卒業した人<\/option>/.test(src), '区分に「卒業した人」');
  h.check(/if \(\(kind === 'graduated'\) !== !!r\.isGraduated\) return false;/.test(src), '卒業した人は「卒業した人」でだけ出す');
  h.check(/data-grad-group=/.test(src) && /この年度を卒業にする…/.test(src), '年度のまとまりに「この年度を卒業にする…」');
  h.check(/openGradDialog\(rows, false\)/.test(src), '★年度のまとめて操作は、最初にチェックを入れない');
  h.check(/\.markGraduated\(ids\)/.test(src) && /\.unmarkGraduated\(staffId\)/.test(src) && /danger: true/.test(src),
    '卒業にする前に確かめる（askConfirm）');
  h.check(!/\bconfirm\(|\balert\(/.test(src.replace(/askConfirm\(/g, '')), 'ブラウザの confirm / alert を使わない');
}

h.report();
