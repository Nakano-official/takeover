/**
 * Graduation.gs — 卒業・退職した学生スタッフを「卒業」にする（issue #135・#116）。職員の画面（スタッフ管理）から使う。
 *
 * これまで名簿に在籍の印が無く、卒業した人も代行の候補・依頼の DM・担当の選択肢に残り、ログインもできた。
 * 卒業にすると（staffs.role を「学生」→「卒業」に付け替える）：
 *   - ログインできない（lookupIdentity_ が null を返し、「登録がありません」の画面になる）
 *   - 代行の候補・依頼の DM・空きコマの登録のお願い（D71）・シフト入力の担当の選択肢から外れる
 *     （どれも worksAsStudent_ で絞っているので、「卒業」は何もしなくても外れる）
 *   - スタッフ管理の一覧と数からは外れ、区分「卒業した人」で見られる
 *   - staffs の行は残す。過去の欠員・代行の記録に氏名を出すため（消すのは保存の期間が決まってから・issue #135）
 *   - 連絡先（学籍番号・電話）は消さない。いつ消してよいかは支援室に確かめてから決める（issue #116 の「決めていないこと」）
 *
 * 止める（その人だけ卒業にしない）とき：
 *   - 区分が「学生」でない（職員・管理者は名簿のスプレッドシートで直す。管理者の勤務を誤って止めないように）
 *   - まだ終わっていない学期のコマの担当になっている（先に担当を外す。外さないと、その授業に誰も来なくなる）
 *   - 今日以降の代行に決まっている
 *
 * 取り消し（unmarkGraduated）は「卒業」→「学生」に戻すだけ。消したものは無いので、そのまま元に戻る。
 */

const GRADUATE_MAX_AT_ONCE = 300;   // 1回に卒業にできる人数（名簿の全員より多い数。誤って巨大な配列を送られたときの止め）

/**
 * 卒業にする（職員だけ）。
 * @param {Array<string>} staffIds
 * @return {{marked:Array<{staff_id:string,name:string}>, skipped:Array<{staff_id:string,name:string,why:string}>}}
 */
function markGraduated(staffIds) {
  requireStaff_();
  const ids = normalizeGraduateIds_(staffIds);

  // 担当のコマ・決まった代行は、ロックの外で読む（書くのは staffs だけ。CLAUDE.md の 9：
  // ロックの中で書き込み対象と別のシートを読んで判断しない）。読んだあとに担当を付けられても、
  // シフト入力は卒業の人を担当にできない（validateCoursePayload_）ので、重なるのは一瞬だけ
  const blockers = graduationBlockers_(ids);

  const result = withLock_(function () {
    const byId = {};
    readRows_(SHEET.STAFFS).forEach(function (s) { byId[String(s.staff_id || '').trim()] = s; });
    const marked = [];
    const skipped = [];
    ids.forEach(function (id) {
      const s = byId[id];
      const name = s ? String(s.name || '').trim() : '';
      const role = s ? String(s.role || '').trim() : '';
      var why = '';
      if (!s) why = '名簿にいません。';
      else if (isGraduated_(role)) why = 'すでに卒業になっています。';
      else if (role !== ROLE_STUDENT) why = '区分が「' + (role || '空') + '」なので、この画面からは卒業にできません（名簿のスプレッドシートで直してください）。';
      else if (blockers[id]) why = blockers[id];
      if (why) { skipped.push({ staff_id: id, name: name, why: why }); return; }
      updateRow_(SHEET.STAFFS, 'staff_id', id, { role: ROLE_GRADUATED });
      marked.push({ staff_id: id, name: name });
    });
    return { marked: marked, skipped: skipped };
  });

  // 本人確認のキャッシュ（D48）に残っている「学生」を捨てる。捨てないと最大6時間ログインできてしまう
  if (result.marked.length) advanceIdentityGen_();
  return result;
}

/**
 * 卒業を取り消して「学生」に戻す（職員だけ）。
 * @param {string} staffId
 * @return {{ok:boolean, name:string}}
 */
function unmarkGraduated(staffId) {
  requireStaff_();
  const id = String(staffId == null ? '' : staffId).trim();
  if (!id) throw new Error('スタッフが選ばれていません。');
  const name = withLock_(function () {
    const s = findRow_(SHEET.STAFFS, 'staff_id', id);
    if (!s) throw new Error('名簿にいません。画面を開き直してください。');
    if (!isGraduated_(s.role)) throw new Error('この人は卒業になっていません。画面を開き直してください。');
    updateRow_(SHEET.STAFFS, 'staff_id', id, { role: ROLE_STUDENT });
    return String(s.name || '').trim();
  });
  advanceIdentityGen_();
  return { ok: true, name: name };
}

// ─── 内部 ──────────────────────────────────────────────────

function normalizeGraduateIds_(staffIds) {
  if (!Array.isArray(staffIds)) throw new Error('スタッフの一覧が不正です。');
  const seen = {};
  const ids = [];
  staffIds.forEach(function (x) {
    const id = String(x == null ? '' : x).trim();
    if (!id || seen[id]) return;
    seen[id] = true;
    ids.push(id);
  });
  if (!ids.length) throw new Error('卒業にする人を選んでください。');
  if (ids.length > GRADUATE_MAX_AT_ONCE) throw new Error('一度に卒業にできるのは ' + GRADUATE_MAX_AT_ONCE + ' 人までです。');
  return ids;
}

/**
 * 卒業にすると困る人と、その理由（staff_id → 文）。
 *   - まだ終わっていない学期（終わりの日が今日以降・学期が分からないものも含む）の毎週のコマの担当
 *   - 今日以降の単発のコマの担当
 *   - 今日以降の欠員で代行に決まっている
 */
function graduationBlockers_(ids) {
  const want = {};
  ids.forEach(function (id) { want[id] = true; });
  const today = todayJst_();
  const termEnd = {};
  readTerms_().forEach(function (t) { termEnd[t.term_id] = t.end_date; });

  const courseCount = {};
  readRows_(SHEET.COURSES).forEach(function (c) {
    const date = courseDate_(c);
    var upcoming;
    if (date) upcoming = date >= today;
    else {
      const end = termEnd[String(c.quarter || '').trim()];
      upcoming = !end || end >= today;   // 学期が分からないコマは、終わっていない側に倒す
    }
    if (!upcoming) return;
    [c.staff_a_id, c.staff_b_id].forEach(function (raw) {
      const id = String(raw || '').trim();
      if (want[id]) courseCount[id] = (courseCount[id] || 0) + 1;
    });
  });

  const subCount = {};
  readRows_(SHEET.VACANCIES).forEach(function (v) {
    const id = String(v.substitute_staff_id || '').trim();
    if (!want[id]) return;
    const date = dateToStr_(v.date);
    if (date && date >= today) subCount[id] = (subCount[id] || 0) + 1;
  });

  const out = {};
  ids.forEach(function (id) {
    const parts = [];
    if (courseCount[id]) parts.push('まだ終わっていない学期のコマの担当です（' + courseCount[id] + ' コマ）。シフト入力で担当を外してください。');
    if (subCount[id]) parts.push('今日以降の代行に決まっています（' + subCount[id] + ' 件）。欠員補充管理で代行者を替えてください。');
    if (parts.length) out[id] = parts.join('');
  });
  return out;
}
