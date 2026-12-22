/**
 * Google Chat 通知
 *
 *  - 職員向けスペース : Incoming Webhook（スクリプトプロパティ CHAT_WEBHOOK_URL）へ POST する
 *  - 学生スタッフ     : 支援室アカウントから Chat API で **DM** を送る（D65・下の「学生への DM」）。
 *                       以前は本人が作った個人スペースの Webhook（contacts.webhook_url）へ送っていた
 *
 * 設計方針：
 *  - 通知の失敗で欠員登録などの主処理を巻き込まない（呼び出し側で try/catch する）
 *  - 送信結果は { 成否・理由 } を集約して返し、職員が状況を把握できるようにする。
 *    DM が送れなかった人は、職員スペースへの通知に氏名と電話番号を添える（D65）
 *  - 外部リクエスト（UrlFetchApp）と Chat API の権限が必要（appsscript.json の oauthScopes）
 */

const PROP_STAFF_WEBHOOK = 'CHAT_WEBHOOK_URL';

// 一括送信（postToWebhooks_）で職員スペース宛を指す予約キー。
// 他の宛先キーは staff_id なので、衝突しない形にしておく。
const STAFF_SPACE_KEY_ = '__staff_space__';

// 通知ステータス（vacancies.notify_status に記録する値）
// ※ '未通知'（未通知の初期値）は Vacancy.gs の NOTIFY_STATUS_PENDING が担う。
//    ファイル読み込み順に依存しないよう、ここでは他ファイルの定数を参照しない。
const NOTIFY_STATUS = {
  DONE: '通知済',
  PARTIAL: '一部通知',
  FAILED: '通知失敗',
};

// ─── 低レベル送信 ────────────────────────────────────────────

/**
 * Webhook URL にテキストメッセージを1件送る。
 * 成功で true。失敗時は例外を投げる（呼び出し側で握りつぶすか判断する）。
 */

function postToWebhook_(webhookUrl, text) {
  if (!webhookUrl) throw new Error('Webhook URL が空です。');
  const res = UrlFetchApp.fetch(webhookUrl, {
    method: 'post',
    contentType: 'application/json; charset=UTF-8',
    payload: JSON.stringify({ text: text }),
    muteHttpExceptions: true, // 失敗時もHTTPコードで判定したいので例外化しない
  });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Chat送信に失敗（HTTP ' + code + '）: ' + res.getContentText());
  }
  return true;
}

/**
 * 複数の Webhook へまとめて送る（UrlFetchApp.fetchAll・backlog 10-10）。
 *
 * 従来は候補1人ずつ postToWebhook_ を直列に呼んでおり、候補人数ぶんの往復が
 * そのまま応答時間に積み上がっていた（先着確定の競合中に最も遅くなる経路）。
 * fetchAll は並列に投げるため、人数が増えてもほぼ一定時間で終わる。
 *
 * URLが空/不正なものは fetchAll に渡さない。1件の不正URLで fetchAll 全体が
 * 例外になり、送れたはずの人にまで届かなくなるのを防ぐため。
 *
 * @param {Array<{key:string, url:string, text:string}>} targets
 * @return {Object} key → {sent:boolean, reason:string}
 */
function postToWebhooks_(targets) {
  const out = {};
  const requests = [];
  const keys = [];

  (targets || []).forEach(function (t) {
    const url = String(t.url || '').trim();
    if (!url) {
      out[t.key] = { sent: false, reason: 'Webhook未登録' };
      return;
    }
    if (url.indexOf('https://') !== 0) {
      out[t.key] = { sent: false, reason: 'Webhook URL が不正です（https で始まっていません）' };
      return;
    }
    keys.push(t.key);
    requests.push({
      url: url,
      method: 'post',
      contentType: 'application/json; charset=UTF-8',
      payload: JSON.stringify({ text: t.text }),
      muteHttpExceptions: true, // 失敗時もHTTPコードで判定したいので例外化しない
    });
  });
  if (requests.length === 0) return out;

  var responses;
  try {
    responses = UrlFetchApp.fetchAll(requests);
  } catch (e) {
    // 通信基盤ごと失敗（クォータ超過など）。全件を失敗として返す。
    keys.forEach(function (k) { out[k] = { sent: false, reason: e.message }; });
    return out;
  }

  responses.forEach(function (res, i) {
    const code = res.getResponseCode();
    out[keys[i]] = (code >= 200 && code < 300)
      ? { sent: true, reason: '' }
      : { sent: false, reason: 'Chat送信に失敗（HTTP ' + code + '）: ' + res.getContentText() };
  });
  return out;
}

// 職員スペースの Webhook URL を取得する（未設定なら例外）
function getStaffSpaceWebhook_() {
  const url = PropertiesService.getScriptProperties().getProperty(PROP_STAFF_WEBHOOK);
  if (!url) throw new Error('スクリプトプロパティ ' + PROP_STAFF_WEBHOOK + ' が未設定です。');
  return url;
}

// 職員スペースの Webhook URL（未設定でも例外にせず空文字を返す版）。
// 一括送信の宛先リストを組み立てる側で「未設定」も1件の失敗として扱えるようにする。
function getStaffSpaceWebhookOrEmpty_() {
  return String(PropertiesService.getScriptProperties().getProperty(PROP_STAFF_WEBHOOK) || '').trim();
}

// ─── 学生への DM（Chat API・D65）──────────────────────────────
//
// 学生への通知は、支援室アカウント（スクリプトを動かすアカウント）から各学生への **DM** で送る（2026-11 に Webhook から替えた）。
// 職員スペースへの通知は今まで通り Webhook（上の postToWebhooks_）。
//
//  - DM の状態（場所・承認したか・送れたか）は**シートに持たない**。送るたびに Chat API で DM の場所を探し、無ければ作る。
//    何人分も同時に聞く（UrlFetchApp.fetchAll）ので、人数が増えても往復の回数は変わらない（探す・作る・送るの最大3回）
//  - 宛先は contacts.account（学籍番号）から作る大学のメール（emailOfAccount_）。**account 列が無いあいだ（移行の前）は送らない**
//  - **本人の確認がまだの人には送らない**（D64）。例外は「登録のお知らせ」（opts.allowUnconfirmed）だけ
//  - **すべての DM に、DM の承認のお願いを添える**（DM_ACCEPT_NOTE）。初めての相手からの DM は「メッセージのリクエスト」になり、
//    承認しないと次からの連絡に気づけないため（2026-11-30 の試験）
//  - 送れなかった人は、職員スペースへの通知に「氏名（電話番号）」を添えて知らせる（dmFailureText_）
//
// 権限：chat.spaces.create（DM を作る）・chat.spaces.readonly（DM を探す）・chat.messages.create（送る）。
// GAS のプロジェクトを Cloud のプロジェクトにひも付け、appsscript.json の oauthScopes に書く必要がある（backlog 16）。

const CHAT_API_BASE_ = 'https://chat.googleapis.com/v1/';

// すべての DM の最後に添える（D65）。文面はここ1か所だけで持つ
const DM_ACCEPT_NOTE =
  '\n\n――\nこのメッセージが「メッセージのリクエスト」として届いたときは、「承認」を押してください。' +
  '承認しないと、次からの代行の依頼などに気づけないことがあります。';

/**
 * Chat API をまとめて呼ぶ（UrlFetchApp.fetchAll）。鍵は chatApiToken_（DmSender.gs・issue #75）。
 * @param {Array<{method:string, path:string, body:Object}>} reqs  path は 'spaces:setup' などの v1/ より後ろ
 * @return {Array<{code:number, json:Object, text:string}>}
 */
function chatApiFetchAll_(reqs) {
  if (!reqs.length) return [];
  // 支援室アカウントの鍵があればそれで（だれがデプロイしても支援室から届く・issue #75）。無ければデプロイした人の鍵。
  // 鍵が切れていたら例外（呼び出し側の try で、まだ送れていない人を全員失敗にする）
  const token = chatApiToken_();
  const responses = UrlFetchApp.fetchAll(reqs.map(function (r) {
    const o = {
      url: CHAT_API_BASE_ + r.path,
      method: r.method || 'get',
      headers: { Authorization: 'Bearer ' + token },
      muteHttpExceptions: true,   // 失敗も HTTP コードで判定する
    };
    if (r.body) {
      o.contentType = 'application/json; charset=UTF-8';
      o.payload = JSON.stringify(r.body);
    }
    return o;
  }));
  return responses.map(function (res) {
    const text = res.getContentText();
    var json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { /* JSON でない返事は text のまま */ }
    return { code: res.getResponseCode(), json: json, text: text };
  });
}

function chatApiError_(r) {
  const msg = (r.json && r.json.error && r.json.error.message) || String(r.text || '').slice(0, 200);
  return 'Chat API（HTTP ' + r.code + '）: ' + msg;
}

/**
 * DM の宛先（staff_id → {email, phone, unconfirmed}）を、連絡先DBを1回読んで作る。
 * account 列が無いときは email が空になる（送らない）。
 */
function dmRecipients_() {
  const out = {};
  const hasAccount = hasAccountColumn_();
  readRows_(SHEET.CONTACTS).forEach(function (c) {
    const id = String(c.staff_id || '').trim();
    if (!id) return;
    out[id] = {
      email: hasAccount ? emailOfAccount_(contactAccount_(c)) : '',
      phone: String(c.phone || '').trim(),
      unconfirmed: isUnconfirmedContact_(c),
    };
  });
  return out;
}

/**
 * 学生へ DM を送る（何人分も同時に）。
 * @param {Array<{key:string, text:string}>} targets  key は staff_id
 * @param {{allowUnconfirmed:boolean}} [opts] allowUnconfirmed … 確認がまだの人にも送る（登録のお知らせだけ・D65）
 * @return {Object} key → {sent:boolean, reason:string, phone:string}
 */
function sendDms_(targets, opts) {
  const o = opts || {};
  const out = {};
  const list = targets || [];
  if (!list.length) return out;
  if (!hasAccountColumn_()) {
    list.forEach(function (t) {
      out[t.key] = { sent: false, phone: '', reason: '連絡先DBの contacts に account 列が無いため、DM を送っていません' };
    });
    return out;
  }
  const rec = dmRecipients_();
  const todo = [];
  list.forEach(function (t) {
    const key = String(t.key).trim();
    const r = rec[key];
    out[key] = { sent: false, phone: r ? r.phone : '', reason: '' };
    if (!r) { out[key].reason = '連絡先DBに行がありません'; return; }
    if (r.unconfirmed && !o.allowUnconfirmed) { out[key].reason = '本人の確認がまだのため送っていません'; return; }
    if (!r.email) { out[key].reason = '学籍番号が登録されていません'; return; }
    todo.push({ key: key, email: r.email, text: String(t.text || '') + DM_ACCEPT_NOTE, space: '' });
  });
  if (!todo.length) return out;

  try {
    // 1. DM の場所を探す
    const found = chatApiFetchAll_(todo.map(function (t) {
      return { method: 'get', path: 'spaces:findDirectMessage?name=' + encodeURIComponent('users/' + t.email) };
    }));
    const needSetup = [];
    todo.forEach(function (t, i) {
      const r = found[i];
      if (r.code >= 200 && r.code < 300 && r.json && r.json.name) t.space = r.json.name;
      else if (r.code === 404) needSetup.push(t);          // まだ DM が無い → 作る
      else out[t.key].reason = chatApiError_(r);
    });
    // 2. 無ければ作る（初めての相手には「メッセージのリクエスト」として届く）
    const made = chatApiFetchAll_(needSetup.map(function (t) {
      return {
        method: 'post', path: 'spaces:setup',
        body: { space: { spaceType: 'DIRECT_MESSAGE' }, memberships: [{ member: { name: 'users/' + t.email, type: 'HUMAN' } }] },
      };
    }));
    needSetup.forEach(function (t, i) {
      const r = made[i];
      if (r.code >= 200 && r.code < 300 && r.json && r.json.name) t.space = r.json.name;
      else out[t.key].reason = chatApiError_(r);
    });
    // 3. 送る（space の名前は「spaces/…」のまま使う）
    const ready = todo.filter(function (t) { return t.space; });
    const sent = chatApiFetchAll_(ready.map(function (t) {
      return { method: 'post', path: t.space + '/messages', body: { text: t.text } };
    }));
    ready.forEach(function (t, i) {
      const r = sent[i];
      if (r.code >= 200 && r.code < 300) { out[t.key].sent = true; out[t.key].reason = ''; }
      else out[t.key].reason = chatApiError_(r);
    });
  } catch (e) {
    // 通信の基盤ごと失敗（クォータ超過・権限がひも付いていない等）。まだ送れていない人を全員失敗にする
    todo.forEach(function (t) { if (!out[t.key].sent && !out[t.key].reason) out[t.key].reason = e.message; });
  }
  return out;
}

/**
 * DM が送れなかった人を、職員スペースへの通知に添える文にする（D65）。送れなかった人がいなければ空文字。
 * @param {Object} result   sendDms_ の戻り
 * @param {Object} nameById staff_id → 氏名
 */
const DM_FAILURE_MAX_LINES = 20;    // 添える人数の上限（残りは人数だけ書く）
const DM_FAILURE_REASON_MAX = 60;   // 理由は短く切る（権限の失敗などで長い文が全員ぶん並ばないように）

function dmFailureText_(result, nameById) {
  const failed = Object.keys(result || {}).filter(function (k) { return !result[k].sent; });
  if (!failed.length) return '';
  // Chat のメッセージには長さの上限がある（約32,000バイト）。全員が一斉に失敗しても、欠員の知らせそのものが
  // 拒否されないよう、人数と理由の長さに上限を置く（PR #59 のレビュー）
  const lines = failed.slice(0, DM_FAILURE_MAX_LINES).map(function (k) {
    const r = result[k];
    const why = String(r.reason || '');
    return '・' + (nameById[k] || k) + '（電話: ' + (r.phone || '未登録') + '）… ' +
      (why.length > DM_FAILURE_REASON_MAX ? why.slice(0, DM_FAILURE_REASON_MAX) + '…' : why);
  });
  if (failed.length > DM_FAILURE_MAX_LINES) {
    lines.push('ほか ' + (failed.length - DM_FAILURE_MAX_LINES) + ' 人（欠員補充管理の候補の一覧で確かめてください）');
  }
  return '\n\n⚠️ *DM が届かなかった人 ' + failed.length + ' 人*（電話などで直接連絡してください）\n' + lines.join('\n');
}

/**
 * 通知の結果から vacancies.notify_status の値を決める（完了／一部未達／失敗）。
 * @param {boolean} staffOk  職員スペースに届いたか
 * @param {Array<{sent:boolean}>} people  DM を送ろうとした相手
 * @param {Array<string>} errors
 */
/**
 * 届かなかった知らせの理由をログ（Cloud Logging・clasp logs で読める）に残す（2026-12-08）。
 * 締切の知らせが「通知失敗」になったのに、理由がどこにも残っておらず原因を調べられなかったため。
 * 通知失敗は error、一部未達は warn。氏名や本文は書かない（staff_id と理由だけ）。
 * @param {string} what  何の知らせか（例：'締切の知らせ'）
 * @param {string} vacancyId
 * @param {string} status  notifyStatusOf_ の値
 * @param {Array<{staff_id, sent, reason}>} people
 * @param {Array<string>} errors
 */
function logNotifyFailure_(what, vacancyId, status, people, errors) {
  if (status === NOTIFY_STATUS.DONE) return;
  const notSent = (people || []).filter(function (p) { return !p.sent; }).map(function (p) {
    return String(p.staff_id).trim() + '（' + (logReason_(p.reason) || '理由なし') + '）';
  });
  const line = what + ' ' + vacancyId + ': ' + status +
    ((errors || []).length ? ' / ' + errors.map(logReason_).join(' / ') : '') +
    (notSent.length ? ' / 届かなかった人: ' + notSent.join(', ') : '');
  if (status === NOTIFY_STATUS.FAILED) console.error(line);
  else console.warn(line);
}

/**
 * ログに出す理由を、決まった形だけにする（PR #112 のレビュー）。外の応答の本文（Webhook の本文・Chat API のエラーの文）は
 * 何が入っているか分からないので、HTTP の番号まででやめる。例外の文は URL（Webhook の鍵を含む）を伏せ、長さを切る。
 */
function logReason_(s) {
  const t = String(s == null ? '' : s).trim();
  const http = t.match(/^(.*?HTTP \d{3}）)/);
  if (http) return http[1];
  return t.replace(/https?:\/\/[^\s）)」]+/g, '(URL)').slice(0, 120);
}

function notifyStatusOf_(staffOk, people, errors) {
  const sentCount = people.filter(function (c) { return c.sent; }).length;
  if (!staffOk && sentCount === 0) return NOTIFY_STATUS.FAILED;
  // 職員 or 一部の人には届いたが、未達（DM が送れなかった人など）が残る
  if (errors.length > 0 || sentCount < people.length) return NOTIFY_STATUS.PARTIAL;
  return NOTIFY_STATUS.DONE;
}

/**
 * Chat に入れるシステムのリンク（issue #70）。**Chat へ送るメッセージには、すべてこれでリンクを付ける**
 * （Chat からすぐ開けるように）。いつも公開用の /exec（getPublicAppUrl_）。/dev の URL は入れない。
 * page はメッセージの中身に合う画面（休講・代行の確定ならシフト確認、決着の依頼なら欠員補充管理など）
 */
function appLink_(page) {
  return getPublicAppUrl_() + (page ? '?page=' + page : '');
}

/**
 * appLink_ を、初めて使うときに1回だけ作る関数を返す（issue #114）。
 * appLink_ はリンクを作るたびにスクリプトプロパティ（覚えてある /exec の URL）を読むので、
 * 候補の人数分の DM を組み立てるループの中で呼ぶと、人数分だけ読んでしまう（承諾で 50 回を超えていた）。
 * 送る相手が0人のときは読まない（前と同じ）
 */
function appLinkOnce_(page) {
  var url = null;
  return function () {
    if (url === null) url = appLink_(page);
    return url;
  };
}

/**
 * 職員スペースへの通知が無い場面で DM が送れなかったとき、職員スペースへ短く知らせる（D65）。
 * 欠員補充管理へのリンクを添える（電話番号もそこで見られる・issue #70）。
 * @return {string} 知らせられなかったときの理由（知らせた・送る必要が無かったときは空）
 */
function postDmFailuresToStaff_(title, result, nameById) {
  const text = dmFailureText_(result, nameById);
  if (!text) return '';
  try {
    postToWebhook_(getStaffSpaceWebhook_(), title + text + '\n欠員補充管理: ' + appLink_('manage'));
    return '';
  } catch (e) {
    return '職員スペース: ' + e.message;
  }
}

// ─── 欠員通知（メイン）──────────────────────────────────────

/**
 * かたまりの枠を並べた文字列（D45）。単独の欠員なら空文字を返す。
 *
 *   月移動介助（10:45〜11:00） ／ 月2限（11:00〜12:30） ／ 月移動介助（12:30〜12:45）　※ 3枠まとめて
 *
 * 「この3つをまとめて代わってほしい」ことが一読で分かる形にする。
 */
function blockSlotsText_(vacancy) {
  const courses = blockCoursesOfVacancy_(vacancy);
  if (courses.length <= 1) return '';
  const periodById = buildPeriodMap_();
  const parts = courses.map(function (c) {
    const pp = periodById[String(c.period).trim()] || {};
    const t = pp.start_time ? '（' + pp.start_time + '〜' + pp.end_time + '）' : '';
    return String(c.day).trim() + periodLabelOf_(c.period, pp) + t;
  });
  return parts.join(' ／ ') + '　※ ' + parts.length + '枠まとめて';
}

/**
 * 休講（D60）を、担当・その日の代行に決まっていた人（DM）と職員スペース（Webhook）へ知らせる。
 * 利用学生の名前は書かない（ほかの通知と同じ）。コマは曜日・時限・時刻・内容で示す。
 *
 * @param {Array<Object>} courses  休講にした（取り消した）コマ
 * @param {string} dateStr
 * @param {string} reason
 * @param {boolean} undo     取り消しなら true
 * @param {Array<string|{staff_id:string, course:Object}>} extraStaffIds  その日の代行に決まっている人。
 *        休講のときも取り消しのときも渡す（取り消しで代行の人に知らせないと、勤務なしと思ったまま授業が戻る・issue #44）
 * @param {string} byName    操作した職員
 * @return {{staff:boolean, people:Array<{staff_id, name, sent, reason}>}}
 */
function notifyCancellation_(courses, dateStr, reason, undo, extraStaffIds, byName) {
  const nameById = buildNameMap_();
  const periodById = buildPeriodMap_();
  const w = weekdayOf_(dateStr);
  const dayText = dateStr + (w ? '（' + w + '）' : '');
  const line = function (c) {
    const p = periodById[String(c.period).trim()] || {};
    const t = courseTimeText_(c, periodById);
    return '・' + periodLabelOf_(c.period, p) + (t ? '（' + t + '）' : '') + ' ' + String(c.support_type || '').trim();
  };
  // 人ごとに、その人のコマだけを並べる
  const byPerson = {};
  const order = [];
  const addTo = function (id, c) {
    id = String(id || '').trim();
    if (!id) return;
    if (!byPerson[id]) { byPerson[id] = []; order.push(id); }
    if (c && byPerson[id].indexOf(c) === -1) byPerson[id].push(c);
  };
  courses.forEach(function (c) { addTo(c.staff_a_id, c); addTo(c.staff_b_id, c); });
  // 代行に決まっている人など。{staff_id, course} で渡すとその人のコマだけを並べる（id だけなら全部）
  (extraStaffIds || []).forEach(function (x) {
    if (x && typeof x === 'object') addTo(x.staff_id, x.course || null);
    else addTo(x, null);
  });

  const head = undo
    ? dayText + ' の次のコマの休講を取り消しました。いつも通り実施します。'
    : dayText + ' の次のコマは休講です。この日は勤務がありません。';
  const people = [];
  const homeUrl = appLinkOnce_('home');
  // 1. 担当・代行の人へ DM
  const dm = sendDms_(order.map(function (id) {
    const mine = byPerson[id].length ? byPerson[id] : courses;
    const name = nameById[id] || id;
    people.push({ staff_id: id, name: name, sent: false, reason: '' });
    return {
      key: id,
      text: name + ' さん\n' + head + '\n' + mine.map(line).join('\n') + (undo ? '' : '\n理由: ' + reason) +
        '\nシフト確認: ' + homeUrl(),
    };
  }));
  people.forEach(function (p) {
    const r = dm[p.staff_id];
    if (r) { p.sent = r.sent; p.reason = r.reason; }
  });

  // 2. 職員スペースへ（DM が届かなかった人を添える）
  const staffUrl = getStaffSpaceWebhookOrEmpty_();
  var staffSent = false;
  if (staffUrl) {
    const who = function (c) {
      const names = [c.staff_a_id, c.staff_b_id].map(function (x) { return String(x || '').trim(); }).filter(Boolean)
        .map(function (x) { return nameById[x] || x; });
      return names.length ? '　担当: ' + names.join('・') : '　担当: 未定';
    };
    const sent = postToWebhooks_([{
      key: STAFF_SPACE_KEY_,
      url: staffUrl,
      text: (undo ? '↩️ *休講を取り消しました*' : '📢 *休講を登録しました*') + '\n' +
        '日付: ' + dayText + '\n' +
        courses.map(function (c) { return line(c) + who(c); }).join('\n') +
        (undo ? '' : '\n理由: ' + reason) + '\n' +
        '操作: ' + (byName || '職員') + '\n' +
        'シフト確認: ' + homeUrl() +
        dmFailureText_(dm, nameById),
    }]);
    staffSent = !!(sent[STAFF_SPACE_KEY_] && sent[STAFF_SPACE_KEY_].sent);
  }
  return { staff: staffSent, people: people };
}

/**
 * 欠員1件について、代行候補者（DM）と職員スペース（Webhook）へ通知を送る。
 * 候補者には回答画面（respond）への個別リンクを添える。
 * 送信後 vacancies.notify_status を更新する。
 *
 * @param  {string}  vacancyId
 * @param  {boolean} [reopened]  再オープンによる再募集なら true（文言に「再募集」を付す・backlog 10-4）
 * @return {{staff:boolean, candidates:Array, errors:Array, notify_status:string}}
 */
function notifyNewVacancy_(vacancyId, reopened, byName) {
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');

  const nameById = buildNameMap_();
  const periodById = buildPeriodMap_();
  const p = periodById[String(course.period).trim()] || {};
  const timeText = courseTimeText_(course, periodById);   // 移動を含む勤務時間（D58）
  const dateText = dateToStr_(vacancy.date);
  const slot = String(course.day).trim() + periodLabelOf_(course.period, p);
  const absentName = nameById[String(vacancy.absent_staff_id).trim()] || vacancy.absent_staff_id;
  const respondUrl = getPublicAppUrl_() + '?page=respond&vacancy=' + encodeURIComponent(vacancyId);

  const result = { staff: false, candidates: [], errors: [] };
  const tag = reopened ? '（再募集）' : '';

  // かたまり（D45）＝授業＋前後の移動介助。**1通で全部の枠を伝える**。
  // 別々に通知すると同じ欠勤で3通届き、別の人が別の枠を承諾しうる。
  const blockText = blockSlotsText_(vacancy);
  const slotText = blockText || (slot + (timeText ? '（' + timeText + '）' : ''));

  // 1. 代行候補者へ DM（当日のダブルブッキングも除外）。再募集のときは、職員が個別に依頼を送った人にも（issue #79）
  const candidates = requestRecipientsOf_(vacancy, course);
  const dm = sendDms_(candidates.map(function (cand) {
    result.candidates.push({ staff_id: cand.staff_id, name: cand.name, sent: false, reason: '' });
    return { key: String(cand.staff_id).trim(), text: requestDmText_(cand.name, tag, dateText, slotText, respondUrl) };
  }));
  result.candidates.forEach(function (entry) {
    const r = dm[String(entry.staff_id).trim()];
    if (!r) return;
    entry.sent = r.sent;
    entry.reason = r.reason;
  });

  // 2. 職員スペースへ（DM が届かなかった候補を添える）
  // 授業開始の30分前を過ぎてからの募集なら、職員にもすぐ電話などで探してもらう（D67）。
  // この知らせを兼ねるので、送れたら時間トリガーの「まだ決まっていません」は送らない（印を付ける・下で送れてから）
  const urgent = isPastStaffAlert_(dateText, course);
  const staffMsg =
    '🚨 *欠員が発生しました' + tag + '*\n' +
    '日付: ' + dateText + '\n' +
    'コマ: ' + slotText + '\n' +
    '欠勤: ' + absentName + '\n' +
    (byName ? '登録: ' + byName + '（職員が代わりに登録）\n' : '') +
    '欠員ID: ' + vacancyId + '\n' +
    (urgent ? '⏰ 授業開始まで' + STAFF_ALERT_MIN_BEFORE + '分を切っています。電話などでも探してください（募集は授業の終わりまで続けます）。\n' : '') +
    '対応状況は欠員補充管理で確認してください：\n' + appLink_('manage') +
    dmFailureText_(dm, nameById);
  const staffSpaceUrl = getStaffSpaceWebhookOrEmpty_();
  if (staffSpaceUrl) {
    const staffSend = postToWebhooks_([{ key: STAFF_SPACE_KEY_, url: staffSpaceUrl, text: staffMsg }])[STAFF_SPACE_KEY_];
    result.staff = !!(staffSend && staffSend.sent);
    if (staffSend && !staffSend.sent) result.errors.push('職員スペース: ' + staffSend.reason);
    // 送れたときだけ印を付ける（PR #80 のレビュー）。送れなければ、時間トリガーがあとで「まだ決まっていません」を送る
    if (urgent && result.staff) {
      try { markStaffAlerted_(vacancy); } catch (e) { /* 印が付かなくても、知らせが1回増えるだけ */ }
    }
  } else {
    result.errors.push('職員スペース: スクリプトプロパティ ' + PROP_STAFF_WEBHOOK + ' が未設定です。');
  }

  // 3. 通知ステータスを記録
  const status = notifyStatusOf_(result.staff, result.candidates, result.errors);
  try {
    updateRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId, { notify_status: status });
  } catch (e) {
    result.errors.push('ステータス更新: ' + e.message);
  }
  result.notify_status = status;
  logNotifyFailure_('代行の依頼', vacancyId, status, result.candidates, result.errors);

  return result;
}

// ─── 補充確定の通知（先着自動確定 D1）──────────────────────

/**
 * 欠員が補充確定したことを関係者へ通知する。
 *  1) 確定した本人（DM） … 「あなたに代行が決まりました」
 *  2) 他の候補者（DM）   … 「募集は終了しました」（無駄に承諾しに来ないように）
 *  3) 職員スペース       … 「補充されました（代行=氏名）」＋ DM が届かなかった人
 * いずれも送信失敗は握りつぶし、結果を集約して返す（確定処理は別途確定済み）。
 *
 * @param  {string} vacancyId
 * @param  {string} substituteStaffId  確定した代行者
 * @return {{staff:boolean, substitute:boolean, others:Array, errors:Array}}
 */
function notifyVacancyFilled_(vacancyId, substituteStaffId) {
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');

  const nameById = buildNameMap_();
  const periodById = buildPeriodMap_();
  const p = periodById[String(course.period).trim()] || {};
  const timeText = courseTimeText_(course, periodById);   // 移動を含む勤務時間（D58）
  const dateText = dateToStr_(vacancy.date);
  const slot = String(course.day).trim() + periodLabelOf_(course.period, p);
  const subId = String(substituteStaffId).trim();
  const subName = nameById[subId] || subId;

  const result = { staff: false, substitute: false, others: [], errors: [] };

  // 1・2. 確定した本人と、他の候補者へ DM（まとめて送る）
  const targets = [{
    key: subId,
    text:
      subName + ' さん\n' +
      '代行が確定しました。ご協力ありがとうございます。\n' +
      '日付: ' + dateText + '\n' +
      'コマ: ' + slot + (timeText ? '（' + timeText + '）' : '') + '\n' +
      'シフト確認: ' + appLink_('home'),
  }];
  const candidates = requestRecipientsOf_(vacancy, course);   // 候補＋個別に依頼を送った人（issue #79）
  const vacanciesUrl = appLinkOnce_('vacancies');
  candidates.forEach(function (cand) {
    const sid = String(cand.staff_id).trim();
    if (sid === subId) return; // 確定本人は除外（キーの衝突も起きない）
    result.others.push({ staff_id: cand.staff_id, name: cand.name, sent: false, reason: '' });
    targets.push({
      key: sid,
      text:
        cand.name + ' さん\n' +
        '先ほどの代行募集は他の方で補充が決まりました。ご確認ありがとうございました。\n' +
        '日付: ' + dateText + '\n' +
        'コマ: ' + slot + '\n' +
        'ほかの欠員: ' + vacanciesUrl(),
    });
  });
  const dm = sendDms_(targets);
  const subSend = dm[subId];
  if (subSend) {
    result.substitute = subSend.sent;
    if (!subSend.sent) result.errors.push('確定者: ' + subSend.reason);
  }
  result.others.forEach(function (entry) {
    const r = dm[String(entry.staff_id).trim()];
    if (!r) return;
    entry.sent = r.sent;
    entry.reason = r.reason;
  });

  // 3. 職員スペースへ「補充済」（DM が届かなかった人を添える）
  const staffSpaceUrl = getStaffSpaceWebhookOrEmpty_();
  if (staffSpaceUrl) {
    const staffSend = postToWebhooks_([{
      key: STAFF_SPACE_KEY_,
      url: staffSpaceUrl,
      text:
        '✅ *欠員が補充されました*\n' +
        '日付: ' + dateText + '\n' +
        'コマ: ' + slot + (timeText ? '（' + timeText + '）' : '') + '\n' +
        '代行: ' + subName + '\n' +
        '欠員ID: ' + vacancyId + '\n' +
        '欠員補充管理: ' + appLink_('manage') +
        dmFailureText_(dm, nameById),
    }])[STAFF_SPACE_KEY_];
    result.staff = !!(staffSend && staffSend.sent);
    if (staffSend && !staffSend.sent) result.errors.push('職員スペース: ' + staffSend.reason);
  } else {
    result.errors.push('職員スペース: スクリプトプロパティ ' + PROP_STAFF_WEBHOOK + ' が未設定です。');
  }

  return result;
}

// ─── 手動決着の通知（職員対応 / 1人テイク・review #8）──────

/**
 * 代行者なしで決着（1人テイク / 職員対応）したことを候補者へ知らせる（DM）。
 * 先着自動確定（notifyVacancyFilled_）と挙動を対称にし、候補が放置されないようにする。
 * DM が送れなかった人がいれば、職員スペースへ知らせる（D65）。
 *
 * @param  {string} vacancyId
 * @param  {string} resultLabel  '1人テイク' / '職員対応'
 * @return {{others:Array, errors:Array}}
 */
function notifyVacancyClosed_(vacancyId, resultLabel) {
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');

  const periodById = buildPeriodMap_();
  const p = periodById[String(course.period).trim()] || {};
  const timeText = courseTimeText_(course, periodById);   // 移動を含む勤務時間（D58）
  const dateText = dateToStr_(vacancy.date);
  const slot = String(course.day).trim() + periodLabelOf_(course.period, p);

  const result = { others: [], errors: [] };
  const candidates = requestRecipientsOf_(vacancy, course);   // 候補＋個別に依頼を送った人（issue #79）
  const vacanciesUrl = appLinkOnce_('vacancies');
  const dm = sendDms_(candidates.map(function (cand) {
    result.others.push({ staff_id: cand.staff_id, name: cand.name, sent: false, reason: '' });
    return {
      key: String(cand.staff_id).trim(),
      text:
        cand.name + ' さん\n' +
        '先ほどの代行募集は「' + resultLabel + '」で締め切られました。ご確認ありがとうございました。\n' +
        '日付: ' + dateText + '\n' +
        'コマ: ' + slot + (timeText ? '（' + timeText + '）' : '') + '\n' +
        'ほかの欠員: ' + vacanciesUrl(),
    };
  }));
  result.others.forEach(function (entry) {
    const r = dm[String(entry.staff_id).trim()];
    if (!r) return;
    entry.sent = r.sent;
    entry.reason = r.reason;
  });
  const err = postDmFailuresToStaff_('📭 *代行募集の締め切り（' + resultLabel + '）を DM で知らせられなかった人がいます*\n' +
    '日付: ' + dateText + '　コマ: ' + slot + '　欠員ID: ' + vacancyId, dm, buildNameMap_());
  if (err) result.errors.push(err);
  return result;
}

/**
 * 再オープンで代行確定が解除されたことを、元の確定者へ知らせる（DM・review 3次レビュー）。
 * 「補充済（先着/手動）」を再オープンしたとき、確定通知を受けた本人へ解除を伝え、
 * 入る気のまま放置されないようにする（#8 の挙動対称性に揃える）。届かなければ職員スペースへ知らせる（D65）。
 *
 * @param  {string} vacancyId
 * @param  {string} substituteStaffId  解除された元の代行者
 * @return {{sent:boolean, reason:string}}
 */
function notifySubstituteReleased_(vacancyId, substituteStaffId) {
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');

  const periodById = buildPeriodMap_();
  const p = periodById[String(course.period).trim()] || {};
  const timeText = courseTimeText_(course, periodById);   // 移動を含む勤務時間（D58）
  const dateText = dateToStr_(vacancy.date);
  const slot = String(course.day).trim() + periodLabelOf_(course.period, p);
  const nameById = buildNameMap_();
  const sid = String(substituteStaffId).trim();
  const name = nameById[sid] || sid;

  const dm = sendDms_([{
    key: sid,
    text:
      name + ' さん\n' +
      'さきほど確定していた代行は解除されました（再調整中です）。\n' +
      '日付: ' + dateText + '\n' +
      'コマ: ' + slot + (timeText ? '（' + timeText + '）' : '') + '\n' +
      '欠員ID: ' + vacancyId + '\n' +
      'シフト確認: ' + appLink_('home'),
  }]);
  postDmFailuresToStaff_('📭 *代行の解除を DM で知らせられませんでした*\n' +
    '日付: ' + dateText + '　コマ: ' + slot + '　欠員ID: ' + vacancyId, dm, nameById);
  const r = dm[sid] || { sent: false, reason: '' };
  return { sent: r.sent, reason: r.reason };
}

/**
 * 代行募集をクローズしたことを職員スペースへ知らせ、**決着を要求する**（D22）。
 *
 * D22 以前はこの通知が「自動で〇〇に設定しました」という事後報告だった。現在は result を
 * 書かないので、これは職員へのアクション依頼になる。補充できなかった欠員こそ人手が要るのに、
 * 自動決着で一覧から落ちて最も見えなくなっていた、という逆転を正すための通知。
 *
 * 3つの理由で文面を分ける（原因も職員の動き方も違うため）：
 *   NO_CANDIDATES    … その時限に空きのある候補が最初から1人もいなかった（D10）
 *   PAST_DEADLINE    … 欠勤連絡の時点で授業（勤務）がもう終わっていた（D21 → D67）
 *   DEADLINE_REACHED … 募集はしたが誰も承諾しないまま授業が終わった（トリガー検知・D22 → D67）
 *
 * DEADLINE_REACHED のときだけ候補者にも「締め切りました」を送る（DM）。この経路の候補者は
 * 依頼を受け取って考えていた人たちなので、黙って回答できなくなると宙ぶらりんになる。
 * 他の2経路では依頼自体を送っていないので宛先がない。
 *
 * @param  {string} vacancyId
 * @param  {string} reason      RECRUIT_CLOSE_REASON のいずれか
 * @param  {string} [suggestion] 決着の提案（'1人テイク' / '職員対応'）。職員が判断する材料
 * @return {{staff:boolean, others:Array, errors:Array}}
 */
function notifyRecruitClosed_(vacancyId, reason, suggestion, byName) {
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');

  const nameById = buildNameMap_();
  const periodById = buildPeriodMap_();
  const p = periodById[String(course.period).trim()] || {};
  const timeText = courseTimeText_(course, periodById);   // 移動を含む勤務時間（D58）
  const dateText = dateToStr_(vacancy.date);
  const slot = String(course.day).trim() + periodLabelOf_(course.period, p);
  const absentName = nameById[String(vacancy.absent_staff_id).trim()] || vacancy.absent_staff_id;
  const manageUrl = appLink_('manage');

  var head, why;
  if (reason === RECRUIT_CLOSE_REASON.PAST_DEADLINE) {
    head = '⏰ *授業が終わってからの欠勤連絡です（代行募集なし）*';
    why = '→ 授業の時間が終わっているため、代行候補への依頼は送っていません。';
  } else if (reason === RECRUIT_CLOSE_REASON.DEADLINE_REACHED) {
    head = '⏰ *代行が決まらないまま授業が終わりました*';
    why = '→ 授業の終わりまで代行が決まらなかったため、募集を終了しました。';
  } else {
    head = '⚠️ *補充候補がいませんでした*';
    why = '→ この時限に空きのある候補が1人もいないため、代行の募集を行っていません。';
  }

  const result = { staff: false, others: [], errors: [] };

  // 1. 依頼を受け取っていた候補者へ「締め切りました」を DM で送る（DEADLINE_REACHED のみ）
  var dm = {};
  if (reason === RECRUIT_CLOSE_REASON.DEADLINE_REACHED) {
    const candidates = requestRecipientsOf_(vacancy, course);   // 候補＋個別に依頼を送った人（issue #79）
    const vacanciesUrl = appLinkOnce_('vacancies');
    dm = sendDms_(candidates.map(function (cand) {
      result.others.push({ staff_id: cand.staff_id, name: cand.name, sent: false, reason: '' });
      return {
        key: String(cand.staff_id).trim(),
        text:
          cand.name + ' さん\n' +
          '先ほどの代行募集は、授業が終わったため締め切りました。ご確認ありがとうございました。\n' +
          '日付: ' + dateText + '\n' +
          'コマ: ' + slot + (timeText ? '（' + timeText + '）' : '') + '\n' +
          'ほかの欠員: ' + vacanciesUrl(),
      };
    }));
    result.others.forEach(function (entry) {
      const r = dm[String(entry.staff_id).trim()];
      if (!r) return;
      entry.sent = r.sent;
      entry.reason = r.reason;
    });
  }

  // 2. 職員スペースへ決着の依頼（DM が届かなかった人を添える）
  const staffMsg =
    head + '\n' +
    '日付: ' + dateText + '\n' +
    'コマ: ' + slot + (timeText ? '（' + timeText + '）' : '') + '\n' +
    '欠勤: ' + absentName + '\n' +
    (byName ? '登録: ' + byName + '（職員が代わりに登録）\n' : '') +
    why + '\n' +
    '→ *この欠員の決着（1人テイク／職員対応）をお願いします。*' +
    (suggestion ? '（担当の残り方から見て「' + suggestion + '」が妥当そうです）' : '') + '\n' +
    manageUrl + '\n' +
    '欠員ID: ' + vacancyId +
    dmFailureText_(dm, nameById);
  try {
    postToWebhook_(getStaffSpaceWebhook_(), staffMsg);
    result.staff = true;
  } catch (e) {
    result.errors.push('職員スペース: ' + e.message);
  }

  // 3. 通知ステータスを、実際に送った結果で決める（PR #59 のレビュー。欠員補充管理の「一部未達」の目安になる）
  const status = notifyStatusOf_(result.staff, result.others, result.errors);
  try {
    updateRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId, { notify_status: status });
  } catch (e) {
    result.errors.push('ステータス更新: ' + e.message);
  }
  result.notify_status = status;
  logNotifyFailure_('締切の知らせ', vacancyId, status, result.others, result.errors);
  return result;
}

// ─── まだ決まっていない募集を職員へ知らせる（D67）────────────────

/**
 * 授業開始の STAFF_ALERT_MIN_BEFORE 分前になっても代行が決まっていない募集を、職員スペースへ知らせる（D67）。
 * 募集は閉じない（授業の終わりまで学生が応募できる）。職員にも電話などで同時に探してもらうための知らせ。
 * 候補へは何も送らない（すでに依頼が届いている）。電話で決まったら、職員が欠員補充管理で代行者を確定する
 * （その時点で募集が閉じ、ほかの候補へ「募集は終わりました」が届く）。
 *
 * 呼ぶのは時間トリガー（closeExpiredRecruits）。送ったかの印はキャッシュに置く（markStaffAlerted_）。
 * @return {{staff:boolean, errors:Array}}
 */
function notifyStaffUnfilled_(vacancyId) {
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');

  const nameById = buildNameMap_();
  const periodById = buildPeriodMap_();
  const p = periodById[String(course.period).trim()] || {};
  const timeText = courseTimeText_(course, periodById);
  const blockText = blockSlotsText_(vacancy);
  const slotText = blockText || (String(course.day).trim() + periodLabelOf_(course.period, p) + (timeText ? '（' + timeText + '）' : ''));
  const absentName = nameById[String(vacancy.absent_staff_id).trim()] || vacancy.absent_staff_id;

  const msg =
    '⏰ *授業開始まで' + STAFF_ALERT_MIN_BEFORE + '分を切りましたが、代行が決まっていません*\n' +
    '日付: ' + dateToStr_(vacancy.date) + '\n' +
    'コマ: ' + slotText + '\n' +
    '欠勤: ' + absentName + '\n' +
    '→ 募集は授業の終わりまで続けています。電話などでも探してください。' +
    '決まったら欠員補充管理で代行者を確定してください。\n' +
    appLink_('manage') + '\n' +
    '欠員ID: ' + vacancyId;
  const result = { staff: false, errors: [] };
  try {
    postToWebhook_(getStaffSpaceWebhook_(), msg);
    result.staff = true;
  } catch (e) {
    result.errors.push('職員スペース: ' + e.message);
  }
  return result;
}

// ─── 代行の依頼の文面・個別の依頼（issue #79）─────────────────────

/** 代行の依頼の DM の文面（候補への一斉の依頼と、職員が個別に送る依頼で同じにする） */
function requestDmText_(name, tag, dateText, slotText, respondUrl) {
  return name + ' さん\n' +
    '代行のお願いです' + (tag || '') + '。下記コマで欠員が出ました。\n' +
    '日付: ' + dateText + '\n' +
    'コマ: ' + slotText + '\n' +
    '対応可能か、こちらから回答してください:\n' + respondUrl;
}

/**
 * 職員が選んだ人へ、代行の依頼を個別に DM で送る（issue #79）。文面は候補への依頼と同じ。
 * 職員スペースへは送らない（職員が自分で送った依頼なので）。
 * @return {{sent:boolean, reason:string}}
 */
function notifyInvite_(vacancyId, staffId) {
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');
  const periodById = buildPeriodMap_();
  const p = periodById[String(course.period).trim()] || {};
  const timeText = courseTimeText_(course, periodById);
  const blockText = blockSlotsText_(vacancy);
  const slotText = blockText || (String(course.day).trim() + periodLabelOf_(course.period, p) + (timeText ? '（' + timeText + '）' : ''));
  const respondUrl = getPublicAppUrl_() + '?page=respond&vacancy=' + encodeURIComponent(vacancyId);
  const name = buildNameMap_()[String(staffId).trim()] || '';
  const sid = String(staffId).trim();
  const dm = sendDms_([{ key: sid, text: requestDmText_(name, '', dateToStr_(vacancy.date), slotText, respondUrl) }]);
  const r = dm[sid] || { sent: false, reason: '送れませんでした' };
  return { sent: !!r.sent, reason: r.reason || '' };
}

// ─── 職員が代わりに登録した欠勤を、休む本人へ知らせる（issue #67）────────

/**
 * 職員が電話などで受けた欠勤を代わりに登録したことを、休む本人へ DM で知らせる。
 * 伝えた内容（日付・コマ）が正しく登録されたかを、本人が確かめられるように。
 * @return {{sent:boolean, reason:string}}
 */
function notifyAbsenceByStaff_(vacancyId, staffId, byName) {
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');
  const periodById = buildPeriodMap_();
  const p = periodById[String(course.period).trim()] || {};
  const timeText = courseTimeText_(course, periodById);
  const blockText = blockSlotsText_(vacancy);
  const slotText = blockText || (String(course.day).trim() + periodLabelOf_(course.period, p) + (timeText ? '（' + timeText + '）' : ''));
  const sid = String(staffId).trim();
  const name = buildNameMap_()[sid] || '';
  const dm = sendDms_([{
    key: sid,
    text: name + ' さん\n' +
      '職員（' + byName + '）が、あなたの欠勤を登録しました。代行はこちらで探します。\n' +
      '日付: ' + dateToStr_(vacancy.date) + '\n' +
      'コマ: ' + slotText + '\n' +
      '日付やコマが違っていたら、支援室へ連絡してください。\n' +
      'シフト確認: ' + appLink_('home'),
  }]);
  const r = dm[sid] || { sent: false, reason: '送れませんでした' };
  return { sent: !!r.sent, reason: r.reason || '' };
}
