/**
 * 職員がスタッフを登録する・本人の確認（D64・D65）の検証 — Node 上で実行する
 *
 *     node tools/sim-staffreg.js
 *
 * 2026-11-21 から、学生の申請をやめ、職員が支援室の名簿から登録する。2026-11-24 からはメールアドレスを持たず、
 * 学籍番号（contacts.account）で持つ（D65）。守りたいこと：
 *   1. 職員だけが登録・修正できる。形のおかしい行が1つでもあれば、誰も登録しない（途中まで登録された状態を作らない）
 *   2. 学籍番号・氏名・電話の形を確かめる（大学のメールを貼ってもよい・全角でもよい）
 *   3. 名簿をまるごと貼ってよい：登録済みの人は飛ばし、新しい人だけを足す。名前が名簿と違う人は書き換えずに知らせる
 *   4. 登録した人は「本人の確認がまだ」から始まる。確かめるまで、通知を送らず・学生の画面の関数も止め・
 *      どの画面を開いても確認の画面を出す
 *   5. 「はい」で確認済みになり、普通に使える。「いいえ」なら職員スペースへ知らせ、確認済みにしない
 *   6. 移行の前（confirmed_at や account の列が無い）は登録を止め、今いる人はそのまま入れる
 *   7. 職員が学籍番号を直したら、確認をやり直す。**職員の行の学籍番号（ログインの識別子）は変えられない**
 *   8. 名簿の画面：支援室の Excel（学部・学籍・氏名・備考）を貼って読める。登録済みの人に印が付く
 *   9. 使わなくなった連絡先を消す（migrateRemoveLegacyContactsData・issue #113）：email・webhook_url の列と registrations。
 *      申請中が残っている・account 列が無いときは何も消さない
 */
const { Harness } = require('./gas-harness');
const { loadPage } = require('./page-vm');

const h = new Harness();
const rendered = [];
h.stub({
  // doGet が返す画面を記録する（どの HTML を出したか）
  HtmlService: {
    createTemplateFromFile: function (file) {
      const t = {
        evaluate: function () {
          const out = { file: file, user: t.user };
          out.setTitle = function () { return out; };
          out.setFaviconUrl = function () { return out; };
          out.addMetaTag = function () { return out; };
          out.setXFrameOptionsMode = function () { rendered.push(out); return out; };
          return out;
        },
      };
      return t;
    },
    createHtmlOutputFromFile: function () { return { getContent: function () { return ''; } }; },
    XFrameOptionsMode: { DEFAULT: 'DEFAULT' },
  },
  ScriptApp: { getService: function () { return { getUrl: function () { return 'https://example.invalid/app'; } }; } },
});
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs',
  'Profile.gs', 'Roster.gs', 'StaffAdmin.gs', 'Notify.gs', 'code.js', 'Timetable.gs', 'Identity.gs', 'Setup.js', 'DmStatus.gs', 'DmSender.gs']);
const G = h.G;
const HOOK = 'https://chat.googleapis.com/v1/spaces/AAA/messages?key=k&token=t';
// Notify.gs を読み込んだので、Chat への送信の一番下だけ記録にする
h.context.postToWebhook_ = function (url, text) { h.notifyLog.push({ kind: 'post', url: url, text: text }); return true; };
// 学生への DM（D65）は Chat API だけ偽物にする
h.fakeChat();
const dmTo = (ids) => G.sendDms_(ids.map((id) => ({ key: id, text: 'テスト' })));
const HEADERS = h.headers.contacts.slice();

function setup() {
  h.reset();
  h.headers.contacts = HEADERS.slice();
  rendered.length = 0;
  h.add('periods', { period: '1', start_time: '09:15', end_time: '10:45' });
  h.add('staffs', { staff_id: 'T1', name: '職員 花子', role: '職員' });
  h.add('contacts', { staff_id: 'T1', name: '職員 花子', account: 'SHIENSHITSU' });   // 支援室の共用アカウント
  h.add('staffs', { staff_id: 'S1', name: '既存 学生', role: '学生', skills: 'テイク' });
  h.add('contacts', { staff_id: 'S1', name: '既存 学生', account: 'Y240001', phone: '090-0000-0001' });
}
const STAFF_MAIL = 'shienshitsu@mail.ryukoku.ac.jp';
const asStaff = () => h.setUser({ staff_id: 'T1', name: '職員 花子', role: '職員', email: STAFF_MAIL });
// 本人として開く（本人確認は本物の getCurrentUser_ がシートから引く）
const asEmail = (email) => { h.setUser(null); h.setEmail(email); };
const errOf = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
const ONE = { account: 'Y250001', family_name: '新人', given_name: '太郎', phone: '09000000002', skills: ['テイク'] };
const ONE_MAIL = 'y250001@mail.ryukoku.ac.jp';
const contactOf = (account) => h.db.contacts.filter((c) => String(c.account).toUpperCase() === account.toUpperCase())[0];

console.log('===== 職員がスタッフを登録する・本人の確認（D64・D65）=====');

h.section('1) 職員が1人登録する');
setup(); asStaff();
let r = G.registerStaff([ONE]);
const c1 = contactOf('Y250001');
const s1 = c1 && h.row('staffs', 'staff_id', c1.staff_id);
h.check(r.ok && r.registered.length === 1 && r.registered[0].name === '新人 太郎', '登録できる（姓と名を半角スペースでつなぐ）');
h.check(!!s1 && s1.role === '学生' && s1.skills === 'テイク', '区分は学生・業務は選んだもの');
h.check(c1 && c1.phone === '090-0000-0002', '電話番号は 3-4-4 にそろえる');
h.check(c1 && c1.confirmed_at === '', '★本人の確認がまだ（confirmed_at が空）');
h.check(c1 && !('email' in c1), '★メールアドレスは持たない（学籍番号だけ・D65）');
h.check(s1 && s1.available_slots === '' && s1.slots_updated_at === '', '空きコマは空（本人がマイページで出す）');
h.check(c1 && !('webhook_url' in c1), '★Webhook の列も持たない（issue #113）');
setup(); asStaff();
G.registerStaff([Object.assign({}, ONE, { role: '職員' })]);
h.check(h.row('staffs', 'staff_id', contactOf('Y250001').staff_id).role === '学生',
  '★区分は受け取らない。「職員」を送られても学生で登録する（職員のアカウントは共用の1つだけ）');

h.section('2) 形の確認');
const regErr = (over) => {
  setup(); asStaff();
  const res = G.registerStaff([Object.assign({}, ONE, over)]);
  return res.ok ? '' : res.errors[0].message;
};
const accOf = (over) => { setup(); asStaff(); const res = G.registerStaff([Object.assign({}, ONE, over)]); return res.ok ? res.registered[0].account : ''; };
h.check(regErr({}) === '', 'ふつうの登録は通る');
h.check(accOf({ account: 'y250001' }) === 'Y250001', '小文字の学籍番号は大文字にそろえる');
h.check(accOf({ account: 'Ｙ２５０００１' }) === 'Y250001', '★全角の学籍番号も読む');
h.check(accOf({ account: ONE_MAIL }) === 'Y250001', '★大学のメールを貼っても、「@より前」を使う');
h.check(accOf({ account: 'y24m012' }) === 'Y24M012', '大学院生の学籍番号も通る');
h.check(/大学のメール/.test(regErr({ account: 'y250001@example.com' })), '★大学のドメインでないメールは弾く');
h.check(/学籍番号の形/.test(regErr({ account: 'abc' })), '学籍番号の形でないものは弾く');
h.check(/学籍番号の形/.test(regErr({ account: 'SHIENSHITSU' })), '★学籍番号の形でないアカウント（職員など）は、名簿から学生として登録できない');
h.check(/学籍番号を入れて/.test(regErr({ account: '' })), '学籍番号が空なら弾く');
h.check(/姓を入力/.test(regErr({ family_name: '' })), '姓が空なら弾く');
h.check(/空白/.test(regErr({ family_name: '新 人' })), '姓の中に空白があれば弾く');
h.check(/先頭に/.test(regErr({ family_name: '=1+1' })), '先頭が = の姓は弾く');
h.check(/使えない記号/.test(regErr({ given_name: '<users/all>' })), '< > を含む名は弾く');
h.check(/電話番号/.test(regErr({ phone: '090-1234-abcd' })), '数字以外の電話番号は弾く');
h.check(regErr({ phone: '' }) === '', '電話番号は空でもよい（名簿に無い）');
h.check(/1つ以上/.test(regErr({ skills: ['どれでもない'] })), '業務の名前でないものだけなら弾く');

h.section('3) 形のおかしい行が1つでもあれば、誰も登録しない');
setup(); asStaff();
const before = h.db.staffs.length;
r = G.registerStaff([ONE, { account: 'Y250002', family_name: '', given_name: '花' }, { account: 'xyz', family_name: '新人', given_name: '三郎' }]);
h.check(!r.ok && r.errors.length === 2, '直すところを全部返す');
h.check(r.errors[0].line === 2 && r.errors[1].line === 3 && r.errors[1].account === 'xyz', '何番目か（と学籍番号）を返す');
h.check(h.db.staffs.length === before && h.db.contacts.length === 2, '★誰も登録していない');
r = G.registerStaff([ONE, Object.assign({}, ONE, { account: 'y250001', given_name: '次郎' })]);
h.check(!r.ok && /1 番目にもあり、氏名が違います/.test(r.errors[0].message), '★同じ学籍番号（大文字小文字は区別しない）で氏名が違えば直してもらう');
h.check(/人までです/.test(errOf(() => G.registerStaff(new Array(301).fill(ONE)))), '1回に読める人数に上限がある');
setup(); asStaff();
r = G.registerStaff([ONE, Object.assign({}, ONE, { account: 'Y250002', given_name: '次郎' })]);
h.check(r.ok && r.registered.length === 2 && r.registered[0].staff_id !== r.registered[1].staff_id, 'まとめて登録できる（別々の ID）');

h.section('3b) 名簿をまるごと貼る：登録済みの人は飛ばし、新しい人だけを足す');
setup(); asStaff();
r = G.registerStaff([
  { account: 'Y240001', family_name: '既存', given_name: '学生' },            // 登録済み（同じ名前）
  ONE,                                                                       // 新しい人
  { account: 'y240001', family_name: '既存', given_name: '学生' },            // 同じ人がもう1回（大文字小文字違い）
  { account: 'Y250002', family_name: '新人', given_name: '次郎' },            // 新しい人
  { account: 'Y250002', family_name: '新人', given_name: '次郎' },            // 同じ貼り付けで2回目
]);
h.check(r.ok && r.registered.length === 2 && r.registered.map((x) => x.account).join() === 'Y250001,Y250002',
  '★新しい2人だけを登録する');
h.check(r.skipped.length === 3 && r.skipped[0].reason === 'registered' && r.skipped[0].line === 1 && !r.skipped[0].nameDiffers,
  '★登録済みの人は飛ばしたと返す（何番目か）');
h.check(r.skipped.filter((x) => x.reason === 'duplicate').length === 1, '同じ貼り付けの中の2回目も飛ばす');
h.check(h.db.contacts.length === 4 && h.db.staffs.length === 4, '★登録済みの人の行を二重に作らない');
h.check(r.registered[0].line === 2 && r.registered[1].line === 4, '登録した人が何番目かも返す');
setup(); asStaff();
r = G.registerStaff([{ account: 'Y240001', family_name: '既存', given_name: '花子' }, ONE]);
const diff = r.skipped[0];
h.check(r.ok && r.registered.length === 1 && diff.nameDiffers && diff.current === '既存 学生' && diff.name === '既存 花子',
  '★登録済みで名前が名簿と違えば知らせる（貼った名前と今の名簿の名前）');
h.check(h.row('staffs', 'staff_id', 'S1').name === '既存 学生' && contactOf('Y240001').name === '既存 学生',
  '★登録済みの人の名前は書き換えない（どちらが正しいかは職員が決める）');
h.check(G.registerStaff([{ account: 'Y240001', family_name: '既存', given_name: '学生' }]).registered.length === 0,
  '全員が登録済みなら、誰も足さずに終わる（エラーにしない）');

h.section('4) 職員だけが登録・修正できる');
setup(); h.setUser({ staff_id: 'S1', name: '既存 学生', role: '学生', email: 'y240001@mail.ryukoku.ac.jp' });
h.check(/職員/.test(errOf(() => G.registerStaff([ONE]))), '学生は登録できない');
h.check(/職員/.test(errOf(() => G.updateStaffContact({ staff_id: 'S1', account: 'Y240009', family_name: 'a', given_name: 'b' }))), '学生は直せない');
asEmail('y259999@mail.ryukoku.ac.jp');
h.check(/利用登録/.test(errOf(() => G.registerStaff([ONE]))), '名簿に無い人も登録できない');

h.section('5) 移行の前（列が無い）は登録を止め、今いる人はそのまま入れる');
setup();
h.db.contacts.forEach((c) => { delete c.confirmed_at; });
h.headers.contacts = h.headers.contacts.filter((x) => x !== 'confirmed_at');
asStaff();
h.check(/migrateAddContactConfirmedAt/.test(errOf(() => G.registerStaff([ONE]))), '★confirmed_at 列が無ければ、移行を案内して登録しない');
asEmail('y240001@mail.ryukoku.ac.jp');
h.check(G.getCurrentUser_().confirmed === true, '★列が無いあいだ、今いる人は確認済み（確認の画面を出さない）');
h.check(G.isUnconfirmedContact_({ staff_id: 'S1', confirmed_at: '2026-01-01' }) === false &&
  G.isUnconfirmedContact_({ staff_id: 'S1', confirmed_at: '' }) === true, '値があれば確認済み・空なら確認がまだ');
// account 列が無い：本人を特定できないので誰も入れず、登録・修正もしない（email で引く道は issue #113 で外した）
h.reset();
h.headers.contacts = ['staff_id', 'name', 'phone', 'confirmed_at'];
h.add('staffs', { staff_id: 'T1', name: '職員 花子', role: '職員' });
h.add('contacts', { staff_id: 'T1', name: '職員 花子' });
h.add('staffs', { staff_id: 'S1', name: '既存 学生', role: '学生' });
h.add('contacts', { staff_id: 'S1', name: '既存 学生' });
asEmail('y240001@mail.ryukoku.ac.jp');
h.check(G.getCurrentUser_() === null, '★account 列が無ければ、本人を特定しない（メールで引かない）');
const nContacts = h.db.contacts.length;
asStaff();   // 職員も特定できないので、名簿の関数は使えない
h.check(!!errOf(() => G.registerStaff([ONE])) && h.db.contacts.length === nContacts, '★account 列が無ければ登録しない');
h.check(!!errOf(() => G.updateStaffContact({ staff_id: 'S1', account: 'Y240001', family_name: '既存', given_name: '学生' })),
  '修正も止める');
h.check(/account 列がありません/.test(errOf(() => G.assertAccountColumn_()) || ''), 'account 列が無いことを案内する');
h.headers.contacts = HEADERS.slice();   // 以降の節のために列を戻す

h.section('5b) 大学のアカウントでなければ、名簿に同じ値があっても入れない');
setup();
asEmail('y240001@gmail.com');
h.check(G.getCurrentUser_() === null, '★ドメインが違えば null（学籍番号が同じでも別人）');

h.section('6) 確認がまだの人：画面は確認だけ・関数も通知も止める');
setup(); asStaff();
G.registerStaff([ONE]);
const newId = contactOf('Y250001').staff_id;
h.db.staffs.filter((s) => s.staff_id === newId)[0].available_slots = '月1';   // 仮に空きコマがあっても
asEmail(ONE_MAIL);
h.check(G.getCurrentUser_().confirmed === false, '本人確認：学籍番号から作ったメールで引け、確認がまだ');
G.doGet({ parameter: { page: 'home' } });
h.check(rendered[rendered.length - 1].file === 'confirm', '★どの画面を開いても、確認の画面を出す');
G.doGet({ parameter: { page: 'mypage' } });
h.check(rendered[rendered.length - 1].file === 'confirm', 'マイページを開いても、先に確認');
h.check(/本人の確認/.test(errOf(() => G.getOpenUser_())), '★学生の画面の関数（getOpenUser_）も止める');
let dmr = dmTo([newId, 'S1']);
h.check(!dmr[newId].sent && /本人の確認がまだ/.test(dmr[newId].reason) && dmr.S1.sent,
  '★確認がまだの人には DM を送らない（今いる人には送る・D64）');
dmr = G.sendDms_([{ key: newId, text: '登録のお知らせ' }], { allowUnconfirmed: true });
h.check(dmr[newId].sent && h.dmOf('Y250001').text.indexOf('登録のお知らせ') === 0,
  '★「登録のお知らせ」だけは確認がまだの人にも送れる（allowUnconfirmed・D65）');
h.check(G.renderChrome_(h.value('CONFIRM_PAGE'), 'confirm', G.getCurrentUser_()).indexOf('appnav') === -1, '確認の画面にはナビを出さない');

h.section('7) 「はい」で確認済みになり、普通に使える');
r = G.confirmMyIdentity(true);
h.check(r.ok && r.confirmed === true && !!contactOf('Y250001').confirmed_at, '★「はい」で確認済みになる');
h.check(G.getCurrentUser_().confirmed === true, '★本人確認のキャッシュも新しくなる（次の操作から普通に使える）');
G.doGet({ parameter: { page: 'mypage' } });
h.check(rendered[rendered.length - 1].file === 'mypage', 'マイページが開く');
h.check(dmTo([newId])[newId].sent, '確認のあとは DM も送るようになる');
h.check(G.confirmMyIdentity(true).already === true, 'もう一度押しても何もしない');

h.section('8) 「いいえ」なら職員スペースへ知らせ、確認済みにしない');
setup(); asStaff();
G.registerStaff([ONE]);
asEmail(ONE_MAIL);
r = G.confirmMyIdentity(false);
const post = h.notifiesOf('post').filter((p) => /違う/.test(p.text))[0];
h.check(r.ok && r.confirmed === false && contactOf('Y250001').confirmed_at === '', '★確認済みにしない');
h.check(!!post && post.text.indexOf(ONE_MAIL) !== -1 && post.text.indexOf('新人 太郎') !== -1 && /学籍番号/.test(post.text),
  '★職員スペースへ、登録の名前とログインしたアカウントを知らせ、学籍番号を確かめるよう頼む');
h.check(r.notified === true, '知らせたことを画面へ返す');
asEmail('y259999@mail.ryukoku.ac.jp');
h.check(/利用登録/.test(errOf(() => G.confirmMyIdentity(true))), '名簿に無い人は確認できない');
asEmail('y240001@mail.ryukoku.ac.jp');
h.check(G.confirmMyIdentity(true).already === true && contactOf('Y240001').confirmed_at === '2026-01-01 00:00:00',
  'すでに確認済みの人は何も変わらない');

h.section('9) 職員が氏名・電話・学籍番号を直す');
setup(); asStaff();
r = G.updateStaffContact({ staff_id: 'S1', account: 'Y240001', family_name: '既存', given_name: '次郎', phone: '09000000009' });
h.check(r.ok && !r.reconfirm, '学籍番号を変えなければ、確認はそのまま');
h.check(h.row('staffs', 'staff_id', 'S1').name === '既存 次郎' && contactOf('Y240001').name === '既存 次郎', '氏名は名簿と連絡先の両方を直す');
h.check(contactOf('Y240001').phone !== '' && contactOf('Y240001').confirmed_at === '2026-01-01 00:00:00', '電話を直しても確認済みのまま');
r = G.updateStaffContact({ staff_id: 'S1', account: 'y240002', family_name: '既存', given_name: '次郎', phone: '' });
h.check(r.reconfirm === true && contactOf('Y240002').confirmed_at === '' && !contactOf('Y240001'), '★学籍番号を変えたら、確認をやり直す');
h.check(/ほかの人/.test(errOf(() => G.updateStaffContact({ staff_id: 'S1', account: 'SHIENSHITSU', family_name: 'a', given_name: 'b' }))) ||
  /学籍番号の形/.test(errOf(() => G.updateStaffContact({ staff_id: 'S1', account: 'SHIENSHITSU', family_name: 'a', given_name: 'b' }))),
  'ほかの人の識別子にはできない');
setup(); asStaff();
G.registerStaff([ONE]);
h.check(/ほかの人/.test(errOf(() => G.updateStaffContact({ staff_id: 'S1', account: 'Y250001', family_name: 'a', given_name: 'b' }))),
  '★ほかの学生の学籍番号にはできない');
h.check(/見つかりません/.test(errOf(() => G.updateStaffContact({ staff_id: 'S999', account: 'Y259998', family_name: 'a', given_name: 'b' }))), '無いスタッフは直せない');

h.section('9b) 職員の行の学籍番号（ログインの識別子）は変えられない');
setup(); asStaff();
r = G.updateStaffContact({ staff_id: 'T1', account: 'SHIENSHITSU', family_name: '職員', given_name: '桜子', phone: '' });
h.check(r.ok && !r.reconfirm && h.row('staffs', 'staff_id', 'T1').name === '職員 桜子' && contactOf('SHIENSHITSU').staff_id === 'T1',
  '職員の行も、識別子を変えなければ氏名・電話を直せる（学籍番号の形でなくても通す）');
h.check(/学生スタッフでない人/.test(errOf(() => G.updateStaffContact({ staff_id: 'T1', account: 'Y259990', family_name: '職員', given_name: '桜子' }))),
  '★職員の行の識別子は変えられない（変えると職員の権限が別のアカウントへ移る）');
h.check(contactOf('SHIENSHITSU').staff_id === 'T1' && !contactOf('Y259990'), '★拒否したら何も書き換えない');
asEmail(STAFF_MAIL);
h.check(G.getCurrentUser_().role === '職員', '共用アカウントは今まで通り職員として入れる');

h.section('10) 名簿：確認がまだの人が分かる');
setup(); asStaff();
G.registerStaff([ONE]);
const roster = JSON.parse(JSON.stringify(G.getStaffRoster()));
const row = roster.rows.filter((x) => x.account === 'Y250001')[0];
h.check(row && row.issues.indexOf('unconfirmed') !== -1 && row.confirmed === false, '★確認がまだの人に「確認まだ」が付く');
h.check(row && row.entryYear === '25' && row.studentNo === 'Y250001', '学籍番号から入学年度を出す（D61）');
h.check(roster.summary.unconfirmed === 1, '上の集計にも出る');
h.check(roster.rows.filter((x) => x.staff_id === 'S1')[0].issues.indexOf('unconfirmed') === -1, '今いる人には付かない');

h.section('11) 電話番号は本人が入れる（D65。D64 で職員の管理にしたのを戻した）');
setup(); h.setUser({ staff_id: 'S1', name: '既存 学生', role: '学生', email: 'y240001@mail.ryukoku.ac.jp' });
G.updateMyProfile({ phone: '080-9999-9999', webhook_url: HOOK, skills: ['テイク'], slotsByType: { 'テイク': ['月1'] } });
h.check(contactOf('Y240001').phone === '080-9999-9999', '★マイページから電話番号を直せる（支援室の名簿に電話番号は無いので）');

h.section('12) スタッフ管理の「＋ スタッフを登録」：支援室の Excel を貼って読む（D65。2026-12-11 に「スタッフの登録」の画面からまとめた・D70）');
const page = loadPage('roster', { include: ['shared-contact'], globals: {
  viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {},
} });
page.ctx.openRegDialog();
h.check(page.el('regDialog').hidden === false && page.calls.some((c) => c.name === 'getRegisteredAccounts'),
  '★「＋ スタッフを登録」で登録の窓が開き、登録済みの学籍番号を読みに行く');
h.check(page.calls.some((c) => c.name === 'getStudentAccess'), '★学生への公開の状態も、この画面で読む（D56）');
const parse = (t) => page.ctx.parseBulk(t);
page.ctx.KNOWN = {};
let p = parse('学部\t学籍\t氏名\t備考\n理工学部\tY250001\t新人　太郎\t\n文学部\ty250002\t新人 次郎\t2回生から\n\n');
h.check(p.length === 2 && p[0].account === 'Y250001' && p[0].family_name === '新人' && p[0].given_name === '太郎' && p[0].line === 2 && !p[0].why,
  '★見出しの行で「学籍」「氏名」の列を見つけ、全角スペースの氏名を姓と名に分ける（何行目かも覚える）');
h.check(p[1].account === 'Y250002' && p[1].given_name === '次郎' && p[1].phone === '' && !p[1].why, '★学部・備考は読まない。小文字の学籍番号も大文字にそろえる');
p = parse('理工学部\tY250001\t新人　太郎\t備考');
h.check(p.length === 1 && p[0].account === 'Y250001' && p[0].given_name === '太郎', '見出しの行が無くても、学籍番号の形のセルと、その右の氏名を読む');
p = parse('Y250001\t新人　太郎\nY250002');
h.check(!p[0].why && /氏名がありません/.test(p[1].why), '学籍と氏名の2列だけでもよい。氏名が無い行を見分ける');
p = parse('Y25-0001\t新人　太郎\nY250002\t新人　次郎');
h.check(p.length === 2 && /学籍番号が見つかりません/.test(p[0].why) && !p[1].why,
  '★見出しの無い名簿で1行目の学籍番号がおかしくても、その行を捨てずに赤くする（黙って2行目だけ登録しない・PR #59 のレビュー）');
p = parse('Y250001\t新人　太郎\t090-1234-5678');
h.check(p[0].phone === '' && p[0].given_name === '太郎', '見出しの無い名簿では電話を読まない（備考の数字を電話と取り違えない）');
p = parse('番号\t名前\nY250001\t新人　太郎');
h.check(/学籍番号が見つかりません/.test(p[0].why) && !p[1].why, '読めない見出しの行は、赤い行として出す（直してもらう）');
p = parse('学籍\t氏名\nABC\t新人　太郎\nY250003\t新人三郎\n\t新人　四郎');
h.check(/学籍番号の形/.test(p[0].why) && /姓と名/.test(p[1].why) && /学籍番号がありません/.test(p[2].why),
  '直すところのある行を見分ける（学籍番号の形・姓と名が分けられない・学籍番号が無い）');
// 登録済みの人に印を付ける（getRegisteredAccounts で読んだ学籍番号と氏名で）
page.ctx.KNOWN = { Y240001: '既存 学生', Y240002: '既存 花子' };
p = parse('学籍\t氏名\nY240001\t既存　学生\nY240002\t既存　桃子\nY250001\t新人　太郎\nY250001\t新人　太郎\nY250009\t新人　五郎\nY250009\t別人　六郎');
h.check(p[0].state === 'registered' && !p[0].nameDiffers, '★登録済みの人に印を付ける');
h.check(p[1].state === 'registered' && p[1].nameDiffers && p[1].current === '既存 花子', '★登録済みで名前が違えば、今の名簿の名前と並べる');
h.check(p[2].state === 'new' && p[3].state === 'duplicate', '新しい人と、同じ貼り付けの中の2回目');
h.check(/氏名が違います/.test(p[5].why), '同じ学籍番号で氏名が違えば直してもらう');
// 読み取ったあと、登録を押すと registerStaff に読み取った内容を送る
page.el('bulkText').value = '学籍\t氏名\nY240001\t既存　学生\nY250001\t新人　太郎\nY250002\t新人　次郎';
page.ctx.bulkPreview();
h.check(page.el('bulkGo').disabled === false && page.el('bulkGo').textContent === '2 人を登録する',
  '★新しい人の人数をボタンに出す（登録済みは数えない）');
h.check(/新しく登録するのは 2 人/.test(page.el('bulkPreview').innerHTML) && /登録済み（飛ばす）/.test(page.el('bulkPreview').innerHTML),
  '読み取りの結果に、登録済みで飛ばす人を出す');
page.ctx.registerBulk();
const call = page.calls.filter((c) => c.name === 'registerStaff')[0];
h.check(call && call.args[0].length === 3 && call.args[0][2].given_name === '次郎' && call.args[0][0].account === 'Y240001',
  '★登録済みの人も含めて送る（最後はサーバーが学籍番号で見分ける）');
page.reply(page.calls.indexOf(call), { ok: true, registered: [{ line: 2, name: '新人 太郎' }, { line: 3, name: '新人 次郎' }],
  skipped: [{ line: 1, account: 'Y240001', name: '既存 学生', current: '既存 学生', nameDiffers: false, reason: 'registered' }] });
h.check(/2 人を登録しました/.test(page.el('regMsg').innerHTML) && /1 人は飛ばしました/.test(page.el('regMsg').innerHTML),
  '登録した人数と、飛ばした人数を出す');
h.check(page.calls.some((c) => c.name === 'getRegisteredAccounts' && page.calls.indexOf(c) > page.calls.indexOf(call)),
  '登録したあと、登録済みの学籍番号を読み直す（続けて貼っても印が合う）');
page.el('bulkText').value = '学籍\t氏名\nY240001\t既存　学生';
page.ctx.bulkPreview();
h.check(page.el('bulkGo').disabled === true, '新しい人がいなければ登録を押せない');
page.el('bulkText').value = '学籍\t氏名\nABC\t新人　太郎\nY250001\t新人　太郎';
page.ctx.bulkPreview();
h.check(page.el('bulkGo').disabled === true, '直すところがあれば登録を押せない');
// 1人ずつ：学籍番号と氏名だけを送る（電話・業務は本人が入れる・D65）
page.ctx.showTab('one');
page.el('rAccount').value = 'y250005'; page.el('rFamily').value = '新人'; page.el('rGiven').value = '五郎';
page.ctx.registerOne();
const one = page.calls.filter((c) => c.name === 'registerStaff').pop();
h.check(one && one.args[0].length === 1 && one.args[0][0].account === 'y250005' && one.args[0][0].given_name === '五郎' &&
  !('phone' in one.args[0][0]) && !('skills' in one.args[0][0]), '1人ずつ：学籍番号と氏名だけを送る（電話・業務は本人が入れる）');
// サーバー：登録済みの学籍番号と氏名を返す（職員だけ）
setup(); asStaff();
const known = G.getRegisteredAccounts();
h.check(known.some((x) => x.account === 'Y240001' && x.name === '既存 学生') && known.some((x) => x.account === 'SHIENSHITSU'),
  'getRegisteredAccounts：登録済みの学籍番号と氏名を返す');
h.setUser({ staff_id: 'S1', name: '既存 学生', role: '学生', email: 'y240001@mail.ryukoku.ac.jp' });
h.check(/職員/.test(errOf(() => G.getRegisteredAccounts())), '★学生は名簿の学籍番号を読めない');
// 登録できたら、一覧を読み直す（登録した人が「確認まだ」で並ぶ・D49）
{
  let cleared = 0, loaded = 0;
  const pg3 = loadPage('roster', { include: ['shared-contact'], globals: {
    viewCacheLoad() { loaded++; }, viewCacheLocked() { return false; }, viewCacheClear() { cleared++; },
  } });
  pg3.ctx.KNOWN = {};
  pg3.el('bulkText').value = '学籍\t氏名\nY250001\t新人　太郎';
  pg3.ctx.bulkPreview();
  const before = loaded;
  pg3.ctx.registerBulk();
  const c3 = pg3.calls.filter((c) => c.name === 'registerStaff')[0];
  pg3.reply(pg3.calls.indexOf(c3), { ok: true, registered: [{ line: 2, name: '新人 太郎' }], skipped: [] });
  h.check(cleared === 1 && loaded === before + 1, '★登録できたら、前回の表示を捨てて一覧を読み直す');
}
// PR #125 のレビュー：登録の途中は窓を閉じない・失敗しても結果を窓の外に残し一覧を読み直す・一覧が読めなくても登録できる
{
  let cleared = 0, loaded = 0;
  const pg5 = loadPage('roster', { include: ['shared-contact'], globals: {
    viewCacheLoad() { loaded++; }, viewCacheLocked() { return true; }, viewCacheClear() { cleared++; },   // 一覧は前回の表示のまま（読めていない）
    dialogOpen() {}, dialogClose() {},
  } });
  pg5.ctx.openRegDialog();
  h.check(pg5.el('regDialog').hidden === false, '★一覧を読めていない（前回の表示のまま）ときも、登録の窓は開ける');
  pg5.ctx.KNOWN = {};
  pg5.el('bulkText').value = '学籍\t氏名\nY250001\t新人　太郎';
  pg5.ctx.bulkPreview();
  pg5.ctx.registerBulk();
  const c5 = pg5.calls.filter((c) => c.name === 'registerStaff')[0];
  h.check(!!c5, '★一覧を読めていないときも、登録を送れる（登録済みかはサーバーが見分ける）');
  pg5.ctx.closeRegDialog();
  h.check(pg5.el('regDialog').hidden === false, '★登録の途中は窓を閉じない');
  const before = loaded;
  c5.ng(new Error('連絡先DBに書けませんでした。名簿の行 S009 を消してください。'));
  h.check(/S009/.test(pg5.el('regResult').innerHTML) && /S009/.test(pg5.el('regMsg').innerHTML),
    '★失敗の案内を、窓の中と窓の外（上の帯の下）の両方に出す');
  h.check(cleared === 1 && loaded === before + 1, '★失敗しても一覧を読み直す（途中まで書けた行に気づける）');
  h.check(/もう一度登録しないでください/.test(pg5.el('regResult').innerHTML) && !/一覧を読み直しました|登録済みの人は飛ばします/.test(pg5.el('regResult').innerHTML),
    '★失敗したら、直すまで登録し直さないよう伝える（「飛ばします」「読み直しました」とは書かない）');
  pg5.ctx.closeRegDialog();
  h.check(pg5.el('regDialog').hidden === true && /S009/.test(pg5.el('regResult').innerHTML), '終わったら閉じられ、窓の外の案内は残る');
  pg5.ctx.openRegDialog();
  pg5.fire('document', 'keydown', { key: 'Escape', isComposing: true, keyCode: 229 });
  h.check(pg5.el('regDialog').hidden === false, '★日本語の変換を取り消す Escape では窓を閉じない');
  pg5.fire('document', 'keydown', { key: 'Escape' });
  h.check(pg5.el('regDialog').hidden === true, '変換していない Escape で閉じる');
}
// 学生への公開のスイッチ（D56）：小さく1行で出し、押すと確かめてから切り替える
{
  const pg4 = loadPage('roster', { include: ['shared-contact'], globals: {
    viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {},
  } });
  pg4.ctx.renderAccess({ open: false });
  h.check(/準備中/.test(pg4.el('access').innerHTML) && /公開する/.test(pg4.el('access').innerHTML) && /closed/.test(pg4.el('access').className),
    '★準備中なら「準備中」と「公開する」を出す');
  pg4.ctx.renderAccess({ open: true });
  h.check(/公開中/.test(pg4.el('access').innerHTML) && /準備中にする/.test(pg4.el('access').innerHTML), '公開中なら「準備中にする」');
}
const page2 = loadPage('roster', { include: ['shared-contact'], globals: {
  viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {},
} });
h.check((require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'roster.html'), 'utf8').match(/id="(sAccount|rAccount)"/g) || []).join() === 'id="rAccount",id="sAccount"', '直す窓と登録の窓の欄は id が別（同じ id だと片方に入る）');
// 職員の行を直す窓では、学籍番号を変えられない
page2.ctx.DATA = { rows: [{ staff_id: 'T1', account: 'SHIENSHITSU', name: '職員 花子', isStudent: false, phone: '' },
  { staff_id: 'S1', account: 'Y240001', name: '既存 学生', isStudent: true, phone: '' }] };
page2.ctx.openStaffDialog('edit', 'T1');
h.check(/readonly/.test(page2.el('staffDialogBody').innerHTML) && /変えられません/.test(page2.el('staffDialogBody').innerHTML),
  '★職員の行を直す窓では、学籍番号の欄を変えられない');
page2.ctx.openStaffDialog('edit', 'S1');
h.check(!/readonly/.test(page2.el('staffDialogBody').innerHTML), '学生スタッフの行は学籍番号を直せる');
// 「学生スタッフの状態」はふだん閉じておく。画面全体の知らせは欄の外（issue #108）
{
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'roster.html'), 'utf8');
  const m = src.match(/<details class="card statecard" id="stateCard"([^>]*)>([\s\S]*?)<\/details>/);
  h.check(!!m && !/\bopen\b/.test(m[1]), '★状態の欄は閉じた状態で出す（押すと開く）');
  h.check(!!m && /id="summary"/.test(m[2]) && /id="dmCheck"/.test(m[2]), '数のボタンと「DM の承認を確かめる」は欄の中のまま');
  h.check(!!m && !/id="rosterMsg"/.test(m[2]) && /id="rosterMsg"/.test(src),
    '★画面全体の知らせは、欄を閉じていても見えるように欄の外に置く');
  h.check(/getElementById\('stateCard'\)\.addEventListener\('toggle'[\s\S]{0,200}clearIssueFilter\(\)/.test(src),
    '欄を閉じたら、数のボタンでの絞り込みを解く');
  // チップが区分を「学生スタッフ」に替えていたら、解いたときに元の区分（全員・職員）に戻す（PR #109 のレビュー）
  page2.el('kind').value = 'all';
  page2.ctx.ISSUE_FILTER = ''; page2.ctx.KIND_BEFORE = '';
  // チップを押したときの処理（summary の click）と同じ手順を、画面の関数で再現する
  const vm = require('vm');
  vm.runInContext("(function(){ var kind = document.getElementById('kind'); if (!ISSUE_FILTER && kind.value !== 'student') KIND_BEFORE = kind.value; ISSUE_FILTER = 'skills'; kind.value = 'student'; })()", page2.ctx);
  h.check(page2.el('kind').value === 'student' && page2.ctx.KIND_BEFORE === 'all', 'チップで絞ると区分は学生スタッフ・元の区分を覚える');
  page2.ctx.clearIssueFilter();
  h.check(page2.ctx.ISSUE_FILTER === '' && page2.el('kind').value === 'all' && page2.ctx.KIND_BEFORE === '',
    '★絞り込みを解くと（欄を閉じたときも）、区分を「全員」に戻す（職員が一覧に戻る）');
  h.check(/if \(!ISSUE_FILTER && kind\.value !== 'student'\) KIND_BEFORE = kind\.value;/.test(src) &&
    /getElementById\('kind'\)\.addEventListener\('change', function \(\) \{ ISSUE_FILTER = ''; KIND_BEFORE = ''; \}\)[\s\S]{0,400}\['q', 'kind', 'sort'\]\.forEach/.test(src),
    '画面のチップの処理は上と同じ手順で覚える。区分を自分で選び直したら、チップの絞り込みも解く（描画より先に）');
  page2.ctx.DATA = { rows: [], summary: { students: 0, needsAction: 0, noSkills: 0, noSlots: 0, slotsStale: 0, noPhone: 0, noContact: 0, unconfirmed: 0 },
    termScope: ['後期'] };
  page2.ctx.renderSummary();
  h.check(!/承認待ち/.test(page2.el('scope').innerHTML), '承認待ちの件数は出さない（申請は issue #113 で無くなった）');
}

h.section('13) 確認の「はい」のあと、その場で業務と空きコマを登録する');
setup(); asStaff();
G.registerStaff([ONE]);
asEmail(ONE_MAIL);
h.check(/本人の確認/.test(errOf(() => G.updateMyProfile({ skills: ['テイク'], slotsByType: { 'テイク': ['月1'] } }))),
  '★確認がまだの人は、業務と空きコマを保存できない');
G.confirmMyIdentity(true);
const sv = G.updateMyProfile({ skills: ['テイク'], slotsByType: { 'テイク': ['月1'] } });
const meRow = h.row('staffs', 'staff_id', contactOf('Y250001').staff_id);
h.check(sv.ok && meRow.available_slots === '月1' && meRow.skills === 'テイク', '確認のあとは、業務と空きコマを保存できる');
// 画面：「はい」→ 確認 → 業務と空きコマの入力を出す
const cp = loadPage('confirm', { include: ['shared-contact', 'shared-slots', 'shared-chat-install'] });
cp.ctx.answer(true);
const confirmCall = cp.calls.filter((c) => c.name === 'confirmMyIdentity')[0];
h.check(confirmCall && confirmCall.args[0] === true, '「はい」で confirmMyIdentity(true) を呼ぶ');
cp.reply(cp.calls.indexOf(confirmCall), { ok: true, confirmed: true });
const profCall = cp.calls.filter((c) => c.name === 'getMyProfile')[0];
h.check(!!profCall && cp.el('setup').hidden === false, '★確認のあと、その場で登録の画面を出す（マイページの情報を読む）');
cp.reply(cp.calls.indexOf(profCall), JSON.parse(JSON.stringify(G.getMyProfile())));
const sb = cp.el('setupBody').innerHTML;
h.check(sb.indexOf('対応できる業務') !== -1 && sb.indexOf('空きコマ') !== -1 && sb.indexOf('data-slot=') !== -1,
  '★業務と空きコマ（曜日×時限）の入力を出す（マイページと同じ部品）');
h.check(/電話番号/.test(sb) && sb.indexOf('id="phone0"') !== -1, '★確認のあとの登録で、電話番号も入れてもらう（D65）');
cp.ctx.saveSetup();   // 電話番号が空
h.check(!cp.calls.some((c) => c.name === 'updateMyProfile') && /電話番号を入れて/.test(cp.el('setupMsg').innerHTML),
  '★電話番号が空なら送らない（返事が無いときに職員が電話するため）');
cp.el('phone0').value = '090'; cp.el('phone1').value = '1234'; cp.el('phone2').value = '5678';
cp.ctx.saveSetup();   // 業務を1つも選んでいない（この試験の DOM ではチェックが取れない）
h.check(!cp.calls.some((c) => c.name === 'updateMyProfile') && /1つ以上/.test(cp.el('setupMsg').innerHTML),
  '業務を1つも選ばなければ送らない');
cp.ctx.showNext(true);
h.check(cp.el('next').hidden === false && /あとで|いつでも/.test(cp.el('nextLead').textContent), '「あとで」なら、マイページで登録できると案内する');
// 職員として登録された人は、業務と空きコマを聞かずに最後の案内へ
const cp2 = loadPage('confirm', { include: ['shared-contact', 'shared-slots', 'shared-chat-install'] });
cp2.ctx.startSetup();
cp2.reply(0, { isStudent: false });
h.check(cp2.el('next').hidden === false && cp2.el('setupBody').innerHTML.indexOf('data-slot=') === -1, '職員として登録された人には、業務と空きコマを聞かない');

h.section('14) 使わなくなった連絡先を消す（migrateRemoveLegacyContactsData・issue #113）');
// 連絡先DBの contacts を、行列のまま持つ偽のシートで表す（移行は Sheets.gs を通らず、直接セルを書き換えるため）
function fakeContacts(grid) {
  const sheet = {
    grid: grid,
    writes: 0,
    failOnWrite: 0,   // n 回目の書き込みで失敗させる（途中で止まったときを試す）
    getLastColumn() { return grid[0].length; },
    getLastRow() { return grid.length; },
    getMaxRows() { return grid.length + 50; },
    deleteColumn(cn) { sheet.deletedInLock.push(lockDepth > 0); grid.forEach((row) => row.splice(cn - 1, 1)); },
    getRange(r, c, nr, nc) {
      return {
        getValues() { return grid.slice(r - 1, r - 1 + nr).map((row) => row.slice(c - 1, c - 1 + nc).map((v) => (v === undefined ? '' : v))); },
        setValues(vals) {
          sheet.writes++;
          if (sheet.failOnWrite && sheet.writes === sheet.failOnWrite) throw new Error('書き込みに失敗（試験）');
          vals.forEach((vrow, i) => {
            while (grid.length < r + i) grid.push(new Array(grid[0].length).fill(''));
            vrow.forEach((v, j) => { grid[r - 1 + i][c - 1 + j] = v; });
          });
        },
        setNumberFormat() {},
      };
    },
  };
  // registrations：申請の偽のシート（rows に status の列を持つ行の配列。null なら無い）
  sheet.sheets = { contacts: sheet, registrations: null };
  sheet.deleted = [];
  sheet.deletedInLock = [];
  h.context.openContactsDb_ = function () {
    return {
      getSheetByName: (n) => sheet.sheets[n] || null,
      deleteSheet: (x) => { Object.keys(sheet.sheets).forEach((k) => { if (sheet.sheets[k] === x) { sheet.sheets[k] = null; sheet.deleted.push(k); } }); },
    };
  };
  return sheet;
}
const col = (sh, name) => sh.grid[0].indexOf(name);
// 列を消すのがロックの中かを見る（名簿の登録・修正と重ならないように・PR #123 のレビュー）
let lockDepth = 0;
const realWithLock = h.context.withLock_;
h.context.withLock_ = function (fn) { lockDepth++; try { return realWithLock ? realWithLock(fn) : fn(); } finally { lockDepth--; } };
let flushed = 0;
h.context.SpreadsheetApp = { flush() { flushed++; } };
const logs = [];
h.context.Logger = { log: (m) => logs.push(String(m)) };
h.setUser({ staff_id: 'T1', name: '職員', role: '職員', email: STAFF_MAIL });
let sh = fakeContacts([
  ['staff_id', 'name', 'email', 'account', 'phone', 'webhook_url', 'confirmed_at'],
  ['T1', '職員 花子', STAFF_MAIL, 'SHIENSHITSU', '', '', '2026-01-01'],
  ['S1', '既存 学生', 'y240001@mail.ryukoku.ac.jp', 'Y240001', '090-0000-0001', HOOK, '2026-01-01'],
]);
const regSheet = (statuses) => {
  // null は丸ごと空の行
  const g = [['registration_id', 'email', 'status']].concat(statuses.map((st, i) => (st === null ? ['', '', ''] : ['R' + i, 'x' + i + '@mail.ryukoku.ac.jp', st])));
  return {
    getLastRow: () => g.length, getLastColumn: () => g[0].length,
    getRange: (r, c0, nr, nc) => ({ getValues: () => g.slice(r - 1, r - 1 + nr).map((row) => row.slice(c0 - 1, c0 - 1 + nc)) }),
  };
};
// 申請中が残っていれば、何も消さない
sh.sheets.registrations = regSheet(['承認済', '申請中']);
logs.length = 0;
G.migrateRemoveLegacyContactsData();
h.check(sh.grid[0].join() === 'staff_id,name,email,account,phone,webhook_url,confirmed_at' && sh.deleted.length === 0 &&
  logs.some((m) => /registrations の 3 行目/.test(m) && /業務と空きコマ/.test(m)),
  '★registrations に「申請中」が残っていれば、何も消さず、行番号と片付け方（空きコマは引き継がれない）を出す');
// status が空欄・書き間違いの申請も、済んだとは言えないので消さない（PR #123 のレビュー）
sh.sheets.registrations = regSheet(['承認済', '', '承認']);
logs.length = 0;
G.migrateRemoveLegacyContactsData();
h.check(sh.grid[0].length === 7 && sh.deleted.length === 0 && logs.some((m) => /registrations の 3・4 行目/.test(m)),
  '★status が空欄・書き間違いの申請があれば、何も消さない（PR #123 のレビュー）');
// status の見出しが無ければ、申請が済んだか確かめられないので消さない
sh.sheets.registrations = { getLastRow: () => 2, getLastColumn: () => 2,
  getRange: () => ({ getValues: () => [['registration_id', 'email']] }) };
logs.length = 0;
G.migrateRemoveLegacyContactsData();
h.check(sh.grid[0].length === 7 && sh.deleted.length === 0 && logs.some((m) => /status の見出し/.test(m)),
  '★registrations に status の見出しが無ければ、何も消さない（PR #123 のレビュー）');
// email があるのに account が空の行があれば、消さない（学籍番号を作る手がかりが無くなる）
sh.grid.push(['S2', '空欄 太郎', 'y240002@mail.ryukoku.ac.jp', '', '', '', '2026-01-01']);
sh.sheets.registrations = regSheet(['承認済', null, '却下']);   // 丸ごと空の行は数えない
logs.length = 0;
G.migrateRemoveLegacyContactsData();
h.check(sh.grid[0].length === 7 && sh.deleted.length === 0 && logs.some((m) => /4 行目|4行目|の 4 行目/.test(m) && /account が空/.test(m)),
  '★email があるのに account が空の行があれば、何も消さず、その行を知らせる（PR #123 のレビュー）');
sh.grid[3][3] = 'Y240002';   // 学籍番号を入れれば進める
// 済んだ申請だけなら、2列とシートを消す
sh.sheets.registrations = regSheet(['承認済', null, '却下']);   // 丸ごと空の行は数えない
logs.length = 0;
G.migrateRemoveLegacyContactsData();
h.check(sh.grid[0].join() === 'staff_id,name,account,phone,confirmed_at', '★contacts の email・webhook_url の列を消す（ほかの列はそのまま）');
h.check(sh.grid[2].join() === 'S1,既存 学生,Y240001,090-0000-0001,2026-01-01' && sh.grid[3].join() === 'S2,空欄 太郎,Y240002,,2026-01-01',
  '★残す列の値はずれない（右の列から消す）');
h.check(sh.deleted.join() === 'registrations', '★registrations シートを消す');
h.check(sh.deletedInLock.length === 2 && sh.deletedInLock.every(Boolean), '★列を消すのはロックの中（名簿の登録・修正と重ならない・PR #123 のレビュー）');
// 2回目は何もしない
logs.length = 0;
G.migrateRemoveLegacyContactsData();
h.check(sh.grid[0].length === 5 && logs.some((m) => /済んでいます/.test(m)), '2回目は何もしない');
// account 列が無ければ、何も消さない（本人を特定できなくなる）
sh = fakeContacts([
  ['staff_id', 'name', 'email', 'phone', 'webhook_url', 'confirmed_at'],
  ['S1', '既存 学生', 'y240001@mail.ryukoku.ac.jp', '', '', ''],
]);
logs.length = 0;
G.migrateRemoveLegacyContactsData();
h.check(sh.grid[0].length === 6 && logs.some((m) => /account 列がありません/.test(m)), '★account 列が無ければ、何も消さない');
h.deployerEmail = 'deployer@mail.ryukoku.ac.jp';
h.check(/スクリプトエディタ/.test(errOf(() => G.migrateRemoveLegacyContactsData())), '★画面からは実行できない（GAS エディタから実行する）');
h.deployerEmail = '';

h.section('14c) confirmed_at の移行：見出しと値を1回で書く（migrateAddContactConfirmedAt）');
sh = fakeContacts([
  ['staff_id', 'name', 'account', 'phone', 'webhook_url'],
  ['T1', '職員 花子', 'SHIENSHITSU', '', ''],
  ['', '', '', '', ''],
  ['S1', '既存 学生', 'Y240001', '', ''],
]);
sh.failOnWrite = 1;
h.check(/失敗/.test(errOf(() => G.migrateAddContactConfirmedAt())) && sh.grid[0].indexOf('confirmed_at') === -1,
  '★書き込みに失敗しても、見出しだけの列が残らない（今いる人が「確認がまだ」になって通知から外れない・PR #59 のレビュー）');
sh.failOnWrite = 0;
G.migrateAddContactConfirmedAt();
const cc = col(sh, 'confirmed_at');
h.check(!!sh.grid[1][cc] && sh.grid[2][cc] === '' && !!sh.grid[3][cc], 'もう一度実行すれば、今いる全員を確認済みにする（空行は空）');
sh.grid.push(['S9', '新人 太郎', 'Y250001', '', '', '']);   // 移行のあとで職員が登録した人（確認がまだ）
G.migrateAddContactConfirmedAt();
h.check(sh.grid[4][cc] === '', '★移行のあとに登録された、確認がまだの人を確認済みにしない（2回目は何もしない）');

h.section('15) 確認がまだの人には、マイページの中身も返さない');
setup(); asStaff();
G.registerStaff([ONE]);
asEmail(ONE_MAIL);
h.check(/本人の確認/.test(errOf(() => G.getMyProfile())), '★確認がまだなら getMyProfile は電話・通知先・空きコマを返さない（PR #59 のレビュー）');
G.confirmMyIdentity(true);
h.check(G.getMyProfile().isStudent === true, '確認のあとは今まで通り返す');

h.section('16) 学籍番号を直したら、確認をやり直す');
setup(); asStaff();
G.updateStaffContact({ staff_id: 'S1', account: 'Y240001', family_name: '既存', given_name: '学生', phone: '' });
G.updateStaffContact({ staff_id: 'S1', account: 'Y240009', family_name: '既存', given_name: '学生', phone: '' });
const moved = contactOf('Y240009');
h.check(moved.confirmed_at === '', '★学籍番号を変えたら、確認をやり直す');
asEmail('y240009@mail.ryukoku.ac.jp');
G.confirmMyIdentity(true);
h.chat.log.length = 0;
dmTo(['S1']);
h.check(!!h.dmOf('Y240009') && !h.dmOf('Y240001'),
  '★学籍番号を直したあとの DM は、新しい学籍番号のアカウントへ届く（前の人には届かない。DM の宛先は送るたびに今の学籍番号から作る）');

h.section('16b) 同時に直したとき：ほかの画面の学籍番号の訂正を書き戻さない');
setup(); asStaff();
// 画面Aは Y240001 の名簿を開いたまま。そのあいだに画面Bが学籍番号を Y240009 に直した
G.updateStaffContact({ staff_id: 'S1', account: 'Y240009', account_before: 'Y240001', family_name: '既存', given_name: '学生', phone: '' });
const okB = contactOf('Y240009');
h.check(!!okB && okB.confirmed_at === '', '画面Bの訂正は通り、確認をやり直す');
// 画面Aが氏名だけを直して保存する（開いたときの学籍番号 Y240001 のまま送る）
const errA = errOf(() => G.updateStaffContact({ staff_id: 'S1', account: 'Y240001', account_before: 'Y240001', family_name: '既存', given_name: '次郎', phone: '' }));
h.check(/ほかの画面で Y240009 に直されています/.test(errA) && contactOf('Y240009') && !contactOf('Y240001') && h.row('staffs', 'staff_id', 'S1').name === '既存 学生',
  '★開いたときの学籍番号が今と違えば止め、古い番号を書き戻さない（氏名も書かない・PR #59 のレビュー）');
okB.confirmed_at = '2026-11-25 10:00';
G.updateStaffContact({ staff_id: 'S1', account: 'Y240009', account_before: 'Y240009', family_name: '既存', given_name: '次郎', phone: '' });
h.check(contactOf('Y240009').confirmed_at === '2026-11-25 10:00' && h.row('staffs', 'staff_id', 'S1').name === '既存 次郎',
  '読み直してから氏名だけを直せば、確認はそのまま');
// 画面：直す窓は、開いたときの学籍番号を送る
{
  const pg = loadPage('roster', { include: ['shared-contact'], globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
  pg.ctx.DATA = { rows: [{ staff_id: 'S1', account: 'Y240001', name: '既存 学生', isStudent: true, phone: '' }] };
  pg.ctx.openStaffDialog('edit', 'S1');
  pg.el('sAccount').value = 'Y240001'; pg.el('sFamily').value = '既存'; pg.el('sGiven').value = '次郎';   // この試験の DOM は value 属性を読まないので入れる
  pg.ctx.staffDialogGo();
  const c = pg.calls.filter((x) => x.name === 'updateStaffContact')[0];
  h.check(c && c.args[0].account_before === 'Y240001' && c.args[0].account === 'Y240001', '★直す窓は、開いたときの学籍番号（account_before）も送る');
}

h.section('16c) 学籍番号が直されたのと同時の「はい」では、確認済みにしない');
setup(); asStaff();
G.registerStaff([ONE]);
asEmail(ONE_MAIL);
const stale = G.getCurrentUser_();   // 前のアカウントでログインしたときの本人（確認がまだ）
asStaff();
G.updateStaffContact({ staff_id: stale.staff_id, account: 'Y250009', account_before: 'Y250001', family_name: '新人', given_name: '太郎', phone: '' });
// 前のアカウントの画面で、古い本人のまま「はい」が届いた（キャッシュの古い項目など）
const realGet = h.context.getCurrentUser_;
h.context.getCurrentUser_ = function () { return Object.assign({}, stale); };
const errC = errOf(() => G.confirmMyIdentity(true));
h.context.getCurrentUser_ = realGet;
h.check(/学籍番号が変わりました/.test(errC) && contactOf('Y250009').confirmed_at === '',
  '★今の学籍番号がログインのアカウントと違えば、確認済みにしない（新しいアカウントでの確認が飛ばない・PR #59 のレビュー）');
asEmail('y250009@mail.ryukoku.ac.jp');
h.check(G.confirmMyIdentity(true).confirmed === true && !!contactOf('Y250009').confirmed_at, '新しいアカウントからなら確認できる');

h.section('18) 業務を選んでいない人（skills が空欄）には、どの依頼も届かない（D65・D9 を改めた）');
h.check(G.hasSkillFor_({ skills: '' }, 'テイク') === false && G.hasSkillFor_({ skills: '' }, '介助') === false,
  '★業務が空欄なら、テイクにも介助にも対応しない（以前は全対応）');
h.check(G.hasSkillFor_({ skills: 'テイク' }, 'テイク') === true && G.hasSkillFor_({ skills: 'テイク' }, '介助') === false &&
  G.hasSkillFor_({ skills: 'テイク,介助' }, '介助') === true, '選んだ業務だけに対応する');
setup(); asStaff();
h.add('courses', { course_id: 'C1', quarter: '2026-後期', day: '月', period: '1', support_type: 'テイク', staff_a_id: 'S1' });
h.add('staffs', { staff_id: 'S5', name: '未選択 花子', role: '学生', skills: '', available_slots: '月1' });
h.add('staffs', { staff_id: 'S6', name: '選択済 次郎', role: '学生', skills: 'テイク', available_slots: '月1' });
const cands = G.findCandidates_(h.row('courses', 'course_id', 'C1'), ['S1'], '2026-11-30').map((c) => c.staff_id);
h.check(cands.indexOf('S5') === -1 && cands.indexOf('S6') !== -1,
  '★空きコマが合っていても、業務が空欄の人は代行の候補にならない（業務を選んだ人はなる）');
// 名簿：業務が空欄の学生に「業務が未選択」を付ける
h.add('contacts', { staff_id: 'S5', name: '未選択 花子', account: 'Y250005', phone: '090-0000-0005', webhook_url: HOOK });
const rs = JSON.parse(JSON.stringify(G.getStaffRoster()));
const r5 = rs.rows.filter((x) => x.staff_id === 'S5')[0];
h.check(r5 && r5.issues.indexOf('skills') !== -1 && r5.issues.indexOf('slots') === -1 && rs.summary.noSkills >= 1,
  '★名簿で「業務が未選択」を出す（空きコマの問題は重ねない）。上の集計にも出る');
// 確認の画面・マイページの入力部品：業務が空欄の人には、何もチェックを入れずに見せる
{
  const sp = loadPage('confirm', { include: ['shared-contact', 'shared-slots', 'shared-chat-install'] });
  const empty = sp.ctx.renderSkills({ supportTypes: ['テイク', '介助'], skillList: [] });
  const one = sp.ctx.renderSkills({ supportTypes: ['テイク', '介助'], skillList: ['テイク'] });
  h.check(empty.indexOf('checked') === -1, '★業務が空欄の人には、どのチェックも入れずに見せる（外し忘れで、できない業務の依頼が届かない）');
  h.check((one.match(/checked/g) || []).length === 1, '選んだ業務だけにチェックを入れる');
}
// シフト確認のマイビュー：業務を選んでいない人に「あなたが入れます」を出さない（サーバーの候補の抽出と食い違わない）
{
  const hp = loadPage('home', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
  hp.ctx.ME = '自分 花子';   // ログイン中の人の名前（この試験では埋まらないので入れる）
  const open1 = { staffA: '相方 一郎', staffB: '', support_type: 'テイク', status: '通常', day: '月', period: '1' };
  hp.ctx.DATA = { me: { skills: [], slotsByType: { 'テイク': ['月1'] } } };
  h.check(hp.ctx.isMyOpen(open1) === false,
    '★業務が未選択なら、空きコマが残っていても「あなたが入れます」を出さない（PR #59 のレビュー）');
  hp.ctx.DATA = { me: { skills: ['テイク'], slotsByType: { 'テイク': ['月1'] } } };
  h.check(hp.ctx.isMyOpen(open1) === true, '業務を選んでいて空きコマが合えば出す');
}
// 業務を1つも選ばない保存の案内は、新しい決まり（選ばないと届かない）に合わせる
h.check(/選んでいないと、どの代行依頼も届きません/.test(errOf(() => G.normalizeSkills_([]))),
  '業務を1つも選ばない保存は「選んでいないと、どの代行依頼も届きません」と案内する');

h.section('16d) マイページの保存：全部確かめてから書く・学籍番号が直されたあとの古いアカウントからは書かない');
setup(); h.setUser({ staff_id: 'S1', name: '既存 学生', role: '学生', email: 'y240001@mail.ryukoku.ac.jp' });
const phone0 = contactOf('Y240001').phone;
h.check(/./.test(errOf(() => G.updateMyProfile({ phone: '080-1111-2222', skills: ['テイク'], slotsByType: { 'テイク': ['月99'] } }))) &&
  contactOf('Y240001').phone === phone0,
  '★空きコマが弾かれたら、一緒に送った電話番号も保存しない（全部確かめてから書く・PR #59 のレビュー）');
// 古いアカウントでログインしたままの画面から、学籍番号の訂正のあとに保存が届いた
const staleMe = G.getCurrentUser_();
asStaff();
G.updateStaffContact({ staff_id: 'S1', account: 'Y240009', account_before: 'Y240001', family_name: '既存', given_name: '学生', phone: '' });
contactOf('Y240009').confirmed_at = '2026-11-25 10:00';   // 新しいアカウントで確認し直したあと
const realGet2 = h.context.getCurrentUser_;
h.context.getCurrentUser_ = function () { return Object.assign({}, staleMe); };
const errStale = errOf(() => G.updateMyProfile({ phone: '080-3333-4444', skills: ['テイク'], slotsByType: { 'テイク': ['月1'] } }));
h.context.getCurrentUser_ = realGet2;
h.check(/学籍番号が変わりました/.test(errStale) && contactOf('Y240009').phone === '',
  '★学籍番号が直されたあと、前のアカウントの画面から保存しても、電話番号を書かない（PR #59 のレビュー）');
h.check(h.row('staffs', 'staff_id', 'S1').available_slots !== '月1', '★空きコマ・業務も書かない');
asEmail('y240009@mail.ryukoku.ac.jp');
h.check(G.updateMyProfile({ phone: '080-3333-4444', skills: ['テイク'], slotsByType: { 'テイク': ['月1'] } }).ok &&
  contactOf('Y240009').phone === '080-3333-4444', '新しいアカウントからなら保存できる');
// 連絡先DBにはあるのに、名簿（staffs）の行が無い人（片側だけ残った行）
h.db.staffs = h.db.staffs.filter((x) => x.staff_id !== 'S1');
h.cache.clear();
const errHalf = errOf(() => G.updateMyProfile({ phone: '080-5555-6666', skills: ['テイク'], slotsByType: { 'テイク': ['月1'] } }));
h.check(/名簿の行が見つかりません/.test(errHalf) && contactOf('Y240009').phone === '080-3333-4444',
  '★名簿の行が無ければ、連絡先も書かずに止める（片側だけ書かない・PR #59 のレビュー）');

h.section('19) 学生への DM（D65）：探す・無ければ作る・送る・承認のお願い・送れなかった人');
setup(); asStaff();
h.add('staffs', { staff_id: 'S2', name: '別の 学生', role: '学生' });
h.add('contacts', { staff_id: 'S2', name: '別の 学生', account: 'Y240002', phone: '090-0000-0002' });
h.chat.log.length = 0; h.chat.fail = {}; h.chat.spaces = {}; h.chat.calls = 0;
let res19 = G.sendDms_([{ key: 'S1', text: '代行のお願いです' }, { key: 'S2', text: '代行のお願いです' }]);
h.check(res19.S1.sent && res19.S2.sent && h.chat.log.length === 2, '★DM の場所が無ければ作って送る（何人分も）');
h.check(h.chat.calls === 3, '★何人分でも、探す・作る・送るの3回の往復で済む（まとめて送る）');
h.check(h.dmOf('Y240001').text.indexOf('代行のお願いです') === 0 && h.dmOf('Y240001').text.indexOf('「承認」を押してください') !== -1,
  '★すべての DM に、DM の承認のお願いを添える（D65）');
h.chat.calls = 0;
G.sendDms_([{ key: 'S1', text: '2通目' }]);
h.check(h.chat.calls === 2 && h.dmOf('Y240001').text.indexOf('2通目') === 0, '2回目は、見つけた DM の場所へ送る（作り直さない）');
h.chat.fail['y240002@mail.ryukoku.ac.jp'] = true;
res19 = G.sendDms_([{ key: 'S1', text: 'x' }, { key: 'S2', text: 'x' }]);
h.check(res19.S1.sent && !res19.S2.sent && /HTTP 403/.test(res19.S2.reason) && res19.S2.phone === '090-0000-0002',
  '★送れなかった人は理由と電話番号を返す（1人の失敗で、ほかの人の送信を止めない）');
const ft = G.dmFailureText_(res19, { S2: '別の 学生' });
h.check(/DM が届かなかった人/.test(ft) && ft.indexOf('別の 学生（電話: 090-0000-0002）') !== -1 && ft.indexOf('既存') === -1,
  '★職員スペースへの知らせに添える文：届かなかった人だけを、氏名と電話番号で並べる');
h.check(G.dmFailureText_({ S1: { sent: true } }, {}) === '', '全員に届いたら何も添えない');
// 全員が一斉に失敗しても、職員への知らせが長くなりすぎない（Chat の上限・PR #59 のレビュー）
const many = {};
for (let i = 0; i < 300; i++) many['S' + i] = { sent: false, phone: '090-0000-0000', reason: 'Chat API（HTTP 403）: ' + 'x'.repeat(500) };
const big = G.dmFailureText_(many, {});
h.check(big.length < 4000 && /DM が届かなかった人 300 人/.test(big) && /ほか 280 人/.test(big),
  '★届かなかった人が多くても、人数と理由の長さに上限を置き、残りは人数だけ書く（欠員の知らせそのものが拒否されない）');
// 締切の知らせ：notify_status を実際の結果で決める
h.check(G.notifyStatusOf_(true, [{ sent: true }, { sent: false }], []) === '一部通知' &&
  G.notifyStatusOf_(true, [{ sent: true }], []) === '通知済' && G.notifyStatusOf_(false, [], ['x']) === '通知失敗',
  '★通知の状態は、職員スペースと DM の結果で決める（完了／一部未達／失敗。締切の知らせも同じ・PR #59 のレビュー）');
h.chat.down = true;
res19 = G.sendDms_([{ key: 'S1', text: 'x' }]);
h.check(!res19.S1.sent && /接続できません/.test(res19.S1.reason), 'Chat API に通じないときは、全員を「送れなかった」にする（例外で止めない）');
h.chat.down = false;
h.check(!G.sendDms_([{ key: 'S9', text: 'x' }]).S9.sent, '連絡先DBに行の無い人には送らない');
// account 列が無ければ送らない
h.headers.contacts = ['staff_id', 'name', 'phone', 'confirmed_at'];
h.chat.log.length = 0;
res19 = G.sendDms_([{ key: 'S1', text: 'x' }]);
h.check(!res19.S1.sent && /account 列/.test(res19.S1.reason) && h.chat.log.length === 0,
  '★account 列が無ければ DM を送らない（PR #59 のレビュー）');
h.headers.contacts = HEADERS.slice();

h.section('20) DM を承認したか（D65）：その都度 Chat API に聞く・帯・名簿・欠員補充管理');
setup(); asStaff();
h.add('staffs', { staff_id: 'S2', name: '別の 学生', role: '学生' });
h.add('contacts', { staff_id: 'S2', name: '別の 学生', account: 'Y240002', phone: '090-0000-0002' });
h.add('staffs', { staff_id: 'S3', name: '確認まだ 学生', role: '学生' });
h.add('contacts', { staff_id: 'S3', name: '確認まだ 学生', account: 'Y240003', confirmed_at: '' });
h.chat.log.length = 0; h.chat.spaces = {}; h.chat.accepted = {}; h.chat.fail = {};
G.sendDms_([{ key: 'S1', text: 'x' }]);        // S1 には DM がある（まだ承認していない）
let st20 = G.getDmStates(['S1', 'S2', 'S3']);
h.check(st20.S1.state === 'invited' && /^https:\/\/chat\.google\.com\/dm\//.test(st20.S1.url),
  '★DM を送っただけの人は「未承認」（相手が INVITED）。DM を開く URL も返す');
h.check(st20.S2.state === 'none', 'まだ DM を送っていない人は「まだ送っていない」');
h.check(st20.S3.state === 'unconfirmed', '本人の確認がまだの人には聞かない（業務の DM は送らない・D64）');
h.chat.accepted['y240001@mail.ryukoku.ac.jp'] = true;
h.check(G.getDmStates(['S1']).S1.state === 'joined', '★承認したら「承認済み」（相手が JOINED）');
h.check(h.db.contacts.every((c) => !('dm_space' in c) && !('dm_joined_at' in c)), '★DM の状態はシートに書かない（その都度聞く）');
h.setUser({ staff_id: 'S1', name: '既存 学生', role: '学生', email: 'y240001@mail.ryukoku.ac.jp' });
h.check(/職員/.test(errOf(() => G.getDmStates(['S1']))), '★学生はほかの人の DM の状態を聞けない（職員だけ）');
// 本人の帯：まだ DM が無ければ1通送って作り、「未承認」と開く URL を返す
h.setUser(null); h.setEmail('y240002@mail.ryukoku.ac.jp');
h.chat.log.length = 0;
const mine = G.getMyDmStatus();
h.check(mine.state === 'invited' && !!mine.url && h.dmOf('Y240002') && /代行の依頼などの連絡は、この DM に届きます/.test(h.dmOf('Y240002').text),
  '★本人の帯：DM がまだ無ければ、あいさつを1通送って作り、「未承認」と DM を開く URL を返す（承認のお願いも付く）');
h.chat.log.length = 0;
G.getMyDmStatus();
h.check(h.chat.log.length === 0, '2回目からは、あいさつを送り直さない');
asStaff();
h.check(G.getMyDmStatus().state === 'staff', '職員には帯を出さない');
// 画面：帯の部品
{
  const hp = loadPage('mypage', { include: ['shared-dm', 'shared-contact', 'shared-slots'] });
  const dmCall = hp.calls.filter((c) => c.name === 'getMyDmStatus')[0];
  h.check(!!dmCall, 'マイページを開くと、DM の状態を裏で聞く');
  hp.reply(hp.calls.indexOf(dmCall), { state: 'invited', url: 'https://chat.google.com/dm/X' });
  h.check(hp.el('dmBanner').hidden === false && hp.el('dmBannerOpen').href === 'https://chat.google.com/dm/X',
    '★まだ承認していなければ、帯と「DM を開く」ボタンを出す');
  const hp2 = loadPage('mypage', { include: ['shared-dm', 'shared-contact', 'shared-slots'] });
  hp2.reply(hp2.calls.indexOf(hp2.calls.filter((c) => c.name === 'getMyDmStatus')[0]), { state: 'joined', url: 'x' });
  h.check(hp2.el('dmBannerOpen').href !== 'x', '承認済みなら帯を出さない（ボタンに DM の URL を入れない。この試験の DOM は hidden 属性を読まないため）');
}
// 欠員補充管理：DM 未承認の候補と、一部未達の欠員
{
  const mp = loadPage('manage', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
  const v = { vacancy_id: 'V1', date: '2026-12-01', day: '月', period: '1', absentName: '欠勤 太郎', result: '', notify_status: '一部通知',
    candidates: [{ staff_id: 'S1', name: '候補 一', phone: '090-1', answer: '' }, { staff_id: 'S2', name: '候補 二', phone: '090-2', answer: '' }],
    settleOptions: ['職員対応'] };
  mp.ctx.render([v]);
  h.check(/一部の人に届きませんでした/.test(mp.el('content').innerHTML), '★通知が一部届かなかった欠員を目立たせる（返事の無い候補へ電話する目安）');
  const ask = mp.calls.filter((c) => c.name === 'getDmStates')[0];
  h.check(!!ask && ask.args[0].join() === 'S1,S2', '候補の人数分だけ DM の状態を聞く');
  mp.reply(mp.calls.indexOf(ask), { S1: { state: 'invited' }, S2: { state: 'joined' } });
  const html = mp.el('content').innerHTML;
  h.check((html.match(/DM 未承認・電話などで連絡/g) || []).length === 1 && html.indexOf('候補 一') < html.indexOf('DM 未承認'),
    '★DM を承認していない候補に「DM 未承認・電話などで連絡」を出す（承認済みの人には出さない）');
  h.check(mp.calls.filter((c) => c.name === 'getDmStates').length === 1, '描き直しても、同じ候補なら聞き直さない');
}
// 前回の表示（キャッシュ）と最新の表示で候補が変わったとき、古い照会の答えで上書きしない（PR #59 のレビュー）
{
  const mp = loadPage('manage', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
  const mk = (id, cands) => ({ vacancy_id: id, date: '2026-12-01', day: '月', period: '1', absentName: 'x', result: '', notify_status: '通知済',
    candidates: cands.map((c) => ({ staff_id: c, name: '候補 ' + c, phone: '090', answer: '' })), settleOptions: ['職員対応'] });
  mp.ctx.render([mk('V1', ['S1'])]);          // 前回の表示
  const oldAsk = mp.calls.filter((c) => c.name === 'getDmStates').pop();
  mp.ctx.render([mk('V2', ['S2'])]);          // 最新の表示（候補が変わった）
  const newAsk = mp.calls.filter((c) => c.name === 'getDmStates').pop();
  mp.reply(mp.calls.indexOf(newAsk), { S2: { state: 'invited' } });
  mp.reply(mp.calls.indexOf(oldAsk), { S1: { state: 'joined' } });   // 古い照会が遅れて返る
  h.check(/DM 未承認/.test(mp.el('content').innerHTML) && mp.el('content').innerHTML.indexOf('V2') !== -1,
    '★古い一覧の照会が遅れて返っても、最新の候補の「DM 未承認」を消さない');
  const mp2 = loadPage('manage', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
  mp2.ctx.render([mk('V1', ['S1'])]);
  const ask1 = mp2.calls.filter((c) => c.name === 'getDmStates').pop();
  mp2.ctx.render([]);                          // 最新では欠員が無くなった
  mp2.reply(mp2.calls.indexOf(ask1), { S1: { state: 'invited' } });
  h.check(mp2.ctx.DMSTATE === null && /欠員はありません/.test(mp2.el('content').textContent),
    '★最新の一覧が空なら、遅れて返った答えを捨て、古い欠員を描き直さない');
}
// 帯の覚え：ログインしているアカウントごと（学籍番号を直すと別のアカウントになり、覚えた値は使われない）
{
  const store = {};
  const ls = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  const hp = loadPage('mypage', { include: ['shared-dm', 'shared-contact', 'shared-slots'], globals: { localStorage: ls } });
  const first = hp.calls.filter((c) => c.name === 'getMyDmStatus')[0];
  hp.reply(hp.calls.indexOf(first), { state: 'joined', url: 'x' });
  const keys = Object.keys(store);
  h.check(keys.length === 1 && /^dmJoined:/.test(keys[0]) && Number(store[keys[0]]) > 0,
    '承認済みと分かったら、ログインしているアカウントのキーで、日時を覚える（期限を付けるため）');
  const before = hp.calls.filter((c) => c.name === 'getMyDmStatus').length;
  hp.ctx.dmBannerCheck('other@mail.ryukoku.ac.jp');
  h.check(hp.calls.filter((c) => c.name === 'getMyDmStatus').length === before + 1, '★別のアカウント（学籍番号を直したあとなど）なら、覚えた値を使わずに聞く');
  store[keys[0]] = String(Date.now() - 8 * 24 * 60 * 60 * 1000);
  hp.ctx.dmBannerCheck(keys[0].slice('dmJoined:'.length));
  h.check(hp.calls.filter((c) => c.name === 'getMyDmStatus').length === before + 2, '★覚えてから7日を過ぎたら、もう一度聞く');
}

h.section('21) 一括の DM（D65）：初回は全員・再送は未承認と業務未選択・確認がまだの人には登録のお知らせ');
setup(); asStaff();
h.row('staffs', 'staff_id', 'S1').skills = 'テイク';                                            // S1：確認済み・業務あり
h.add('staffs', { staff_id: 'S2', name: '業務なし 学生', role: '学生', skills: '' });             // S2：確認済み・業務が空欄
h.add('contacts', { staff_id: 'S2', name: '業務なし 学生', account: 'Y240002', phone: '090-0000-0002' });
h.add('staffs', { staff_id: 'S3', name: '新人 三郎', role: '学生' });                             // S3：確認がまだ
h.add('contacts', { staff_id: 'S3', name: '新人 三郎', account: 'Y250003', confirmed_at: '' });
h.chat.log.length = 0; h.chat.spaces = {}; h.chat.accepted = {}; h.chat.fail = {};
let bulk = G.sendDmAnnouncement();
h.check(!!h.dmOf('Y240001') && !!h.dmOf('Y240002') && !!h.dmOf('Y250003') && !h.dmOf('SHIENSHITSU'),
  '★初回は、確認済みの学生全員と確認がまだの学生全員に送る（職員には送らない）');
h.check(/これからこの DM に届きます/.test(h.dmOf('Y240001').text) && /業務と空きコマを確かめて/.test(h.dmOf('Y240001').text),
  '確認済みの人へは、切り替えのお知らせ（業務と空きコマの確認）');
h.check(/登録しました/.test(h.dmOf('Y250003').text) && h.dmOf('Y250003').text.indexOf('新人') === -1 &&
  h.dmOf('Y250003').text.indexOf('業務') === -1,
  '★確認がまだの人へは「登録のお知らせ」。氏名や業務の中身は書かない（打ち間違いで別の人に届いても漏れない・D64 の例外）');
h.check(bulk.sent === 3 && bulk.failed.length === 0, '何人に送ったかを返す');
// 再送：S1 は承認済みで業務もある → 送らない。S2 は業務が空欄 → 送る。S3 は確認がまだ → 登録のお知らせ
h.chat.accepted['y240001@mail.ryukoku.ac.jp'] = true;
h.chat.accepted['y240002@mail.ryukoku.ac.jp'] = true;
h.chat.accepted['y250003@mail.ryukoku.ac.jp'] = true;   // 確認がまだの人が Chat では承認済みでも
h.chat.log.length = 0;
bulk = G.sendDmReminder();
h.check(!h.dmOf('Y240001') && !!h.dmOf('Y240002'), '★再送は、承認済みで業務も選んだ人には送らず、業務が空欄の人には送る');
h.check(!!h.dmOf('Y250003') && /登録しました/.test(h.dmOf('Y250003').text),
  '★確認がまだの人には、Chat で承認済みでも登録のお知らせを送る（相手の選び方は本人の確認が先・PR #59 のレビュー）');
h.row('staffs', 'staff_id', 'S2').skills = '介助';
h.chat.accepted['y240002@mail.ryukoku.ac.jp'] = false;
h.chat.log.length = 0;
G.sendDmReminder();
h.check(!!h.dmOf('Y240002'), '再送は、DM をまだ承認していない人にも送る');
// 送れなかった人は結果の一覧に、氏名と電話番号で出す
h.chat.fail['y240002@mail.ryukoku.ac.jp'] = true;
bulk = G.sendDmReminder();
h.check(bulk.failed.length === 1 && bulk.failed[0].name === '業務なし 学生' && bulk.failed[0].phone === '090-0000-0002',
  '★送れなかった人を、氏名と電話番号で返す（職員が個別に連絡する）');
// 名簿にいるのに連絡先DBに行が無い学生（ログイン不可）も、送れなかった人として出す（PR #59 のレビュー）
h.chat.fail = {};
h.add('staffs', { staff_id: 'S9', name: '連絡先なし 九郎', role: '学生', skills: 'テイク' });
bulk = G.sendDmAnnouncement();
const lost = bulk.failed.filter((f) => f.staff_id === 'S9')[0];
h.check(!!lost && lost.name === '連絡先なし 九郎' && /連絡先DBに行がありません/.test(lost.reason),
  '★名簿にいるのに連絡先DBに行が無い学生も、送れなかった人として氏名・ID・理由で出す');
h.deployerEmail = 'deployer@mail.ryukoku.ac.jp';
h.check(/スクリプトエディタ/.test(errOf(() => G.sendDmAnnouncement())), '画面からは実行できない（GAS エディタから実行する）');
h.deployerEmail = '';

h.section('17) ロック：入れ子にしても、一番外側でだけ取って外す（Sheets.gs の withLock_）');
{
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const ev = [];
  const ctx = vm.createContext({
    LockService: { getScriptLock: () => ({ waitLock: () => ev.push('取る'), releaseLock: () => ev.push('外す') }) },
    console: console,
  });
  ['Sheets.gs', 'MasterCache.gs'].forEach(function (f) {   // withLock_ が MasterCache.gs の関数を呼ぶ（issue #114）
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'), ctx, { filename: f });
  });
  const out = vm.runInContext(
    'withLock_(function () { log.push("外の前"); withLock_(function () { log.push("中"); }); log.push("外の後"); return 1; })',
    Object.assign(ctx, { log: ev }));
  h.check(out === 1 && ev.join('→') === '取る→外の前→中→外の後→外す',
    '★内側の withLock_ はロックを外さない（「確かめてから書く」の途中で、ほかの実行が割り込まない）：' + ev.join('→'));
  ev.length = 0;
  try { vm.runInContext('withLock_(function () { withLock_(function () { throw new Error("x"); }); })', ctx); } catch (e) { /* 期待どおり */ }
  vm.runInContext('withLock_(function () {})', ctx);
  h.check(ev.join('→') === '取る→外す→取る→外す', '中で失敗しても、深さが戻り、次の呼び出しはまたロックを取る');
}

h.section('22) まとめて追記（Sheets.gs の appendRows_・appendRowsWithIds_）：1行ずつ足したときと同じ行・同じ ID を、1回の書き込みで');
{
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  // 行列のまま持つ偽のシート。書き込み（setValues）と行数を調べた回数を数える
  function fakeSheets() {
    const data = {
      staffs: [['staff_id', 'name', 'role'], ['S001', '既存 一郎', '学生'], ['S007', '既存 七子', '学生'], ['X100', '別の番号', '学生']],
    };
    const n = { write: 0, lastRow: 0 };
    const sheet = (name) => ({
      getDataRange: () => ({ getValues: () => data[name].map((r) => r.slice()) }),
      getLastRow: () => { n.lastRow++; return data[name].length; },
      deleteRows: (r, k) => { n.del = (n.del || 0) + 1; data[name].splice(r - 1, k); },
      getRange: (r, c, nr, nc) => ({
        setValues: (v) => {
          n.write++;
          if (v.length !== nr || v.some((row) => row.length !== nc)) throw new Error('範囲と値の大きさが違う');
          v.forEach((row, i) => { data[name][r - 1 + i] = row.slice(); });
        },
      }),
    });
    const ctx = vm.createContext({
      LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
      PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'id' }) },
      SpreadsheetApp: { openById: () => ({ getSheetByName: (nm) => (data[nm] ? sheet(nm) : null) }), flush() {} },
      CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {} }) },
      console: console,
    });
    ['Sheets.gs', 'MasterCache.gs'].forEach(function (f) {
      vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'), ctx, { filename: f });
    });
    return { data: data, n: n, ctx: ctx };
  }

  const one = fakeSheets();
  ['新人 一', '新人 二', '新人 三'].forEach((nm) => { one.ctx.appendRowWithId_('staffs', 'staff_id', 'S', { name: nm, role: '学生', extra: 'x' }); });
  const many = fakeSheets();
  const ids = many.ctx.appendRowsWithIds_('staffs', 'staff_id', 'S', ['新人 一', '新人 二', '新人 三'].map((nm) => ({ name: nm, role: '学生', extra: 'x' })));
  h.check(JSON.stringify(Array.from(ids)) === JSON.stringify(['S008', 'S009', 'S010']), 'ID は今の最大の番号＋1 から順に振る（別の接頭辞の番号は数えない）：' + Array.from(ids).join(','));
  h.check(JSON.stringify(many.data.staffs) === JSON.stringify(one.data.staffs), '★書いた行は、1行ずつ appendRowWithId_ で足したときとまったく同じ（ヘッダーに無い列は書かない）');
  h.check(many.n.write === 1 && many.n.lastRow === 1 && one.n.write === 3,
    '★書き込みと行数を調べるのは1回ずつ（1行ずつだと人数分）：まとめて ' + many.n.write + ' 回・1行ずつ ' + one.n.write + ' 回');
  h.check(many.ctx.readRows_('staffs').length === 6, '書いたあとに読むと、新しい行が見える（実行内のキャッシュを捨てている）');

  const plain = fakeSheets();
  plain.ctx.appendRows_('staffs', [{ staff_id: 'A1', name: 'あ' }, { name: 'い', role: '職員' }]);
  h.check(JSON.stringify(plain.data.staffs.slice(4)) === JSON.stringify([['A1', 'あ', ''], ['', 'い', '職員']]) && plain.n.write === 1,
    'appendRows_ も1回で書き、足りない列は空文字で埋める');

  const empty = fakeSheets();
  const none = empty.ctx.appendRowsWithIds_('staffs', 'staff_id', 'S', []);
  empty.ctx.appendRows_('staffs', []);
  h.check(Array.from(none).length === 0 && empty.n.write === 0 && empty.n.lastRow === 0 && empty.data.staffs.length === 4,
    '空の配列なら何もしない（シートに触らない）');

  const undo = fakeSheets();
  const added = undo.ctx.appendRowsWithIds_('staffs', 'staff_id', 'S', [{ name: 'あ' }, { name: 'い' }, { name: 'う' }]);
  const gone = undo.ctx.deleteRowsByKeys_('staffs', 'staff_id', Array.from(added));
  h.check(gone === 3 && undo.n.del === 1 && JSON.stringify(undo.data.staffs) === JSON.stringify(fakeSheets().data.staffs) &&
    undo.ctx.readRows_('staffs').length === 3,
    '★deleteRowsByKeys_：まとめて足した行は、下に並んだ1かたまりなので1回で消せ、元どおりになる');
  const gaps = fakeSheets();
  const gone2 = gaps.ctx.deleteRowsByKeys_('staffs', 'staff_id', ['S001', 'X100', 'なし']);
  h.check(gone2 === 2 && gaps.n.del === 2 && JSON.stringify(gaps.data.staffs.map((r) => r[0])) === JSON.stringify(['staff_id', 'S007']),
    '離れた行は、かたまりごとに下から消す（上の行の番号がずれない）・無い値は飛ばす');
}

// 連絡先DBに書けなかったとき：連絡先ができなかった人の staffs の行を取り消す（自動レビュー #156）
{
  setup(); asStaff();
  const staffsBefore = JSON.stringify(h.db.staffs);
  const realAppend = h.context.appendRows_;
  const realDelete = h.context.deleteRowsByKeys_;
  const realFlush = h.context.flushSheets_;
  h.context.appendRows_ = function (s, rows) { if (s === 'contacts') throw new Error('書けない'); return realAppend(s, rows); };
  const two = [ONE, { account: 'Y250002', family_name: '新人', given_name: '次郎' }];
  let res = G.registerStaff(two);
  h.check(res.ok && res.registered.length === 0 && /登録していません/.test(res.failed) && /書けない/.test(res.failed) &&
    JSON.stringify(h.db.staffs) === staffsBefore,
    '★連絡先DBに書けなければ、作った staffs の行を取り消し、誰も登録していないと伝える：' + res.failed);
  h.context.appendRows_ = realAppend;
  const again = G.registerStaff(two);
  h.check(again.ok && !again.failed && again.registered.length === 2 && again.registered[0].staff_id === 'S002' &&
    h.db.staffs.length === 4 && h.db.contacts.length === 4,
    '★直ったあとに同じ名簿を貼り直すと、同じ ID で2人だけ登録される（staffs が二重にならない）');

  // 反映（flush）で失敗したとき：連絡先DBに実際にある行を見て決める
  setup(); asStaff();
  h.context.flushSheets_ = function () { h.context.flushSheets_ = realFlush; throw new Error('反映できない'); };
  res = G.registerStaff(two);
  h.check(res.ok && !res.failed && res.registered.length === 2 && h.db.staffs.length === 4 && h.db.contacts.length === 4,
    '反映で失敗しても、全員の連絡先ができていれば、そのまま登録できたことにする（取り消さない）');

  setup(); asStaff();
  h.context.appendRows_ = function (s, rows) {
    if (s !== 'contacts') return realAppend(s, rows);
    realAppend(s, rows.slice(0, 1));   // 1人目の連絡先だけ書けた
    h.context.flushSheets_ = function () { h.context.flushSheets_ = realFlush; throw new Error('反映できない'); };
    return true;
  };
  res = G.registerStaff(two);
  h.context.appendRows_ = realAppend;
  h.check(res.ok && res.registered.length === 1 && res.registered[0].name === '新人 太郎' &&
    /1 人は登録できましたが、残りの 1 人は登録していません/.test(res.failed) &&
    h.db.staffs.length === 3 && h.db.contacts.length === 3,
    '★一部の連絡先だけできていたら、できなかった人の staffs の行だけを取り消す：' + res.failed);
  const rest = G.registerStaff(two);
  h.check(rest.ok && rest.registered.length === 1 && rest.registered[0].name === '新人 次郎' && rest.skipped.length === 1 &&
    h.db.staffs.length === 4 && h.db.contacts.length === 4, '貼り直すと、残りの人だけが登録される');

  // 画面：取り消せたときは、サーバーの案内だけを出す（「もう一度登録しないでください」は出さない）
  const roster = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'roster.html'), 'utf8');
  const doneAt = roster.indexOf('var done = function (res)');
  const doneBody = roster.slice(doneAt, roster.indexOf('.withFailureHandler(', doneAt));
  h.check(/if \(res && res\.failed\) \{[\s\S]*?setRegResult\('err', escapeHtml\(res\.failed\)\);[\s\S]*?return;/.test(doneBody),
    '登録の画面は failed のとき、その案内だけを出して一覧を読み直す');

  // 取り消しにも失敗したときは、残った行を伝えて手で直してもらう
  setup(); asStaff();
  h.context.appendRows_ = function (s, rows) { if (s === 'contacts') throw new Error('書けない'); return realAppend(s, rows); };
  h.context.deleteRowsByKeys_ = function () { throw new Error('消せない'); };
  const msg2 = errOf(() => G.registerStaff(two));
  setup(); asStaff();
  const msg1 = errOf(() => G.registerStaff([ONE]));
  h.context.appendRows_ = realAppend;
  h.context.deleteRowsByKeys_ = realDelete;
  h.check(/staffs）に S002〜S003（2 人）を作りましたが、連絡先の作成に失敗しました：書けない/.test(msg2) && /staffs の S002〜S003 を消してください/.test(msg2),
    '取り消せなかったときは、残った staffs の行の範囲と人数を伝える：' + msg2);
  h.check(/staffs）に S002（新人 太郎）を作りましたが/.test(msg1) && /staffs の S002 を消してください/.test(msg1),
    '1人のときは今まで通り ID と氏名で伝える：' + msg1);

  // 一部の連絡先だけできていて、取り消しにも失敗したとき：消してよい行（連絡先の無い人）だけを伝える（#156 のレビュー）
  setup(); asStaff();
  h.context.appendRows_ = function (s, rows) {
    if (s !== 'contacts') return realAppend(s, rows);
    realAppend(s, rows.slice(1, 2));   // 2人目（S003）の連絡先だけ書けた
    h.context.flushSheets_ = function () { h.context.flushSheets_ = realFlush; throw new Error('反映できない'); };
    return true;
  };
  h.context.deleteRowsByKeys_ = function () { throw new Error('消せない'); };
  const three = two.concat([{ account: 'Y250003', family_name: '新人', given_name: '三郎' }]);
  const msg3 = errOf(() => G.registerStaff(three));
  h.check(/連絡先が無いのは S002・S004（2 人）です/.test(msg3) && /staffs の S002・S004 を消してください/.test(msg3) && !/S002〜S004 を消して/.test(msg3),
    '★取り消せなかったときは、連絡先の無い行だけを伝える（連絡先のある S003 を消す案内にしない）：' + msg3);

  // 連絡先DBも読めなかったとき：どこまでできたか分からないので、見比べてもらう
  setup(); asStaff();
  const realRead = h.context.readRows_;
  h.context.appendRows_ = function (s, rows) { if (s === 'contacts') throw new Error('書けない'); return realAppend(s, rows); };
  h.context.readRows_ = function (s) { if (s === 'contacts' && h.db.staffs.length > 2) throw new Error('読めない'); return realRead(s); };
  const msg4 = errOf(() => G.registerStaff(two));
  h.context.readRows_ = realRead;
  h.context.appendRows_ = realAppend;
  h.context.deleteRowsByKeys_ = realDelete;
  h.check(/分かりません/.test(msg4) && /連絡先の無い staffs の行だけを消してください/.test(msg4) && !/staffs の S0/.test(msg4),
    '連絡先DBも読めなければ、消す行を決めつけず、連絡先DBと見比べてもらう：' + msg4);
  h.check(G.idsText_(['S002', 'S003', 'S004', 'S007', 'S009', 'S010']) === 'S002〜S004・S007・S009〜S010' && G.idsText_(['S005']) === 'S005',
    'ID の並びは、続いた番号だけをまとめて書く');
}

process.exitCode = h.report();
