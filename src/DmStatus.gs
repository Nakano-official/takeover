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
    sendDms_([{ key: id, text: user.name + ' さん\n' + DM_WELCOME_TEXT }]);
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
