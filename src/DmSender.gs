/**
 * 学生への DM の送り主（issue #75）
 *
 * Web アプリは「デプロイした人として実行」なので、何もしなければ DM は**最後にデプロイを更新した人**から、
 * トリガーからの DM は**トリガーを入れた人**から届く。だれがデプロイしても支援室アカウントから届くよう、
 * 支援室アカウントの鍵（OAuth のリフレッシュトークン）をスクリプトのプロパティに持ち、DM はその鍵で送る。
 *
 *  - 鍵が**まだ無い**あいだ（許可を一度も押していない）は、今まで通りデプロイした人の鍵で送る（ScriptApp.getOAuthToken）
 *  - 鍵が**切れた**ら DM は送らない（デプロイした人の個人のアカウントから届かないように）。職員スペースへ
 *    「許可し直してください」と名簿へのリンク付きで知らせる（6時間に1回まで）。送れなかった学生は、今まで通り
 *    職員スペースへの知らせに氏名と電話番号が出る
 *  - 鍵から1時間ほど使える鍵（アクセストークン）を作り、スクリプトのキャッシュで使い回す（Google への問い合わせは1時間に1回ほど）
 *  - Google のライブラリ（OAuth2 for Apps Script）は使わない。許可・鍵の受け取り・作り直しの3つだけなので自分で書く
 *    （マニフェストに依存を足さない・外部のコードの版を追わなくてよい）
 *
 * 最初に1回だけ要るもの（手順は docs/guides/dm-sender.md）：
 *  - Cloud のプロジェクト（GAS にひも付けたもの・Chat API を有効にしたもの）で OAuth クライアント ID（ウェブアプリケーション）を作る。
 *    承認済みのリダイレクト URI は dmSenderRedirectUri_()＝公開用の /exec の URL（名簿の画面にも出す）
 *  - クライアント ID とシークレットをスクリプトのプロパティ DM_OAUTH_CLIENT_ID / DM_OAUTH_CLIENT_SECRET に入れる
 *  - 名簿の画面で、支援室アカウントで「許可する」を押す
 *
 * 公開関数（google.script.run から呼ぶ・職員だけ）:
 *  - getDmSenderStatus() … 名簿の「DM の送り主」の欄
 *  - forgetDmSender()    … 鍵を消して、デプロイした人から送る形に戻す
 * 許可の戻り先は **公開用の /exec**（doGet → handleDmAuthReturn_）。デプロイした人として動くので、
 * 開いた人ごとの GAS の許可に左右されない。以前は GAS の usercallback（/macros/d/<ID>/usercallback）に戻していたが、
 * 本番では Chat の権限を許可したあと「この操作を実行するには承認が必要です」で止まった（2026-12-04・支援室アカウントだけの PC でも同じ）
 */

const DM_PROP = {
  CLIENT_ID: 'DM_OAUTH_CLIENT_ID',
  CLIENT_SECRET: 'DM_OAUTH_CLIENT_SECRET',
  REFRESH_TOKEN: 'DM_REFRESH_TOKEN',     // 支援室アカウントの鍵（長く使える）
  SENDER_EMAIL: 'DM_SENDER_EMAIL',       // 許可したアカウント（名簿に出す）
  BROKEN: 'DM_SENDER_BROKEN',            // 鍵が切れたとき：JSON {at, reason}
};
const DM_TOKEN_URL_ = 'https://oauth2.googleapis.com/token';
const DM_AUTH_URL_ = 'https://accounts.google.com/o/oauth2/v2/auth';
const DM_REVOKE_URL_ = 'https://oauth2.googleapis.com/revoke';
const DM_ACCESS_CACHE_KEY_ = 'dmAccessToken';
const DM_ALERT_CACHE_KEY_ = 'dmSenderAlert';
const DM_ALERT_EVERY_SEC_ = 21600;         // 鍵が切れた知らせは6時間に1回まで
const DM_AUTH_TIMEOUT_SEC_ = 1800;         // 許可のリンクは30分有効
const DM_AUTH_STATE_PREFIX_ = 'dmauth-';   // /exec に戻ってきたとき、許可の戻りだと見分ける印（state の頭）
// 鍵で使う権限。sendDms_（探す・作る・送る）と dmStatesOf_（参加者の状態）で使うもの＋許可したアカウントを知るための email
const DM_SCOPES_ = [
  'https://www.googleapis.com/auth/chat.spaces.create',
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.messages.create',
  'https://www.googleapis.com/auth/chat.memberships.readonly',
];
const DM_KEY_BROKEN_MSG_ = '支援室アカウントの許可が切れているため送っていません（名簿で許可し直す）';

function dmEscape_(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function dmProps_() { return PropertiesService.getScriptProperties(); }
function dmProp_(k) { return String(dmProps_().getProperty(k) || '').trim(); }

/** 許可のあとの戻り先＝公開用の /exec（getPublicAppUrl_）。/exec がまだ一度も開かれていなければ空（許可のリンクを出さない） */
function dmSenderRedirectUri_() {
  const url = getPublicAppUrl_();
  return isExecUrl_(url) ? url : '';
}

function dmBrokenInfo_() {
  const raw = dmProp_(DM_PROP.BROKEN);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return { at: '', reason: raw }; }
}

/**
 * Chat API を呼ぶ鍵（chatApiFetchAll_ が使う）。
 * 支援室アカウントの鍵が無ければ、デプロイした人（トリガーなら入れた人）の鍵。切れていたら例外（DM を送らない）。
 *
 * 鍵の作り直しを待っているあいだに、名簿で許可し直される（鍵が替わる）ことがある。古い鍵の返事（invalid_grant など）で
 * 新しい鍵を「切れた」にしたり、古い鍵から作った鍵をキャッシュに入れたりしないよう、返事を書き込む前に
 * ロックの中で「いまの鍵が、作り直しを始めたときの鍵と同じか」を確かめる。替わっていたら新しい鍵でやり直す（PR #89 のレビュー）
 */
function chatApiToken_(retried) {
  const refresh = dmProp_(DM_PROP.REFRESH_TOKEN);
  if (!refresh) return ScriptApp.getOAuthToken();
  if (dmBrokenInfo_()) {
    alertDmSenderBroken_();
    throw new Error(DM_KEY_BROKEN_MSG_);
  }
  const cache = CacheService.getScriptCache();
  const cached = cache.get(DM_ACCESS_CACHE_KEY_);
  if (cached) return cached;

  const res = UrlFetchApp.fetch(DM_TOKEN_URL_, {
    method: 'post',
    payload: {
      client_id: dmProp_(DM_PROP.CLIENT_ID),
      client_secret: dmProp_(DM_PROP.CLIENT_SECRET),
      refresh_token: refresh,
      grant_type: 'refresh_token',
    },
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  var json = {};
  try { json = JSON.parse(res.getContentText() || '{}'); } catch (e) { json = {}; }
  const err = String(json.error || '');
  const ok = code >= 200 && code < 300 && !!json.access_token;
  // 鍵そのものが使えない（取り消された・6か月使っていない・クライアントが消された など）
  const dead = !ok && (err === 'invalid_grant' || err === 'invalid_client' || err === 'unauthorized_client');

  const outcome = withLock_(function () {
    if (dmProp_(DM_PROP.REFRESH_TOKEN) !== refresh) return 'changed';   // 待っているあいだに許可し直された
    if (ok) {
      // 期限の5分前まで使い回す（キャッシュの上限は6時間）
      const ttl = Math.max(60, Math.min(21600, Number(json.expires_in || 3600) - 300));
      cache.put(DM_ACCESS_CACHE_KEY_, json.access_token, ttl);
      if (json.refresh_token) dmProps_().setProperty(DM_PROP.REFRESH_TOKEN, json.refresh_token);
      return 'ok';
    }
    if (dead) {
      dmProps_().setProperty(DM_PROP.BROKEN, JSON.stringify({
        at: Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss').slice(0, 16),
        reason: err + (json.error_description ? '：' + json.error_description : ''),
      }));
      return 'dead';
    }
    return 'temporary';
  });
  if (outcome === 'changed') {
    if (retried) throw new Error('支援室アカウントの鍵が替わったため、作り直せませんでした。もう一度お試しください');
    return chatApiToken_(true);   // 新しい鍵でやり直す（1回だけ）
  }
  if (outcome === 'ok') return json.access_token;
  if (outcome === 'dead') {
    alertDmSenderBroken_();
    throw new Error(DM_KEY_BROKEN_MSG_);
  }
  // 一時的な失敗（Google 側の不調など）。切れた扱いにはしない
  throw new Error('支援室アカウントの鍵を作れませんでした（HTTP ' + code + (err ? '・' + err : '') + '）');
}

/**
 * 鍵が切れたことを職員スペースへ知らせる（6時間に1回まで）。知らせられなくても例外にしない。
 * 6時間止めるのは**届いたときだけ**。届かなかったら次の機会（次の DM・10分ごとのトリガー）にまた送る（PR #89 のレビュー）。
 * 画面とトリガーが同時に来ても1通にするため、送る前にロックの中で「送っている最中」の印を置く（印は2分で消える）
 */
const DM_ALERT_SENDING_SEC_ = 120;
function alertDmSenderBroken_() {
  try {
    const cache = CacheService.getScriptCache();
    const mine = withLock_(function () {
      if (cache.get(DM_ALERT_CACHE_KEY_)) return false;   // 送った（6時間以内）か、だれかが送っている最中
      cache.put(DM_ALERT_CACHE_KEY_, 'sending', DM_ALERT_SENDING_SEC_);
      return true;
    });
    if (!mine) return;
    const info = dmBrokenInfo_() || {};
    const r = postToWebhooks_([{
      key: 'staff', url: getStaffSpaceWebhookOrEmpty_(),
      text: '⚠️ *学生への DM を送れていません*\n' +
        '支援室アカウントの許可が切れています' + (info.reason ? '（' + info.reason + '）' : '') + '。' +
        '許可し直すまで、代行の依頼などの DM は学生に届きません（届かなかった人は、欠員の知らせに氏名と電話番号が出ます）。\n' +
        '名簿の画面の「DM の送り主」で、支援室アカウントで「許可し直す」を押してください。\n' +
        '名簿: ' + appLink_('roster'),
    }]);
    if (r.staff && r.staff.sent) cache.put(DM_ALERT_CACHE_KEY_, '1', DM_ALERT_EVERY_SEC_);
    else cache.remove(DM_ALERT_CACHE_KEY_);   // 届かなかった：次の機会に送り直せるよう印を外す
  } catch (e) {
    try { CacheService.getScriptCache().remove(DM_ALERT_CACHE_KEY_); } catch (e2) { /* 2分で消える */ }
  }
}

/**
 * 支援室アカウントで許可するためのリンク（30分有効・1回だけ使える）。戻り先は /exec。
 * 合言葉（state）には、リンクを作った職員（staff_id）と戻り先の URL を覚えておく（PR #90 のレビュー）：
 * 戻ってきた人が別の職員なら保存しない・鍵の受け取りには作ったときの戻り先をそのまま渡す（途中で APP_URL が変わっても合う）
 * @param {Object} by  リンクを作る職員（requireStaff_ の戻り値）
 */
function dmSenderAuthUrl_(by) {
  const clientId = dmProp_(DM_PROP.CLIENT_ID);
  const redirect = dmSenderRedirectUri_();
  const staffId = String((by && by.staff_id) || '').trim();
  if (!clientId || !dmProp_(DM_PROP.CLIENT_SECRET) || !redirect || !staffId) return '';
  const nonce = Utilities.getUuid();
  CacheService.getScriptCache().put('dmAuthNonce:' + nonce,
    JSON.stringify({ by: staffId, redirect: redirect }), DM_AUTH_TIMEOUT_SEC_);
  const q = {
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: DM_SCOPES_.concat(['openid', 'email']).join(' '),
    access_type: 'offline',            // 長く使える鍵（リフレッシュトークン）をもらう
    prompt: 'consent select_account',  // 毎回アカウントを選ばせ、鍵を必ず出させる
    state: DM_AUTH_STATE_PREFIX_ + nonce,
  };
  return DM_AUTH_URL_ + '?' + Object.keys(q).map(function (k) {
    return k + '=' + encodeURIComponent(q[k]);
  }).join('&');
}

/**
 * 許可したアカウントが名簿で何か。名簿に無ければ ''。名簿が読めなければ null（「名簿に無い」と区別する・PR #106 のレビュー）。
 * 読めなくても欄は出す
 */
function dmSenderRoleOf_(email) {
  try {
    const who = lookupIdentity_(email);
    return who ? String(who.role || '').trim() : '';
  } catch (e) {
    return null;
  }
}

/** 送り主の状態（名簿の「DM の送り主」の欄）。職員だけ */
function getDmSenderStatus() {
  const me = requireStaff_();
  const ready = !!(dmProp_(DM_PROP.CLIENT_ID) && dmProp_(DM_PROP.CLIENT_SECRET) && dmSenderRedirectUri_());
  const hasKey = !!dmProp_(DM_PROP.REFRESH_TOKEN);
  const broken = hasKey ? dmBrokenInfo_() : null;
  const sender = hasKey ? dmProp_(DM_PROP.SENDER_EMAIL) : '';
  return {
    mode: !hasKey ? 'deployer' : (broken ? 'broken' : 'key'),
    sender: sender,
    // 送り主が名簿で何か（'職員' / '学生' / ''＝名簿に無い / null＝名簿が読めなかった）。支援室アカウントも学生も同じ @mail.ryukoku.ac.jp なので、
    // メールの形では見分けられない（2026-12-07、支援室アカウントで許可したのに「学生のアカウントのようです」と出た）
    senderRole: sender ? dmSenderRoleOf_(sender) : '',
    deployer: String(Session.getEffectiveUser().getEmail() || ''),
    brokenAt: broken ? String(broken.at || '') : '',
    brokenReason: broken ? String(broken.reason || '') : '',
    ready: ready,
    authUrl: ready ? dmSenderAuthUrl_(me) : '',
    redirectUri: dmSenderRedirectUri_(),
  };
}

/**
 * 鍵を消して、デプロイした人から送る形に戻す。職員だけ。
 * Google 側でも鍵を無効にする。無効にできなかったときも、このシステムでは使わなくする（外したいという操作を優先）。
 * そのときは revoke: 'failed' を返し、画面で「支援室アカウントの Google アカウントから取り消してください」と案内する（PR #89 のレビュー）。
 * 鍵がもう使えなかった（invalid_token）ときは、取り消すものが無いので成功と同じ扱い。
 * 取り消しを待っているあいだに許可し直されたら、新しい鍵は消さない（superseded: true）。
 * @return {Object} getDmSenderStatus() の中身＋ revoke: 'ok' | 'failed' | 'none'（鍵が無かった）, revokeError, superseded
 */
function forgetDmSender() {
  requireStaff_();
  const refresh = dmProp_(DM_PROP.REFRESH_TOKEN);
  var revoke = 'none', revokeError = '';
  if (refresh) {
    try {
      const r = UrlFetchApp.fetch(DM_REVOKE_URL_, { method: 'post', payload: { token: refresh }, muteHttpExceptions: true });
      const code = r.getResponseCode();
      var body = {};
      try { body = JSON.parse(r.getContentText() || '{}'); } catch (e) { body = {}; }
      if (code === 200 || body.error === 'invalid_token') revoke = 'ok';
      else { revoke = 'failed'; revokeError = 'HTTP ' + code + (body.error ? '・' + body.error : ''); }
    } catch (e) {
      revoke = 'failed'; revokeError = e.message;
    }
  }
  // 取り消しを待っているあいだに別のタブで許可し直されたら、新しい鍵は消さない（PR #89 のレビュー）
  const superseded = withLock_(function () {
    if (dmProp_(DM_PROP.REFRESH_TOKEN) !== refresh) return true;
    const p = dmProps_();
    [DM_PROP.REFRESH_TOKEN, DM_PROP.SENDER_EMAIL, DM_PROP.BROKEN].forEach(function (k) { p.deleteProperty(k); });
    const c = CacheService.getScriptCache();
    c.remove(DM_ACCESS_CACHE_KEY_);
    c.remove(DM_ALERT_CACHE_KEY_);
    return false;
  });
  const st = getDmSenderStatus();
  st.revoke = revoke;
  st.revokeError = revokeError;
  st.superseded = superseded;
  return st;
}

/** /exec に来たのが、許可の戻り（Google の同意画面から）かどうか。doGet が画面を選ぶ前に見る */
function isDmAuthReturn_(params) {
  return String((params && params.state) || '').indexOf(DM_AUTH_STATE_PREFIX_) === 0;
}

/**
 * 許可の戻り（doGet から）。/exec なのでデプロイした人として動く。開いた人が職員で、
 * リンクを作ったときの合言葉（state）が合うときだけ、鍵を受け取って保存する。Chat の権限が足りなければ保存しない。
 * @param {Object} params  e.parameter（code・state・error）
 * @param {Object} user    getCurrentUser_()
 */
function handleDmAuthReturn_(params, user) {
  const p = params || {};
  const back = getPublicAppUrl_() + '?page=roster';
  const page = function (title, body, ok) {
    return HtmlService.createHtmlOutput(
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<div style="font-family:sans-serif;max-width:560px;margin:40px auto;padding:0 16px;line-height:1.7">' +
      '<h2 style="color:' + (ok ? '#1b7a44' : '#b3261e') + '">' + dmEscape_(title) + '</h2>' +
      '<p>' + body + '</p><p><a href="' + dmEscape_(back) + '" target="_top">名簿の画面へ戻る</a></p></div>'
    ).setTitle(title + ' | 支援室シフト管理').setFaviconUrl(FAVICON_URL);   // タブのアイコン（code.js の FAVICON_URL）
  };
  if (!user || String(user.role).trim() !== ROLE_STAFF) {
    return page('許可できませんでした', '職員のアカウントで、名簿の画面の「許可する」から始めてください。', false);
  }
  const cache = CacheService.getScriptCache();
  const nonce = String(p.state).slice(DM_AUTH_STATE_PREFIX_.length);
  const nonceKey = 'dmAuthNonce:' + nonce;
  // 確かめて消すのを1つのロックの中で行う（同じ戻りが2つ同時に来ても、通すのは1つだけ・PR #90 のレビュー）
  const issued = !nonce ? null : withLock_(function () {
    const raw = cache.get(nonceKey);
    if (!raw) return null;
    cache.remove(nonceKey);
    try { return JSON.parse(raw); } catch (e) { return null; }
  });
  if (!issued || !issued.redirect) {
    return page('許可できませんでした', 'リンクの期限（30分）が切れたか、もう使われています。名簿の画面からもう一度始めてください。', false);
  }
  if (String(issued.by) !== String(user.staff_id).trim()) {
    return page('許可できませんでした', '許可のリンクを開いた職員と、戻ってきたときのアカウントが違います。同じアカウントで、名簿の画面からもう一度始めてください。', false);
  }
  if (p.error || !p.code) {
    return page('許可できませんでした', '許可が取り消されました（' + dmEscape_(String(p.error || 'コードがありません')) + '）。', false);
  }

  const res = UrlFetchApp.fetch(DM_TOKEN_URL_, {
    method: 'post',
    payload: {
      code: String(p.code),
      client_id: dmProp_(DM_PROP.CLIENT_ID),
      client_secret: dmProp_(DM_PROP.CLIENT_SECRET),
      redirect_uri: issued.redirect,   // リンクを作ったときと同じ戻り先（Google が一致を求める）
      grant_type: 'authorization_code',
    },
    muteHttpExceptions: true,
  });
  var json = {};
  try { json = JSON.parse(res.getContentText() || '{}'); } catch (e) { json = {}; }
  if (res.getResponseCode() !== 200 || !json.refresh_token) {
    return page('許可できませんでした', 'Google から鍵を受け取れませんでした（' +
      dmEscape_(String(json.error_description || json.error || ('HTTP ' + res.getResponseCode()))) + '）。', false);
  }
  // 権限のチェックを外して許可された（Google の画面では1つずつ外せる）ときは保存しない
  const granted = String(json.scope || '').split(/\s+/);
  const missing = DM_SCOPES_.filter(function (s) { return granted.indexOf(s) === -1; });
  if (missing.length) {
    return page('許可できませんでした', 'Chat の権限のチェックが外れていました。もう一度始め、すべてにチェックを入れて許可してください。', false);
  }
  const email = dmEmailOfIdToken_(json.id_token);
  // 鍵の作り直し（chatApiToken_）と同じロックの中で入れ替える（古い鍵の返事が、新しい鍵の後から書かれないように）
  withLock_(function () {
    const props = dmProps_();
    props.setProperty(DM_PROP.REFRESH_TOKEN, json.refresh_token);
    props.setProperty(DM_PROP.SENDER_EMAIL, email);
    props.deleteProperty(DM_PROP.BROKEN);
    const ttl = Math.max(60, Math.min(21600, Number(json.expires_in || 3600) - 300));
    cache.put(DM_ACCESS_CACHE_KEY_, json.access_token, ttl);
    cache.remove(DM_ALERT_CACHE_KEY_);
  });
  return page('許可できました',
    'これから学生への DM は <b>' + dmEscape_(email || '（アカウントが分かりません）') + '</b> から届きます。' +
    '支援室アカウントでないときは、名簿の画面で「許可を外す」を押し、支援室アカウントで許可し直してください。', true);
}

/** id_token（JWT）の中身からメールアドレスを取り出す。Google から直接受け取ったものなので署名は確かめない */
function dmEmailOfIdToken_(idToken) {
  try {
    const part = String(idToken || '').split('.')[1] || '';
    const json = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(part + '==='.slice((part.length + 3) % 4))).getDataAsString());
    return String(json.email || '');
  } catch (e) {
    return '';
  }
}
