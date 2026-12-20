/**
 * 代行募集は授業の終わりまで・30分前に職員へ知らせる（D67）の検証 — 通知の文面まで本物で動かす
 *
 *     node tools/sim-recruit-end.js
 *
 * sim-vacancy.js は通知を記録に差し替えて「いつ・何を送るか」を見る。ここは Notify.gs も本物を読み込み、
 * 職員スペース（Webhook）と学生への DM（Chat API の偽物）に実際に出る文面を見る。
 *   - 授業開始の30分前を過ぎても、終わる前の欠勤連絡は募集する。職員への「欠員が出ました」に急ぎの一行を足し、
 *     時間トリガーの「まだ決まっていません」は重ねて送らない
 *   - 30分前の知らせは1回だけ。募集は閉じない
 *   - 授業の終わりで募集を閉じ、候補へ「授業が終わったため締め切りました」、職員へ決着の記録を頼む
 *   - 授業が終わってからの欠勤連絡は募集しない
 */
const { Harness } = require('./gas-harness');

const posts = [];   // 職員スペースへ送った文面
let FAIL_WEBHOOK = false;   // true のあいだ、職員スペースへの送信を失敗させる（HTTP 503）
// 失敗の本文には、外のサービスが何を書くか分からない（試験では利用者の情報らしきものを入れておき、ログに出ないことを確かめる）
const res = (code) => ({ getResponseCode: () => code, getContentText: () => (code === 200 ? '' : 'unavailable 架空 花子 090-0000-9999') });
const h = new Harness();
h.stub({
  UrlFetchApp: {
    fetch: function (url, o) {
      if (FAIL_WEBHOOK) return res(503);
      posts.push(JSON.parse(o.payload).text);
      return res(200);
    },
    fetchAll: function (reqs) {
      return reqs.map(function (r) {
        if (FAIL_WEBHOOK) return res(503);
        posts.push(JSON.parse(r.payload).text);
        return res(200);
      });
    },
  },
  ScriptApp: { getService: function () { return { getUrl: function () { return 'https://example.invalid/app'; } }; } },
});
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs', 'Notify.gs']);
const G = h.G;
const T = h.time;
h.fakeChat();

const SOON = 10;      // 授業開始の10分前（職員へ知らせる時間帯・募集は続く）
const ENDED = -100;   // 100分前に始まり、10分前に終わった
const FAR = 90;

function setup(startInMin) {
  h.reset();
  posts.length = 0;
  h.chat.log.length = 0;
  h.props.CHAT_WEBHOOK_URL = 'https://chat.googleapis.com/v1/spaces/STAFF/messages?key=k&token=t';
  h.props.APP_URL = 'https://example.invalid/app';
  const D = T.dayJp();
  h.add('periods', { period: '3', start_time: T.hhmmIn(startInMin), end_time: T.hhmmIn(startInMin + 90) });
  h.add('staffs', { staff_id: 'S1', name: '欠勤 一郎', role: '学生', skills: 'テイク', available_slots: '' });
  h.add('staffs', { staff_id: 'S2', name: '相方 二郎', role: '学生', skills: 'テイク', available_slots: '' });
  h.add('staffs', { staff_id: 'S3', name: '候補 三郎', role: '学生', skills: 'テイク', available_slots: D + '3' });
  h.add('contacts', { staff_id: 'S1', name: '欠勤 一郎', account: 'Y259001' });
  h.add('contacts', { staff_id: 'S2', name: '相方 二郎', account: 'Y259002' });
  h.add('contacts', { staff_id: 'S3', name: '候補 三郎', account: 'Y259003', phone: '090-0000-3003' });
  h.add('courses', { course_id: 'C001', quarter: '2026-前期', day: D, period: '3', support_type: 'テイク',
    user_student: '利用学生', staff_a_id: 'S1', staff_b_id: 'S2' });
  h.setUser({ staff_id: 'S1', name: '欠勤 一郎', role: '学生' });
}
function moveClassTo(minutes) {
  const p = h.row('periods', 'period', '3');
  p.start_time = T.hhmmIn(minutes);
  p.end_time = T.hhmmIn(minutes + 90);
}
const last = () => posts[posts.length - 1] || '';
const dmTo = (acc) => h.chat.log.filter((x) => x.email === acc.toLowerCase() + '@mail.ryukoku.ac.jp').map((x) => x.text);

console.log('===== 代行募集は授業の終わりまで・30分前に職員へ（D67）=====');

h.section('1) 開始10分前の欠勤連絡 → 募集し、職員へは急ぎの一行を足す');
setup(SOON);
let r = G.submitAbsence('C001', T.today());
h.check(!r.lateAbsence && r.candidates.length === 1, '★授業の30分前を過ぎていても、候補へ代行を依頼する');
h.check(dmTo('Y259003').length === 1 && /代行/.test(dmTo('Y259003')[0]), '候補へ依頼の DM が届く');
h.check(/欠員が発生しました/.test(last()) && /30分を切っています/.test(last()) && /授業の終わりまで続けます/.test(last()),
  '★職員への「欠員が出ました」に、30分を切っていることと、募集を続けることを書く');
let n = posts.length;
let tick = G.closeExpiredRecruits();
h.check(tick.alerted.length === 0 && posts.length === n, '★同じことを時間トリガーで重ねて知らせない');

h.section('2) 余裕のある欠勤連絡 → 30分前になったら職員へ1回だけ知らせる');
setup(FAR);
r = G.submitAbsence('C001', T.today());
h.check(!/30分を切っています/.test(last()), '時間に余裕があるときは、急ぎの一行を書かない');
moveClassTo(SOON);
n = posts.length;
tick = G.closeExpiredRecruits();
h.check(tick.alerted.length === 1 && posts.length === n + 1, '★開始30分前を過ぎたら、職員へ知らせる');
h.check(/代行が決まっていません/.test(last()) && /授業の終わりまで続けています/.test(last()) && /電話などでも探してください/.test(last()),
  '★「まだ決まっていない・募集は続けている・電話などでも探して」と書く');
h.check(/\?page=manage/.test(last()), '欠員補充管理へのリンクを付ける');
h.check(!String(h.row('vacancies', 'vacancy_id', r.vacancy_id).close_notified_at || '').trim(), '募集は閉じない');
const dmBefore = h.chat.log.length;
G.closeExpiredRecruits();
h.check(posts.length === n + 1, '★10分後の2回目は知らせない');
h.check(h.chat.log.length === dmBefore, '候補へは何も送らない（もう依頼が届いている）');
h.setUser({ staff_id: 'S3', name: '候補 三郎', role: '学生' });
const ans = G.respondToVacancy(r.vacancy_id, '承諾');
h.check(ans.ok === true && ans.confirmed === true, '★授業開始の10分前でも、承諾すれば先着で決まる');

h.section('2b) ★職員スペースへ送れなかったら、印を付けず次の実行で送り直す（PR #80 のレビュー）');
setup(FAR);
r = G.submitAbsence('C001', T.today());
moveClassTo(SOON);
FAIL_WEBHOOK = true;
tick = G.closeExpiredRecruits();
h.check(tick.alerted.length === 0 && tick.errors.length === 1, '★送れなかったときは「知らせた」に数えず、理由を返す');
FAIL_WEBHOOK = false;
n = posts.length;
tick = G.closeExpiredRecruits();
h.check(tick.alerted.length === 1 && posts.length === n + 1 && /代行が決まっていません/.test(last()), '★次の実行で送り直す');

setup(SOON);
FAIL_WEBHOOK = true;
r = G.submitAbsence('C001', T.today());
FAIL_WEBHOOK = false;
n = posts.length;
tick = G.closeExpiredRecruits();
h.check(tick.alerted.length === 1 && posts.length === n + 1, '★欠勤連絡のときの「欠員が出ました」が送れなかったら、時間トリガーが知らせる');

h.section('3) 授業の終わりまで決まらなかった → 募集を閉じ、決着の記録を頼む');
setup(FAR);
r = G.submitAbsence('C001', T.today());
moveClassTo(ENDED);
tick = G.closeExpiredRecruits();
h.check(tick.notified.length === 1, '授業が終わったら募集を閉じる');
h.check(/代行が決まらないまま授業が終わりました/.test(last()) && /授業の終わりまで代行が決まらなかった/.test(last()),
  '★職員へ「授業が終わりました」と書く（30分前の文言ではない）');
const closedDm = dmTo('Y259003').filter((t) => /締め切りました/.test(t));
h.check(closedDm.length === 1 && /授業が終わったため/.test(closedDm[0]), '★候補へ「授業が終わったため締め切りました」と送る');
h.setUser({ staff_id: 'S3', name: '候補 三郎', role: '学生' });
const late = G.respondToVacancy(r.vacancy_id, '承諾');
h.check(late.ok === false && late.deadline === true && /授業が終わったため/.test(late.message), '授業が終わったあとの承諾は受け付けない');

h.section('3b) ★締切の知らせが届かなかったら、理由をログに残す（2026-12-08：「通知失敗」の理由がどこにも無かった）');
{
  const logged = { error: [], warn: [] };
  const realConsole = h.context.console;
  h.context.console = Object.assign({}, realConsole, {
    error: (m) => logged.error.push(String(m)), warn: (m) => logged.warn.push(String(m)),
  });
  setup(FAR);
  r = G.submitAbsence('C001', T.today());
  moveClassTo(ENDED);
  FAIL_WEBHOOK = true;
  h.chat.down = true;
  tick = G.closeExpiredRecruits();
  FAIL_WEBHOOK = false;
  h.chat.down = false;
  h.check(h.row('vacancies', 'vacancy_id', r.vacancy_id).notify_status === '通知失敗', '職員スペースにも候補にも届かなければ「通知失敗」');
  const line = logged.error.filter((x) => /締切の知らせ/.test(x))[0] || '';
  h.check(line.indexOf(r.vacancy_id) !== -1 && /通知失敗/.test(line) && /職員スペース/.test(line) && /503/.test(line),
    '★ログに、欠員ID・「通知失敗」・職員スペースに送れなかった理由（HTTP 503）を残す');
  h.check(/届かなかった人: S3（/.test(line) && /接続できません/.test(line), '★DM が届かなかった人（staff_id）と理由も残す');
  h.check(!/候補 三郎|欠勤 一郎|相方 二郎/.test(logged.error.concat(logged.warn).join('\n')), 'ログに氏名は書かない');
  h.check(!/架空 花子|090-0000-9999|unavailable/.test(logged.error.join('\n')),
    '★Webhook の応答の本文はログに出さない（HTTP の番号まで・PR #112 のレビュー）');
  // Chat API のエラーの文も出さない
  logged.error.length = 0; logged.warn.length = 0;
  setup(FAR);
  r = G.submitAbsence('C001', T.today());
  moveClassTo(ENDED);
  h.chat.fail['y259003@mail.ryukoku.ac.jp'] = true;
  tick = G.closeExpiredRecruits();
  delete h.chat.fail['y259003@mail.ryukoku.ac.jp'];
  const w = logged.warn.filter((x) => /締切の知らせ/.test(x))[0] || '';
  h.check(/S3（Chat API（HTTP 403）/.test(w) && !/does not have permission/.test(w),
    '★Chat API のエラーは HTTP の番号まで（エラーの文は出さない）');
  // 例外の文に入った URL（Webhook の鍵を含みうる）は伏せる
  h.check(G.logReason_('職員スペース: Exception: Address unavailable: https://chat.googleapis.com/v1/spaces/X/messages?key=k&token=t') ===
    '職員スペース: Exception: Address unavailable: (URL)', '★例外の文の URL は伏せる');
  h.check(G.logReason_('本人の確認がまだのため送っていません') === '本人の確認がまだのため送っていません', 'このシステムの決まった文はそのまま');

  // 一部だけ届かない（職員スペースには届いた）ときは warn。全部届いたら何も残さない
  logged.error.length = 0; logged.warn.length = 0;
  setup(FAR);
  r = G.submitAbsence('C001', T.today());
  moveClassTo(ENDED);
  h.chat.down = true;
  tick = G.closeExpiredRecruits();
  h.chat.down = false;
  h.check(logged.error.filter((x) => /締切の知らせ/.test(x)).length === 0 && logged.warn.some((x) => /締切の知らせ/.test(x) && /一部通知/.test(x)),
    '職員スペースに届いて DM だけ届かなければ、warn で残す');
  logged.error.length = 0; logged.warn.length = 0;
  setup(FAR);
  r = G.submitAbsence('C001', T.today());
  moveClassTo(ENDED);
  tick = G.closeExpiredRecruits();
  h.check(!logged.error.concat(logged.warn).some((x) => /締切の知らせ/.test(x)), '全部届いたら何も残さない');

  // トリガーの実行のエラー（例外）も、verbose でなくてもログに残す
  logged.error.length = 0;
  setup(FAR);
  r = G.submitAbsence('C001', T.today());
  moveClassTo(SOON);
  FAIL_WEBHOOK = true;
  tick = G.closeExpiredRecruits();
  FAIL_WEBHOOK = false;
  h.check(tick.errors.length === 1 && logged.error.some((x) => /closeExpiredRecruits のエラー/.test(x) && x.indexOf(r.vacancy_id) !== -1),
    '★時間トリガーのエラーは、verbose でなくてもログに残す');
  h.check(!/架空 花子|090-0000-9999|unavailable/.test(logged.error.join(' ')) && logged.error.some((x) => /HTTP 503）/.test(x)),
    '★「まだ決まっていません」が送れなかったときも、Webhook の応答の本文はログに出さない（HTTP の番号まで・PR #112 のレビュー）');
  // 列が無くて止まったときも残す（全件の締切が止まる・PR #112 のレビュー）
  logged.error.length = 0;
  const heads = h.headers.vacancies;
  h.headers.vacancies = heads.filter((x) => x !== 'close_notified_at');
  tick = G.closeExpiredRecruits();
  h.headers.vacancies = heads;
  h.check(tick.errors.length === 1 && logged.error.some((x) => /close_notified_at/.test(x) && /migrateAddVacancyCloseNotifiedAt/.test(x)),
    '★close_notified_at 列が無くて止まったときも、必要な移行をログに残す');
  h.context.console = realConsole;
}

h.section('4) 授業が終わってからの欠勤連絡 → 募集しない');
setup(ENDED);
r = G.submitAbsence('C001', T.today());
h.check(r.lateAbsence === true && r.candidates.length === 0, '代行を募集しない');
h.check(/授業が終わってからの欠勤連絡です/.test(last()) && /授業の時間が終わっている/.test(last()), '職員へ「授業が終わってから」と書く');
h.check(dmTo('Y259003').length === 0, '候補へは何も送らない');

h.section('5) 欠員が出たあとで授業の無い日になったら、時間トリガーは「休講」で締め、職員へ手配を頼まない（PR #121 のレビュー）');
function makeNoClassToday() {
  h.add('no_class_days', { no_class_id: 'N1', start_date: T.today(), end_date: '', from_period: '', reason: '集中補講日' });
  G.clearClassCalendarCache_();
}
setup(FAR);
r = G.submitAbsence('C001', T.today());
makeNoClassToday();
moveClassTo(SOON);
n = posts.length;
let dmN = h.chat.log.length;
tick = G.closeExpiredRecruits();
h.check(tick.alerted.length === 0 && posts.length === n, '★授業開始30分前でも「まだ決まっていません」を送らない');
h.check(h.row('vacancies', 'vacancy_id', r.vacancy_id).result === '休講', '★取りこぼした欠員は「休講」で決着させる（個別の休講と同じ）');
const closedNc = h.chat.log.slice(dmN).filter((x) => /「休講」で締め切られました/.test(x.text));
h.check(closedNc.length === 1 && closedNc[0].email === 'y259003@mail.ryukoku.ac.jp', '候補へ「休講」で締め切ったと知らせる');
moveClassTo(ENDED);
dmN = h.chat.log.length;
tick = G.closeExpiredRecruits();
h.check(tick.notified.length === 0 && posts.length === n && h.chat.log.length === dmN,
  '★授業の終わりにも、職員へ決着の依頼も候補へ締切も送らない（決着済み）');
// 欠員を絞って動かしたとき（e2e）は、ほかの欠員を締めない
setup(FAR);
r = G.submitAbsence('C001', T.today());
makeNoClassToday();
dmN = h.chat.log.length;
tick = G.closeExpiredRecruits(false, ['V999']);
h.check(h.row('vacancies', 'vacancy_id', r.vacancy_id).result === '' && h.chat.log.length === dmN,
  '★欠員 ID で絞ったときは、ほかの欠員を「休講」にせず、候補へも送らない');
tick = G.closeExpiredRecruits(false, [r.vacancy_id]);
h.check(h.row('vacancies', 'vacancy_id', r.vacancy_id).result === '休講', '絞った欠員は締める');
// 同じ日に「この日だけ」で入れた補講は、今まで通り知らせる
setup(FAR);
h.row('courses', 'course_id', 'C001').date = T.today();
r = G.submitAbsence('C001', T.today());
makeNoClassToday();
moveClassTo(SOON);
n = posts.length;
tick = G.closeExpiredRecruits();
h.check(tick.alerted.length === 1 && posts.length === n + 1, '★同じ日の補講（単発コマ）は、30分前に今まで通り知らせる');
moveClassTo(ENDED);
tick = G.closeExpiredRecruits();
h.check(tick.notified.length === 1 && /代行が決まらないまま授業が終わりました/.test(last()), '★授業の終わりにも今まで通り決着を頼む');

process.exitCode = h.report();
