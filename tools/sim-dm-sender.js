/**
 * 学生への DM の送り主（issue #75・src/DmSender.gs）の検証
 *
 *     node tools/sim-dm-sender.js
 *
 * 支援室アカウントの鍵（リフレッシュトークン）をスクリプトのプロパティに持ち、DM はその鍵で送る。
 *  - 鍵が無いあいだは、今まで通りデプロイした人の鍵（ScriptApp.getOAuthToken）
 *  - 鍵があれば、1時間ほど使える鍵を作って使い回す
 *  - 鍵が切れたら DM を送らず、職員スペースへ知らせる（6時間に1回まで）。一時的な失敗では切れた扱いにしない
 *  - 許可の戻り先は、許可のリンクから開いたとき（利用者＝実行者・合言葉が合う）だけ鍵を保存する
 * Google（トークンの窓口）と Chat API は偽物。外へは何も送らない。
 */
const fs = require('fs');
const { Harness } = require('./gas-harness');

const h = new Harness();

// ── 偽物の Google（トークンの窓口）と Chat API ──
const google = {
  calls: [],          // fetch された {url, payload}
  refreshReply: null, // 次の refresh の返事 {code, json}
  onRefresh: null,    // refresh の返事を返す前に1回だけ呼ぶ（待っているあいだに許可し直される、を作る）
  webhookDown: false, // 職員スペースの Webhook を失敗させる
  staffTries: 0,      // 職員スペースへ送ろうとした回数
  revokeReply: { code: 200, json: {} },
  codeReply: null,    // 次の authorization_code の返事
  chatTokens: [],     // Chat API に使われた鍵
  staffPosts: [],     // 職員スペースへの知らせ
};
function reply(code, json) {
  return { getResponseCode: () => code, getContentText: () => JSON.stringify(json) };
}
function idToken(email) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return b64({ alg: 'RS256' }) + '.' + b64({ email: email, sub: '1' }) + '.sig';
}
const ALL_SCOPES = [
  'https://www.googleapis.com/auth/chat.spaces.create',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.messages.create',
  'https://www.googleapis.com/auth/chat.memberships.readonly',
  'openid', 'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

const stateTokens = [];
h.stub({
  ScriptApp: {
    getOAuthToken: () => 'deployer-token',
    getScriptId: () => 'SCRIPTID',
    getService: () => ({ getUrl: () => 'https://example.invalid/app' }),
    newStateToken: function () {
      const t = { method: '', args: {}, timeout: 0 };
      const b = {
        withMethod: (m) => { t.method = m; return b; },
        withArgument: (k, v) => { t.args[k] = v; return b; },
        withTimeout: (s) => { t.timeout = s; return b; },
        createToken: () => { stateTokens.push(t); return 'STATE' + stateTokens.length; },
      };
      return b;
    },
  },
  HtmlService: {
    createHtmlOutput: (html) => { const o = { html: html, setTitle: () => o, setFaviconUrl: (u) => { o.favicon = u; return o; } }; return o; },
  },
  UrlFetchApp: {
    fetch: function (url, o) {
      google.calls.push({ url: url, payload: o.payload });
      if (url.indexOf('oauth2.googleapis.com/token') !== -1) {
        if (o.payload.grant_type === 'refresh_token' && google.onRefresh) { const f = google.onRefresh; google.onRefresh = null; f(); }
        const r = o.payload.grant_type === 'refresh_token' ? google.refreshReply : google.codeReply;
        return reply(r.code, r.json);
      }
      if (url.indexOf('oauth2.googleapis.com/revoke') !== -1) {
        if (google.revokeReply === 'throw') throw new Error('通信できません（試験）');
        return reply(google.revokeReply.code, google.revokeReply.json);
      }
      throw new Error('想定外の送り先: ' + url);
    },
    // Chat API と職員スペースの Webhook
    fetchAll: function (reqs) {
      return reqs.map(function (r) {
        if (r.url.indexOf('chat.googleapis.com') !== -1) {
          google.chatTokens.push(r.headers.Authorization);
          if (r.url.indexOf('findDirectMessage') !== -1) return reply(200, { name: 'spaces/DM1' });
          return reply(200, { name: 'spaces/DM1/messages/1' });
        }
        google.staffTries++;
        if (google.webhookDown) return reply(500, {});
        google.staffPosts.push(JSON.parse(r.payload).text);
        return reply(200, {});
      });
    },
  },
});
Object.assign(h.context.Utilities, {
  getUuid: (() => { let n = 0; return () => 'uuid-' + (++n); })(),
  base64DecodeWebSafe: (s) => Array.from(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
  newBlob: (bytes) => ({ getDataAsString: () => Buffer.from(bytes).toString('utf8') }),
});

h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs',
  'Profile.gs', 'Roster.gs', 'StaffAdmin.gs', 'Notify.gs', 'DmStatus.gs', 'DmSender.gs']);
// code.js（requireStaff_ など）は最後に読み、ハーネスの本人（setUser）と公開用の URL を使い続ける
const keepUser_ = { getCurrentUser_: h.context.getCurrentUser_, getAppUrl_: h.context.getAppUrl_, getPublicAppUrl_: h.context.getPublicAppUrl_ };
h.load(['code.js', 'Timetable.gs']);
Object.assign(h.context, keepUser_);
const G = h.G;

const P = (k, v) => { h.props[k] = v; };
function resetProps() {
  ['DM_OAUTH_CLIENT_ID', 'DM_OAUTH_CLIENT_SECRET', 'DM_REFRESH_TOKEN', 'DM_SENDER_EMAIL', 'DM_SENDER_BROKEN'].forEach((k) => P(k, ''));
  h.cache.clear();
  google.calls = []; google.chatTokens = []; google.staffPosts = []; google.staffTries = 0;
  google.onRefresh = null; google.webhookDown = false; google.revokeReply = { code: 200, json: {} };
}
const refreshCalls = () => google.calls.filter((c) => c.payload && c.payload.grant_type === 'refresh_token').length;
const throwsMsg = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

h.section('1) 鍵がまだ無いあいだは、今まで通りデプロイした人の鍵で送る');
resetProps();
h.check(G.chatApiToken_() === 'deployer-token', '★鍵が無ければ ScriptApp.getOAuthToken（デプロイした人）');
h.check(google.calls.length === 0, 'Google のトークンの窓口には問い合わせない');

h.section('2) 鍵があれば、支援室アカウントの鍵で送る（作った鍵は使い回す）');
resetProps();
P('DM_OAUTH_CLIENT_ID', 'cid'); P('DM_OAUTH_CLIENT_SECRET', 'secret'); P('DM_REFRESH_TOKEN', 'refresh-1');
google.refreshReply = { code: 200, json: { access_token: 'shien-access', expires_in: 3599 } };
h.check(G.chatApiToken_() === 'shien-access', '★鍵から作った鍵（支援室アカウント）を使う');
const rc = google.calls[0];
h.check(!!rc && rc.payload.refresh_token === 'refresh-1' && rc.payload.client_id === 'cid' && rc.payload.client_secret === 'secret',
  '鍵・クライアント ID・シークレットを渡して作る');
h.check(G.chatApiToken_() === 'shien-access' && refreshCalls() === 1, '★2回目はキャッシュを使い、Google に聞き直さない');
h.check(Number(h.cache.get('dmAccessToken') ? [...h.cache.entries()].filter(([k]) => k === 'dmAccessToken')[0][1].ttl : 0) <= 3599 - 300,
  '使い回すのは期限の5分前まで');
// 実際の送信（sendDms_ → chatApiFetchAll_）で、支援室の鍵が使われる
h.add('contacts', { staff_id: 'S1', account: 'Y000001', phone: '090-0000-0001', confirmed_at: '2026-11-01' });
const sent = G.sendDms_([{ key: 'S1', text: 'テスト' }]);
h.check(sent.S1 && sent.S1.sent === true, 'DM を送れる');
h.check(google.chatTokens.length > 0 && google.chatTokens.every((t) => t === 'Bearer shien-access'),
  '★Chat API にはすべて支援室アカウントの鍵を付ける（デプロイした人の鍵は使わない）');

h.section('3) 鍵が切れたら DM を送らず、職員スペースへ知らせる（6時間に1回まで）');
resetProps();
P('DM_OAUTH_CLIENT_ID', 'cid'); P('DM_OAUTH_CLIENT_SECRET', 'secret'); P('DM_REFRESH_TOKEN', 'refresh-1');
google.refreshReply = { code: 400, json: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } };
let msg = throwsMsg(() => G.chatApiToken_());
h.check(/許可が切れている/.test(msg), '★鍵が切れたら例外にする（デプロイした人の鍵で送り直さない）');
h.check(!!h.props.DM_SENDER_BROKEN && /invalid_grant/.test(h.props.DM_SENDER_BROKEN), '切れたことと理由を覚える');
h.check(google.staffPosts.length === 1 && /DM を送れていません/.test(google.staffPosts[0]) && /page=roster/.test(google.staffPosts[0]),
  '★職員スペースへ、名簿へのリンク付きで知らせる');
msg = throwsMsg(() => G.chatApiToken_());
h.check(/許可が切れている/.test(msg) && refreshCalls() === 1, '切れたあとは Google に聞き直さない');
h.check(google.staffPosts.length === 1, '★知らせは6時間に1回まで（続けて送らない）');
google.chatTokens = [];
const sent2 = G.sendDms_([{ key: 'S1', text: 'テスト' }]);
h.check(sent2.S1.sent === false && /許可が切れている/.test(sent2.S1.reason), '★DM は送らず、理由を返す（欠員の知らせに氏名と電話が出る）');
h.check(google.chatTokens.length === 0, 'Chat API は呼ばない');
h.check(google.chatTokens.indexOf('Bearer deployer-token') === -1, 'デプロイした人の鍵でも送らない');

h.section('4) 一時的な失敗では、切れた扱いにしない');
resetProps();
P('DM_OAUTH_CLIENT_ID', 'cid'); P('DM_OAUTH_CLIENT_SECRET', 'secret'); P('DM_REFRESH_TOKEN', 'refresh-1');
google.refreshReply = { code: 503, json: { error: 'backend_error' } };
msg = throwsMsg(() => G.chatApiToken_());
h.check(/作れませんでした/.test(msg) && !h.props.DM_SENDER_BROKEN, '★Google 側の不調（503）は切れた扱いにしない');
h.check(google.staffPosts.length === 0, '職員へ「許可し直して」とは知らせない');
google.refreshReply = { code: 200, json: { access_token: 'shien-access-2', expires_in: 3600 } };
h.check(G.chatApiToken_() === 'shien-access-2', '次の機会には作れる');

h.section('4b) 鍵の作り直しを待っているあいだに許可し直されても、新しい鍵を止めない（PR #89 のレビュー）');
resetProps();
P('DM_OAUTH_CLIENT_ID', 'cid'); P('DM_OAUTH_CLIENT_SECRET', 'secret'); P('DM_REFRESH_TOKEN', 'old-refresh');
// 古い鍵の作り直しの途中で、名簿から許可し直された（新しい鍵が入り、新しい鍵から作った鍵もキャッシュに入る）
google.onRefresh = function () {
  P('DM_REFRESH_TOKEN', 'new-refresh');
  h.cache.set('dmAccessToken', { value: 'new-access', ttl: 3000 });
};
google.refreshReply = { code: 400, json: { error: 'invalid_grant' } };
h.check(G.chatApiToken_() === 'new-access', '★古い鍵の invalid_grant では止めず、新しい鍵で送る');
h.check(!h.props.DM_SENDER_BROKEN, '★新しい鍵を「切れた」にしない');
h.check(google.staffPosts.length === 0, '「許可し直して」とは知らせない');
// 古い鍵の作り直しが成功して返ってきても、古い鍵から作った鍵をキャッシュに入れない
resetProps();
P('DM_OAUTH_CLIENT_ID', 'cid'); P('DM_OAUTH_CLIENT_SECRET', 'secret'); P('DM_REFRESH_TOKEN', 'old-refresh');
let refreshN = 0;
google.onRefresh = function () { P('DM_REFRESH_TOKEN', 'new-refresh'); };
google.refreshReply = { code: 200, json: { access_token: 'from-old', expires_in: 3600 } };
const origFetch = h.context.UrlFetchApp.fetch;
h.context.UrlFetchApp.fetch = function (url, o) {
  if (o.payload && o.payload.grant_type === 'refresh_token' && ++refreshN === 2) {
    google.refreshReply = { code: 200, json: { access_token: 'from-new', expires_in: 3600 } };
  }
  return origFetch(url, o);
};
h.check(G.chatApiToken_() === 'from-new', '★古い鍵から作った鍵は使わず、新しい鍵で作り直す');
h.check((h.cache.get('dmAccessToken') || {}).value === 'from-new', '古い鍵から作った鍵をキャッシュに残さない');
h.check(google.calls.filter((c) => c.payload && c.payload.grant_type === 'refresh_token').map((c) => c.payload.refresh_token).join(',') === 'old-refresh,new-refresh',
  '作り直しは新しい鍵で1回だけやり直す');
h.context.UrlFetchApp.fetch = origFetch;

h.section('4c) 職員への知らせが届かなかったら、6時間止めずに次の機会に送り直す（PR #89 のレビュー）');
resetProps();
P('DM_OAUTH_CLIENT_ID', 'cid'); P('DM_OAUTH_CLIENT_SECRET', 'secret'); P('DM_REFRESH_TOKEN', 'refresh-1');
google.refreshReply = { code: 400, json: { error: 'invalid_grant' } };
google.webhookDown = true;
throwsMsg(() => G.chatApiToken_());
h.check(google.staffTries === 1 && !h.cache.has('dmSenderAlert'), '★届かなかったときは、6時間の止めを入れない');
google.webhookDown = false;
throwsMsg(() => G.chatApiToken_());
h.check(google.staffTries === 2 && google.staffPosts.length === 1, '★次の機会に送り直して届く');
h.check(h.cache.has('dmSenderAlert'), '届いたら6時間止める');
throwsMsg(() => G.chatApiToken_());
h.check(google.staffTries === 2, '届いたあとは続けて送らない');

// 画面とトリガーが同時に来たとき：だれかが送っている最中なら送らない（PR #89 の再レビュー）
resetProps();
P('DM_OAUTH_CLIENT_ID', 'cid'); P('DM_OAUTH_CLIENT_SECRET', 'secret'); P('DM_REFRESH_TOKEN', 'refresh-1');
P('DM_SENDER_BROKEN', '{"at":"2026-12-04 10:00","reason":"invalid_grant"}');
h.cache.set('dmSenderAlert', { value: 'sending', ttl: 120 });   // ほかの実行が送っている最中
throwsMsg(() => G.chatApiToken_());
h.check(google.staffTries === 0, '★ほかの実行が送っている最中なら、重ねて送らない（並んだ数だけ届かない）');
h.cache.delete('dmSenderAlert');
throwsMsg(() => G.chatApiToken_());
h.check(google.staffTries === 1 && (h.cache.get('dmSenderAlert') || {}).value === '1', '送る前に印を置き、届いたら6時間の止めに替える');

h.section('5) 名簿の「DM の送り主」（職員だけ）');
// 戻り先は公開用の /exec（2026-12-04 に usercallback から替えた）
const EXEC = 'https://script.google.com/a/macros/example.ac.jp/s/DEPLOYID/exec';
let publicUrl = '';
h.context.getPublicAppUrl_ = () => publicUrl;
resetProps();
h.deployerEmail = 'dev@mail.ryukoku.ac.jp';
h.setUser({ staff_id: 'S1', name: '学生', role: '学生', email: 's1@mail.ryukoku.ac.jp' });
h.check(/職員/.test(throwsMsg(() => G.getDmSenderStatus())), '学生は見られない');
h.check(/職員/.test(throwsMsg(() => G.forgetDmSender())), '学生は外せない');
h.setUser({ staff_id: 'T1', name: '職員', role: '職員', email: 'staff@example.ac.jp' });
let st = G.getDmSenderStatus();
h.check(st.mode === 'deployer' && st.deployer === 'dev@mail.ryukoku.ac.jp' && st.ready === false && st.authUrl === '',
  '鍵も Cloud の設定も無いとき：デプロイした人から届く・許可のリンクは出さない');
P('DM_OAUTH_CLIENT_ID', 'cid'); P('DM_OAUTH_CLIENT_SECRET', 'secret');
st = G.getDmSenderStatus();
h.check(st.ready === false && st.authUrl === '', '★/exec がまだ一度も開かれていない（戻り先が分からない）うちは、許可のリンクを出さない');
publicUrl = EXEC;
st = G.getDmSenderStatus();
h.check(st.redirectUri === EXEC, '★戻り先は公開用の /exec（名簿に出して Cloud に登録してもらう）');
const u = new URL(st.authUrl);
h.check(st.ready && u.origin + u.pathname === 'https://accounts.google.com/o/oauth2/v2/auth', 'Cloud の設定があれば許可のリンクを出す');
h.check(u.searchParams.get('client_id') === 'cid' && u.searchParams.get('redirect_uri') === EXEC &&
  u.searchParams.get('access_type') === 'offline' && /consent/.test(u.searchParams.get('prompt')) && /select_account/.test(u.searchParams.get('prompt')),
  '★長く使える鍵をもらう設定（/exec に戻る・offline・毎回同意とアカウントの選択）');
h.check(ALL_SCOPES.split(' ').slice(0, 4).every((s) => u.searchParams.get('scope').split(' ').indexOf(s) !== -1),
  'Chat の4つの権限を求める');
const state1 = u.searchParams.get('state');
h.check(/^dmauth-/.test(state1) && h.cache.has('dmAuthNonce:' + state1.slice(7)) &&
  h.cache.get('dmAuthNonce:' + state1.slice(7)).ttl === 1800, '合言葉（state）は dmauth- で始まり、30分有効');
{
  const saved = JSON.parse(h.cache.get('dmAuthNonce:' + state1.slice(7)).value);
  h.check(saved.by === 'T1' && saved.redirect === EXEC, '★合言葉に、リンクを作った職員と戻り先を覚える');
}

h.section('6) 許可の戻り（/exec の doGet）：職員が、許可のリンクから戻ったときだけ鍵を保存する');
const staffUser = { staff_id: 'T1', name: '職員', role: '職員', email: 'shien@example.ac.jp' };
const otherStaff = { staff_id: 'T2', name: '別の職員', role: '職員', email: 'other@example.ac.jp' };
const ret = (params, user) => G.handleDmAuthReturn_(params, user);
google.codeReply = { code: 200, json: { access_token: 'a1', refresh_token: 'r-new', expires_in: 3599, scope: ALL_SCOPES, id_token: idToken('shien@example.ac.jp') } };
h.check(G.isDmAuthReturn_({ state: state1, code: 'c' }) && !G.isDmAuthReturn_({ page: 'home' }) && !G.isDmAuthReturn_({ state: 'other' }),
  'state が dmauth- で始まるときだけ、許可の戻りとして扱う');
let out = ret({ state: state1, code: 'c' }, { staff_id: 'S1', name: '学生', role: '学生' });
h.check(/許可できませんでした/.test(out.html) && !h.props.DM_REFRESH_TOKEN, '★職員でなければ保存しない');
h.check(/^https:\/\/.+\.png$/.test(out.favicon || ''), '許可のあとの画面にも、タブのアイコンを付ける（PR #128 のレビュー）');
out = ret({ state: state1, code: 'c' }, null);
h.check(/許可できませんでした/.test(out.html) && !h.props.DM_REFRESH_TOKEN, '名簿に無いアカウントでも保存しない');
out = ret({ state: 'dmauth-wrong', code: 'c' }, staffUser);
h.check(/許可できませんでした/.test(out.html) && !h.props.DM_REFRESH_TOKEN, '★合言葉が違えば保存しない');
// 権限のチェックを外して許可された
google.codeReply = { code: 200, json: { access_token: 'a1', refresh_token: 'r-new', expires_in: 3599,
  scope: 'openid https://www.googleapis.com/auth/chat.messages.create', id_token: idToken('shien@example.ac.jp') } };
out = ret({ state: state1, code: 'c' }, staffUser);
h.check(/チェックが外れて/.test(out.html) && !h.props.DM_REFRESH_TOKEN, '★Chat の権限が足りなければ保存しない');
out = ret({ state: state1, code: 'c' }, staffUser);
h.check(/期限|使われて/.test(out.html), '合言葉は1回だけ使える');
// Google の画面で「許可しない」を押した
const state2 = new URL(G.getDmSenderStatus().authUrl).searchParams.get('state');
out = ret({ state: state2, error: 'access_denied' }, staffUser);
h.check(/取り消されました/.test(out.html) && /access_denied/.test(out.html) && !h.props.DM_REFRESH_TOKEN, 'Google の画面で断ったら保存しない');
// リンクを作った職員と、戻ってきたアカウントが違う（途中で Google のログインが別の職員に替わった）
const stateOther = new URL(G.getDmSenderStatus().authUrl).searchParams.get('state');
out = ret({ state: stateOther, code: 'c' }, otherStaff);
h.check(/アカウントが違います/.test(out.html) && !h.props.DM_REFRESH_TOKEN, '★リンクを作った職員でなければ保存しない（PR #90 のレビュー）');
h.check(!h.cache.has('dmAuthNonce:' + stateOther.slice(7)), '使われた合言葉は、別の職員の戻りでも消える（もう使えない）');
// 同じ戻りが2つ同時に来た：確かめて消すのはロックの中なので、通るのは1つだけ
{
  const stateTwice = new URL(G.getDmSenderStatus().authUrl).searchParams.get('state');
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'src', 'DmSender.gs'), 'utf8');
  const fn = src.slice(src.indexOf('function handleDmAuthReturn_('));
  const iLock = fn.indexOf('withLock_('), iGet = fn.indexOf('cache.get(nonceKey)'), iRemove = fn.indexOf('cache.remove(nonceKey)');
  h.check(iLock !== -1 && iLock < iGet && iGet < iRemove && fn.indexOf('});', iLock) > iRemove,
    '★合言葉を確かめて消すのは、1つのロックの中（同時の戻りで2回通らない・PR #90 のレビュー）');
  h.cache.delete('dmAuthNonce:' + stateTwice.slice(7));
}
// 正しく許可（途中で APP_URL が別のデプロイの URL に替わっても、作ったときの戻り先で受け取る）
const state3 = new URL(G.getDmSenderStatus().authUrl).searchParams.get('state');
publicUrl = 'https://script.google.com/a/macros/example.ac.jp/s/OTHERDEPLOY/exec';
P('DM_SENDER_BROKEN', '{"at":"2026-12-01 10:00","reason":"invalid_grant"}');
h.cache.set('dmSenderAlert', { value: '1', ttl: 21600 });
google.codeReply = { code: 200, json: { access_token: 'a1', refresh_token: 'r-new', expires_in: 3599, scope: ALL_SCOPES, id_token: idToken('shien@example.ac.jp') } };
out = ret({ state: state3, code: 'c' }, staffUser);
h.check(/許可できました/.test(out.html) && /shien@example\.ac\.jp/.test(out.html), '★許可できたら、送り主のアカウントを出す');
h.check(/\?page=roster/.test(out.html) && /target="_top"/.test(out.html), '名簿の画面へ戻るリンクを出す');
h.check(h.props.DM_REFRESH_TOKEN === 'r-new' && h.props.DM_SENDER_EMAIL === 'shien@example.ac.jp', '鍵と送り主を保存する');
h.check(!h.props.DM_SENDER_BROKEN && !h.cache.has('dmSenderAlert'), '★許可し直したら「切れた」を消し、次に切れたらすぐ知らせられるようにする');
const codeCall = google.calls.filter((c) => c.payload && c.payload.grant_type === 'authorization_code').pop();
h.check(codeCall.payload.redirect_uri === EXEC, '★鍵の受け取りには、リンクを作ったときの戻り先を渡す（途中で APP_URL が替わっても合う・PR #90 のレビュー）');
publicUrl = EXEC;
h.check(G.chatApiToken_() === 'a1', '受け取った鍵をすぐ使える');
// 送り主が名簿で何かを返す。支援室アカウントも学生も @mail.ryukoku.ac.jp なので、メールの形では見分けられない
// （2026-12-07、支援室アカウントで許可したのに「学生のアカウントのようです」と出た）
{
  const vm = require('vm');
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'src', 'code.js'), 'utf8');
  const start = src.indexOf('function lookupIdentity_(');
  vm.runInContext(src.slice(start, src.indexOf('\n}\n', start) + 3), h.context);   // 本物の本人の引き方
  h.add('staffs', { staff_id: 'T9', name: '支援室', role: '職員', skills: '' });
  h.add('contacts', { staff_id: 'T9', account: 'SHIEN', phone: '', confirmed_at: '2026-11-01' });
  h.add('staffs', { staff_id: 'S9', name: '学生九', role: '学生', skills: '' });
  h.add('contacts', { staff_id: 'S9', account: 'Y000009', phone: '', confirmed_at: '2026-11-01' });
  const roleOf = (email) => { P('DM_SENDER_EMAIL', email); return G.getDmSenderStatus().senderRole; };
  h.check(roleOf('shien@mail.ryukoku.ac.jp') === '職員', '★名簿で職員のアカウントなら「職員」（大学のドメインでも学生扱いしない）');
  h.check(roleOf('y000009@mail.ryukoku.ac.jp') === '学生', '★名簿で学生のアカウントなら「学生」');
  h.check(roleOf('nobody@mail.ryukoku.ac.jp') === '' && roleOf('x@gmail.com') === '', '名簿に無ければ空');
  const keep = h.context.lookupIdentity_;
  h.context.lookupIdentity_ = () => { throw new Error('読めない'); };
  h.check(roleOf('shien@mail.ryukoku.ac.jp') === null && G.getDmSenderStatus().mode === 'key',
    '★名簿が読めなければ null（「名簿に無い」の空と分ける・PR #106 のレビュー）。欄は出す');
  h.context.lookupIdentity_ = keep;
  P('DM_SENDER_EMAIL', 'shien@example.ac.jp');
}
// doGet が、画面を選ぶ前に許可の戻りを受ける
{
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'src', 'code.js'), 'utf8');
  const body = src.slice(src.indexOf('function doGet('));
  const iRet = body.indexOf('isDmAuthReturn_(params)'), iSignup = body.indexOf('SIGNUP_PAGE'), iUser = body.indexOf('getCurrentUser_()');
  h.check(iRet > iUser && iRet < iSignup, '★doGet は、本人を確かめたあと・画面を選ぶ前に、許可の戻りを受ける');
}

h.section('7) 許可を外す：鍵を消し、デプロイした人から送る形に戻す');
h.setUser({ staff_id: 'T1', name: '職員', role: '職員', email: 'staff@example.ac.jp' });
st = G.forgetDmSender();
h.check(!h.props.DM_REFRESH_TOKEN && !h.props.DM_SENDER_EMAIL && st.mode === 'deployer', '★鍵と送り主を消す');
h.check(google.calls.some((c) => /revoke/.test(c.url) && c.payload.token === 'r-new'), 'Google 側でも鍵を無効にする');
h.check(st.revoke === 'ok', 'Google 側で無効にできたことを返す');
h.check(G.chatApiToken_() === 'deployer-token', '★これからはデプロイした人の鍵で送る');
// Google 側の取り消しに失敗したとき（PR #89 のレビュー）
P('DM_REFRESH_TOKEN', 'r-x'); P('DM_SENDER_EMAIL', 'shien@example.ac.jp');
google.revokeReply = { code: 503, json: { error: 'backend_error' } };
st = G.forgetDmSender();
h.check(st.revoke === 'failed' && /503/.test(st.revokeError), '★Google 側で無効にできなかったら、そう返す（成功したように見せない）');
h.check(!h.props.DM_REFRESH_TOKEN && st.mode === 'deployer', 'このシステムでは使わなくする（外したいという操作を優先）');
P('DM_REFRESH_TOKEN', 'r-y');
google.revokeReply = 'throw';
st = G.forgetDmSender();
h.check(st.revoke === 'failed' && /通信できません/.test(st.revokeError), '通信ごと失敗したときも、そう返す');
P('DM_REFRESH_TOKEN', 'r-z');
google.revokeReply = { code: 400, json: { error: 'invalid_token' } };
st = G.forgetDmSender();
h.check(st.revoke === 'ok', '鍵がもう使えなかった（invalid_token）ときは、取り消すものが無いので成功と同じ');
google.revokeReply = { code: 200, json: {} };
st = G.forgetDmSender();
h.check(st.revoke === 'none', '鍵が無かったら none');
// 取り消しを待っているあいだに、別のタブで許可し直された（PR #89 の再レビュー）
P('DM_REFRESH_TOKEN', 'r-old'); P('DM_SENDER_EMAIL', 'old@example.ac.jp');
const fetch0 = h.context.UrlFetchApp.fetch;
h.context.UrlFetchApp.fetch = function (url, o) {
  if (/revoke/.test(url)) { P('DM_REFRESH_TOKEN', 'r-again'); P('DM_SENDER_EMAIL', 'shien@example.ac.jp'); }
  return fetch0(url, o);
};
st = G.forgetDmSender();
h.context.UrlFetchApp.fetch = fetch0;
h.check(st.superseded === true && h.props.DM_REFRESH_TOKEN === 'r-again' && h.props.DM_SENDER_EMAIL === 'shien@example.ac.jp' && st.mode === 'key',
  '★外している途中で許可し直されたら、新しい鍵と送り主は消さない');

h.section('8) 名簿の欄の出し分け');
{
  // 公開デモ・ヘルプの撮影の「許可済み」の例（render.js）は、支援室アカウント（職員）として出す（PR #106 のレビュー）
  const renderSrc = fs.readFileSync(require('path').join(__dirname, 'help-shots', 'render.js'), 'utf8');
  const stub = renderSrc.slice(renderSrc.indexOf("tryPut('getDmSenderStatus'"));
  h.check(/senderRole: '職員'/.test(stub.slice(0, stub.indexOf('});'))), '★デモの許可済みの例は、送り主を名簿の職員として返す（注意が出ない）');
  const { loadPage } = require('./page-vm');
  const p = loadPage('roster', { globals: { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} } });
  const show = (s) => { p.ctx.SENDER = s; p.ctx.renderSender(); return p.el('sender').innerHTML; };
  h.check(/<details class="card sender" id="senderCard">/.test(fs.readFileSync(require('path').join(__dirname, '..', 'src', 'roster.html'), 'utf8')),
    '欄は閉じた状態で始める（許可済みのときに一瞬開いて閉じない）');
  let html = show({ mode: 'deployer', deployer: 'dev@x', ready: false, redirectUri: 'https://script.google.com/macros/d/ID/usercallback' });
  h.check(p.el('senderCard').open === true, 'まだ許可していなければ欄を開いて出す');
  h.check(/dev@x/.test(html) && /usercallback/.test(html) && !/許可する<\/a>/.test(html), 'Cloud の設定がまだ：戻り先の URL を出し、許可のボタンは出さない');
  html = show({ mode: 'deployer', deployer: 'dev@x', ready: true, authUrl: 'https://accounts.google.com/x' });
  h.check(/支援室アカウントで許可する/.test(html) && /target="_blank"/.test(html), '設定済み：許可のボタン（別のタブ）');
  html = show({ mode: 'key', sender: 'shien@mail.ryukoku.ac.jp', senderRole: '職員', ready: true, authUrl: 'https://accounts.google.com/x' });
  h.check(p.el('senderCard').open === false && !/notice/.test(html),
    '★許可済み・送り主が名簿で職員：欄は閉じておく。大学のドメインでも注意は出さない（2026-12-07 に支援室アカウントで「学生のよう」と出た）');
  h.check(/shien@mail\.ryukoku\.ac\.jp/.test(p.el('senderBrief').textContent) && /shien@mail\.ryukoku\.ac\.jp/.test(html) && /許可を外す/.test(html),
    '★閉じていても見出しに送り主を出し、開けば「許可を外す」を押せる（別の職員で許可されたときに直せる・PR #106 のレビュー）');
  html = show({ mode: 'key', sender: 'y000001@mail.ryukoku.ac.jp', senderRole: '学生', ready: true, authUrl: 'x' });
  h.check(p.el('senderCard').open === true && /名簿の職員のアカウントではありません/.test(html) && /許可を外す/.test(html),
    '★名簿で学生のアカウントで許可されていたら、欄を出して注意する');
  html = show({ mode: 'key', sender: 'someone@example.com', senderRole: '', ready: true, authUrl: 'x' });
  h.check(p.el('senderCard').open === true && /名簿の職員のアカウントではありません/.test(html), '名簿に無いアカウントでも同じ注意を出す');
  html = show({ mode: 'key', sender: 'shien@mail.ryukoku.ac.jp', senderRole: null, ready: true, authUrl: 'x' });
  h.check(p.el('senderCard').open === true && /確かめられませんでした/.test(html) && !/notice warn/.test(html),
    '★名簿が読めなかったときは「職員でない」と言わず、確かめ直すよう出す（PR #106 のレビュー）');
  html = show({ mode: 'broken', sender: 's@x', brokenAt: '2026-12-01 10:00', brokenReason: 'invalid_grant', ready: true, authUrl: 'x' });
  h.check(/許可が切れています/.test(html) && /送っていません/.test(html) && /許可し直す/.test(html), '★切れた：赤い知らせと「許可し直す」');
  // 「許可を外す」で Google 側の取り消しに失敗したら、手で取り消す方法を案内する
  const asked = [];
  p.ctx.askConfirm = function (o, cb) { cb(true); };
  p.ctx.showNotice = function (o) { asked.push(o); };
  p.ctx.forgetSender(p.el('fbtn'));
  const i = p.calls.findIndex((c) => c.name === 'forgetDmSender');
  p.reply(i, { mode: 'deployer', deployer: 'dev@x', ready: true, authUrl: 'x', revoke: 'failed', revokeError: 'HTTP 503' });
  h.check(asked.length === 1 && /取り消しはできませんでした/.test(asked[0].title) && /サードパーティ/.test(asked[0].message) && /503/.test(asked[0].message),
    '★Google 側の取り消しに失敗したら、Google アカウントから手で取り消すよう案内する');
  p.ctx.forgetSender(p.el('fbtn2'));
  p.reply(p.calls.length - 1, { mode: 'deployer', deployer: 'dev@x', ready: true, authUrl: 'x', revoke: 'ok' });
  h.check(asked.length === 1, '取り消せたときは案内を出さない');
  p.ctx.forgetSender(p.el('fbtn3'));
  p.reply(p.calls.length - 1, { mode: 'key', sender: 'shien@example.ac.jp', ready: true, authUrl: 'x', revoke: 'ok', superseded: true });
  h.check(asked.length === 2 && /外していません/.test(asked[1].title) && /shien@example\.ac\.jp/.test(asked[1].message),
    '★外している途中で許可し直されていたら、外していないと知らせる');
}

h.section('9) id_token からメールを取り出す');
h.check(G.dmEmailOfIdToken_(idToken('a@b.jp')) === 'a@b.jp', '取り出せる');
h.check(G.dmEmailOfIdToken_('') === '' && G.dmEmailOfIdToken_('x.y.z') === '', '壊れていたら空');

process.exitCode = h.report();
