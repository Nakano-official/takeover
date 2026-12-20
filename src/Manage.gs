/**
 * 欠員補充管理（manage 画面・職員限定）と、代行者なしで決着させるときの提案と選べる結果（D22・issue #52）
 *
 * 欠員補充管理の画面（manage.html）から呼ばれるサーバー関数群。Vacancy.gs から分けた（issue #114）。
 *  - getVacanciesForManage                       : 欠員一覧を回答状況・候補・電話つきで返す
 *  - confirmSubstitute / setVacancyResult        : 代行者を確定する／代行者なしで決着させる
 *  - reopenVacancy                               : 確定済みの欠員を未確定に戻す（締切前なら再募集する）
 *  - closeNotHeldVacancies_                      : その日に授業が無くなった欠員を「休講」で決着させる
 *  - suggestSettleResult_ / settleOptionsFor_    : 決着の提案と選べる結果（欠勤連絡・締切の処理からも使う）
 * 状態遷移（tryTransitionVacancy_ / transitionVacancyOrThrow_）は Vacancy.gs、締切の判定は Deadline.gs、
 * 候補以外の人を確定するときの確かめ（assertOutsidePersonOk_）は Outside.gs。
 */

// ─── 欠員補充管理（manage画面用・職員限定）─────────────────

/**
 * 欠員一覧を回答状況つきで返す（職員のダッシュボード用）。
 */
function getVacanciesForManage() {
  requireStaff_();

  // 各シートは一度だけ読み、findCandidates_ に ctx として渡して
  // 欠員ごとのフルリード（courses/staffs/vacancies）を防ぐ（最適化）。
  const allStaffs = readRows_(SHEET.STAFFS);
  const allCourses = readRows_(SHEET.COURSES);
  const allVacancies = readRows_(SHEET.VACANCIES);
  const ctx = { staffs: allStaffs, courses: allCourses, vacancies: allVacancies };

  const nameById = {};
  allStaffs.forEach(function (s) { nameById[String(s.staff_id).trim()] = s.name; });
  const periodById = buildPeriodMap_();
  const courseById = {};
  allCourses.forEach(function (c) {
    courseById[String(c.course_id).trim()] = c;
  });

  // 連絡先（電話）。連絡先DBは職員のみ＝この画面（職員限定）でのみ表示する（D4）。
  const phoneById = {};
  readRows_(SHEET.CONTACTS).forEach(function (c) {
    phoneById[String(c.staff_id).trim()] = String(c.phone || '').trim();
  });

  // 欠員ごとの回答をまとめる（＋ staff_id → answer の索引）
  const responsesByVacancy = {};
  const answerByVacancy = {};
  readRows_(SHEET.RESPONSES).forEach(function (r) {
    const vid = String(r.vacancy_id).trim();
    const sid = String(r.staff_id).trim();
    if (!responsesByVacancy[vid]) responsesByVacancy[vid] = [];
    responsesByVacancy[vid].push({
      staff_id: r.staff_id,
      name: nameById[sid] || r.staff_id,
      answer: r.answer,
      answered_at: String(r.answered_at || ''),
    });
    if (!answerByVacancy[vid]) answerByVacancy[vid] = {};
    answerByVacancy[vid][sid] = r.answer;
  });

  // 前の学期の確定済みの欠員は出さない（issue #115）。決着していない欠員は古くても出す（職員の判断が残っている）
  const since = manageListSince_(readTerms_());
  return allVacancies.filter(function (v) {
    if (!String(v.result || '').trim()) return true;
    return !since || dateToStr_(v.date) >= since;
  }).map(function (v) {
    const vid = String(v.vacancy_id).trim();
    const course = courseById[String(v.course_id).trim()] || {};
    const p = periodById[String(course.period || '').trim()] || {};
    const subId = String(v.substitute_staff_id || '').trim();
    const resolved = !!String(v.result || '').trim();

    // 募集がクローズ済みで未決着＝**職員の決着待ち**（D22）。この画面で最優先に見せる状態。
    // システムは result を書かないので、放っておくと誰も動かないまま授業開始を迎える。
    const closed = !resolved && isRecruitClosed_(v, course);

    // 未解決のみ、電話フロー用に「候補（空きコマ学生）＋電話＋回答状況」を付ける。
    // 返信が来ないとき、職員がこの電話番号に直接連絡して口頭で決めるための導線。
    var candidates = [];
    if (!resolved && String(course.course_id || '').trim()) {
      candidates = findCandidates_(course, [course.staff_a_id, course.staff_b_id], v.date, ctx)
        .map(function (cand) {
          const sid = String(cand.staff_id).trim();
          const answer = (answerByVacancy[vid] && answerByVacancy[vid][sid]) || '';
          return {
            staff_id: cand.staff_id,
            name: cand.name,
            // 辞退した候補には電話番号を出さない（e2eテストでの指摘）。
            // 全員に番号が並んでいると「まだ反応していないのは誰か」が読めず、
            // 断った相手にもう一度かけてしまう。電話をかける先＝未回答の候補だけに絞る。
            phone: answer === ANSWER.DECLINE ? '' : (phoneById[sid] || ''),
            answer: answer,
          };
        });
      // 職員が個別に依頼を送った人（候補以外・issue #79）。回答の状況と電話を候補と同じく出す
      const listed = {};
      candidates.forEach(function (c) { listed[String(c.staff_id).trim()] = true; });
      Object.keys((answerByVacancy[vid] || {})).forEach(function (sid) {
        const answer = answerByVacancy[vid][sid];
        if (listed[sid]) return;   // 候補でない人に responses の行がある＝職員が依頼を送った人
        listed[sid] = true;
        candidates.push({
          staff_id: sid,
          name: nameById[sid] || sid,
          phone: answer === ANSWER.DECLINE ? '' : (phoneById[sid] || ''),
          answer: answer === ANSWER.INVITED ? '' : answer,
          outside: true,
        });
      });
    }

    return {
      vacancy_id: v.vacancy_id,
      date: dateToStr_(v.date),
      day: course.day || '',
      period: String(course.period || '').trim(),
      periodLabel: periodLabelOf_(course.period, periodById[String(course.period || '').trim()]),
      time: courseTimeText_(course, periodById),   // 移動を含む勤務時間（D58）
      // 並べ替えの鍵（日付＋始まりの時刻）。画面が新しい順・近い順に並べる（issue #115）
      sortKey: dateToStr_(v.date) + ' ' + (course.course_id ? hhmmText_(courseWorkSpan_(course, periodById).start) : ''),
      absentName: nameById[String(v.absent_staff_id).trim()] || v.absent_staff_id,
      result: String(v.result || '').trim(),
      substituteName: subId ? (nameById[subId] || subId) : '',
      // 募集は終わったが決着していない（＝職員が「1人テイク／職員対応」を決める番）
      awaitingDecision: closed,
      // 決着の手がかり（相方が残るか）。提案であって、システムは書き込まない（D22）
      suggestion: closed
        ? suggestSettleResult_(course, dateToStr_(v.date), String(v.absent_staff_id).trim(), allVacancies)
        : '',
      // 代行なしで決着させるときに選べる結果（介助に「1人テイク」は出さない・issue #52）
      settleOptions: resolved || !String(course.course_id || '').trim() ? [] :
        settleOptionsFor_(course, dateToStr_(v.date), String(v.absent_staff_id).trim(), allVacancies),
      // 判断に要るコマの情報（issue #53）。電話の前に別の画面でコマを探さなくてよいように
      support_type: String(course.support_type || '').trim(),
      user_student: String(course.user_student || '').trim(),
      subject: String(course.subject || '').trim(),
      room: String(course.room || '').trim(),
      responses: responsesByVacancy[vid] || [],
      candidates: candidates,
      // 通知の状態（通知済／一部通知／通知失敗）。一部未達・失敗は画面で目立たせ、返事の無い候補へ電話する目安にする（D65）
      notify_status: String(v.notify_status || '').trim(),
    };
  });
}

/**
 * 欠員補充管理に確定済みの欠員を出す最初の日（issue #115）。今の学期の始まり。
 * 今日を含む学期のうち、いちばん早く始まったもの（後期と4Qなら後期）。学期の合間は、直前に始まった学期。
 * 学期が1つも無ければ空（＝絞らない）。
 * @param {Array<{start_date, end_date}>} terms
 * @return {string} YYYY-MM-DD か ''
 */
function manageListSince_(terms) {
  const today = todayJst_();
  const started = (terms || []).filter(function (t) { return t.start_date && t.start_date <= today; });
  if (!started.length) return '';
  const current = started.filter(function (t) { return t.end_date && today <= t.end_date; });
  const pick = current.length ? current : started;
  return pick.map(function (t) { return t.start_date; }).sort()[current.length ? 0 : pick.length - 1];
}

/**
 * 決まっていない欠員のうち、その日に授業が無くなったもの（あとから登録した授業の無い日・学期の日付の変更・休講）を
 * 「休講」で決着させ、まだ先の日なら候補へ締め切りを知らせる。個別の休講（D60・cancelClass）と同じ扱い。
 * 授業の無い日の登録・学年暦の取り込みのあとと、時間トリガー（取りこぼし）から呼ぶ（PR #121 のレビュー）。
 * 単発コマ（この日だけの補講）は授業の無い日を見ないので、決着させない。
 * result が空のときだけ書く（claimIfEmpty_）ので、同時に代行が決まっても上書きしない。
 * @param {Array<string>} [onlyVacancyIds] この欠員だけを見る（closeExpiredRecruits の e2e 用の絞り込みと同じ）
 * @return {Array<string>} 決着させた欠員の ID
 */
function closeNotHeldVacancies_(onlyVacancyIds) {
  const cal = classCalendar_();
  const today = todayJst_();
  const courseById = {};
  readRows_(SHEET.COURSES).forEach(function (c) { courseById[String(c.course_id).trim()] = c; });
  const closed = [];
  readRows_(SHEET.VACANCIES).forEach(function (v) {
    const vid = String(v.vacancy_id || '').trim();
    if (!vid || String(v.result || '').trim()) return;
    if (onlyVacancyIds && onlyVacancyIds.indexOf(vid) === -1) return;
    const course = courseById[String(v.course_id).trim()];
    if (!course) return;
    const dateStr = dateToStr_(v.date);
    if (!notHeldNotice_(course, dateStr, cal)) return;
    const claim = claimIfEmpty_(SHEET.VACANCIES, 'vacancy_id', vid, 'result', { result: VACANCY_RESULT.CANCELLED });
    if (claim.ok && claim.claimed) closed.push({ id: vid, past: dateStr < today });
  });
  closed.forEach(function (x) {
    if (x.past) return;   // 過ぎた日の募集には知らせない
    try { notifyVacancyClosed_(x.id, VACANCY_RESULT.CANCELLED); } catch (e) { /* 届かなくても決着は残す */ }
  });
  return closed.map(function (x) { return x.id; });
}

/** 休講・授業の無い日の欠員なら止める（代行の確定・issue #46・PR #121）。見つからないときは後段が理由つきで止める */
function assertVacancyNotCancelled_(vacancy) {
  if (!vacancy) return;
  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) return;
  const cancelled = notHeldNotice_(course, dateToStr_(vacancy.date));
  if (cancelled) throw new Error(cancelled + '代行は要りません。');
}

/**
 * 代行者を確定する。result を「補充済」にし substitute_staff_id を記録する。
 * （カレンダー反映は Phase 2 で Calendar.gs から行う）
 */
function confirmSubstitute(vacancyId, substituteStaffId) {
  requireStaff_();
  if (!substituteStaffId) throw new Error('代行者が指定されていません。');
  const target = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  assertVacancyNotCancelled_(target);
  // 候補以外の人も確定できる（issue #76）。ただし、欠勤した本人・同じコマの担当（相方）・学生スタッフでない人は弾く
  if (target) assertOutsidePersonOk_(target, substituteStaffId);

  // result が空のときだけ atomically 確定する（settle 遷移）。
  // 職員の確定中に候補者が respondToVacancy で先着確定するケースを防ぐ（D1違反の是正・backlog 10-1）。
  transitionVacancyOrThrow_(vacancyId, 'settle',
    { result: VACANCY_RESULT.FILLED, substitute_staff_id: substituteStaffId });

  // 確定を関係者へ通知（先着確定と挙動を揃える・review #8）
  var notify;
  try {
    notify = notifyVacancyFilled_(vacancyId, substituteStaffId);
  } catch (e) {
    notify = { error: e.message };
  }
  return { ok: true, notify: notify };
}

/**
 * 代行者なしで決着させる（1人テイク / 職員対応）。
 */
function setVacancyResult(vacancyId, result) {
  requireStaff_();
  if (VACANCY_RESULT_VALUES.indexOf(result) === -1 || result === VACANCY_RESULT.FILLED) {
    throw new Error('指定できる結果は「' + VACANCY_RESULT.SOLO + '」または「' + VACANCY_RESULT.STAFF + '」です。');
  }
  // そのコマ・その日に成り立たない決着は受け付けない（issue #52）。画面にボタンが無くても、直接呼ばれたら止める
  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  // その日に授業が無い（休講・授業の無い日）なら、1人テイク・職員対応も要らない（PR #121 のレビュー）
  assertVacancyNotCancelled_(vacancy);
  const course = vacancy ? findRow_(SHEET.COURSES, 'course_id', vacancy.course_id) : null;
  if (vacancy && course &&
      settleOptionsFor_(course, dateToStr_(vacancy.date), vacancy.absent_staff_id).indexOf(result) === -1) {
    throw new Error(String(course.support_type || '').trim() === '介助'
      ? 'この欠員は介助です。介助は1人体制なので「' + VACANCY_RESULT.SOLO + '」にはできません。代行を確定するか「' + VACANCY_RESULT.STAFF + '」にしてください。'
      : 'この日のこのコマには、ほかに入る担当がいません（相方も欠勤など）。「' + VACANCY_RESULT.SOLO + '」にはできません。代行を確定するか「' + VACANCY_RESULT.STAFF + '」にしてください。');
  }

  // result が空のときだけ atomically 決着する（settle 遷移）。
  // 職員の決着中に候補者が先着確定するケースを防ぐ（D1違反の是正・backlog 10-1）。
  transitionVacancyOrThrow_(vacancyId, 'settle', { result: result, substitute_staff_id: '' });

  // 募集終了を候補者へ通知（先着確定と挙動を揃える・review #8）
  var notify;
  try {
    notify = notifyVacancyClosed_(vacancyId, result);
  } catch (e) {
    notify = { error: e.message };
  }
  return { ok: true, notify: notify };
}

/**
 * 確定済みの欠員を未確定（オープン）に戻す（職員のみ・review再レビューA）。
 * 候補0人で自動決着（1人テイク/職員対応）した後などに、見つかった代行者を
 * 充て直したり結果を変えたりするための導線。result と代行者をクリアして開き直す。
 */
function reopenVacancy(vacancyId) {
  requireStaff_();

  // 締切を過ぎてから開き直すのか、まだ募集できる時間帯なのかで挙動が変わる（D22）。
  // 判定に使うコマは、reopen の書き込み前に引いておく（ロックの中で別シートを読まない）。
  const cur = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  const curCourse = cur ? findRow_(SHEET.COURSES, 'course_id', cur.course_id) : null;

  // 休講中のコマは開き直さない（issue #46）。開くと授業の無い日に代行を募集し、確定までできてしまう。
  // 休講を取り消してから開き直す（D60 の手順）
  const cancelled = cur && curCourse ? cancelledNotice_(curCourse, dateToStr_(cur.date)) : '';
  if (cancelled) {
    throw new Error(cancelled + '再募集するときは、先にシフト確認でこのコマを押して休講を取り消してください。');
  }
  // 授業の無い日（あとから学年暦で取り込んだ集中補講日など）も開き直さない（PR #121）
  const notHeld = cur && curCourse ? notHeldNotice_(curCourse, dateToStr_(cur.date)) : '';
  if (notHeld) {
    throw new Error(notHeld + '代行は要りません。授業があるなら、先に学期設定の授業の無い日を直してください。');
  }

  const pastDeadline = cur && curCourse
    ? isVacancyPastDeadline_(cur, curCourse)
    : false;

  // result が非空（決着済み）のときだけ atomically 開き直す（reopen 遷移）。
  // 「旧確定者の控え」と「クリア」を同一ロックで行い、確定処理との競合で
  // 解除通知の宛先がずれるのを防ぐ（backlog 10-1）。旧値は current（書き込み前）から読む。
  //
  // 締切前に戻すなら close_notified_at も消す（もう一度きちんと募集し、締切に達したら
  // 改めて職員へ決着を要求できる状態に戻す）。締切後の再オープンでは消さない
  // ＝トリガーが同じ欠員を拾って職員へ二度目の「決着してください」を投げるのを防ぐ。
  const updates = { result: '', substitute_staff_id: '', notify_status: NOTIFY_STATUS_PENDING };
  if (!pastDeadline) updates.close_notified_at = '';
  const res = transitionVacancyOrThrow_(vacancyId, 'reopen', updates);

  // 書き込み前スナップショットから「補充済で確定していた代行者」を控える（解除通知のため）
  const prevSub = String(res.current.result).trim() === VACANCY_RESULT.FILLED
    ? String(res.current.substitute_staff_id || '').trim()
    : '';

  // 元の確定者へ解除を通知（review 3次レビュー・#8 の対称性に揃える）
  var released = null;
  if (prevSub) {
    try {
      released = notifySubstituteReleased_(vacancyId, prevSub);
    } catch (e) {
      released = { error: e.message };
    }
  }

  // 候補者へ再募集を送る（backlog 10-4）。
  // 従来は notify_status を戻すだけで再送経路が無く、全候補が「募集終了」を受信済みのまま
  // 誰にも再依頼が届かず無人で当日を迎える恐れがあった。notifyNewVacancy_ を再利用する。
  //
  // ただし締切を過ぎているなら再募集はしない（D22）。respondToVacancy が締切超過の回答を
  // 弾くため、依頼を送っても候補は答えられず「押せないボタン」を配るだけになる。
  // この場合の再オープンは「職員が決着をやり直すために開く」操作として扱う。
  var reNotify = null;
  if (pastDeadline) {
    reNotify = { skipped: true, reason: '授業が終わっているため再募集は行いません（職員が決着を記録します）。' };
  } else {
    try {
      reNotify = notifyNewVacancy_(vacancyId, true);
    } catch (e) {
      reNotify = { error: e.message };
    }
  }
  return { ok: true, pastDeadline: pastDeadline, notify: { released: released, reopened: reNotify } };
}

// ─── 決着の提案と選べる結果（D22・issue #52）──────────────────

/**
 * 代行者なしで閉じた欠員について、職員へ示す**決着の提案**を組み立てる（D22）。
 *
 * 欠勤者本人と、同コマ・同日に既に欠勤登録している人（相方も欠勤しているケース）を除いて、
 * 担当が残るなら「1人テイク」、誰も残らないなら「職員対応」。
 *
 * ※ D22 以前はこの戻り値をそのまま `result` に書き込んで自動決着させていた（autoSettleResult_）。
 *   現在は**書き込まない**。相方が残るかどうかは分かるが、その日を実際に1人で回してよいかは
 *   人員配置の判断であり、システムには決められない。職員が manage 画面で決める際の
 *   手がかりとして、通知文面と管理画面に「〜が妥当そう」と添えるだけに留める。
 *
 * 補充候補0人のとき・締切超過の直前欠勤のとき・募集中に締切へ到達したときの**3経路**から使う。
 *
 * @param {Object} course
 * @param {string} dateStr        'yyyy-MM-dd'
 * @param {string} absentStaffId  欠勤者
 * @return {string} VACANCY_RESULT.SOLO / VACANCY_RESULT.STAFF
 */
function suggestSettleResult_(course, dateStr, absentStaffId, allVacancies) {
  const options = settleOptionsFor_(course, dateStr, absentStaffId, allVacancies);
  return options.indexOf(VACANCY_RESULT.SOLO) !== -1 ? VACANCY_RESULT.SOLO : VACANCY_RESULT.STAFF;
}

/**
 * 代行者なしで決着させるときに**選べる結果**（D22・issue #52）。画面のボタン・サーバーの検証・決着の提案が共通で使う。
 *   - 介助 … 1人体制なので「職員対応」だけ。「1人テイク」にすると、介助の担当がいないまま決着済みになり、
 *            対応待ちから消える
 *   - テイク … その日その時間に**担当が残る**なら「1人テイク」も選べる。誰も残らなければ「職員対応」だけ
 * 1人で回してよいかの最終判断は職員がする（D22）。ここは「そもそも成り立たない選択肢」を出さないだけ。
 *
 * @param {Object} course
 * @param {string} dateStr        'yyyy-MM-dd'
 * @param {string} absentStaffId  この欠員の欠勤者
 * @param {Array}  [allVacancies] 読み込み済みの vacancies（一覧で何件も判定するとき用）
 * @return {Array<string>} VACANCY_RESULT.SOLO / VACANCY_RESULT.STAFF の並び（STAFF は必ず入る）
 */
function settleOptionsFor_(course, dateStr, absentStaffId, allVacancies) {
  if (String(course.support_type || '').trim() === '介助') return [VACANCY_RESULT.STAFF];
  return remainingStaffOn_(course, dateStr, absentStaffId, allVacancies).length > 0
    ? [VACANCY_RESULT.SOLO, VACANCY_RESULT.STAFF]
    : [VACANCY_RESULT.STAFF];
}

/**
 * その日そのコマに**実際に入る人**（この欠員の欠勤者を除く）。
 * 担当A・B から、同じ日・同じコマで欠勤している人を除き、その欠勤に代行が決まっていれば（補充済）代行の人を足す。
 * 例：相方も欠勤 → 残らない／相方の欠勤に代行が決まっている → 代行の人が残る
 */
function remainingStaffOn_(course, dateStr, absentStaffId, allVacancies) {
  const courseId = String(course.course_id).trim();
  const absent = {};
  absent[String(absentStaffId || '').trim()] = true;
  const subs = [];
  (allVacancies || readRows_(SHEET.VACANCIES)).forEach(function (v) {
    if (String(v.course_id).trim() !== courseId || dateToStr_(v.date) !== dateStr) return;
    const a = String(v.absent_staff_id || '').trim();
    if (a) absent[a] = true;
    const sub = String(v.substitute_staff_id || '').trim();
    if (sub && String(v.result || '').trim() === VACANCY_RESULT.FILLED) subs.push(sub);
  });
  const remaining = [course.staff_a_id, course.staff_b_id]
    .map(function (x) { return String(x || '').trim(); })
    .filter(function (id) { return id && !absent[id]; });
  subs.forEach(function (id) { if (remaining.indexOf(id) === -1) remaining.push(id); });
  return remaining;
}
