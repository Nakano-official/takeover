/**
 * 候補以外の人（issue #76・#79）
 *
 * 職員が、候補に出ていない学生スタッフへ個別に代行の依頼を送る・確定する前に確かめるところ。Vacancy.gs から分けた（issue #114）。
 *  - getOutsideOptions       : 欠員補充管理の「候補以外から選ぶ」の一覧と、選ぶ前に知っておくこと
 *  - inviteToVacancy         : 候補以外の人へ個別に代行の依頼を送る
 *  - requestRecipientsOf_    : 依頼の宛先＝候補＋個別に依頼を送った人（確定・締切・再募集の知らせにも使う・Notify.gs）
 *  - isInvited_ / involvedStaffIdsOf_ : 個別に依頼を送った（または答えた）人か（回答画面で答えられるか・Vacancy.gs）
 *  - assertOutsidePersonOk_  : 確定・依頼で弾く人（欠勤した本人・同じコマの担当・学生スタッフでない人。Manage.gs の確定からも使う）
 *  - isRecruitOpen_          : 依頼を送れる（まだ募集している）欠員か
 * 候補選びは Candidates.gs、締切の判定は Deadline.gs、通知は Notify.gs。
 */

// ─── 候補以外の人（issue #76・#79）─────────────────────────────

/** この欠員（かたまりなら全部）に responses の行がある人の staff_id（依頼を送った人・答えた人・自分から入った人） */
function involvedStaffIdsOf_(vacancy) {
  const ids = vacancyGroupOf_(vacancy).map(function (v) { return String(v.vacancy_id).trim(); });
  const out = [];
  readRows_(SHEET.RESPONSES).forEach(function (r) {
    const sid = String(r.staff_id).trim();
    if (sid && ids.indexOf(String(r.vacancy_id).trim()) !== -1 && out.indexOf(sid) === -1) out.push(sid);
  });
  return out;
}

/** 職員が個別に依頼を送った（または答えた）人か。候補でなくても回答画面で答えられる（issue #79） */
function isInvited_(vacancy, staffId) {
  return involvedStaffIdsOf_(vacancy).indexOf(String(staffId).trim()) !== -1;
}

/**
 * 代行の依頼の宛先＝候補＋職員が個別に依頼を送った人（issue #79）。
 * 確定・締切・再募集の知らせも、依頼が届いた人みんなへ送るために使う（Notify.gs）。
 * 欠勤した本人と同じコマの担当は入れない。
 * @return {Array<{staff_id:string, name:string, invited:boolean}>}
 */
function requestRecipientsOf_(vacancy, course) {
  const list = findCandidatesForBlock_(
    blockCoursesOfVacancy_(vacancy), [course.staff_a_id, course.staff_b_id], vacancy.date)
    .map(function (c) { return { staff_id: c.staff_id, name: c.name, invited: false }; });
  const seen = {};
  list.forEach(function (c) { seen[String(c.staff_id).trim()] = true; });
  const exclude = [course.staff_a_id, course.staff_b_id, vacancy.absent_staff_id]
    .map(function (x) { return String(x || '').trim(); });
  const nameById = buildNameMap_();
  involvedStaffIdsOf_(vacancy).forEach(function (sid) {
    if (seen[sid] || exclude.indexOf(sid) !== -1) return;
    seen[sid] = true;
    list.push({ staff_id: sid, name: nameById[sid] || sid, invited: true });
  });
  return list;
}

/** 候補以外の人を確定・依頼するときに、弾く人（欠勤した本人・同じコマの担当・学生スタッフでない人） */
function assertOutsidePersonOk_(vacancy, staffId) {
  const sid = String(staffId).trim();
  const staff = findRow_(SHEET.STAFFS, 'staff_id', sid);
  if (!staff || !worksAsStudent_(staff.role)) throw new Error('学生スタッフを選んでください。');
  if (String(vacancy.absent_staff_id).trim() === sid) throw new Error('欠勤した本人は選べません。');
  const blocked = {};
  blockCoursesOfVacancy_(vacancy).forEach(function (c) {
    [c.staff_a_id, c.staff_b_id].forEach(function (x) { if (String(x || '').trim()) blocked[String(x).trim()] = true; });
  });
  if (blocked[sid]) throw new Error('このコマの担当の人は選べません。');
  return staff;
}

/**
 * 欠員補充管理の「候補以外から選ぶ」の一覧（issue #76・#79）。候補以外の学生スタッフと、選ぶ前に知っておくこと。
 * 欠勤した本人と同じコマの担当は出さない。候補は今の候補の一覧に出ているので出さない。
 * @return {{vacancy_id:string, open:boolean, people:Array<{staff_id, name, warnings:Array<string>, canInvite:boolean, inviteNote:string, answer:string}>}}
 */
function getOutsideOptions(vacancyId) {
  requireStaff_();
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');

  const ctx = { staffs: readRows_(SHEET.STAFFS), courses: readRows_(SHEET.COURSES), vacancies: readRows_(SHEET.VACANCIES) };
  const candidateIds = {};
  findCandidatesForBlock_(blockCoursesOfVacancy_(vacancy), [course.staff_a_id, course.staff_b_id], vacancy.date)
    .forEach(function (c) { candidateIds[String(c.staff_id).trim()] = true; });
  const blocked = {};
  blocked[String(vacancy.absent_staff_id).trim()] = true;
  blockCoursesOfVacancy_(vacancy).forEach(function (c) {
    [c.staff_a_id, c.staff_b_id].forEach(function (x) { if (String(x || '').trim()) blocked[String(x).trim()] = true; });
  });
  const answers = {};
  const groupIds = vacancyGroupOf_(vacancy).map(function (v) { return String(v.vacancy_id).trim(); });
  readRows_(SHEET.RESPONSES).forEach(function (r) {
    if (groupIds.indexOf(String(r.vacancy_id).trim()) !== -1) answers[String(r.staff_id).trim()] = String(r.answer || '').trim();
  });
  const unconfirmed = {};
  readRows_(SHEET.CONTACTS).forEach(function (c) {
    if (isUnconfirmedContact_(c)) unconfirmed[String(c.staff_id).trim()] = true;
  });

  const supportType = String(course.support_type || '').trim();
  const slotKey = String(course.day).trim() + String(course.period).trim();
  const busy = busyStaffIds_(course, vacancy.date, ctx);
  const open = isRecruitOpen_(vacancy, course);

  const people = ctx.staffs.filter(function (s) {
    const id = String(s.staff_id).trim();
    return id && worksAsStudent_(s.role) && !blocked[id] && !candidateIds[id];
  }).map(function (s) {
    const id = String(s.staff_id).trim();
    const warnings = [];
    if (slotsOf_(s, supportType).indexOf(slotKey) === -1) warnings.push('この時間に空きコマの登録がありません');
    if (!hasSkillFor_(s, supportType)) warnings.push('「' + supportType + '」を対応できる業務に選んでいません');
    if (busy[id]) warnings.push('同じ時間にほかのコマ（担当か代行）があります');
    if (unconfirmed[id]) warnings.push('本人の確認がまだです（決まった知らせの DM は届きません）');
    const answer = answers[id] || '';
    var inviteNote = '';
    if (!open) inviteNote = '募集が閉じているので、依頼は送れません';
    else if (unconfirmed[id]) inviteNote = '本人の確認がまだなので、依頼は送れません';
    else if (answer) inviteNote = answer === ANSWER.INVITED ? 'もう依頼を送っています' : 'もう回答があります（' + answer + '）';
    return { staff_id: id, name: String(s.name || '').trim(), warnings: warnings, canInvite: !inviteNote, inviteNote: inviteNote,
      answer: answer === ANSWER.INVITED ? '依頼済' : answer };
  });
  people.sort(function (a, b) { return a.warnings.length - b.warnings.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0); });
  return { vacancy_id: String(vacancy.vacancy_id).trim(), open: open, people: people };
}

// 依頼を送れる（＝まだ募集している）欠員か。決着済み・授業が終わった・過ぎた日・休講・授業の無い日は送らない
function isRecruitOpen_(vacancy, course) {
  if (String(vacancy.result || '').trim()) return false;
  if (isVacancyPastDeadline_(vacancy, course)) return false;
  if (dateToStr_(vacancy.date) < todayJst_()) return false;
  if (notHeldNotice_(course, dateToStr_(vacancy.date))) return false;
  return true;
}

/**
 * 職員が、候補以外の人へ個別に代行の依頼を送る（issue #79）。候補と同じ依頼の DM（回答画面のリンク付き）を送り、
 * responses に「依頼済」の行を置く（列は増やさない）。この行がある人は回答画面で答えられ、確定・締切の知らせも届く。
 * 本人の確認がまだの人には送らない（D64）。DM が届かなかったときは、記録は残して理由を返す（職員が電話で知らせる）。
 * @return {{ok:true, sent:boolean, reason:string, phone:string}}
 */
function inviteToVacancy(vacancyId, staffId) {
  requireStaff_();
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');
  const staff = assertOutsidePersonOk_(vacancy, staffId);
  const sid = String(staff.staff_id).trim();
  if (!isRecruitOpen_(vacancy, course)) throw new Error('この欠員の募集は閉じています（決着済み・授業が終わった・休講など）。依頼は送れません。');
  // 候補かどうかは、一覧（getOutsideOptions）・自動の依頼と同じく、かたまり（D45）全体で見る（PR #81 のレビュー）。
  // 授業の枠だけ空いていて移動の枠が空いていない人は、かたまりの候補ではないので、ここから依頼を送る
  const blockCandidate = findCandidatesForBlock_(blockCoursesOfVacancy_(vacancy), [course.staff_a_id, course.staff_b_id], vacancy.date)
    .some(function (c) { return String(c.staff_id).trim() === sid; });
  if (blockCandidate) throw new Error('この人は候補なので、もう依頼が届いています。');
  const contact = findRow_(SHEET.CONTACTS, 'staff_id', sid);
  if (!contact) throw new Error('この人は連絡先DBに行がありません（スタッフ管理の「ログイン不可」）。');
  if (isUnconfirmedContact_(contact)) throw new Error('この人は本人の確認がまだなので、依頼は送れません。');

  // 記録（同じ人に二重に送らない。判断と書き込みはロックの中で）
  const done = withLock_(function () {
    if (isInvited_(vacancy, sid)) return false;
    upsertRow_(SHEET.RESPONSES, { vacancy_id: String(vacancy.vacancy_id).trim(), staff_id: sid },
      { answer: ANSWER.INVITED, answered_at: '' });
    // 候補が0人で募集せずに閉じた欠員（close_notified_at が入っている）でも、依頼を送ったら募集が始まる。
    // 授業の終わりで「締め切りました」を依頼した人と職員へ届けるため、締切の知らせの対象に戻す（PR #81 のレビュー）
    vacancyGroupOf_(vacancy).forEach(function (v) {
      if (String(v.close_notified_at || '').trim() && !String(v.result || '').trim()) {
        updateRow_(SHEET.VACANCIES, 'vacancy_id', String(v.vacancy_id).trim(), { close_notified_at: '' });
      }
    });
    return true;
  });
  if (!done) throw new Error('この人には、もう依頼を送っています（または回答があります）。');

  const r = notifyInvite_(String(vacancy.vacancy_id).trim(), sid);
  return { ok: true, sent: !!r.sent, reason: r.reason || '', phone: r.sent ? '' : String(contact.phone || '').trim() };
}
