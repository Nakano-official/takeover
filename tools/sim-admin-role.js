/**
 * 管理者（職員＋学生スタッフ・D66・issue #78）の検証 — Node 上で実行する
 *
 *     node tools/sim-admin-role.js
 *
 * 守りたいこと：
 *   1. 役割の判定は Constants.gs の canActAsStaff_ / worksAsStudent_ / isStaffOnly_ に寄せる。管理者は両方に数える
 *   2. 管理者は職員の関数を使える（requireStaff_・名簿）。準備中（D56）でも止められない
 *   3. 管理者は学生スタッフとして勤務する：代行の候補になる・自分から代行に入れる・マイページで業務と空きコマを出す・
 *      シフト入力で担当に選べる。職員（勤務しない）はどれにもならない
 *   4. 名簿に「管理者」と出す。管理者の学籍番号（ログインの識別子）は名簿の画面から変えられない
 *   5. 同じ人の学生の行を管理者の行へまとめる（AdminMerge.gs）：見るだけの関数は何も書かない・
 *      空の項目だけ写す・staff_id を付け替える・学生の行を消す・止める理由があれば何も書かない
 */
const { Harness } = require('./gas-harness');

const h = new Harness();
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs', 'Input.gs',
  'Profile.gs', 'Roster.gs', 'StaffAdmin.gs', 'code.js', 'Timetable.gs', 'Identity.gs', 'AdminMerge.gs']);
const G = h.G;
const T = h.time;
const logs = [];
h.context.Logger = { log: (m) => logs.push(String(m)) };
const errOf = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

// 平日の授業がある日（土日に実行すると曜日の検査で止まるので、1〜3日後のうち平日を使う）
var DAY = [1, 2, 3].filter(function (n) { return '月火水木金'.indexOf(T.dayJp(n)) !== -1; })[0];
function setup() {
  h.reset();
  const D = T.dayJp(DAY);
  h.add('periods', { period: '3', start_time: '13:15', end_time: '14:45' });
  [
    ['S1', '欠勤 一郎', '学生', 'テイク', '3', 'Y240001'],
    ['S2', '相方 二郎', '学生', 'テイク', '', 'Y240002'],
    ['A1', '管理 太郎', '管理者', 'テイク', '3', 'Y230001'],
    ['T1', '職員 花子', '職員', 'テイク', '3', 'SHIENSHITSU'],   // 勤務しない職員（空きコマがあっても候補にしない）
  ].forEach(function (s) {
    h.add('staffs', { staff_id: s[0], name: s[1], role: s[2], skills: s[3], available_slots: s[4] ? D + s[4] : '' });
    h.add('contacts', { staff_id: s[0], name: s[1], account: s[5], phone: '' });
  });
  h.add('courses', { course_id: 'C001', quarter: '2026-後期', day: D, period: '3', support_type: 'テイク',
    user_student: '利用 学生', staff_a_id: 'S1', staff_b_id: 'S2' });
  h.add('vacancies', { vacancy_id: 'V001', course_id: 'C001', date: T.dateIn(DAY), absent_staff_id: 'S1' });
  h.cache.clear();
}
function as(id) {
  const s = h.row('staffs', 'staff_id', id);
  h.setUser({ staff_id: id, name: s.name, role: s.role, email: String(h.row('contacts', 'staff_id', id).account).toLowerCase() + '@mail.ryukoku.ac.jp' });
}
const course = () => h.row('courses', 'course_id', 'C001');
const ids = (list) => list.map((c) => c.staff_id).sort().join(',');

console.log('===== 管理者（D66・issue #78）=====');

h.section('1) 役割の判定');
h.check(G.canActAsStaff_('職員') && G.canActAsStaff_('管理者') && !G.canActAsStaff_('学生') && !G.canActAsStaff_(''),
  '職員の権限：職員・管理者');
h.check(G.worksAsStudent_('学生') && G.worksAsStudent_(' 管理者 ') && !G.worksAsStudent_('職員') && !G.worksAsStudent_(''),
  '学生スタッフとして勤務：学生・管理者（前後の空白は見ない）');
h.check(G.isStaffOnly_('職員') && !G.isStaffOnly_('管理者') && !G.isStaffOnly_('学生') && !G.isStaffOnly_(''),
  '勤務しない職員：職員だけ（空の区分は学生の側に倒す）');

h.section('2) 管理者は職員の関数を使える・準備中でも止められない');
setup();
as('A1');
h.check(errOf(() => G.requireStaff_()) === '', '★管理者は requireStaff_ を通る');
h.check(errOf(() => G.getStaffRoster()) === '', '★名簿を読める');
as('S1');
h.check(/職員権限/.test(errOf(() => G.requireStaff_())), '学生は通らない');
h.props.STUDENT_ACCESS = 'closed';
h.check(G.isClosedFor_({ role: '管理者' }) === false && G.isClosedFor_({ role: '学生' }) === true,
  '★準備中でも管理者は止めない（学生は止める・D56）');
delete h.props.STUDENT_ACCESS;

h.section('3) 管理者は学生スタッフとして勤務する');
setup();
h.check(ids(G.findCandidates_(course(), ['S1', 'S2'], T.dateIn(DAY))) === 'A1',
  '★代行の候補に管理者が入り、勤務しない職員は入らない：' + ids(G.findCandidates_(course(), ['S1', 'S2'], T.dateIn(DAY))));
h.check(G.selfClaimBlocker_(h.row('vacancies', 'vacancy_id', 'V001'), h.row('staffs', 'staff_id', 'A1')) === '',
  '★管理者は自分から代行に入れる');
h.check(G.selfClaimBlocker_(h.row('vacancies', 'vacancy_id', 'V001'), h.row('staffs', 'staff_id', 'T1')) === '代行に入れるのは学生スタッフだけです。',
  '職員は入れない');
as('A1');
var ov = G.getOpenVacancies();
h.check(ov.isStaff === true && ov.canClaim === true && ov.items[0].claimable === true,
  '★欠員一覧：管理者は職員の案内も出し、入れる欠員も分かる');
as('T1');
ov = G.getOpenVacancies();
h.check(ov.isStaff === true && ov.canClaim === false && ov.items[0].claimable === false, '職員は入れない（欠員補充管理で確定する）');
as('S2');
ov = G.getOpenVacancies();
h.check(ov.isStaff === false && ov.canClaim === true, '学生は今まで通り');
as('A1');
const tt = G.getTimetable('');
h.check(tt.me && tt.me.isStaff === true && tt.me.works === true, '★シフト確認：管理者は職員の操作と自分の担当の両方を出す');
as('T1');
const tt2 = G.getTimetable('');
h.check(tt2.me && tt2.me.isStaff === true && tt2.me.works === false, '職員は職員の操作だけ');
as('A1');
const cl = G.claimVacancy('V001');
h.check(cl.ok && h.row('vacancies', 'vacancy_id', 'V001').substitute_staff_id === 'A1', '★管理者が代行に入って確定する');
// マイページ
setup();
as('A1');
h.check(G.getMyProfile().isStudent === true, '★マイページ：管理者にも業務と空きコマの欄を出す');
G.updateMyProfile({ skills: ['テイク', '介助'], slotsByType: { 'テイク': [T.dayJp(DAY) + '3'], '介助': [] } });
h.check(h.row('staffs', 'staff_id', 'A1').skills === 'テイク,介助', '★管理者が自分の業務を保存できる');
as('T1');
h.check(G.getMyProfile().isStudent === false, '職員には出さない');
// シフト入力の担当の選択肢
as('T1');
const inp = G.getInputData('');
const sids = (inp.staff || []).map((s) => s.staff_id).sort().join(',');
h.check(sids === 'A1,S1,S2', '★シフト入力：担当に選べるのは学生と管理者（職員は出さない）：' + sids);

// 画面：シフト確認の詳細の「代行に入る」と、職員の操作（D66）
{
  const { loadPage } = require('./page-vm');
  const p = loadPage('home', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {}, viewCacheStore() {} } });
  const c = { course_id: 'C001', day: '月', date: T.dateIn(1), inTerm: true, staffA: '欠勤 一郎', staffB: '相方 二郎',
    open: [{ id: 'V001', claimable: true, reason: '' }] };
  const meOf = (isStaff, works) => ({ name: 'x', skills: [], slotsByType: {}, isStaff: isStaff, works: works });
  p.ctx.DATA = { me: meOf(true, true), today: T.today() };
  var html = p.ctx.claimAction(c);
  h.check(/代行に入る/.test(html) && /page=manage/.test(html), '★管理者：詳細に「代行に入る」と「欠員補充管理で対応する」の両方を出す');
  h.check(p.ctx.staffAbsenceAction(c) !== '' && p.ctx.cancelAction(c) !== '', '★管理者：代わりの欠勤・休講の操作も出す');
  p.ctx.DATA = { me: meOf(true, false), today: T.today() };
  html = p.ctx.claimAction(c);
  h.check(!/代行に入る/.test(html) && /page=manage/.test(html), '職員：欠員補充管理だけ');
  p.ctx.DATA = { me: meOf(false, true), today: T.today() };
  html = p.ctx.claimAction(c);
  h.check(/代行に入る/.test(html) && !/page=manage/.test(html) && p.ctx.staffAbsenceAction(c) === '' && p.ctx.cancelAction(c) === '',
    '学生：代行に入るだけ（職員の操作は出さない）');
}

h.section('4) 名簿：「管理者」と出し、学籍番号は変えさせない');
setup();
as('T1');
const ro = G.getStaffRoster().rows.filter((r) => r.staff_id === 'A1')[0];
h.check(ro && ro.isAdmin === true && ro.isStudent === true, '★名簿の管理者の行：isAdmin・学生スタッフの項目（空きコマ・DM）も出す');
h.check(/変えられません/.test(errOf(() => G.updateStaffContact({ staff_id: 'A1', account: 'Y230009', family_name: '管理', given_name: '太郎' }))) &&
  h.row('contacts', 'staff_id', 'A1').account === 'Y230001', '★管理者の学籍番号（ログインの識別子）は名簿の画面から変えられない');
h.check(errOf(() => G.updateStaffContact({ staff_id: 'A1', account: 'Y230001', family_name: '管理', given_name: '次郎' })) === '' &&
  h.row('contacts', 'staff_id', 'A1').name === '管理 次郎', '氏名は直せる');
h.check(errOf(() => G.updateStaffContact({ staff_id: 'S1', account: 'Y240009', family_name: '欠勤', given_name: '一郎' })) === '' &&
  h.row('contacts', 'staff_id', 'S1').account === 'Y240009', 'ふつうの学生の学籍番号は直せる');
{
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'roster.html'), 'utf8');
  h.check(/r\.isAdmin \? '<span class="role staff">管理者<\/span>'/.test(src), '名簿の画面：管理者の行に「管理者」と出す');
  h.check(/var lockAcc = r && \(!r\.isStudent \|\| r\.isAdmin\);/.test(src), '直す窓：管理者の学籍番号の欄は変えられない');
}

h.section('5) 学生の行を管理者の行へまとめる（AdminMerge.gs）');
function setupMerge() {
  h.reset();
  h.add('staffs', { staff_id: 'A1', name: '管理 太郎', role: '管理者', skills: '', available_slots: '', assist_slots: '', slots_updated_at: '' });
  h.add('contacts', { staff_id: 'A1', name: '管理 太郎', account: 'Y230001', phone: '' });
  // 同じ人の学生の行（学籍番号は空＝だれも入れない）。氏名の空白は全角
  h.add('staffs', { staff_id: 'S9', name: '管理　太郎', role: '学生', skills: 'テイク,介助', available_slots: '月3,火1',
    assist_slots: '水2', slots_updated_at: '2026-10-01 10:00:00' });
  h.add('contacts', { staff_id: 'S9', name: '管理 太郎', account: '', phone: '090-1111-2222' });
  h.add('staffs', { staff_id: 'S1', name: '別の 学生', role: '学生', skills: 'テイク' });
  h.add('contacts', { staff_id: 'S1', name: '別の 学生', account: 'Y240001' });
  h.add('courses', { course_id: 'C1', staff_a_id: 'S1', staff_b_id: 'S9' });
  h.add('courses', { course_id: 'C2', staff_a_id: 'S9', staff_b_id: '' });
  h.add('vacancies', { vacancy_id: 'V1', course_id: 'C1', absent_staff_id: 'S9', substitute_staff_id: 'S1' });
  h.add('vacancies', { vacancy_id: 'V2', course_id: 'C1', absent_staff_id: 'S1', substitute_staff_id: 'S9' });
  h.add('responses', { vacancy_id: 'V2', staff_id: 'S9', answer: '承諾' });
  h.add('responses', { vacancy_id: 'V2', staff_id: 'S1', answer: '辞退' });
}
const snap = () => JSON.stringify(h.db);
setupMerge();
var before = snap();
logs.length = 0;
G.previewMergeAdminStudentRows();
h.check(snap() === before, '★見るだけの関数は何も書き換えない');
h.check(logs.some((m) => /学生の行 S9 → 管理者の行 A1/.test(m)) &&
  logs.some((m) => /付け替える行：courses 2 行・vacancies 2 行・responses 1 行/.test(m)),
  'ログに、どの行をまとめ、何行を付け替えるかを出す');
// ロックの中で書き換える
let lockDepth = 0, wroteInLock = true;
const realWithLock = h.context.withLock_;
h.context.withLock_ = function (fn) { lockDepth++; try { return realWithLock(fn); } finally { lockDepth--; } };
const realReplace = h.context.replaceInColumns_;
h.context.replaceInColumns_ = function () { if (!lockDepth) wroteInLock = false; return realReplace.apply(null, arguments); };
logs.length = 0;
G.mergeAdminStudentRows();
h.context.withLock_ = realWithLock;
h.context.replaceInColumns_ = realReplace;
const a1 = h.row('staffs', 'staff_id', 'A1');
h.check(a1.skills === 'テイク,介助' && a1.available_slots === '月3,火1' && a1.assist_slots === '水2' && a1.slots_updated_at === '2026-10-01 10:00:00',
  '★管理者の行に、業務・空きコマ・更新日を写す');
h.check(h.row('contacts', 'staff_id', 'A1').phone === '090-1111-2222' && h.row('contacts', 'staff_id', 'A1').account === 'Y230001',
  '★電話番号を写す（学籍番号はそのまま）');
h.check(h.row('courses', 'course_id', 'C1').staff_b_id === 'A1' && h.row('courses', 'course_id', 'C2').staff_a_id === 'A1' &&
  h.row('courses', 'course_id', 'C1').staff_a_id === 'S1', '★授業の担当を付け替える（ほかの人はそのまま）');
h.check(h.row('vacancies', 'vacancy_id', 'V1').absent_staff_id === 'A1' && h.row('vacancies', 'vacancy_id', 'V2').substitute_staff_id === 'A1' &&
  h.row('vacancies', 'vacancy_id', 'V1').substitute_staff_id === 'S1', '★欠勤者・代行者を付け替える');
h.check(h.db.responses.filter((r) => r.staff_id === 'A1').length === 1 && h.db.responses.filter((r) => r.staff_id === 'S1').length === 1,
  '★回答者を付け替える');
h.check(!h.row('staffs', 'staff_id', 'S9') && !h.row('contacts', 'staff_id', 'S9') && !!h.row('staffs', 'staff_id', 'S1'),
  '★学生の行（staffs・contacts）を消す。ほかの人の行は消さない');
h.check(!JSON.stringify(h.db).includes('"S9"'), 'S9 はどこにも残らない');
h.check(wroteInLock, '付け替えはロックの中');
h.check(logs.some((m) => /✅ まとめました/.test(m)), 'ログに「まとめました」');
logs.length = 0;
before = snap();
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /まとめる学生の行はありません/.test(m)), '2回目は何もしない');

// 管理者の行にすでに値があれば、そちらを残す
setupMerge();
h.row('staffs', 'staff_id', 'A1').available_slots = '金1';
h.row('contacts', 'staff_id', 'A1').phone = '080-0000-0000';
logs.length = 0;
G.mergeAdminStudentRows();
h.check(h.row('staffs', 'staff_id', 'A1').available_slots === '金1' && h.row('staffs', 'staff_id', 'A1').skills === 'テイク,介助' &&
  h.row('contacts', 'staff_id', 'A1').phone === '080-0000-0000', '★管理者の行に値がある項目は上書きしない（空の項目だけ写す）');
h.check(logs.some((m) => /available_slots は管理者の行の値（金1）を残し/.test(m)), '残したことをログに出す');

// 止めるとき：何も書かない
setupMerge();
h.row('courses', 'course_id', 'C2').staff_b_id = 'A1';   // 同じ授業に両方
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /授業 C2 の担当に、学生の行と管理者の行の両方/.test(m)),
  '★同じ授業の担当に両方が入っていれば、何も書かない');
setupMerge();
h.add('staffs', { staff_id: 'S8', name: '管理 太郎', role: '学生' });
h.add('contacts', { staff_id: 'S8', name: '管理 太郎', account: '' });
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /2 つあります/.test(m)), '★当てはまる学生の行が2つ以上なら、何も書かない');
// 当てはまらない行はまとめない
setupMerge();
h.row('contacts', 'staff_id', 'S9').account = 'Y230009';   // 学籍番号がある＝ほかの人が入っている行
before = snap();
G.mergeAdminStudentRows();
h.check(snap() === before, '★学籍番号が入っている学生の行は、同じ氏名でもまとめない（別の人かもしれない）');
setupMerge();
h.row('staffs', 'staff_id', 'A1').role = '職員';
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /まとめるものはありません/.test(m)), '管理者が1人もいなければ、何もしない');
// PR #124 のレビュー：止める条件を足す
setupMerge();
h.add('staffs', { staff_id: 'A2', name: '管理 太郎', role: '管理者' });   // 同姓同名の管理者
h.add('contacts', { staff_id: 'A2', name: '管理 太郎', account: 'Y230002' });
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /学生の行 S9 が、同じ氏名の管理者 A1・A2/.test(m)),
  '★1つの学生の行が2人以上の管理者の相手になるときは、何も書かない');
setupMerge();
h.add('responses', { vacancy_id: 'V2', staff_id: 'A1', answer: '辞退' });
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /欠員 V2 に、学生の行と管理者の行の両方の回答/.test(m)),
  '★同じ欠員に両方の回答があれば、何も書かない（同じ人の回答が2行にならない）');
setupMerge();
h.row('vacancies', 'vacancy_id', 'V1').substitute_staff_id = 'A1';
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /欠員 V1 の欠勤者と代行者に/.test(m)), '★同じ欠員の欠勤者と代行者に両方が入っていれば、何も書かない');
setupMerge();
const HR = h.headers.responses.slice();
h.headers.responses = HR.filter((c) => c !== 'staff_id');
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /responses に staff_id の列がありません/.test(m)),
  '★使う列の見出しが無ければ、どこも書き換えない（途中まで付け替えた状態を作らない）');
logs.length = 0;
G.previewMergeAdminStudentRows();
h.check(logs.some((m) => /responses に staff_id の列がありません/.test(m)), '見るだけの関数でも同じく知らせる');
h.headers.responses = HR;
// 途中で止まっても、もう一度実行すれば済ませられる（行を消す2回目で止まった場合・PR #124 のレビュー）
setupMerge();
{
  const realDel = h.context.deleteRowByKey_;
  let n = 0;
  h.context.deleteRowByKey_ = function () { if (++n === 2) throw new Error('書けませんでした'); return realDel.apply(null, arguments); };
  logs.length = 0;
  try { G.mergeAdminStudentRows(); } catch (e) { /* 止まる */ }
  h.context.deleteRowByKey_ = realDel;
  logs.length = 0;
  G.mergeAdminStudentRows();
  h.check(!h.row('staffs', 'staff_id', 'S9') && !h.row('contacts', 'staff_id', 'S9') && h.row('contacts', 'staff_id', 'A1').phone === '090-1111-2222',
    '★行を消す途中で止まっても、もう一度実行すれば学生の行（名簿・連絡先）を両方片付けられる');
}
// PR #124 のレビュー：判定に使う account の列が無ければ止める（学籍番号のある学生の行を「空」と見て消さない）
setupMerge();
const HC = h.headers.contacts.slice();
h.headers.contacts = HC.filter((c) => c !== 'account');
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /contacts に account の列がありません/.test(m)),
  '★contacts に account の列が無ければ、どこも書き換えない');
h.headers.contacts = HC;
setupMerge();
h.headers.responses = HR.filter((c) => c !== 'vacancy_id');
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /responses に vacancy_id の列がありません/.test(m)), '★responses の vacancy_id も確かめる');
h.headers.responses = HR;
// 見出しに空白が入っている（書き込みでは見つからない）なら、最初の書き込みの前に止める
setupMerge();
h.headers.responses = HR.map((c) => (c === 'staff_id' ? 'staff_id ' : c));
before = snap(); logs.length = 0;
G.mergeAdminStudentRows();
h.check(snap() === before && logs.some((m) => /responses に staff_id の列がありません/.test(m)),
  '★見出しに空白が入っていたら、courses・vacancies を書き換える前に止める（書き込みと同じ完全一致で見る）');
h.headers.responses = HR;

h.deployerEmail = 'deployer@mail.ryukoku.ac.jp';
h.check(/スクリプトエディタ/.test(errOf(() => G.mergeAdminStudentRows())) && /スクリプトエディタ/.test(errOf(() => G.previewMergeAdminStudentRows())),
  '★画面からは実行できない（GAS エディタから実行する）');
h.deployerEmail = '';

h.report();
