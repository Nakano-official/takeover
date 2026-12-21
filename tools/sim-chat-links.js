/**
 * Chat へ送るメッセージすべてに、システムの /exec のリンクが付いているか（issue #70）
 *
 *     node tools/sim-chat-links.js
 *
 * 学生への DM（Chat API・D65）と職員スペースへの通知（Webhook）を、本物の Notify.gs などで1つずつ出し、
 * 全部の文面に公開用の URL（APP_URL＝/exec）が入っていて、/dev の URL が入っていないことを見る。
 * 新しい通知を足したら、ここにも呼び出しを足す（リンクを付け忘れると、ここで落ちる）。
 */
const { Harness } = require('./gas-harness');

const APP = 'https://script.google.com/macros/s/EXEC/exec';
const DEV = 'https://script.google.com/macros/s/DEV/dev';
const posts = [];   // 職員スペース（Webhook）へ送った文面
const h = new Harness();
h.stub({
  UrlFetchApp: {
    fetch: function (url, o) { posts.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '' }; },
    fetchAll: function (reqs) { return reqs.map(function (r) { posts.push(JSON.parse(r.payload).text); return { getResponseCode: () => 200, getContentText: () => '' }; }); },
  },
  // 画面の中のリンク（getAppUrl_）は /dev を返す。Chat には入れてはいけない（APP_URL を使う）
  ScriptApp: { getService: function () { return { getUrl: function () { return DEV; } }; } },
});
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs',
  'Profile.gs', 'Roster.gs', 'StaffAdmin.gs', 'Notify.gs', 'code.js', 'Timetable.gs', 'Identity.gs', 'DmStatus.gs']);
const G = h.G;
const T = h.time;
h.fakeChat();

function setup() {
  h.reset();
  posts.length = 0;
  h.chat.log.length = 0;
  h.props.CHAT_WEBHOOK_URL = 'https://chat.googleapis.com/v1/spaces/STAFF/messages?key=k&token=t';
  h.props.APP_URL = APP;
  const D = T.dayJp(1);   // 明日（時刻に関係なく、締切の前）
  h.add('terms', { term_id: '2026-前期', system: 'semester', start_date: T.dateIn(-30), end_date: T.dateIn(30) });
  h.add('periods', { period: '3', start_time: '13:15', end_time: '14:45' });
  [['S1', '欠勤 一郎', ''], ['S2', '相方 二郎', ''], ['S3', '候補 三郎', D + '3'], ['S4', '候補 四郎', D + '3'], ['S5', '外の 五郎', '']]
    .forEach(function (p, i) {
      h.add('staffs', { staff_id: p[0], name: p[1], role: '学生', skills: 'テイク', available_slots: p[2] });
      h.add('contacts', { staff_id: p[0], name: p[1], account: 'Y25900' + (i + 1) });
    });
  h.add('staffs', { staff_id: 'T1', name: '職員', role: '職員' });
  h.add('contacts', { staff_id: 'T1', name: '職員', account: 'SHIENSHITSU' });
  h.add('courses', { course_id: 'C001', quarter: '2026-前期', day: D, period: '3', support_type: 'テイク',
    user_student: '利用学生', staff_a_id: 'S1', staff_b_id: 'S2' });
  h.setUser({ staff_id: 'S1', name: '欠勤 一郎', role: '学生', email: 'y259001@mail.ryukoku.ac.jp' });
}
const asStaff = () => h.setUser({ staff_id: 'T1', name: '職員', role: '職員', email: 'shienshitsu@mail.ryukoku.ac.jp' });

// 送った文面を、どの場面のものかの名札つきで全部ためる
const sent = [];
function collect(label, fn) {
  const d0 = h.chat.log.length;
  const p0 = posts.length;
  fn();
  h.chat.log.slice(d0).forEach(function (x) { sent.push({ label: label + '（DM）', text: x.text }); });
  posts.slice(p0).forEach(function (t) { sent.push({ label: label + '（職員スペース）', text: t }); });
  h.check(h.chat.log.length > d0 || posts.length > p0, label + '：Chat へ送った');
}

console.log('===== Chat のメッセージすべてに /exec のリンク（#70）=====');
setup();
const day = T.dateIn(1);
let r;
collect('欠員が出た（候補への依頼・職員へ）', function () { r = G.submitAbsence('C001', day); });
collect('職員が代わりに欠勤を登録（休む本人・職員へ・#67）', function () {
  asStaff();
  G.submitAbsenceByStaff('C001', day, 'S2', true);
});
const vid = r.vacancy_id;
asStaff();
collect('個別の依頼（#79）', function () { G.inviteToVacancy(vid, 'S5'); });
collect('まだ決まっていない（30分前・職員へ）', function () { G.notifyStaffUnfilled_(vid); });
collect('職員が代行者を確定（本人・ほかの候補・職員へ）', function () { G.confirmSubstitute(vid, 'S3'); });
collect('再オープン（解除・再募集）', function () { G.reopenVacancy(vid); });
collect('職員の決着（候補へ）', function () { G.setVacancyResult(vid, '職員対応'); });   // 相方も欠勤なので「1人テイク」は選べない
G.reopenVacancy(vid);
collect('授業の終わりで締め切り（候補・職員へ）', function () { G.notifyRecruitClosed_(vid, 'deadline_reached', '1人テイク'); });
collect('授業が終わってからの欠勤連絡（職員へ）', function () { G.notifyRecruitClosed_(vid, 'past_deadline', '1人テイク'); });
collect('候補0人（職員へ）', function () { G.notifyRecruitClosed_(vid, 'no_candidates', '1人テイク'); });
h.chat.fail[G.emailOfAccount_('Y259003')] = true;
collect('DM が届かなかった知らせ（職員へ）', function () { G.notifySubstituteReleased_(vid, 'S3'); });
h.chat.fail = {};
const c = h.row('courses', 'course_id', 'C001');
collect('休講（担当・職員へ）', function () { G.notifyCancellation_([c], day, '教員の都合', false, [], '職員'); });
collect('休講の取り消し（担当・職員へ）', function () { G.notifyCancellation_([c], day, '', true, [], '職員'); });
collect('一括の案内（sendDmAnnouncement）', function () {
  h.add('staffs', { staff_id: 'S6', name: '新人 六子', role: '学生', skills: '' });
  h.add('contacts', { staff_id: 'S6', name: '新人 六子', account: 'Y259006', confirmed_at: '' });
  h.email = h.deployerEmail = 'shienshitsu@mail.ryukoku.ac.jp';
  G.sendDmAnnouncement();
});
collect('最初の DM（シフト確認を開いたとき）', function () {
  h.chat.spaces = {};
  h.setUser({ staff_id: 'S4', name: '候補 四郎', role: '学生', email: 'y259004@mail.ryukoku.ac.jp' });
  h.deployerEmail = 'shienshitsu@mail.ryukoku.ac.jp';
  h.cache.clear();
  G.getMyDmStatus();
});
collect('本人の確認で「違います」（職員へ）', function () {
  h.setUser(null);
  h.setEmail('y259006@mail.ryukoku.ac.jp');
  h.cache.clear();
  G.confirmMyIdentity(false);
});

h.section('すべての文面に /exec のリンクがある');
const missing = sent.filter(function (m) { return m.text.indexOf(APP) === -1; });
h.check(sent.length >= 20, '★たくさんの場面の文面を集めた（' + sent.length + ' 通）');
h.check(missing.length === 0, '★すべてのメッセージに /exec のリンクが付いている' +
  (missing.length ? '：付いていない → ' + missing.map(function (m) { return m.label; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).join('、') : ''));
h.check(sent.every(function (m) { return m.text.indexOf(DEV) === -1; }), '/dev の URL は入れない');

process.exitCode = h.report();
