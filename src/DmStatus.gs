/**
 * DM を承認したか（D65）
 *
 * 初めての相手からの DM は「メッセージのリクエスト」になり、通知は1度だけ。承認せずに閉じると見つけにくくなり、
 * 次からの代行の依頼に気づけない（2026-11-30 の試験）。そこで、学生が承認したかを確かめて、まだなら承認を促す。
 *
 *  - 承認したかは**シートに持たず、その都度 Chat API に聞く**（D65）。DM の場所を探し（findDirectMessage）、
 *    参加者の状態（members・showInvited）を見る。相手が `INVITED` ならまだ、`JOINED` なら承認済み
 *  - 何人分も同時に聞く（chatApiFetchAll_）。往復は最大2回（探す・参加者）
 *  - DM の場所を開く URL は `https://chat.google.com/dm/<id>`（Spaces.get の spaceUri と同じ形）
 *
 * 公開関数（google.script.run から呼ぶ）:
 *  - getMyDmStatus()       … 本人（学生）。シフト確認・マイページの帯と、確認の画面の最後で使う。DM がまだ無ければ1通送って作る
 *  - getDmStates(staffIds) … 職員だけ。名簿の「DM の承認を確かめる」と、欠員補充管理の「DM 未承認」で使う
 */

const DM_STATE = {
  JOINED: 'joined',          // 承認済み
  INVITED: 'invited',        // 届いているが、まだ承認していない（メッセージのリクエストのまま）
  NONE: 'none',              // まだ DM が無い（一度も送っていない）
  UNCONFIRMED: 'unconfirmed',// 本人の確認がまだ（業務の DM は送らない・D64）
  ERROR: 'error',            // 聞けなかった・宛先が無い
};
const DM_STATES_MAX = 300;   // 1回に聞ける人数（名簿をまとめて確かめるため）

const DM_WELCOME_TEXT =
  '支援室シフト管理です。代行の依頼などの連絡は、この DM に届きます。';

function dmUrlOfSpace_(space) {
  const id = String(space || '').split('/')[1] || '';
  return id ? 'https://chat.google.com/dm/' + id : '';
}

/**
 * staff_id ごとの DM の状態を Chat API に聞く。
 * @param {Array<string>} staffIds
 * @return {Object} staff_id → {state, url, reason}
 */
function dmStatesOf_(staffIds) {
  const out = {};
  const ids = (staffIds || []).map(function (x) { return String(x || '').trim(); }).filter(Boolean);
  if (!ids.length) return out;
  if (!hasAccountColumn_()) {
    ids.forEach(function (id) { out[id] = { state: DM_STATE.ERROR, url: '', reason: '連絡先DBの移行（migrateContactsToAccount）がまだです' }; });
    return out;
  }
  const rec = dmRecipients_();
  const todo = [];
  ids.forEach(function (id) {
    const r = rec[id];
    if (!r || !r.email) { out[id] = { state: DM_STATE.ERROR, url: '', reason: '学籍番号が登録されていません' }; return; }
    if (r.unconfirmed) { out[id] = { state: DM_STATE.UNCONFIRMED, url: '', reason: '' }; return; }
    out[id] = { state: DM_STATE.ERROR, url: '', reason: '' };
    todo.push({ id: id, email: r.email, space: '' });
  });
  if (!todo.length) return out;
  try {
    const found = chatApiFetchAll_(todo.map(function (t) {
      return { method: 'get', path: 'spaces:findDirectMessage?name=' + encodeURIComponent('users/' + t.email) };
    }));
    todo.forEach(function (t, i) {
      const r = found[i];
      if (r.code >= 200 && r.code < 300 && r.json && r.json.name) t.space = r.json.name;
      else if (r.code === 404) out[t.id].state = DM_STATE.NONE;
      else out[t.id].reason = chatApiError_(r);
    });
    const withSpace = todo.filter(function (t) { return t.space; });
    const members = chatApiFetchAll_(withSpace.map(function (t) {
      return { method: 'get', path: t.space + '/members?showInvited=true&pageSize=10' };
    }));
    withSpace.forEach(function (t, i) {
      const r = members[i];
      out[t.id].url = dmUrlOfSpace_(t.space);
      if (!(r.code >= 200 && r.code < 300)) { out[t.id].reason = chatApiError_(r); return; }
      const list = (r.json && r.json.memberships) || [];
      // 送る側（支援室アカウント）はいつも JOINED。招待中（INVITED）の人がいれば、相手はまだ承認していない
      const invited = list.some(function (m) { return m.state === 'INVITED'; });
      out[t.id].state = invited ? DM_STATE.INVITED : DM_STATE.JOINED;
    });
  } catch (e) {
    todo.forEach(function (t) { if (out[t.id].state === DM_STATE.ERROR && !out[t.id].reason) out[t.id].reason = e.message; });
  }
  return out;
}

/**
 * 本人の DM の状態（シフト確認・マイページの帯、確認の画面の最後）。
 * まだ DM が無ければ、あいさつを1通送って作る（承認してもらうため。すべての DM に承認のお願いが付く）。
 * 職員には要らないので { state: 'staff' } を返す。
 * @return {{state:string, url:string}}
 */
function getMyDmStatus() {
  const user = getCurrentUser_();
  if (!user) throw new Error('利用登録がありません。');
  if (user.confirmed === false) return { state: DM_STATE.UNCONFIRMED, url: '' };
  if (String(user.role).trim() === ROLE_STAFF) return { state: 'staff', url: '' };
  const id = String(user.staff_id).trim();
  var st = dmStatesOf_([id])[id];
  if (st.state === DM_STATE.NONE) {
    sendDms_([{ key: id, text: user.name + ' さん\n' + DM_WELCOME_TEXT + '\nシフト確認: ' + appLink_('home') }]);
    st = dmStatesOf_([id])[id];
  }
  return { state: st.state, url: st.url };
}

/**
 * 職員が、学生の DM の状態をまとめて聞く（名簿の「DM の承認を確かめる」・欠員補充管理の「DM 未承認」）。
 * @param {Array<string>} staffIds
 * @return {Object} staff_id → {state, url, reason}
 */
function getDmStates(staffIds) {
  requireStaff_();
  const ids = Array.isArray(staffIds) ? staffIds : [];
  if (ids.length > DM_STATES_MAX) throw new Error('1回に確かめられるのは ' + DM_STATES_MAX + ' 人までです。');
  return dmStatesOf_(ids);
}

// ─── 一括の DM（GAS エディタから実行・D65）──────────────────────
//
// 本番に入れたら1回 sendDmAnnouncement()、声をかけるときは sendDmReminder() を実行する（backlog 16「本番に入れるとき」）。
// 相手の選び方は、①本人の確認 → ②初回か再送か → ③（再送だけ）Chat の承認・業務の空欄、の順（PR #59 のレビュー）:
//   - 確認がまだの人 … Chat の承認の状態にかかわらず、いつも「登録のお知らせ」（業務の中身は書かず、リンクだけ・D64 の例外）
//   - 確認済みの人   … 初回は全員に「切り替えのお知らせ」。再送は、Chat でまだ承認していない人と、業務が空欄の人にだけ
// 送れなかった人は、ログの一覧を見て職員が個別に連絡する（再送の仕組みは作らない・backlog 16）。

/** 初回（切り替えのとき）。確認済みの学生全員と、確認がまだの学生全員に送る */
function sendDmAnnouncement() {
  requireEditorRun_();
  return sendDmBulk_(false);
}

/** 再送（声かけ）。確認がまだの人と、確認済みでも DM をまだ承認していない人・業務が空欄の人にだけ送る */
function sendDmReminder() {
  requireEditorRun_();
  return sendDmBulk_(true);
}

function sendDmBulk_(reminder) {
  const appUrl = getPublicAppUrl_();
  // 名簿（staffs）の学生スタッフを基準に選ぶ（PR #59 のレビュー）。連絡先DBに行が無い学生（名簿の「ログイン不可」）も、
  // 送れなかった人として一覧に出す（職員が登録を直し、個別に連絡できるように）
  const contactById = {};
  readRows_(SHEET.CONTACTS).forEach(function (c) { contactById[String(c.staff_id || '').trim()] = c; });
  const unconfirmed = [];
  const confirmed = [];
  const noContact = {};
  const nameById = {};
  readRows_(SHEET.STAFFS).forEach(function (s) {
    const id = String(s.staff_id || '').trim();
    if (!id || String(s.role || '').trim() !== '学生') return;   // 送るのは学生スタッフだけ
    const p = { id: id, name: String(s.name || '').trim(), skills: splitSkills_(s.skills) };
    nameById[id] = p.name;
    const c = contactById[id];
    if (!c) { noContact[id] = { sent: false, phone: '', reason: '連絡先DBに行がありません（名簿の「ログイン不可」。登録を直してください）' }; return; }
    (isUnconfirmedContact_(c) ? unconfirmed : confirmed).push(p);
  });

  // ① 確認がまだの人：いつも「登録のお知らせ」。業務の中身（氏名・時間割・代行の依頼など）は書かない
  const notice = sendDms_(unconfirmed.map(function (p) {
    return {
      key: p.id,
      text: '支援室シフト管理に登録しました。\n' +
        '次のリンクを開いて、本人の確認をしてください（「あなたは〇〇さんですか？」に答えます）。\n' + appUrl,
    };
  }), { allowUnconfirmed: true });

  // ② 確認済みの人：初回は全員。再送は、DM をまだ承認していない人と、業務が空欄の人だけ
  var targets = confirmed;
  if (reminder) {
    const states = dmStatesOf_(confirmed.map(function (p) { return p.id; }));
    targets = confirmed.filter(function (p) {
      const st = states[p.id];
      return !p.skills.length || !st || st.state !== DM_STATE.JOINED;
    });
  }
  const announce = sendDms_(targets.map(function (p) {
    return {
      key: p.id,
      text: p.name + ' さん\n' +
        '支援室シフト管理からのお知らせです。代行の依頼などの連絡は、これからこの DM に届きます。\n' +
        'マイページで、対応できる業務と空きコマを確かめてください（業務を選んでいないと、代行の依頼が届きません）。\n' +
        appUrl + '?page=mypage',
    };
  }));

  // 結果をログに出す（送れなかった人は、職員が個別に連絡する）
  const all = {};
  Object.keys(noContact).forEach(function (k) { all[k] = noContact[k]; });
  Object.keys(notice).forEach(function (k) { all[k] = notice[k]; });
  Object.keys(announce).forEach(function (k) { all[k] = announce[k]; });
  const sentCount = Object.keys(all).filter(function (k) { return all[k].sent; }).length;
  const failed = Object.keys(all).filter(function (k) { return !all[k].sent; }).map(function (k) {
    return { staff_id: k, name: nameById[k] || k, phone: all[k].phone || '', reason: all[k].reason };
  });
  Logger.log((reminder ? '【再送】' : '【初回】') + '登録のお知らせ ' + Object.keys(notice).length + ' 人・' +
    (reminder ? '声かけ ' : '切り替えのお知らせ ') + Object.keys(announce).length + ' 人に送りました（届いた ' + sentCount + ' 人）。');
  if (failed.length) {
    Logger.log('❗ 送れなかった ' + failed.length + ' 人（電話などで個別に連絡してください）：');
    failed.forEach(function (f) { Logger.log('   ' + f.name + '（' + f.staff_id + '・電話: ' + (f.phone || '未登録') + '）… ' + f.reason); });
  }
  return { notice: Object.keys(notice).length, announce: Object.keys(announce).length, sent: sentCount, failed: failed };
}
