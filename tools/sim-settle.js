/**
 * 決着の選択肢・判断に要る情報・欠勤連絡の確認（issue #52〜#54）の検証 — Node 上で実行する
 *
 *     node tools/sim-settle.js
 *
 * 守りたいこと：
 *   1. 介助の欠員は「1人テイク」にできない（画面にボタンを出さず、直接呼ばれてもサーバーが止める・#52）
 *   2. テイクは、その日その時間に担当が残るときだけ「1人テイク」を選べる（相方も欠勤なら不可・相方の代行が
 *      決まっていれば可・#52）
 *   3. 代行への回答・欠員補充管理・確定の確認で、業務・利用者・科目・教室が分かる（#53）
 *   4. 欠勤連絡は確認を挟む。確認の時点ではサーバーを呼ばず、確定したら確認した内容で1回だけ送る（#54）
 *
 * 画面は tools/page-vm.js で、本物の src/*.html のスクリプトを動かして確かめる。
 */
const { Harness } = require('./gas-harness');
const { loadPage } = require('./page-vm');

const h = new Harness();
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs',
  'Input.gs', 'code.js', 'Timetable.gs', 'Identity.gs']);
const G = h.G;
const T = h.time;

// 1〜2週間先の、業務のある曜日（日曜を避ける）
var D = T.dateIn(8);
if (G.weekdayOf_(D) === '日') D = T.dateIn(9);
const DAY = G.weekdayOf_(D);

function setup() {
  h.reset();
  h.add('terms', { term_id: 'X-後期', system: 'semester', start_date: T.dateIn(-30), end_date: T.dateIn(90) });
  h.add('periods', { period: '1', start_time: '09:15', end_time: '10:45' });
  h.add('periods', { period: '2', start_time: '11:00', end_time: '12:30' });
  [['S1', '学生 一郎'], ['S2', '学生 二郎'], ['S3', '学生 三郎'], ['S4', '学生 四郎'], ['S5', '代行 五郎']].forEach(function (s) {
    h.add('staffs', { staff_id: s[0], name: s[1], role: '学生', skills: 'テイク,介助',   // 空欄はどの依頼も届かない（D65）
      available_slots: s[0] === 'S5' ? DAY + '1' : '', assist_slots: s[0] === 'S5' ? DAY + '2' : '' });
    h.add('contacts', { staff_id: s[0], name: s[1], email: s[0].toLowerCase() + '@mail.ryukoku.ac.jp', phone: '090-0000-000' + s[0].slice(1) });
  });
  h.add('staffs', { staff_id: 'T1', name: '職員 花子', role: '職員' });
  h.add('contacts', { staff_id: 'T1', name: '職員 花子', email: 't1@mail.ryukoku.ac.jp' });
  const c = (id, period, type, user, a, b, extra) => h.add('courses', Object.assign({ course_id: id, quarter: 'X-後期', day: DAY,
    period: period, support_type: type, user_student: user, staff_a_id: a, staff_b_id: b || '' }, extra || {}));
  c('CT', '1', 'テイク', '架空 花子', 'S1', 'S2', { subject: '線形代数', room: '講義室A' });
  c('CA', '2', '介助', '架空 花子', 'S3', '', { subject: '経済学入門', room: '' });
  c('CT1', '1', 'テイク', '仮名 太郎', 'S4', '');   // もともと1人のテイク
  h.add('vacancies', { vacancy_id: 'VT', date: D, course_id: 'CT', absent_staff_id: 'S1', result: '' });
  h.add('vacancies', { vacancy_id: 'VA', date: D, course_id: 'CA', absent_staff_id: 'S3', result: '' });
  h.add('vacancies', { vacancy_id: 'VT1', date: D, course_id: 'CT1', absent_staff_id: 'S4', result: '' });
}
const asStaff = () => h.setUser({ staff_id: 'T1', name: '職員 花子', role: '職員', email: 't1@mail.ryukoku.ac.jp' });
const as = (id) => h.setUser({ staff_id: id, name: h.row('staffs', 'staff_id', id).name, role: '学生', email: id.toLowerCase() + '@mail.ryukoku.ac.jp' });
const errOf = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
const vac = (id) => h.row('vacancies', 'vacancy_id', id);
const manageOf = () => {
  asStaff();
  const byId = {};
  JSON.parse(JSON.stringify(G.getVacanciesForManage())).forEach((v) => { byId[v.vacancy_id] = v; });
  return byId;
};
// 欠員補充管理の画面（manage.html）。一時キャッシュ（shared-cache）は使わないので空の代わりを渡す
const managePage = () => loadPage('manage', { globals: {
  viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {},
} });

console.log('===== 決着の選択肢・判断の情報・欠勤連絡の確認（#52〜#54）=====');

h.section('1) 介助の欠員に「1人テイク」は出さない・受け付けない（#52）');
setup();
let m = manageOf();
h.check(m.VA.settleOptions.join() === '職員対応', '★介助の欠員の選択肢は「職員対応」だけ');
h.check(m.VT.settleOptions.join() === '1人テイク,職員対応', 'テイクで相方が残るなら「1人テイク」も選べる');
h.check(m.VT1.settleOptions.join() === '職員対応', 'もともと1人のテイクは、欠勤すると誰も残らないので「職員対応」だけ');
const closedBefore = h.notifiesOf('closed').length;
h.check(/介助/.test(errOf(() => G.setVacancyResult('VA', '1人テイク')) || ''), '★介助に直接「1人テイク」を送っても止める');
h.check(vac('VA').result === '' && h.notifiesOf('closed').length === closedBefore && h.db.responses.length === 0,
  '止めたときは、欠員・回答・通知を変えない');
h.check(/ほかに入る担当がいません/.test(errOf(() => G.setVacancyResult('VT1', '1人テイク')) || ''), '誰も残らないテイクも「1人テイク」にできない');
h.check(G.setVacancyResult('VT', '1人テイク').ok && vac('VT').result === '1人テイク', '★相方が残るテイクは「1人テイク」にできる');
h.check(G.setVacancyResult('VA', '職員対応').ok && vac('VA').result === '職員対応', '「職員対応」は今まで通り');
setup();
asStaff();
h.check(G.confirmSubstitute('VA', 'S5').ok && vac('VA').substitute_staff_id === 'S5', '代行の確定は今まで通り（介助でも）');

h.section('2) 相方も欠勤・相方の代行が決まっている（#52）');
setup();
h.add('vacancies', { vacancy_id: 'VT2', date: D, course_id: 'CT', absent_staff_id: 'S2', result: '' });   // 相方も欠勤
m = manageOf();
h.check(m.VT.settleOptions.join() === '職員対応', '★相方も欠勤なら「1人テイク」は選べない');
h.check(/ほかに入る担当がいません/.test(errOf(() => G.setVacancyResult('VT', '1人テイク')) || ''), 'サーバーも止める');
vac('VT2').result = '補充済';
vac('VT2').substitute_staff_id = 'S5';
m = manageOf();
h.check(m.VT.settleOptions.join() === '1人テイク,職員対応', '★相方の欠勤に代行が決まっていれば、その人が残るので選べる');
h.check(G.suggestSettleResult_(h.row('courses', 'course_id', 'CA'), D, 'S3') === '職員対応', '決着の提案も、介助なら「職員対応」');
h.check(G.suggestSettleResult_(h.row('courses', 'course_id', 'CT'), D, 'S1') === '1人テイク', '代行が残るテイクの提案は「1人テイク」');

h.section('3) 欠員補充管理の画面のボタン（#52）と情報（#53）');
setup();
m = manageOf();
let page = managePage();
const htmlA = page.ctx.renderVacancy(m.VA);
const htmlT = page.ctx.renderVacancy(m.VT);
h.check(htmlA.indexOf('1人テイクにする') === -1 && htmlA.indexOf('職員対応にする') !== -1, '★介助のカードに「1人テイクにする」を出さない');
h.check(htmlA.indexOf('介助は1人体制') !== -1, '出さない理由を添える');
h.check(htmlT.indexOf('1人テイクにする') !== -1 && htmlT.indexOf('職員対応にする') !== -1, 'テイク（相方が残る）は両方出す');
h.check(htmlT.indexOf('テイク') !== -1 && htmlT.indexOf('架空 花子') !== -1 && htmlT.indexOf('線形代数') !== -1 &&
  htmlT.indexOf('講義室A') !== -1, '★カードに業務・利用者・科目・教室を出す');
h.check(htmlA.indexOf('教室: 未設定') !== -1, '空欄は「未設定」と出す');
const odd = Object.assign({}, m.VT, { user_student: '<b>x</b>', subject: '"><img src=x>' });
const htmlOdd = page.ctx.renderVacancy(odd);
h.check(htmlOdd.indexOf('<b>x</b>') === -1 && htmlOdd.indexOf('&lt;b&gt;x&lt;/b&gt;') !== -1 && htmlOdd.indexOf('<img') === -1,
  '表示する値はエスケープする');
// 確定の確認に、日時・コマ・代行者の名前を出す
page.ctx.render(Object.keys(m).map((k) => m[k]));
page.ctx.confirmSub('VA', 'S5', null);
const q = page.ask();
h.check(!!q && q.text.indexOf('代行 五郎') !== -1 && q.text.indexOf(D) !== -1 && q.text.indexOf('介助') !== -1 && q.text.indexOf('経済学入門') !== -1,
  '★代行の確定の確認（画面の中の窓）に、代行者の名前・日付・業務・科目を出す');
h.check(page.confirms.length === 0, '★ブラウザの確認（confirm）は使わない');
page.answer(false);
h.check(!page.calls.some((c) => c.name === 'confirmSubstitute') && page.ask() === null, '「やめる」なら確定せず、窓を閉じる');
page.ctx.confirmSub('VA', 'S5', null);
page.answer(true);
h.check(page.calls.filter((c) => c.name === 'confirmSubstitute').length === 1, '「確定する」で確定する');

h.section('4) 代行への回答画面に、判断に要る情報を出す（#53）');
setup();
h.add('courses', { course_id: 'CM', quarter: 'X-後期', day: DAY, period: '2', support_type: 'テイク', user_student: '架空 花子', staff_a_id: 'S1', staff_b_id: '' });
h.add('vacancies', { vacancy_id: 'VM', date: D, course_id: 'CM', absent_staff_id: 'S1', result: '', group_id: 'G1' });
vac('VT').group_id = 'G1';
as('S5');
const r = JSON.parse(JSON.stringify(G.getVacancyForRespond('VT')));
h.check(r.support_type === 'テイク' && r.user_student === '架空 花子' && r.subject === '線形代数' && r.room === '講義室A',
  '★回答画面へ業務・利用者・科目・教室を渡す');
h.check(r.together.length === 1 && r.together[0] === DAY + '2限', '★まとめて引き受けるほかのコマを渡す');
page = loadPage('respond');
page.ctx.render(r);
const rh = page.el('content').innerHTML;
const pos = (s) => rh.indexOf(s);
h.check(pos('線形代数') !== -1 && pos('講義室A') !== -1 && pos('架空 花子') !== -1 && pos('一緒に引き受けるコマ') !== -1,
  '★回答画面に業務・利用者・科目・教室・一緒に引き受けるコマを出す');
h.check(pos('>承諾する<') !== -1 && pos('講義室A') < pos('>承諾する<'), '情報は承諾・辞退のボタンより前に出す');
page.ctx.render(Object.assign({}, r, { room: '', subject: '<script>x</script>' }));
const rh2 = page.el('content').innerHTML;
h.check(rh2.indexOf('未設定') !== -1 && rh2.indexOf('<script>x') === -1, '空欄は「未設定」、値はエスケープする');

h.section('5) シフト確認から欠勤を連絡するときは確認を挟む（#54・欠勤連絡の画面はなくした）');
setup();
as('S1');
const { homeAbsence } = require('./page-vm');
// D には S1 の欠勤がもうある（「登録済み」と出るのが正しい）ので、翌週の同じ曜日で試す
const D7 = (function () { const d = new Date(D + 'T00:00:00'); d.setDate(d.getDate() + 7); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
h.check(/登録済み/.test(homeAbsence(G.getTimetable(''), h.row('staffs', 'staff_id', 'S1').name, D)('CT').action), 'もう欠勤を出した日は「登録済み」と出す');
const tt5 = G.getTimetable('');
let at5 = homeAbsence(tt5, h.row('staffs', 'staff_id', 'S1').name, D7)('CT');
h.check(at5.action.indexOf('の欠勤を連絡する') !== -1, 'シフト確認のコマの詳細に「欠勤を連絡する」が出る');
let btn5 = { disabled: false, textContent: '' };
at5.page.ctx.doAbsence('CT', D7, btn5);
let asked5 = at5.page.asked.filter((x) => x.opts)[0];
h.check(!!asked5, '★押すと確認の窓が出る');
h.check(!at5.page.calls.some((c) => c.name === 'submitAbsence'), '★確認の時点ではサーバーを呼ばない');
const body5 = asked5.opts.message;
h.check(body5.indexOf('（' + DAY + '）') !== -1 && body5.indexOf('1限') !== -1 && body5.indexOf('線形代数') !== -1 &&
  body5.indexOf('架空 花子') !== -1 && body5.indexOf('講義室A') !== -1, '確認に日付（曜日つき）・コマ・科目・利用者・教室を出す');
h.check(/職員へ知らせ/.test(body5) && /授業の終わりまで/.test(body5) && /終わっていたら募集はしません/.test(body5) && /取り消せません/.test(body5),
  '通知の説明は実際の動き（授業の終わりまで募集・終わっていたら募集しない・D67）と合わせ、取り消せないことも書く');
h.check(asked5.opts.danger === true, '取り消せない操作なので、確認のボタンを赤くする（Enter で決まらない）');
asked5.cb(false);
h.check(!at5.page.calls.some((c) => c.name === 'submitAbsence') && btn5.disabled === false, '★「やめる」なら何も送らない');
at5.page.ctx.doAbsence('CT', D7, btn5);
at5.page.asked.filter((x) => x.opts).pop().cb(true);
const sent5 = at5.page.calls.filter((c) => c.name === 'submitAbsence');
h.check(sent5.length === 1 && sent5[0].args[0] === 'CT' && sent5[0].args[1] === D7 && sent5[0].args[2] === true,
  '★確認のあとで、そのコマとその日を1回だけ送る');
h.check(btn5.disabled === true, '送っているあいだはボタンを押せない（二度押ししない）');
// 結果をその場で出す
const cands5 = [{ name: '候補 一郎' }, { name: '候補 二郎' }];
sent5[0].ok({ vacancy_id: 'V9', candidates: cands5, notify: { staff: true, candidates: [{ name: '候補 一郎', sent: true }, { name: '候補 二郎', sent: true }] } });
const done5 = at5.page.asked.filter((x) => x.notice).pop();
h.check(done5 && /代行候補 2 人に Chat で依頼しました：候補 一郎・候補 二郎/.test(done5.notice.message), '★結果（候補に依頼したこと）をその場で出す');
// Chat を実際に送れたかで出し分ける（PR #87 のレビュー）
const txt5 = (n) => at5.page.ctx.absenceResultText({ vacancy_id: 'V9', candidates: cands5, notify: n }).message;
let t5 = txt5({ staff: true, candidates: [{ name: '候補 一郎', sent: true }, { name: '候補 二郎', sent: false }] });
h.check(/1 人に Chat で依頼しました：候補 一郎/.test(t5) && /1 人には届きませんでした/.test(t5), '★一部に届かなかったら、届いた人数と届かなかった人数を分けて出す');
t5 = txt5({ staff: true, candidates: [{ name: '候補 一郎', sent: false }, { name: '候補 二郎', sent: false }] });
h.check(/2 人へ Chat の依頼を送れませんでした/.test(t5) && !/依頼しました/.test(t5), '★全員に届かなかったら「依頼しました」と書かない');
t5 = txt5({ error: '通信できません' });
h.check(/送れませんでした/.test(t5) && /職員へ知らせられませんでした/.test(t5), '通知そのものが失敗したら、職員へも知らせられなかったと書く');
t5 = at5.page.ctx.absenceResultText({ vacancy_id: 'V9', candidates: [], recruitClosed: true, notify: { staff: false } }).message;
h.check(/職員へ知らせられませんでした/.test(t5) && !/職員へ知らせました/.test(t5), '★候補0人で職員への知らせが失敗したら「知らせました」と並べない');
// 授業が終わってからなら Classroom への連絡を案内する
at5.page.ctx.doAbsence('CT', D7, { disabled: false, textContent: '' });
at5.page.asked.filter((x) => x.opts).pop().cb(true);
at5.page.calls.filter((c) => c.name === 'submitAbsence').pop().ok({ vacancy_id: 'V10', candidates: [], recruitClosed: true, lateAbsence: true, notify: { staff: true } });
h.check(/Google Classroom にも欠勤の連絡を投稿/.test(at5.page.asked.filter((x) => x.notice).pop().notice.message), '授業が終わってからなら Classroom への連絡を案内する');
// 介助で前後の移動のかたまり（D45）があるときは、一緒に休む範囲を出し、外せる
const tt5b = JSON.parse(JSON.stringify(tt5));
tt5b.courses.filter((c) => c.course_id === 'CT')[0].attached = ['火移動前2'];
at5 = homeAbsence(tt5b, h.row('staffs', 'staff_id', 'S1').name, D7)('CT');
h.check(at5.action.indexOf('火移動前2') !== -1 && at5.action.indexOf('absWith') !== -1, 'かたまりで一緒に休む移動を、外せるチェックで出す');
at5.page.el('absWith').checked = true;
at5.page.ctx.doAbsence('CT', D7, { disabled: false, textContent: '' });
h.check(at5.page.asked.filter((x) => x.opts).pop().opts.message.indexOf('火移動前2') !== -1, 'かたまりで一緒に休む移動も確認に出す');
at5.page.asked.filter((x) => x.opts).pop().cb(true);
h.check(at5.page.calls.filter((c) => c.name === 'submitAbsence').pop().args[2] === true, '一緒に休むなら includeAttached=true で送る');
at5.page.el('absWith').checked = false;
at5.page.ctx.doAbsence('CT', D7, { disabled: false, textContent: '' });
at5.page.asked.filter((x) => x.opts).pop().cb(true);
h.check(at5.page.calls.filter((c) => c.name === 'submitAbsence').pop().args[2] === false, '外したら includeAttached=false で送る（授業だけ休む）');


h.section('6) 1人テイクで決着したら、シフト確認に「テイクをした人」を出す（issue #126）');
setup();
asStaff();
G.setVacancyResult('VT', '1人テイク');
const soloOf = () => JSON.parse(JSON.stringify(G.getTimetable(''))).vacancy['CT|' + D];
h.check(soloOf().solo.join() === '学生 二郎' && soloOf().absent.join() === '学生 一郎',
  '★テイクをした人＝担当から休んだ人を除いた人（休んだ人は absent に残る）');
// 相方も休み、その代行が決まっていたら、テイクをしたのは代行の人
setup();
asStaff();
h.add('vacancies', { vacancy_id: 'VT2', date: D, course_id: 'CT', absent_staff_id: 'S2', result: '補充済', substitute_staff_id: 'S5' });
G.setVacancyResult('VT', '1人テイク');
// 補充済の行が後ろにあっても（行の順にかかわらず）1人テイクで出す（PR #127 のレビュー）
h.check(h.db.vacancies.map((v) => v.vacancy_id).indexOf('VT2') > h.db.vacancies.map((v) => v.vacancy_id).indexOf('VT'), '（前提）補充済の行が後ろにある');
h.check(soloOf().status === '1人テイク' && soloOf().solo.join() === '代行 五郎' && soloOf().substitute === '代行 五郎',
  '★相方の欠勤に代行が決まっていれば、テイクをしたのはその代行の人（補充済の行が後ろでも「1人テイク」）');
h.db.vacancies.push(h.db.vacancies.splice(h.db.vacancies.findIndex((v) => v.vacancy_id === 'VT'), 1)[0]);
h.check(soloOf().status === '1人テイク' && soloOf().solo.join() === '代行 五郎', '1人テイクの行が後ろでも同じ');
// 1人テイクのあとで相方も休み、職員対応で決着した → 入る人が残っていないので「1人テイク」にしない（PR #127 のレビュー）
setup();
asStaff();
G.setVacancyResult('VT', '1人テイク');
h.add('vacancies', { vacancy_id: 'VT3', date: D, course_id: 'CT', absent_staff_id: 'S2', result: '職員対応' });
h.check(soloOf().status === '職員対応' && soloOf().solo.length === 0, '★相方も休んで職員対応になったら、「1人テイク」ではなく「職員対応」で出す');
h.db.vacancies.push(h.db.vacancies.splice(h.db.vacancies.findIndex((v) => v.vacancy_id === 'VT'), 1)[0]);
h.check(soloOf().status === '職員対応' && soloOf().solo.length === 0, '1人テイクの行が後ろでも同じ');
setup();
asStaff();
G.setVacancyResult('VT', '1人テイク');
h.add('vacancies', { vacancy_id: 'VT2', date: D, course_id: 'CT', absent_staff_id: 'S2', result: '補充済', substitute_staff_id: 'S5' });
const homeTT = JSON.parse(JSON.stringify(G.getTimetable('')));
const homePage = loadPage('home', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
homePage.ctx.DATA = homeTT;
homePage.ctx.applyWeek(D);
const ct6 = homePage.ctx.DATA.courses.filter((c) => c.course_id === 'CT')[0];
const badge6 = homePage.ctx.statusBadge(ct6);
h.check(/代行 五郎<\/span>が1人テイク/.test(badge6) && badge6.indexOf('学生 一郎') === -1,
  '★時間割の表示は「〇〇が1人テイク」で、休んだ人の名前は出さない');
// 職員対応は今まで通り（休んだ人を添える）
setup();
asStaff();
G.setVacancyResult('VA', '職員対応');
const tt6 = JSON.parse(JSON.stringify(G.getTimetable('')));
h.check(tt6.vacancy['CA|' + D].solo.length === 0, '職員対応のときは solo を付けない');
const hp6 = loadPage('home', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
hp6.ctx.DATA = tt6;
hp6.ctx.applyWeek(D);
h.check(/職員対応（学生 三郎）/.test(hp6.ctx.statusBadge(hp6.ctx.DATA.courses.filter((c) => c.course_id === 'CA')[0])), '職員対応の表示は今まで通り');


h.section('7) 決まっていない欠員がある日の日付に印を出す（issue #129）');
setup();
asStaff();
{
  const pg = loadPage('home', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
  ['fUser', 'fStaff', 'fType'].forEach((id) => { pg.el(id).value = '__all__'; });   // 絞り込みなし
  pg.ctx.DATA = JSON.parse(JSON.stringify(G.getTimetable('')));
  pg.ctx.applyWeek(D);
  h.check(pg.ctx.openVacancyCount(DAY) === 3, '★その日の決まっていない欠員（3コマ）を数える');
  h.check(/未対応の欠員 3件/.test(pg.ctx.renderPC()), '★PC：曜日の見出しに「未対応の欠員 3件」');
  h.check(/class="vacday"[^>]*>欠員3</.test(pg.ctx.renderMobile()), '★スマホ：曜日のボタンに「欠員3」');
  const other = pg.ctx.VIEW.days.filter((d) => d !== DAY)[0];
  h.check(pg.ctx.openVacancyCount(other) === 0, '欠員の無い曜日には出さない');
}
G.setVacancyResult('VT', '1人テイク');
G.setVacancyResult('VA', '職員対応');
G.confirmSubstitute('VT1', 'S5');
{
  const pg = loadPage('home', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
  ['fUser', 'fStaff', 'fType'].forEach((id) => { pg.el(id).value = '__all__'; });   // 絞り込みなし
  pg.ctx.DATA = JSON.parse(JSON.stringify(G.getTimetable('')));
  pg.ctx.applyWeek(D);
  h.check(pg.ctx.openVacancyCount(DAY) === 0 && !/vacday"/.test(pg.ctx.renderMobile()) && !/未対応の欠員/.test(pg.ctx.renderPC()),
    '★決着した（補充済・1人テイク・職員対応）なら印を出さない');
}
process.exit(h.report());
