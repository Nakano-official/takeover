/**
 * 学期ごとの空きコマの出し直し（D71・issue #133・SlotsCycle.gs）
 *
 *   1. セメスターが終わった翌日に、学生スタッフの空きコマを消す（業務・電話は残す・早めに出し直した人は消さない）
 *   2. 次のセメスターの開始の7日前に、学生スタッフ全員へ「今期の空きコマを登録してください」の DM
 *   3. 開始日に、まだ登録していない人にだけもう一度 DM
 *   4. 同じ学期で2回動かない・昔の学期でまとめて動かない
 *   5. DM のリンクの画面（slots.html）：業務と空きコマだけを登録する
 *
 *     node tools/sim-slots-cycle.js
 */
const { Harness } = require('./gas-harness');
const { loadPage } = require('./page-vm');

const h = new Harness();
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs',
  'Profile.gs', 'Notify.gs', 'SlotsCycle.gs']);
const G = h.G;

// DM と職員スペースは記録するだけ
let dms = [], posts = [];
h.context.sendDms_ = function (targets) {
  const out = {};
  (targets || []).forEach(function (t) { dms.push({ key: t.key, text: t.text }); out[t.key] = { sent: true, reason: '', phone: '' }; });
  return out;
};
h.context.postToWebhook_ = function (url, text) { posts.push(text); return true; };
h.context.getStaffSpaceWebhook_ = function () { return 'https://example.invalid/staff'; };
h.context.getPublicAppUrl_ = function () { return 'https://example.invalid/app'; };

function setup() {
  h.reset();
  h.props.SLOTS_CYCLE = JSON.stringify({ cleared: [], notified: [], reminded: [] });
  // 2026-後期 → 2027-前期（クォーターつき）。日付は決め打ち（runSlotsCycle_ に「今日」を渡して試す）
  [['2026-前期', 'semester', '2026-04-10', '2026-07-31'], ['2026-後期', 'semester', '2026-09-18', '2027-02-05'],
    ['2026-3Q', 'quarter', '2026-09-18', '2026-11-20'], ['2026-4Q', 'quarter', '2026-11-21', '2027-02-05'],
    ['2027-前期', 'semester', '2027-04-12', '2027-07-31'],
    ['2027-1Q', 'quarter', '2027-04-12', '2027-06-04'], ['2027-2Q', 'quarter', '2027-06-05', '2027-07-31'],
  ].forEach(function (t) { h.add('terms', { term_id: t[0], system: t[1], start_date: t[2], end_date: t[3] }); });
  h.add('periods', { period: '1', start_time: '09:15', end_time: '10:45' });
  h.add('periods', { period: '2', start_time: '11:00', end_time: '12:30' });
  const st = (id, name, role, extra) => {
    h.add('staffs', Object.assign({ staff_id: id, name: name, role: role, skills: 'テイク,介助',
      available_slots: '月1', assist_slots: '火2', slots_updated_at: '2026-09-20 10:00:00' }, extra || {}));
    h.add('contacts', { staff_id: id, name: name, account: id === 'T1' ? 'shien' : 'Y26000' + id.slice(1),
      phone: '090-0000-0000', confirmed_at: '2026-09-01 10:00:00' });
  };
  st('S1', '学生 一郎', '学生');
  st('S2', '学生 二郎', '学生', { slots_updated_at: '2027-02-06 08:00:00' });   // 学期が終わったあとに出し直した
  st('S3', '学生 三郎', '学生', { available_slots: '', assist_slots: '', slots_updated_at: '' });   // もともと空
  st('A1', '管理 太郎', '管理者');
  st('T1', '職員 花子', '職員', { skills: '', available_slots: '', assist_slots: '', slots_updated_at: '' });
  dms = []; posts = [];
}
const row = (id) => h.row('staffs', 'staff_id', id);
const done = () => JSON.parse(h.props.SLOTS_CYCLE);

console.log('===== 学期ごとの空きコマの出し直し（D71・#133）=====');

h.section('1) セメスターが終わった翌日に、空きコマを消す');
setup();
let r = G.runSlotsCycle_('2027-02-05');
h.check(r.cleared.length === 0 && row('S1').available_slots === '月1', '終わる日（当日）はまだ消さない');
r = G.runSlotsCycle_('2027-02-06');
h.check(r.cleared.length === 1 && r.cleared[0].term_id === '2026-後期' && r.cleared[0].count === 2,
  '★翌日に、2026-後期の分として学生 一郎・管理 太郎の2人を消す');
h.check(row('S1').available_slots === '' && row('S1').assist_slots === '' && row('S1').slots_updated_at === '',
  '★テイク・介助の空きコマと更新日を消す（スタッフ管理で「本人未更新」になる）');
h.check(row('S1').skills === 'テイク,介助' && h.row('contacts', 'staff_id', 'S1').phone === '090-0000-0000', '★業務と電話番号は残す');
h.check(row('A1').available_slots === '', '管理者も学生スタッフとして消す');
h.check(row('S2').available_slots === '月1' && row('S2').slots_updated_at === '2027-02-06 08:00:00',
  '★学期が終わったあとに出し直した人は消さない');
h.check(done().cleared.indexOf('2026-後期') !== -1 && done().cleared.indexOf('2026-前期') === -1,
  '済んだことを記録する。ずっと前に終わった 2026-前期 は消さない（入れたばかりのときにまとめて動かない）');
h.check(posts.length === 1 && /2026-後期が終わったので、学生スタッフ 2 人の空きコマを消しました/.test(posts[0]) && /page=roster/.test(posts[0]),
  '職員スペースへ、消した人数とスタッフ管理へのリンクを知らせる');
h.check(dms.length === 0, '消したときは学生へ送らない（開始の7日前に送る）');
row('S1').available_slots = '水1';
r = G.runSlotsCycle_('2027-02-07');
h.check(r.cleared.length === 0 && row('S1').available_slots === '水1', '★同じ学期で2回は消さない');

h.section('2) 次のセメスターの開始の7日前に、全員へ DM');
dms = []; posts = [];
r = G.runSlotsCycle_('2027-04-04');
h.check(r.notified.length === 0 && dms.length === 0, '8日前はまだ送らない');
r = G.runSlotsCycle_('2027-04-05');
h.check(r.notified.length === 1 && dms.map((d) => d.key).sort().join() === 'A1,S1,S2,S3',
  '★7日前に、学生スタッフ全員（管理者を含む・職員は除く）へ送る');
const t1 = dms[0].text;
h.check(/2027-前期（2027-1Q・2027-2Q）/.test(t1) && /4\/12（月） から始まります/.test(t1) && /今期の空きコマを登録してください/.test(t1),
  '★どの学期か（クォーターも）と、授業の開始日を書く');
h.check(/https:\/\/example\.invalid\/app\?page=slots/.test(t1), '★リンクは空きコマの登録の画面');
h.check(/消してあるので/.test(t1), '前の学期の空きコマを消してあれば、そう書く');
h.check(posts.length === 1 && /学生 4 人へ DM で送りました/.test(posts[0]), '職員スペースへ、送った人数を知らせる');
dms = [];
G.runSlotsCycle_('2027-04-06');
h.check(dms.length === 0, '★同じ学期で2回は送らない');

h.section('3) 開始日に、まだ登録していない人にだけもう一度');
row('S1').slots_updated_at = '2027-04-07 20:00:00';   // 一郎は登録した。二郎は学期のあとに出し直し済み
dms = []; posts = [];
r = G.runSlotsCycle_('2027-04-12');
h.check(r.reminded.length === 1 && dms.map((d) => d.key).sort().join() === 'A1,S3',
  '★開始日に、まだ登録していない人（管理 太郎・学生 三郎）にだけ送る');
h.check(/授業が始まりました/.test(dms[0].text) && /まだ今期の空きコマが登録されていません/.test(dms[0].text), '2回目の文');
h.check(/もう一度/.test(posts[0]), '職員スペースにも知らせる');
dms = [];
G.runSlotsCycle_('2027-04-13');
h.check(dms.length === 0, '2回目も1度だけ');

h.section('4) 入れたのが遅かったとき');
setup();
h.props.SLOTS_CYCLE = JSON.stringify({ cleared: ['2026-後期'], notified: [], reminded: [] });
r = G.runSlotsCycle_('2027-04-13');
h.check(r.notified.length === 1 && dms.length === 4, '★開始日を過ぎて1回目をまだ送っていなければ、1回目として全員へ送る');
dms = [];
G.runSlotsCycle_('2027-04-14');
h.check(dms.length === 0 && done().reminded.indexOf('2027-前期') !== -1, 'そのあと2回目は送らない（同じ週に2通届かないように）');
setup();
h.props.SLOTS_CYCLE = JSON.stringify({ cleared: ['2026-後期'], notified: [], reminded: [] });
r = G.runSlotsCycle_('2027-04-25');
h.check(r.notified.length === 0 && dms.length === 0, '開始日を7日より過ぎた学期には、もう送らない');
setup();
h.props.SLOTS_CYCLE = JSON.stringify({ cleared: [], notified: [], reminded: [] });
r = G.runSlotsCycle_('2027-04-05');
h.check(!/消してあるので/.test(dms[0].text) && /前の学期のまま/.test(dms[0].text), '前の学期の空きコマを消していなければ、「消してある」とは書かない');

h.section('4b) ★消す処理と本人の保存が重なっても、出し直した空きコマは消さない（PR #134 のレビュー）');
setup();
// 本人の保存がロックを待っていて、消す処理がロックを取る直前に終わった、という順番をまねる
const realLock = h.context.withLock_;
let raced = false;
h.context.withLock_ = function (fn) {
  if (!raced) {
    raced = true;
    Object.assign(row('S1'), { available_slots: '金1', slots_updated_at: '2027-02-06 09:00:01' });
  }
  return realLock(fn);
};
r = G.runSlotsCycle_('2027-02-06');
h.context.withLock_ = realLock;
h.check(raced, '消す処理はロックの中で動く');
h.check(row('S1').available_slots === '金1' && row('S1').slots_updated_at === '2027-02-06 09:00:01',
  '★ロックを待つあいだに本人が出し直した空きコマは消さない（ロックの中で読み直す）');
h.check(row('A1').available_slots === '' && r.cleared[0].count === 1, 'ほかの人は消す');

h.section('5) 時間トリガーから呼ばれたときだけ・1日1回・9時を過ぎてから（runSlotsCycleIfDue_）');
setup();
let triggers = [{ getUniqueId: () => '777', getHandlerFunction: () => 'closeExpiredRecruits', getEventType: () => 'CLOCK' }];
h.context.ScriptApp = Object.assign({}, h.context.ScriptApp, {
  getProjectTriggers: () => triggers, EventType: { CLOCK: 'CLOCK', ON_CHANGE: 'ON_CHANGE' },
});
// 9時より前に試すと動かないので、時刻を10時にする
const realFormat = h.context.Utilities.formatDate;
h.context.Utilities = Object.assign({}, h.context.Utilities, {
  formatDate: (d, tz, f) => (f === 'HH:mm' ? '10:00' : realFormat(d, tz, f)),
});
const ran = () => h.props.SLOTS_CYCLE_DAY === h.time.today();
// 実行しているアカウント。時間トリガーは利用者が空（またはトリガーを入れた人）、画面からは画面を開いた人
let activeEmail = '';
const realSession = h.context.Session;
h.context.Session = Object.assign({}, realSession, {
  getActiveUser: () => ({ getEmail: () => activeEmail }),
  getEffectiveUser: () => ({ getEmail: () => 'deployer@mail.ryukoku.ac.jp' }),
});
h.check(G.runSlotsCycleIfDue_() === null && !ran(), '★引数なし（画面から呼んだ・エディタから呼んだ）では動かない');
h.check(G.runSlotsCycleIfDue_(true) === null && !ran(), '★締切の確認の手動実行（verbose=true）では動かない');
h.check(G.runSlotsCycleIfDue_({ triggerUid: '123' }) === null && !ran(),
  '★トリガーのイベントをまねても、登録済みのトリガーの ID でなければ動かない');
triggers = [{ getUniqueId: () => '777', getHandlerFunction: () => 'keepIdentityCacheAlive', getEventType: () => 'CLOCK' }];
h.check(G.runSlotsCycleIfDue_({ triggerUid: '777' }) === null && !ran(), 'ほかの処理のトリガーの ID では動かない');
triggers = [{ getUniqueId: () => '777', getHandlerFunction: () => 'closeExpiredRecruits', getEventType: () => 'CLOCK' }];
activeEmail = 'y260001@mail.ryukoku.ac.jp';
h.check(G.runSlotsCycleIfDue_({ triggerUid: '777' }) === null && !ran(),
  '★画面を開いた人の実行なら、登録済みのトリガーの ID を渡されても動かない（引数ではなく、実行しているアカウントで見分ける）');
activeEmail = '';
const errs = [];
const realConsole = h.context.console;
h.context.console = Object.assign({}, realConsole, { error: (m) => errs.push(String(m)) });
h.check(G.runSlotsCycleIfDue_({ triggerUid: '777' }) === null && !ran(),
  '★利用者のメールが空なら動かさない（画面から呼ばれた可能性を消せない・PR #134 のレビュー）');
h.check(errs.filter((m) => /利用者のメールが取れない/.test(m)).length === 1, '時間トリガーで空だったときは、ログに残す');
G.runSlotsCycleIfDue_({ triggerUid: '777' });
h.check(errs.filter((m) => /利用者のメールが取れない/.test(m)).length === 1, 'ログは1日1回（10分ごとに残さない）');
G.runSlotsCycleIfDue_({ triggerUid: '123' });
const logs = [];
h.context.console = Object.assign({}, realConsole, { log: (m) => logs.push(String(m)) });
activeEmail = 'deployer@mail.ryukoku.ac.jp';
h.check(G.runSlotsCycleIfDue_({ triggerUid: '777' }) !== null && ran(), '★時間トリガー（利用者＝トリガーを入れた人＝実行者）からなら動く');
h.check(logs.filter((m) => /の分をまわしました/.test(m)).length === 1, '動いたことをログに残す（本番で判定を通るかを clasp logs で確かめる）');
h.context.console = realConsole;
h.check(G.runSlotsCycleIfDue_({ triggerUid: '777' }) === null, '★今日もうまわしていれば、まわさない');

// ★2つの時間トリガーが同時に来た：どちらも「今日の印」がまだ無いのを見てから、ロックの順番を待った
h.props.SLOTS_CYCLE_DAY = null;
const realLock2 = h.context.withLock_;
let claims = 0;
h.context.withLock_ = function (fn) {
  // 1つ目がロックを待っているあいだに、2つ目が先にロックを取って印を書いた、という順番をまねる
  if (claims++ === 0) realLock2(() => { h.props.SLOTS_CYCLE_DAY = h.time.today(); });
  return realLock2(fn);
};
h.check(G.runSlotsCycleIfDue_({ triggerUid: '777' }) === null, '★ロックの中で今日の印を読み直し、先に取られていれば進まない（DM を2通送らない）');
h.context.withLock_ = realLock2;
h.props.SLOTS_CYCLE_DAY = null;
h.context.Utilities = Object.assign({}, h.context.Utilities, {
  formatDate: (d, tz, f) => (f === 'HH:mm' ? '08:59' : realFormat(d, tz, f)),
});
h.check(G.runSlotsCycleIfDue_({ triggerUid: '777' }) === null && !ran(), '9時より前は動かない');
h.context.Utilities = Object.assign({}, h.context.Utilities, { formatDate: realFormat });
h.context.Session = realSession;

h.section('5b) 送る前に「済んだ」を書く（途中で落ちても、同じ学生へもう一度送らない）');
setup();
h.props.SLOTS_CYCLE = JSON.stringify({ cleared: ['2026-後期'], notified: [], reminded: [] });
const realSend = h.context.sendDms_;
h.context.sendDms_ = function () { throw new Error('送っている途中で止まった'); };
r = G.runSlotsCycle_('2027-04-05');
h.context.sendDms_ = realSend;
h.check(r.errors.length === 1 && done().notified.indexOf('2027-前期') !== -1, '★送る途中で落ちても、送ったことにする');
h.check(posts.length === 1 && /送る途中で止まりました/.test(posts[0]) && /2027-前期/.test(posts[0]) && /page=roster/.test(posts[0]),
  '★途中で止まったことを、学期とスタッフ管理へのリンクを付けて職員スペースへ知らせる（PR #134 のレビュー）');
dms = [];
G.runSlotsCycle_('2027-04-06');
h.check(dms.length === 0, '★次の日に全員へもう一度送らない');
h.check(/runSlotsCycleIfDue_\(verbose\)/.test(require('fs').readFileSync(require('path').join(__dirname, '../src/Vacancy.gs'), 'utf8')),
  '締切の確認は、受け取ったイベントをそのまま渡す');

h.section('6) 空きコマの登録の画面（slots.html）');
setup();
h.setUser({ staff_id: 'S1', name: '学生 一郎', role: '学生', email: 'y260001@mail.ryukoku.ac.jp' });
const prof = JSON.parse(JSON.stringify(G.getMyProfile()));
const pg = loadPage('slots', { include: ['shared-slots'] });
const get = pg.calls.filter((c) => c.name === 'getMyProfile')[0];
h.check(!!get, '開くと、本人の業務と空きコマを読む');
pg.reply(pg.calls.indexOf(get), prof);
h.check(/月/.test(pg.el('body').innerHTML) && pg.el('foot').hidden === false, '業務と空きコマの入力を出す');
// 選んだ値（チェックボックス）は、この試験の DOM では読めないので、部品の関数を差し替える
pg.ctx.pickedSkills = () => ['テイク'];
pg.ctx.pickedSlotsByType = () => ({ テイク: ['月1'], 介助: [] });
pg.ctx.saveSlots();
const up = pg.calls.filter((c) => c.name === 'updateMyProfile')[0];
h.check(!!up && !('phone' in up.args[0]) && Array.isArray(up.args[0].skills) && !!up.args[0].slotsByType,
  '★業務と空きコマだけを送る（電話番号は送らない＝変えない）');
const pgStaff = loadPage('slots', { include: ['shared-slots'] });
pgStaff.reply(pgStaff.calls.indexOf(pgStaff.calls.filter((c) => c.name === 'getMyProfile')[0]), Object.assign({}, prof, { isStudent: false }));
h.check(/職員の方は/.test(pgStaff.el('body').innerHTML), '職員には「登録は要りません」');
h.check(h.value('PAGES_OPEN_WHILE_CLOSED').indexOf('slots') !== -1, '準備中でも、学生はこの画面を開ける（マイページと同じ）');

process.exit(h.report());
