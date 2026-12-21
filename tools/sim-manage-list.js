/**
 * 欠員補充管理の一覧の並び順と、出す範囲の検証（issue #115）— Node 上で実行する
 *
 *     node tools/sim-manage-list.js
 *
 * 守りたいこと：
 *   1. 前の学期の確定済みの欠員は出さない（今の学期の始まりから）
 *   2. 決着していない欠員は、古くても出し続ける（職員の判断が残っている）
 *   3. 同じ区分の中は、決着待ち・確定済みは授業の日が新しい順、募集中は近い順
 */
const { Harness } = require('./gas-harness');
const { loadPage } = require('./page-vm');

const h = new Harness();
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs',
  'Input.gs', 'code.js', 'Timetable.gs', 'Identity.gs']);
const G = h.G;
const T = h.time;

function setup(terms) {
  h.reset();
  terms.forEach((t) => h.add('terms', { term_id: t[0], system: t[1], start_date: T.dateIn(t[2]), end_date: T.dateIn(t[3]) }));
  h.add('periods', { period: '1', start_time: '09:15', end_time: '10:45' });
  h.add('periods', { period: '2', start_time: '11:00', end_time: '12:30' });
  [['S1', '学生 一郎'], ['S2', '学生 二郎'], ['S3', '代行 三郎']].forEach((s) => {
    h.add('staffs', { staff_id: s[0], name: s[1], role: '学生', skills: 'テイク' });
    h.add('contacts', { staff_id: s[0], name: s[1], email: s[0].toLowerCase() + '@mail.ryukoku.ac.jp' });
  });
  h.add('staffs', { staff_id: 'T1', name: '職員 花子', role: '職員' });
  h.add('contacts', { staff_id: 'T1', name: '職員 花子', email: 't1@mail.ryukoku.ac.jp' });
  h.add('courses', { course_id: 'C1', quarter: 'X-後期', day: '月', period: '1', support_type: 'テイク', user_student: '架空 花子', staff_a_id: 'S1', staff_b_id: 'S2' });
  h.add('courses', { course_id: 'C2', quarter: 'X-後期', day: '月', period: '2', support_type: 'テイク', user_student: '架空 花子', staff_a_id: 'S1', staff_b_id: 'S2' });
}
const v = (id, days, course, result) => h.add('vacancies', {
  vacancy_id: id, date: T.dateIn(days), course_id: course || 'C1', absent_staff_id: 'S1',
  result: result || '', substitute_staff_id: result === '補充済' ? 'S3' : '',
});
const asStaff = () => h.setUser({ staff_id: 'T1', name: '職員 花子', role: '職員', email: 't1@mail.ryukoku.ac.jp' });
const listed = () => { asStaff(); return JSON.parse(JSON.stringify(G.getVacanciesForManage())); };
const page = loadPage('manage', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
const order = (list) => { page.ctx.render(list); return list.map((x) => x.vacancy_id).join(' '); };

console.log('===== 欠員補充管理の並び順と出す範囲（#115）=====');

h.section('1) 今の学期の始まり');
const TERMS = [['X-前期', 'semester', -200, -100], ['X-後期', 'semester', -30, 90], ['X-4Q', 'quarter', -5, 90]];
setup(TERMS);
h.check(G.manageListSince_(G.readTerms_()) === T.dateIn(-30), '★今日を含む学期のうち、いちばん早く始まった学期（後期と4Qなら後期）');
setup([['X-前期', 'semester', -200, -100], ['X-後期', 'semester', 10, 120]]);
h.check(G.manageListSince_(G.readTerms_()) === T.dateIn(-200), '学期の合間は、直前に始まった学期の始まり');
setup([]);
h.check(G.manageListSince_(G.readTerms_()) === '', '学期が無ければ絞らない');

h.section('2) 前の学期の確定済みは出さない・決着していないものは出す');
setup(TERMS);
v('V_OLD_DONE', -150, 'C1', '補充済');
v('V_OLD_OPEN', -150);
v('V_DONE1', -20, 'C1', '補充済');
v('V_DONE2', -2, 'C1', '職員対応');
let list = listed();
let ids = list.map((x) => x.vacancy_id);
h.check(ids.indexOf('V_OLD_DONE') === -1, '★前の学期の確定済みの欠員は出さない');
h.check(ids.indexOf('V_OLD_OPEN') !== -1, '★前の学期でも、決着していない欠員は出す');
h.check(ids.indexOf('V_DONE1') !== -1 && ids.indexOf('V_DONE2') !== -1, '今の学期の確定済みは出す');
h.check(h.row('vacancies', 'vacancy_id', 'V_OLD_DONE') !== null, 'シートの行は消さない');
setup([]);
v('V_OLD_DONE', -150, 'C1', '補充済');
h.check(listed().length === 1, '学期が無ければ全部出す');

h.section('3) 並び順');
setup(TERMS);
v('V_DONE1', -20, 'C1', '補充済');
v('V_DONE2', -2, 'C1', '職員対応');
v('V_DONE3', -2, 'C2', '1人テイク');      // 同じ日の2限
v('V_WAIT_OLD', -150);
v('V_WAIT_NEW', -10);
v('V_OPEN_FAR', 10);
v('V_OPEN_NEAR2', 3, 'C2');
v('V_OPEN_NEAR1', 3, 'C1');
list = listed();
h.check(list.filter((x) => x.awaitingDecision).length === 2, '過去の決着していない欠員は「決着待ち」');
h.check(order(list) === 'V_WAIT_NEW V_WAIT_OLD V_OPEN_NEAR1 V_OPEN_NEAR2 V_OPEN_FAR V_DONE3 V_DONE2 V_DONE1',
  '★決着待ち（新しい順）→ 募集中（近い順・同じ日は時限の順）→ 確定済み（新しい順・同じ日は遅い時限から）：' + order(list));
const shuffled = list.slice().reverse();
h.check(order(shuffled) === order(list), 'シートの行の順に関係なく同じ並び');

process.exit(h.report());
