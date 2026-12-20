/**
 * 個別の休講（D53 の3回目・D60）の検証 — Node 上で実行する
 *
 *     node tools/sim-cancel.js
 *
 * 守りたいこと：
 *   1. 休講は**その日だけ**。授業そのもの（courses）は消えず、ほかの週はいつも通り
 *   2. 休講の日は欠勤連絡で選べず、決まっていない欠員は「休講」で締め切る
 *   3. 担当・その日の代行・職員スペースへ知らせる。**利用学生の名前は Chat に書かない**
 *   4. 「この利用者のこの日のコマを全部」で、同じ利用学生のその日のコマだけをまとめて休講にする
 *   5. 職員だけが操作できる。取り消せる
 */
const { Harness, time: T } = require('./gas-harness');
const { homeAbsence } = require('./page-vm');

/**
 * シフト確認（home.html）で、その日のそのコマの詳細に出る欠勤の欄（欠勤連絡の画面はなくした・2026-12-04）。
 * サーバーの判定と画面の判定が食い違う不具合（issue #49）は、サーバー側のテストだけでは見つからないため。
 */
const absenceOn = (courseId, date) => homeAbsence(G.getTimetable(''), '学生 一郎', date)(courseId).action;

const h = new Harness();
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs',
  'Input.gs', 'Notify.gs']);
// シフト確認の中身（getTimetable・Timetable.gs）を使うので code.js も読み込む。本人確認はハーネスの差し替えのまま使う
const keepUser_ = { getCurrentUser_: h.context.getCurrentUser_, requireStaff_: h.context.requireStaff_,
  getAppUrl_: h.context.getAppUrl_, getPublicAppUrl_: h.context.getPublicAppUrl_ };
h.load(['code.js', 'Timetable.gs']);
Object.assign(h.context, keepUser_);
const G = h.G;
// Notify.gs を読み込んだので、送信の一番下だけ差し替える（宛先と本文を記録する）。
// 学生へは DM（Chat API の偽物・h.fakeChat）、職員スペースへは Webhook（postToWebhooks_）
h.fakeChat();
const posted = [];
h.context.postToWebhooks_ = function (targets) {
  const out = {};
  targets.forEach(function (t) { posted.push(t); out[t.key] = { sent: !!t.url, reason: t.url ? '' : 'Webhook未登録' }; });
  return out;
};
h.context.notifyVacancyClosed_ = function (id, label) {
  h.notifyLog.push({ kind: 'closed', id: id, label: label });
  return { others: [], errors: [] };
};

// 1〜2週間先の、業務のある曜日（日曜を避ける）
var D = T.dateIn(8);
if (G.weekdayOf_(D) === '日') D = T.dateIn(9);
const DAY = G.weekdayOf_(D);
const NEXT = G.shiftDateStr_(D, 7);   // 翌週の同じ曜日

function setup() {
  h.reset();
  posted.length = 0; h.chat.log.length = 0;
  h.chat.log.length = 0; h.chat.fail = {};
  h.add('terms', { term_id: 'X-後期', system: 'semester', start_date: T.dateIn(-30), end_date: T.dateIn(90) });
  h.add('periods', { period: '移動前2', start_time: '10:45', end_time: '11:00', support_types: '介助', label: '移動介助' });
  h.add('periods', { period: '1', start_time: '09:15', end_time: '10:45' });
  h.add('periods', { period: '2', start_time: '11:00', end_time: '12:30' });
  [['S1', '学生 一郎'], ['S2', '学生 二郎'], ['S3', '学生 三郎'], ['S4', '代行 四郎']].forEach(function (s) {
    h.add('staffs', { staff_id: s[0], name: s[1], role: '学生', skills: 'テイク,介助' });
    h.add('contacts', { staff_id: s[0], name: s[1], email: s[0].toLowerCase() + '@mail.ryukoku.ac.jp',
      webhook_url: s[0] === 'S2' ? '' : 'https://chat.googleapis.com/v1/spaces/' + s[0] });
  });
  h.add('staffs', { staff_id: 'T1', name: '職員 花子', role: '職員' });
  h.add('contacts', { staff_id: 'T1', name: '職員 花子', email: 't1@mail.ryukoku.ac.jp' });
  const c = (id, period, type, user, a, b, extra) => Object.assign({ course_id: id, quarter: 'X-後期', day: DAY,
    period: period, support_type: type, user_student: user, staff_a_id: a, staff_b_id: b || '' }, extra || {});
  h.add('courses', c('C1', '1', 'テイク', '架空 花子', 'S1', 'S2'));
  h.add('courses', c('C2', '2', '介助', '架空 花子', 'S3', '', { move_before: 'あり' }));
  h.add('courses', c('C3', '1', 'テイク', '仮名 太郎', 'S2', ''));
  // 欠員：C1 の D は募集中、C2 の D は代行（S4）が決まっている
  h.add('vacancies', { vacancy_id: 'V1', date: D, course_id: 'C1', absent_staff_id: 'S1', result: '' });
  h.add('vacancies', { vacancy_id: 'V2', date: D, course_id: 'C2', absent_staff_id: 'S3', result: '補充済', substitute_staff_id: 'S4' });
}
const asStaff = () => h.setUser({ staff_id: 'T1', name: '職員 花子', role: '職員', email: 't1@mail.ryukoku.ac.jp' });
const asStudent = () => h.setUser({ staff_id: 'S1', name: '学生 一郎', role: '学生', email: 's1@mail.ryukoku.ac.jp' });
const errOf = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
const held = (id, d) => G.courseHeldOn_(h.row('courses', 'course_id', id), d, G.classCalendar_());

console.log('===== 個別の休講（D60）=====');

h.section('1) 職員だけが操作できる・理由は必須');
setup();
asStudent();
h.check(/職員権限/.test(errOf(() => G.cancelClass({ course_id: 'C1', date: D, reason: '教員の都合' })) || ''), '学生は休講にできない');
asStaff();
h.check(/理由/.test(errOf(() => G.cancelClass({ course_id: 'C1', date: D, reason: '' })) || ''), '理由が無ければ止める');
h.check(/過ぎた日/.test(errOf(() => G.cancelClass({ course_id: 'C1', date: T.dateIn(-7), reason: 'x' })) || ''), '過ぎた日は休講にできない');
h.check(/=/.test('=') && /数式|先頭/.test(errOf(() => G.cancelClass({ course_id: 'C1', date: D, reason: '=1+1' })) || ''),
  '数式に見える理由は受け付けない');
h.check(h.db.cancellations.length === 0, 'ここまでで休講は1件も入っていない');

h.section('2) その日のそのコマだけ休講にする');
setup();
asStaff();
const r1 = G.cancelClass({ course_id: 'C1', date: D, reason: '教員の都合' });
h.check(r1.ok && h.db.cancellations.length === 1 && h.db.cancellations[0].course_id === 'C1', '★休講の記録が1件できる');
h.check(!!h.row('courses', 'course_id', 'C1'), '★授業そのもの（courses）は消えない');
h.check(!held('C1', D).held && held('C1', D).cancelled, 'その日は「授業がない」扱い');
h.check(held('C1', NEXT).held, '★翌週の同じ曜日はいつも通り');
h.check(held('C3', D).held, '同じ時間の別の利用者のコマには影響しない');
h.check(h.row('vacancies', 'vacancy_id', 'V1').result === '休講', '★募集中の欠員は「休講」で締め切る');
h.check(h.notifiesOf('closed').some((n) => n.id === 'V1' && n.label === '休講'), '代行の候補へ締め切りを知らせる');
h.check(r1.closedVacancies === 1 && r1.courses.join() === DAY + '1限 テイク', '画面へ返す要約（利用学生の名前は入れない）');
// Chat
// 学生（S1 など）へは DM、職員スペース（'__staff__'）へは Webhook
const to = (key) => {
  if (key === '__staff__') return posted.filter((t) => t.key === '__staff_space__').pop();
  return h.dmOf(key);
};
h.check(!!to('S1') && !!to('S2') && !!to('__staff__'), '★担当A・Bと職員スペースへ知らせる');
h.check(!to('S3') && !to('S4'), '関係の無い人には送らない');
h.check(to('S1').text.indexOf('休講です') !== -1 && to('S1').text.indexOf('教員の都合') !== -1, '本文に休講と理由');
h.check(posted.concat(h.chat.log).every((t) => t.text.indexOf('架空') === -1), '★Chat に利用学生の名前を書かない');
h.check(to('__staff__').text.indexOf('職員 花子') !== -1 && to('__staff__').text.indexOf('学生 一郎') !== -1,
  '職員スペースには担当と操作した職員を書く');
h.check(r1.notify.people.every((p) => p.sent), '担当には DM で届いたと返す');
// 欠勤連絡
asStudent();
h.check(/休講です/.test(errOf(() => G.submitAbsence('C1', D)) || ''), '★休講の日は欠勤連絡を受け付けない');
h.check(/この日は休講です/.test(absenceOn('C1', D)) && absenceOn('C1', D).indexOf('の欠勤を連絡する') === -1, 'シフト確認でも「休講」と出し、欠勤の連絡を出さない');
// 二重
asStaff();
h.check(/休講です/.test(errOf(() => G.cancelClass({ course_id: 'C1', date: D, reason: 'もう一度' })) || ''), 'もう休講の日は休講にできない');

h.section('3) この利用者のこの日のコマを全部');
setup();
asStaff();
const r2 = G.cancelClass({ course_id: 'C1', date: D, reason: '利用学生の欠席', wholeDay: true });
h.check(h.db.cancellations.map((x) => x.course_id).sort().join() === 'C1,C2', '★同じ利用学生のその日のコマ（C1・C2）だけ');
h.check(held('C3', D).held, '別の利用学生のコマは休講にしない');
h.check(!!to('S3') && !!to('S4'), '★C2 の担当と、その日の代行に決まっていた人にも知らせる');
h.check(to('S3').text.indexOf('10:45〜12:30・移動を含む') !== -1, '移動の印のある介助は、移動も含む時刻で知らせる（移動も休み）');
h.check(h.row('vacancies', 'vacancy_id', 'V2').result === '補充済', '決着済みの欠員は書き換えない');
h.check(r2.courses.length === 2, '2コマを休講にしたと返す');

h.section('4) 休講を取り消す');
posted.length = 0; h.chat.log.length = 0;
asStudent();
h.check(/職員権限/.test(errOf(() => G.uncancelClass({ course_id: 'C1', date: D })) || ''), '学生は取り消せない');
asStaff();
const u1 = G.uncancelClass({ course_id: 'C2', date: D });
h.check(h.db.cancellations.map((x) => x.course_id).join() === 'C1' && held('C2', D).held, '★C2 だけ取り消せる');
h.check(!!to('S3') && to('S3').text.indexOf('取り消しました') !== -1 && !!to('__staff__'), '担当と職員スペースへ取り消しを知らせる');
const u2 = G.uncancelClass({ course_id: 'C1', date: D, wholeDay: true });
h.check(h.db.cancellations.length === 0 && held('C1', D).held, '全部取り消すと授業がある扱いに戻る');
h.check(u2.hadClosedVacancy === true && h.row('vacancies', 'vacancy_id', 'V1').result === '休講',
  '休講で締め切った欠員は戻さない（必要なら欠員補充管理で再オープン）と知らせる');
h.check(/なっていません/.test(errOf(() => G.uncancelClass({ course_id: 'C1', date: D })) || ''), '休講でない日は取り消せない');
void u1;

h.section('5) 授業を削除したら休講の記録も消す（休講と削除は別もの）');
setup();
asStaff();
G.cancelClass({ course_id: 'C3', date: D, reason: '教員の都合' });
G.deleteCourse('C3');
h.check(!h.row('courses', 'course_id', 'C3') && h.db.cancellations.length === 0, '削除したコマの休講の記録は残さない');

h.section('6) 休講を取り消したら、代行に決まっている人にも知らせる（issue #44）');
setup();
asStaff();
// 別の日・別のコマにも代行がいる（その人には送らない）
h.add('vacancies', { vacancy_id: 'V3', date: NEXT, course_id: 'C2', absent_staff_id: 'S3', result: '補充済', substitute_staff_id: 'S1' });
G.cancelClass({ course_id: 'C2', date: D, reason: '教員の都合' });
h.check(!!to('S4') && to('S4').text.indexOf('休講です') !== -1, '休講のとき、代行の人（S4）に知らせる');
posted.length = 0; h.chat.log.length = 0;
const u3 = G.uncancelClass({ course_id: 'C2', date: D });
h.check(!!to('S4') && to('S4').text.indexOf('取り消しました') !== -1, '★取り消したときも、代行の人（S4）に「いつも通り実施」を知らせる');
h.check(!!to('S4') && to('S4').text.indexOf('2限') !== -1 && to('S4').text.indexOf('1限') === -1, '代行の人には、その人のコマだけを並べる');
h.check(!to('S1'), '★別の日の代行の人（S1）には送らない');
h.check(u3.notify.people.some((p) => p.staff_id === 'S4' && p.sent), '代行の人に届いたかを画面へ返す（届かなければ職員が分かる）');
h.check(h.row('vacancies', 'vacancy_id', 'V2').substitute_staff_id === 'S4', '代行の人はそのまま担当に残る');
// 休講で締めた欠員（代行者なし）の人には送らない／代行者が残っていても決着が「補充済」でなければ送らない
setup();
asStaff();
h.row('vacancies', 'vacancy_id', 'V2').result = '職員対応';
G.cancelClass({ course_id: 'C2', date: D, reason: '教員の都合' });
posted.length = 0; h.chat.log.length = 0;
G.uncancelClass({ course_id: 'C2', date: D });
h.check(!to('S4'), '補充済でない欠員の代行者欄は宛先にしない');
// 代行の人に DM が送れなければ「届かなかった」と返し、職員スペースに氏名と電話番号を添える（D65）
setup();
asStaff();
h.row('vacancies', 'vacancy_id', 'V2').substitute_staff_id = 'S2';
h.chat.fail['s2@mail.ryukoku.ac.jp'] = true;   // S2 への DM は送れない
const rFail = G.cancelClass({ course_id: 'C2', date: D, reason: '教員の都合' });
h.check(rFail.notify.people.some((p) => p.staff_id === 'S2' && !p.sent), '★DM が送れなかった人は「届かなかった」と返す（電話で伝える）');
h.check(/DM が届かなかった人/.test(to('__staff__').text) && to('__staff__').text.indexOf('学生 二郎') !== -1,
  '★職員スペースへの知らせに、DM が届かなかった人の氏名を添える（D65）');

h.section('7) 休講にした単発コマは欠勤連絡できない（issue #45）');
setup();
asStaff();
h.add('courses', { course_id: 'C9', quarter: 'X-後期', day: DAY, period: '2', support_type: 'テイク',
  user_student: '仮名 太郎', staff_a_id: 'S1', staff_b_id: '', date: D });
G.cancelClass({ course_id: 'C9', date: D, reason: '教員の都合' });
asStudent();
const vBefore = h.db.vacancies.length;
h.check(/休講です/.test(errOf(() => G.submitAbsence('C9', D)) || ''), '★休講の単発コマは欠勤連絡を受け付けない');
h.check(h.db.vacancies.length === vBefore, '欠員を作らない（代行の募集も動かない）');
h.check(/この日は休講です/.test(absenceOn('C9', D)) && absenceOn('C9', D).indexOf('の欠勤を連絡する') === -1, '★シフト確認でも「休講」と出し、欠勤の連絡を出さない');
// 個別の休講でなければ、授業の無い日でも単発コマは今まで通り（学期外の行事・補講）
asStaff();
G.uncancelClass({ course_id: 'C9', date: D });
h.add('no_class_days', { no_class_id: 'N1', start_date: D, end_date: '', from_period: '', reason: '全学休講' });
G.clearClassCalendarCache_();
asStudent();
h.db.vacancies = h.db.vacancies.filter((v) => v.course_id !== 'C9');   // 上で（直す前のコードなら）できた欠員を消してから試す
var r9 = null;
try { r9 = G.submitAbsence('C9', D); } catch (e) { r9 = { error: e.message }; }
h.check(r9 && r9.vacancy_id, '★授業の無い日でも、休講でなければ単発コマは欠勤連絡できる（今まで通り）');

h.section('8) 休講中の欠員は再オープンも代行の確定もできない（issue #46）');
setup();
asStaff();
h.row('staffs', 'staff_id', 'S4').available_slots = DAY + '1';   // S4 は C1 の代行候補
G.cancelClass({ course_id: 'C1', date: D, reason: '教員の都合' });
h.check(h.row('vacancies', 'vacancy_id', 'V1').result === '休講', '前提：V1 は「休講」で締まっている');
h.check(/休講です/.test(errOf(() => G.reopenVacancy('V1')) || ''), '★休講中は再オープンできない');
h.check(/取り消して/.test(errOf(() => G.reopenVacancy('V1')) || ''), '先に休講を取り消すよう案内する');
h.check(h.row('vacancies', 'vacancy_id', 'V1').result === '休講', '結果は書き換えない');
// 経路の漏れで開いたままになっていても、代行を確定させない
h.row('vacancies', 'vacancy_id', 'V1').result = '';
h.setUser({ staff_id: 'S4', name: '代行 四郎', role: '学生', email: 's4@mail.ryukoku.ac.jp' });
const c4 = G.claimVacancy('V1');
h.check(c4.ok === false && /休講/.test(c4.message || ''), '★自分から代行に入れない');
h.check(/休講です/.test(errOf(() => G.respondToVacancy('V1', '承諾')) || ''), '★代行依頼に承諾できない');
asStaff();
h.check(/休講です/.test(errOf(() => G.confirmSubstitute('V1', 'S4')) || ''), '★職員も代行を確定できない');
h.check(h.row('vacancies', 'vacancy_id', 'V1').result === '' && !h.row('vacancies', 'vacancy_id', 'V1').substitute_staff_id,
  'どの経路でも代行者は書かれない');
// 休講を取り消せば、いつも通り再オープンできる
h.row('vacancies', 'vacancy_id', 'V1').result = '休講';
G.uncancelClass({ course_id: 'C1', date: D });
const ro = G.reopenVacancy('V1');
h.check(ro.ok && h.row('vacancies', 'vacancy_id', 'V1').result === '', '★休講を取り消したあとは再オープンできる');

h.section('9) 全学の授業の無い日の単発コマは、画面からも欠勤連絡できる（issue #49）');
setup();
asStaff();
h.add('courses', { course_id: 'C9', quarter: 'X-後期', day: DAY, period: '2', support_type: 'テイク',
  user_student: '仮名 太郎', staff_a_id: 'S1', staff_b_id: '', date: D });
// 学期の外の単発コマ（行事など）
const OUT = T.dateIn(120);
h.add('courses', { course_id: 'C10', quarter: 'X-後期', day: G.weekdayOf_(OUT), period: '1', support_type: 'テイク',
  user_student: '仮名 太郎', staff_a_id: 'S1', staff_b_id: '', date: OUT });
h.add('no_class_days', { no_class_id: 'N1', start_date: D, end_date: '', from_period: '', reason: '全学休講' });
G.clearClassCalendarCache_();
asStudent();
var p9 = absenceOn('C9', D);
h.check(p9.indexOf('の欠勤を連絡する') !== -1 && p9.indexOf('休講') === -1, '★全学休講の日の単発コマは、シフト確認から欠勤を連絡できる（休講と出さない）');
h.check(absenceOn('C10', OUT).indexOf('の欠勤を連絡する') !== -1, '学期の外の単発コマも今まで通り連絡できる');
h.check(absenceOn('C1', D).indexOf('の欠勤を連絡する') === -1 && absenceOn('C1', NEXT).indexOf('の欠勤を連絡する') !== -1,
  '★毎週のコマは、全学休講の日には今まで通り欠勤の連絡を出さない（翌週は出す）');
const s9 = G.submitAbsence('C9', D);
h.check(!!s9.vacancy_id, 'サーバーも受け付ける（画面とサーバーの判定が揃う）');
// 同じ単発コマを個別に休講にしたら、画面もサーバーも止める
asStaff();
G.cancelClass({ course_id: 'C9', date: D, reason: '教員の都合' });
asStudent();
p9 = absenceOn('C9', D);
h.check(p9.indexOf('の欠勤を連絡する') === -1 && /休講/.test(p9), '★個別に休講にした単発コマは、シフト確認から欠勤を連絡できない');
h.check(/休講です/.test(errOf(() => G.submitAbsence('C9', D)) || ''), '★サーバーも受け付けない');

h.section('10) 休講のあとで同じ日を全学休講にしても、休講を見落とさない（issue #50）');
setup();
asStaff();
h.row('staffs', 'staff_id', 'S4').available_slots = DAY + '1';
G.cancelClass({ course_id: 'C1', date: D, reason: '教員の都合' });
h.add('no_class_days', { no_class_id: 'N1', start_date: D, end_date: '', from_period: '', reason: '全学休講' });
G.clearClassCalendarCache_();
h.check(!held('C1', D).held, '前提：その日は授業の無い日でもある');
h.check(G.cancelledNotice_(h.row('courses', 'course_id', 'C1'), D).indexOf('教員の都合') !== -1,
  '★全学休講と重なっても、個別の休講を見つける');
posted.length = 0; h.chat.log.length = 0;
const resBefore = h.db.responses.length;
h.check(/休講です/.test(errOf(() => G.reopenVacancy('V1')) || ''), '★再オープンできない');
const v1 = h.row('vacancies', 'vacancy_id', 'V1');
h.check(v1.result === '休講' && !v1.substitute_staff_id, '欠員の結果と代行者は変えない');
h.check(h.db.responses.length === resBefore && posted.length === 0, '回答も募集の通知も作らない');
// 経路の漏れで開いたままでも、代行の回答・確定で止める
v1.result = '';
h.setUser({ staff_id: 'S4', name: '代行 四郎', role: '学生', email: 's4@mail.ryukoku.ac.jp' });
h.check(G.claimVacancy('V1').ok === false, '★自分から代行に入れない');
h.check(/休講です/.test(errOf(() => G.respondToVacancy('V1', '承諾')) || ''), '★代行依頼に承諾できない');
asStaff();
h.check(/休講です/.test(errOf(() => G.confirmSubstitute('V1', 'S4')) || ''), '★職員も代行を確定できない');
h.check(!h.row('vacancies', 'vacancy_id', 'V1').substitute_staff_id, 'どの経路でも代行者は書かれない');
// 休講を取り消し、授業のある日に戻れば再オープンできる
v1.result = '休講';
G.uncancelClass({ course_id: 'C1', date: D });
h.db.no_class_days = [];
G.clearClassCalendarCache_();
const ro10 = G.reopenVacancy('V1');
h.check(ro10.ok && h.row('vacancies', 'vacancy_id', 'V1').result === '', '★休講を取り消して授業のある日に戻れば、再オープンできる');

h.section('11) 欠員が出たあとで授業の無い日になったら、代行を立てない（集中補講日の取り込み・PR #121）');
setup();
asStaff();
h.row('staffs', 'staff_id', 'S4').available_slots = DAY + '1';
// 同じ日に「この日だけ」で入れた補講（単発コマ）とその欠員
h.add('courses', { course_id: 'C9', quarter: 'X-後期', day: DAY, period: '1', support_type: 'テイク',
  user_student: '仮名 太郎', staff_a_id: 'S3', staff_b_id: '', date: D });
h.add('vacancies', { vacancy_id: 'V9', date: D, course_id: 'C9', absent_staff_id: 'S3', result: '' });
h.check(held('C1', D).held && G.isRecruitOpen_(h.row('vacancies', 'vacancy_id', 'V1'), h.row('courses', 'course_id', 'C1')),
  '前提：取り込む前は、V1 は授業のある日の募集中の欠員');
// 学年暦を取り込んで、その日が集中補講日（終日の授業の無い日）になった
h.add('no_class_days', { no_class_id: 'N1', start_date: D, end_date: '', from_period: '', reason: '集中補講日' });
G.clearClassCalendarCache_();
const c1 = h.row('courses', 'course_id', 'C1');
h.check(!G.isRecruitOpen_(h.row('vacancies', 'vacancy_id', 'V1'), c1), '★募集中としては扱わない（依頼を送らない）');
h.check(/募集は閉じて/.test(errOf(() => G.inviteToVacancy('V1', 'S4')) || ''), '★職員が個別に依頼を送ることもできない');
h.setUser({ staff_id: 'S4', name: '代行 四郎', role: '学生', email: 's4@mail.ryukoku.ac.jp' });
const c11 = G.claimVacancy('V1');
h.check(c11.ok === false && /授業がありません/.test(c11.message || ''), '★自分から代行に入れない：' + (c11.message || ''));
h.check(/授業がありません（集中補講日）/.test(errOf(() => G.respondToVacancy('V1', '承諾')) || ''), '★代行依頼に承諾できない（理由を出す）');
asStaff();
h.check(/授業がありません（集中補講日）/.test(errOf(() => G.confirmSubstitute('V1', 'S4')) || ''), '★職員も代行を確定できない');
h.check(h.row('vacancies', 'vacancy_id', 'V1').result === '' && !h.row('vacancies', 'vacancy_id', 'V1').substitute_staff_id,
  'どの経路でも代行者は書かれない');
// 職員が決着させたあとは、開き直せない
h.row('vacancies', 'vacancy_id', 'V1').result = '職員対応';
h.check(/授業がありません/.test(errOf(() => G.reopenVacancy('V1')) || ''), '★再オープンもできない');
h.check(h.row('vacancies', 'vacancy_id', 'V1').result === '職員対応', '結果は書き換えない');
// 同じ日の補講（単発コマ）は、授業の無い日を見ないので今まで通り
h.check(G.isRecruitOpen_(h.row('vacancies', 'vacancy_id', 'V9'), h.row('courses', 'course_id', 'C9')), '★同じ日の補講の欠員は募集中のまま');
const cf9 = G.confirmSubstitute('V9', 'S4');
h.check(cf9.ok && h.row('vacancies', 'vacancy_id', 'V9').substitute_staff_id === 'S4', '★同じ日の補講には代行を確定できる');
// 授業の無い日を消せば、また開き直せる
h.db.no_class_days = [];
G.clearClassCalendarCache_();
const ro11 = G.reopenVacancy('V1');
h.check(ro11.ok && h.row('vacancies', 'vacancy_id', 'V1').result === '', '★授業の無い日を消せば、再オープンできる');

h.section('12) 授業の無い日を登録したら、その日の決まっていない欠員は「休講」で締める（PR #121 のレビュー）');
setup();
asStaff();
h.add('courses', { course_id: 'C9', quarter: 'X-後期', day: DAY, period: '1', support_type: 'テイク',
  user_student: '仮名 太郎', staff_a_id: 'S3', staff_b_id: '', date: D });
h.add('vacancies', { vacancy_id: 'V9', date: D, course_id: 'C9', absent_staff_id: 'S3', result: '' });
// 直接シートに足した（変更トリガーの前）ような状態でも、職員の決着は止める
h.add('no_class_days', { no_class_id: 'N0', start_date: D, end_date: '', from_period: '', reason: '集中補講日' });
G.clearClassCalendarCache_();
h.check(/授業がありません（集中補講日）/.test(errOf(() => G.setVacancyResult('V1', '職員対応')) || ''), '★「職員対応」にもできない');
h.check(/授業がありません/.test(errOf(() => G.setVacancyResult('V1', '1人テイク')) || ''), '★「1人テイク」にもできない');
h.check(h.row('vacancies', 'vacancy_id', 'V1').result === '', '結果は書かない');
h.db.no_class_days = [];
G.clearClassCalendarCache_();
// 学期設定の画面から登録する
const add12 = G.addNoClassDay({ start_date: D, end_date: '', from_period: '', reason: '集中補講日' });
h.check(add12.closedVacancies === 1 && h.row('vacancies', 'vacancy_id', 'V1').result === '休講', '★その日の毎週のコマの欠員は「休講」で締める');
h.check(h.row('vacancies', 'vacancy_id', 'V2').result === '補充済' && h.row('vacancies', 'vacancy_id', 'V2').substitute_staff_id === 'S4',
  '決まっている欠員はそのまま');
h.check(h.row('vacancies', 'vacancy_id', 'V9').result === '', '★同じ日の補講（単発コマ）の欠員は締めない');
const add12b = G.addNoClassDay({ start_date: NEXT, end_date: '', from_period: '', reason: '別の日' });
h.check(add12b.closedVacancies === 0, '欠員の無い日を足しても何も締めない');

process.exit(h.report());
