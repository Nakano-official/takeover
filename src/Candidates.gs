/**
 * 代行の候補を選ぶ（候補スクリーニング）
 *
 * 欠員のコマの曜日・時限に空きがあり、その業務に対応できて、同じ時間にほかの仕事が無い学生スタッフを選ぶ。
 * 欠勤連絡・回答・自分から代行に入る・欠員補充管理・候補以外の人への依頼（Absence.gs・Vacancy.gs・Manage.gs・Outside.gs）から呼ばれる。Vacancy.gs から分けた（issue #114）。
 *  - findCandidates_          : 1つのコマの候補
 *  - findCandidatesForBlock_  : かたまり（授業＋前後の移動・D45）全体の候補
 *  - isCandidate_             : その人が候補か
 *  - busyStaffIds_ / hasSkillFor_ : 同じ時間に仕事がある人／その業務に対応できるか
 */

/**
 * コマの曜日・時限に空きがある学生を代行候補として抽出する。
 * available_slots は「月1,月2,火3」形式。コマのスロットキーは day+period（例：月1）。
 *
 * 同一スロットでの二重起用を防ぐため、以下も除外する（review #1）：
 *  - 同じクォーター・曜日・時限の「別コマ」の担当になっている学生
 *    （毎週その枠は埋まるため。available_slots と courses は別収集でドリフトしうる）
 *  - date 指定時：その日付・同じスロットで既に代行確定済み（substitute）の学生
 *
 * @param {Object} course           対象コマ
 * @param {Array}  excludeStaffIds  除外するスタッフID（欠勤者・相方など）
 * @param {string} [date]           欠勤日（YYYY-MM-DD）。指定時は当日の代行確定者も除外
 * @param {Object} [ctx]            読み込み済みの行データ {staffs, courses, vacancies}。
 *                                  渡すとシート再読込を省く（一覧で多数回呼ぶ場合の最適化）。
 *                                  省略時は各シートを内部で読む（従来動作・後方互換）。
 */
function findCandidates_(course, excludeStaffIds, date, ctx) {
  const slotKey = String(course.day).trim() + String(course.period).trim();
  const exclude = (excludeStaffIds || []).map(function (x) { return String(x).trim(); });
  const supportType = String(course.support_type || '').trim();        // テイク / 介助
  const busy = busyStaffIds_(course, date, ctx);

  const allStaffs = (ctx && ctx.staffs) || readRows_(SHEET.STAFFS);
  return allStaffs
    .filter(function (s) {
      const id = String(s.staff_id).trim();
      if (!worksAsStudent_(s.role)) return false;                     // 学生スタッフ（学生・管理者）のみ候補
      if (exclude.indexOf(id) !== -1) return false;                   // 欠勤者・相方を除外
      if (busy[id]) return false;                                     // 同一スロットで二重起用になる
      if (slotsOf_(s, supportType).indexOf(slotKey) === -1) return false;   // 該当スロットに空き
      return hasSkillFor_(s, supportType);                            // 対応可能な内容（スキル）
    })
    .map(function (s) {
      return { staff_id: s.staff_id, name: s.name };
    });
}

/**
 * その業務に対応できるか（D9）。**skills が空欄なら、どの業務にも対応しない**（D65・2026-11-25）。
 * 以前は空欄＝全対応だったが、名簿から登録した人は業務が空で始まるうえ、画面が空の人に両方のチェックを
 * 入れて見せていたので、選んだつもりのない業務の依頼まで届きえた。本人が選ぶまで、どの依頼も届けない。
 */
function hasSkillFor_(staff, supportType) {
  const type = String(supportType || '').trim();
  if (!type) return true;
  const skills = String((staff && staff.skills) || '').split(',')
    .map(function (x) { return x.trim(); }).filter(Boolean);
  return skills.indexOf(type) !== -1;
}

/**
 * そのコマと**同じ曜日・時限に、もう仕事が入っている人**（staff_id → true）。
 * 代行候補（findCandidates_）と、自分から代行に入る判定（selfClaimBlocker_・D50）で共通。
 *   - 同じ時限の別のコマの担当。**学期の名前ではなく、実際に同じ時間に授業があるか**で見る（issue #43）。
 *     後期と 4Q のように学期が違っても、同じ日に両方の授業があれば同じ人は入れない
 *       - date を渡したとき：別のコマが**その日に実際にあるか**（courseHeldOn_：学期の曜日ごとの範囲・
 *         授業の無い日・単発の日付・個別の休講）。その日が休講のコマの担当は、その時間は空いている
 *       - date が無いとき：その曜日に同時に授業がある学期（concurrentTermSet_・シフト入力の二重起用チェックと同じ）で、
 *         開催回が重なるもの（単発コマは別の日なら競合しない・D27）
 *   - date を渡したとき：その日・同じ時限で既に代行が確定している人
 */
function busyStaffIds_(course, date, ctx) {
  const slotKey = String(course.day).trim() + String(course.period).trim();
  const quarter = String(course.quarter).trim();
  const courseId = String(course.course_id).trim();
  const dateStr = date ? dateToStr_(date) : '';

  // 一覧で何度も呼ぶときのために、学期の範囲は ctx に1回だけ持つ
  const cal = (ctx && ctx.cal) || classCalendar_();
  if (ctx && !ctx.cal) ctx.cal = cal;
  const sameTime = dateStr ? null : concurrentTermSet_(quarter, readTerms_(), String(course.day).trim(), cal);

  // 同一スロットで「埋まっている」学生（ダブルブッキング除外用）
  const allCourses = (ctx && ctx.courses) || readRows_(SHEET.COURSES);
  const slotOf = {};   // course_id → day+period
  const busy = {};     // staff_id → そのスロットは空けられない
  allCourses.forEach(function (c) {
    const cid = String(c.course_id).trim();
    slotOf[cid] = String(c.day).trim() + String(c.period).trim();
    if (cid === courseId || slotOf[cid] !== slotKey) return;
    const cTerm = String(c.quarter).trim();
    // 日付があるとき、学期の違う毎週のコマは**その学期の期間が分かるときだけ**数える。
    // 期間の無い学期（terms に行が無い古い年度など）は courseHeldOn_ が「ある」とみなすので、
    // 数えると昔のコマの担当まで埋まっている扱いになる
    const overlaps = dateStr
      ? courseHeldOn_(c, dateStr, cal).held &&
        (cTerm === quarter || !!courseDate_(c) || !!(cal && cal.ranges && cal.ranges[cTerm]))
      : !!sameTime[cTerm] && occurrencesOverlap_(courseDate_(course), courseDate_(c));
    if (!overlaps) return;
    [c.staff_a_id, c.staff_b_id].forEach(function (id) {
      id = String(id).trim();
      if (id) busy[id] = true;
    });
  });

  // date 指定時：その日・同スロットで既に代行確定済みの学生も除外
  if (dateStr) {
    const target = dateStr;
    const allVacancies = (ctx && ctx.vacancies) || readRows_(SHEET.VACANCIES);
    allVacancies.forEach(function (v) {
      const sub = String(v.substitute_staff_id || '').trim();
      if (!sub) return;
      if (dateToStr_(v.date) !== target) return;
      if (slotOf[String(v.course_id).trim()] === slotKey) busy[sub] = true;
    });
  }
  return busy;
}

/**
 * かたまり全体で代行できる人（D45）。**すべての枠に空きがある人だけ**。
 *
 * 1枠でも空いていない人を呼ぶと、その人は一部しか受けられない。
 * 「その人じゃないと頼めない」（職員確認）ので、積集合を取る。
 */
function findCandidatesForBlock_(courses, excludeStaffIds, dateStr) {
  var acc = null;
  courses.forEach(function (c) {
    const here = findCandidates_(c, excludeStaffIds, dateStr);
    const ids = {};
    here.forEach(function (x) { ids[String(x.staff_id).trim()] = true; });
    acc = acc === null ? here : acc.filter(function (x) { return ids[String(x.staff_id).trim()]; });
  });
  return acc || [];
}

// スタッフが指定コマの代行候補か（担当A/Bを除外したスクリーニング結果に含まれるか）
// date を渡すと当日のダブルブッキング（別コマ担当・代行確定済み）も考慮する。
function isCandidate_(course, staffId, date) {
  const target = String(staffId).trim();
  return findCandidates_(course, [course.staff_a_id, course.staff_b_id], date).some(function (c) {
    return String(c.staff_id).trim() === target;
  });
}
