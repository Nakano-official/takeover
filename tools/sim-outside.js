/**
 * 候補以外の人を確定する（issue #76）・個別に代行の依頼を送る（issue #79）の検証
 *
 *     node tools/sim-outside.js
 *
 * 代行の依頼は、空きコマと業務が合う人（候補）にだけ自動で届く。職員が欠員補充管理から、
 *   - 候補以外の学生を選んで、代行者として確定する（#76）
 *   - 候補以外の学生を選んで、代行の依頼を個別に送る（#79）。送った記録は responses の「依頼済」の行（列は増やさない）
 * ができること、依頼を送った人が候補と同じく答えられ、確定・締切・再募集の知らせも届くことを見る。
 * Notify.gs も本物を読み込み、Chat API だけ偽物（fakeChat）にして DM の宛先と文面を見る。
 */
const { Harness } = require('./gas-harness');

const posts = [];
const h = new Harness();
h.stub({
  UrlFetchApp: {
    fetch: function (url, o) { posts.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '' }; },
    fetchAll: function (reqs) { return reqs.map(function (r) { posts.push(JSON.parse(r.payload).text); return { getResponseCode: () => 200, getContentText: () => '' }; }); },
  },
  ScriptApp: { getService: function () { return { getUrl: function () { return 'https://example.invalid/app'; } }; } },
});
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs', 'Notify.gs']);
const G = h.G;
const T = h.time;
h.fakeChat();

const FAR = 90;
const ENDED = -100;
function setup(startInMin) {
  h.reset();
  posts.length = 0;
  h.chat.log.length = 0;
  h.props.CHAT_WEBHOOK_URL = 'https://chat.googleapis.com/v1/spaces/STAFF/messages?key=k&token=t';
  h.props.APP_URL = 'https://example.invalid/app';
  const D = T.dayJp();
  h.add('periods', { period: '3', start_time: T.hhmmIn(startInMin), end_time: T.hhmmIn(startInMin + 90) });
  h.add('periods', { period: '4', start_time: T.hhmmIn(startInMin + 100), end_time: T.hhmmIn(startInMin + 190) });
  const people = [
    ['S1', '欠勤 一郎', 'テイク', ''],             // 欠勤する人
    ['S2', '相方 二郎', 'テイク', ''],             // 同じコマの相方
    ['S3', '候補 三郎', 'テイク', D + '3'],        // 候補
    ['S4', '空きなし 四郎', 'テイク', ''],          // 候補以外：空きコマの登録が無い
    ['S5', '業務なし 五郎', '', D + '3'],           // 候補以外：業務を選んでいない
    ['S6', '新人 六子', 'テイク', ''],             // 候補以外：本人の確認がまだ
  ];
  people.forEach(function (p) {
    h.add('staffs', { staff_id: p[0], name: p[1], role: '学生', skills: p[2], available_slots: p[3] });
    h.add('contacts', Object.assign({ staff_id: p[0], name: p[1], account: 'Y2590' + p[0].slice(1).padStart(2, '0'), phone: '090-0000-00' + p[0].slice(1).padStart(2, '0') },
      p[0] === 'S6' ? { confirmed_at: '' } : {}));
  });
  h.add('staffs', { staff_id: 'T1', name: '職員', role: '職員' });
  h.add('contacts', { staff_id: 'T1', name: '職員', account: 'SHIENSHITSU' });
  h.add('courses', { course_id: 'C001', quarter: '2026-前期', day: D, period: '3', support_type: 'テイク',
    user_student: '利用学生', staff_a_id: 'S1', staff_b_id: 'S2' });
  h.setUser({ staff_id: 'S1', name: '欠勤 一郎', role: '学生' });
}
const asStaff = () => h.setUser({ staff_id: 'T1', name: '職員', role: '職員' });
const as = (id, name) => h.setUser({ staff_id: id, name: name, role: '学生' });
const dmTo = (id) => h.chat.log.filter((x) => x.email === 'y2590' + id.slice(1).padStart(2, '0') + '@mail.ryukoku.ac.jp').map((x) => x.text);
const errOf = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
const vac = (id) => h.row('vacancies', 'vacancy_id', id);

console.log('===== 候補以外の人を確定する・個別に依頼を送る（#76・#79）=====');

h.section('1) 候補以外から選ぶ一覧');
setup(FAR);
let r = G.submitAbsence('C001', T.today());
const vid = r.vacancy_id;
asStaff();
let opt = G.getOutsideOptions(vid);
const ids = opt.people.map((p) => p.staff_id);
h.check(opt.open === true, '募集中');
h.check(ids.indexOf('S1') === -1 && ids.indexOf('S2') === -1, '★欠勤した本人と相方は出さない');
h.check(ids.indexOf('S3') === -1, '候補は出さない（候補の一覧に出ている）');
h.check(ids.indexOf('T1') === -1, '職員は出さない');
const pick = (id) => opt.people.filter((p) => p.staff_id === id)[0];
h.check(pick('S4').warnings.some((w) => /空きコマの登録がありません/.test(w)) && pick('S4').canInvite, '空きコマが無い人は ⚠ を出すが、依頼は送れる');
h.check(pick('S5').warnings.some((w) => /対応できる業務に選んでいません/.test(w)), '業務を選んでいない人に ⚠ を出す');
h.check(pick('S6').warnings.some((w) => /本人の確認がまだ/.test(w)) && !pick('S6').canInvite, '★本人の確認がまだの人には、依頼は送れない（確定はできる）');

h.section('2) 個別に依頼を送る（#79）');
let inv = G.inviteToVacancy(vid, 'S4');
h.check(inv.ok && inv.sent, '依頼を送れる');
const resp = h.db.responses.filter((x) => x.vacancy_id === vid && x.staff_id === 'S4')[0];
h.check(resp && resp.answer === '依頼済', '★responses に「依頼済」の行を置く（列は増やさない）');
h.check(dmTo('S4').length === 1 && /代行のお願いです/.test(dmTo('S4')[0]) && /page=respond&vacancy=/.test(dmTo('S4')[0]), '★候補と同じ依頼の DM（回答のリンク付き）を送る');
h.check(/もう依頼を送っています/.test(errOf(() => G.inviteToVacancy(vid, 'S4'))), '同じ人に二重に送らない');
h.check(/候補なので/.test(errOf(() => G.inviteToVacancy(vid, 'S3'))), '候補には送らない（もう届いている）');
h.check(/欠勤した本人/.test(errOf(() => G.inviteToVacancy(vid, 'S1'))), '欠勤した本人には送れない');
h.check(/担当の人/.test(errOf(() => G.inviteToVacancy(vid, 'S2'))), '相方には送れない');
h.check(/本人の確認がまだ/.test(errOf(() => G.inviteToVacancy(vid, 'S6'))), '本人の確認がまだの人には送れない');
h.check(/学生スタッフを選んで/.test(errOf(() => G.inviteToVacancy(vid, 'T1'))), '職員には送れない');
as('S3', '候補 三郎');
h.check(/職員権限/.test(errOf(() => G.inviteToVacancy(vid, 'S5'))), '学生は依頼を送れない');
asStaff();
let row = G.getVacanciesForManage().filter((x) => x.vacancy_id === vid)[0];
const out = row.candidates.filter((c) => c.staff_id === 'S4')[0];
h.check(out && out.outside === true && out.answer === '' && out.phone === '090-0000-0004', '★欠員補充管理の候補の一覧に「候補以外・依頼済」として電話つきで並ぶ');
opt = G.getOutsideOptions(vid);
h.check(!pick('S4') || !opt.people.filter((p) => p.staff_id === 'S4')[0].canInvite, '依頼済みの人は、もう依頼を送れない表示になる');

h.section('3) 依頼を送った人が答える');
as('S4', '空きなし 四郎');
h.check(G.getVacancyForRespond(vid).eligible === true, '★回答の画面で答えられる（候補でなくても）');
h.chat.log.length = 0;
let ans = G.respondToVacancy(vid, '承諾');
h.check(ans.ok && ans.confirmed, '★承諾すると先着で決まる');
h.check(vac(vid).substitute_staff_id === 'S4', '代行者に記録される');
h.check(dmTo('S3').some((t) => /他の方で補充が決まりました/.test(t)), '候補へ「他の方で決まりました」が届く');
as('S5', '業務なし 五郎');
h.check(/代行候補ではありません/.test(errOf(() => G.respondToVacancy(vid, '承諾'))), '依頼を送っていない候補以外の人は答えられない');

h.section('4) 候補が先に決まったら、依頼を送った人にも「決まりました」が届く');
setup(FAR);
r = G.submitAbsence('C001', T.today());
asStaff();
G.inviteToVacancy(r.vacancy_id, 'S4');
as('S3', '候補 三郎');
h.chat.log.length = 0;
G.respondToVacancy(r.vacancy_id, '承諾');
h.check(dmTo('S4').some((t) => /他の方で補充が決まりました/.test(t)), '★依頼を送った人にも「他の方で決まりました」が届く');
as('S4', '空きなし 四郎');
const late = G.respondToVacancy(r.vacancy_id, '承諾');
h.check(late.ok === false && late.filled === true, 'あとから承諾しても受付終了');

h.section('5) 授業の終わり・再募集でも、依頼を送った人に届く');
setup(FAR);
r = G.submitAbsence('C001', T.today());
asStaff();
G.inviteToVacancy(r.vacancy_id, 'S4');
G.setVacancyResult(r.vacancy_id, '1人テイク');
h.check(dmTo('S4').some((t) => /「1人テイク」で締め切られました/.test(t)), '職員の決着の知らせが届く');
h.chat.log.length = 0;
G.reopenVacancy(r.vacancy_id);
h.check(dmTo('S4').some((t) => /代行のお願いです（再募集）/.test(t)), '★再募集の依頼も届く');
h.row('periods', 'period', '3').start_time = T.hhmmIn(ENDED);
h.row('periods', 'period', '3').end_time = T.hhmmIn(ENDED + 90);
h.chat.log.length = 0;
G.closeExpiredRecruits();
h.check(dmTo('S4').some((t) => /授業が終わったため締め切りました/.test(t)), '★授業が終わったときの「締め切りました」も届く');
h.check(/募集は閉じています/.test(errOf(() => G.inviteToVacancy(r.vacancy_id, 'S5'))), '募集が閉じたあとは依頼を送れない');
h.check(G.getOutsideOptions(r.vacancy_id).open === false, '一覧も「募集が閉じている」を返す');

h.section('5b) ★候補が0人だった欠員でも、依頼を送れば授業の終わりに「締め切りました」が届く（PR #81 のレビュー）');
setup(FAR);
h.row('staffs', 'staff_id', 'S3').available_slots = '';   // 候補が1人もいない
r = G.submitAbsence('C001', T.today());
h.check(r.recruitClosed === true && String(vac(r.vacancy_id).close_notified_at || '').trim() !== '', '候補0人で募集せずに閉じる（今まで通り）');
asStaff();
G.inviteToVacancy(r.vacancy_id, 'S4');
h.check(!String(vac(r.vacancy_id).close_notified_at || '').trim(), '★依頼を送ると、締切の知らせの対象に戻る');
h.row('periods', 'period', '3').start_time = T.hhmmIn(ENDED);
h.row('periods', 'period', '3').end_time = T.hhmmIn(ENDED + 90);
h.chat.log.length = 0;
posts.length = 0;
const t5b = G.closeExpiredRecruits();
h.check(t5b.notified.indexOf(r.vacancy_id) !== -1, '★授業の終わりで締め切る');
h.check(dmTo('S4').some((t) => /授業が終わったため締め切りました/.test(t)), '★依頼を送った人に「締め切りました」が届く');
h.check(posts.some((t) => /代行が決まらないまま授業が終わりました/.test(t)), '★職員にも決着の記録を頼む');

h.section('5c) ★かたまり（D45）は、かたまり全体の候補かで判定する（PR #81 のレビュー）');
setup(FAR);
(function () {
  const D = T.dayJp();
  h.add('periods', { period: '移動前3', start_time: T.hhmmIn(FAR - 15), end_time: T.hhmmIn(FAR), support_types: '介助', label: '移動介助' });
  h.row('courses', 'course_id', 'C001').support_type = '介助';
  h.row('courses', 'course_id', 'C001').staff_b_id = '';
  h.add('courses', { course_id: 'C000', quarter: '2026-前期', day: D, period: '移動前3', support_type: '介助', user_student: '利用学生', staff_a_id: 'S1', staff_b_id: '' });
  // 授業の枠にだけ空きがある人（移動の枠は空いていない）＝かたまりの候補ではない
  h.add('staffs', { staff_id: 'S7', name: '授業だけ 七海', role: '学生', skills: '介助', assist_slots: D + '3' });
  h.add('contacts', { staff_id: 'S7', name: '授業だけ 七海', account: 'Y259007', phone: '090-0000-0007' });
})();
h.setUser({ staff_id: 'S1', name: '欠勤 一郎', role: '学生' });
r = G.submitAbsence('C001', T.today());
h.check(r.vacancy_ids.length === 2, 'かたまり（前の移動＋授業）で募集する');
asStaff();
h.check(G.getOutsideOptions(r.vacancy_id).people.some((p) => p.staff_id === 'S7'), '授業だけ空いている人は「候補以外」に出る');
const inv5c = G.inviteToVacancy(r.vacancy_id, 'S7');
h.check(inv5c.ok && dmTo('S7').some((t) => /代行のお願いです/.test(t)), '★一覧と同じく、その人へ依頼を送れる（「候補なので」と弾かない）');

h.section('6) 候補以外の人を代行者に確定する（#76）');
setup(FAR);
r = G.submitAbsence('C001', T.today());
asStaff();
h.check(/欠勤した本人/.test(errOf(() => G.confirmSubstitute(r.vacancy_id, 'S1'))), '★欠勤した本人は確定できない');
h.check(/担当の人/.test(errOf(() => G.confirmSubstitute(r.vacancy_id, 'S2'))), '★相方は確定できない');
h.check(/学生スタッフを選んで/.test(errOf(() => G.confirmSubstitute(r.vacancy_id, 'T1'))), '職員は確定できない');
h.chat.log.length = 0;
const c6 = G.confirmSubstitute(r.vacancy_id, 'S5');
h.check(c6.ok && vac(r.vacancy_id).result === '補充済' && vac(r.vacancy_id).substitute_staff_id === 'S5', '★候補以外の人（業務を選んでいない人）でも確定できる');
h.check(dmTo('S5').some((t) => /代行が確定しました/.test(t)), '本人へ「決まりました」が届く');
h.check(dmTo('S3').some((t) => /他の方で補充が決まりました/.test(t)), '候補へ「他の方で決まりました」が届く');

h.section('7) 授業が終わったあと（決着待ち）でも、確定はできる');
setup(ENDED);
r = G.submitAbsence('C001', T.today());   // 授業が終わってからの欠勤連絡（募集しない）
asStaff();
h.check(G.confirmSubstitute(r.vacancy_id, 'S4').ok === true, '★実際に入ってくれた人を、あとから記録できる');

process.exitCode = h.report();
