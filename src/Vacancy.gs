/**
 * 欠員補充ロジック
 *
 * シフト確認（home.html）のコマの詳細から呼ばれるサーバー関数群（欠勤連絡の画面はなくした・2026-12-04）。
 *  - submitAbsence    : 欠勤を登録し、代行候補を抽出して返す
 *  - 候補の抽出（findCandidates_ など）は Candidates.gs
 *  - 締切の判定（isPastRecruitDeadline_ など）と締切に達した募集を閉じる時間トリガー（closeExpiredRecruits）は Deadline.gs
 *  - 欠員補充管理（getVacanciesForManage・confirmSubstitute・setVacancyResult・reopenVacancy）と決着の提案は Manage.gs
 *
 * 通知の送信は別ファイル（Notify.gs）で行う。ここでは「欠員登録＋候補抽出」までを担う。
 */

const NOTIFY_STATUS_PENDING = '未通知';

// ─── 画面用API（google.script.run から呼ぶ）────────────────

/**
 * 欠勤を登録し、代行候補を抽出して返す。
 * @param {string} courseId 欠勤するコマ
 * @param {string} date     欠勤日（YYYY-MM-DD）
 * @return {{vacancy_id:string, course:Object, candidates:Array}}
 */
function submitAbsence(courseId, date, includeAttached) {
  const user = getOpenUser_();
  if (!user) throw new Error('利用登録がありません。');
  return submitAbsenceAs_(courseId, date, includeAttached, String(user.staff_id).trim(), '');
}

/**
 * 職員が、電話などで受けた欠勤を代わりに登録する（issue #67）。そのあとの流れ（代行の募集・締切・通知）は、
 * 学生が出したときと同じ。だれが登録したかは列を増やさず、職員スペースへの知らせに書き、休む本人へ DM で知らせる。
 * @param {string} staffId 休む人（そのコマの担当でなければ弾く）
 */
function submitAbsenceByStaff(courseId, date, staffId, includeAttached) {
  const me = requireStaff_();
  const sid = String(staffId || '').trim();
  if (!sid) throw new Error('休む人を選んでください。');
  const res = submitAbsenceAs_(courseId, date, includeAttached, sid, String(me.name || '職員').trim());
  // 休む本人へ知らせる（電話で伝えた内容が正しく登録されたかを確かめられるように）。失敗しても登録は登録
  try {
    res.absentNotice = notifyAbsenceByStaff_(res.vacancy_id, sid, String(me.name || '職員').trim());
  } catch (e) {
    res.absentNotice = { sent: false, reason: e.message };
  }
  return res;
}

/**
 * 職員の「欠勤を登録する（代わりに）」の窓に出す、休む人の候補（そのコマの担当）。日付は窓を開いた週のその日。
 * すでにその日の欠勤が出ている人は、選べないように印を付ける。
 * @return {Array<{staff_id:string, name:string, already:boolean, attached:Array<string>}>}
 */
function getAbsenceTargets(courseId, date) {
  requireStaff_();
  const course = findRow_(SHEET.COURSES, 'course_id', courseId);
  if (!course) throw new Error('指定のコマが見つかりません。');
  const dateStr = dateToStr_(date);
  const nameById = buildNameMap_();
  // 決着したかどうかに関係なく、同じ日・同じコマの欠勤があれば「登録済み」（issue #94。学生本人の画面と同じ）
  const open = readRows_(SHEET.VACANCIES).filter(function (v) {
    return dateToStr_(v.date) === dateStr && String(v.course_id).trim() === String(course.course_id).trim();
  });
  return [course.staff_a_id, course.staff_b_id].map(function (x) { return String(x || '').trim(); }).filter(Boolean)
    .map(function (sid) {
      return {
        staff_id: sid,
        name: nameById[sid] || sid,
        already: open.some(function (v) { return String(v.absent_staff_id).trim() === sid; }),
        // 一緒に休む前後の移動介助（D45・古い形の移動のコマがあるときだけ）
        attached: absenceBlockOf_(course, sid, dateStr).filter(function (c) { return c !== course; }).map(labelOfCourse_),
      };
    });
}

// 欠勤の登録の本体（学生の submitAbsence と、職員の submitAbsenceByStaff が使う）。
// absentId＝休む人。byName＝職員が代わりに登録したときの職員の名前（学生本人なら空）
function submitAbsenceAs_(courseId, date, includeAttached, absentId, byName) {
  const course = findRow_(SHEET.COURSES, 'course_id', courseId);
  if (!course) throw new Error('指定のコマが見つかりません。');

  // なりすまし防止：休む人がそのコマの担当か確認（職員が代わりに登録するときも、担当だけ）
  if (!isAssigned_(course, absentId)) {
    throw new Error(byName ? '選んだ人はこのコマの担当ではありません。' : 'あなたはこのコマの担当ではありません。');
  }
  if (!date) throw new Error('欠勤日を指定してください。');

  // 日付バリデーション（review #2）：形式・過去日・曜日一致をチェック
  const dateStr = dateToStr_(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error('欠勤日の形式が不正です。');
  }
  const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  if (dateStr < today) {
    throw new Error('過去の日付には欠勤登録できません。');
  }
  const wd = weekdayOf_(dateStr);
  const courseDay = String(course.day).trim();
  if (wd && courseDay && wd !== courseDay) {
    throw new Error('欠勤日（' + dateStr + '・' + wd + '曜）が、このコマの曜日（' + courseDay + '曜）と一致しません。');
  }

  // 単発コマ（D27）はその日1回しか無いので、実施日と一致するかだけを見る。
  // 学期の開講期間・授業の無い日は見ない（学期外の説明会・行事もありうるため）。
  // ただし個別の休講（D60）は見る。休講の日に欠勤を出すと、要らない代行募集が動く（issue #45）
  const oneOffDate = courseDate_(course);
  if (oneOffDate) {
    if (dateStr !== oneOffDate) {
      throw new Error('このコマは ' + oneOffDate + ' の1回限りです（指定：' + dateStr + '）。');
    }
    const cancelled = cancelledNotice_(course, dateStr);
    if (cancelled) throw new Error(cancelled + '欠勤の連絡は要りません。');
  } else {
    // 毎週のコマ：その日に授業が実際にあること（D53）。曜日ごとの学期の範囲（クォーターの境目）と、
    // 授業の無い日（祝日・全学休講・〇講時以降休講）を見る。学期の日付が未設定ならスキップ（後方互換）。
    const held = courseHeldOn_(course, dateStr, classCalendar_());
    if (!held.held) {
      throw new Error('欠勤日（' + dateStr + '）は、' + held.reason + '。授業のある日を選んでください。');
    }
  }

  // 欠勤のかたまり（D45）。介助の担当が休むと、授業だけでなく前後の移動介助も
  // 同じ人の欠員になる。**募集は1本**にして、通知1通・承諾1回で全部確定させる。
  // includeAttached を false にすれば従来どおり1コマだけ出せる（移動だけ休む等）。
  const block = (includeAttached === false)
    ? [course]
    : absenceBlockOf_(course, absentId, dateStr);

  // 二重登録の防止（同じ人・同じコマ・同じ日の欠員が既にある）。**決着した欠員も数える**（issue #94）。
  // 以前は未解決のものだけを見ていたので、補充済・1人テイク・職員対応のあとに同じ欠勤をもう一度出せ、
  // 候補へ代行の依頼がまた届いていた。決着を変えるときは欠員補充管理の「再オープン」を使う
  // （休講で閉じた欠員も同じ。休講を取り消しても欠員は戻らないので、再オープンする・Cancellation.gs）。
  // かたまりのうち1つでも既に出ていれば止める（部分的に重なった登録を作らない）。
  // **確かめてから書くまでを、1つのロックの中で行う**（PR #84 のレビュー）。学生本人と職員の代わりの登録が
  // 同時に来ても、両方が「まだ無い」と判断して欠員が2件でき、別々の人がそれぞれ確定する、ということが起きないように
  const vacancyIds = withLock_(function () {
    const mine = readRows_(SHEET.VACANCIES).filter(function (v) {
      return dateToStr_(v.date) === dateStr &&
             String(v.absent_staff_id).trim() === absentId;
    });
    var dup = null, dupCourse = null;
    // 選んだコマ（授業）を先に見る。授業も移動介助も出ているときに「チェックを外して」と案内すると、外しても止まる（PR #97 のレビュー）
    const order = [course].concat(block.filter(function (c) { return c !== course; }));
    order.some(function (c) {
      dup = mine.filter(function (v) { return String(v.course_id).trim() === String(c.course_id).trim(); })[0] || null;
      dupCourse = c;
      return !!dup;
    });
    // 一緒に休む前後の移動介助（古い形の移動のコマ・D45）のほうが既に出ている：授業だけなら出せるので、チェックを外すよう案内する。
    // 再オープンへ案内しても、移動介助の欠員は残るので同じところで止まる（学生は再オープンもできない・PR #97 のレビュー）
    if (dup && dupCourse !== course) {
      throw new Error('この日の「' + labelOfCourse_(dupCourse) + '」の欠勤は既に登録されています。' +
        '「' + labelOfCourse_(course) + '」だけを休むときは、「前後の移動介助も一緒に休む」のチェックを外してください。');
    }
    if (dup) {
      const settled = String(dup.result || '').trim();
      throw new Error('この日の「' + labelOfCourse_(dupCourse) + '」の欠勤は既に登録されています' +
        (settled ? '（' + settled + 'で決着済み）。決着を変えるときは、欠員補充管理で再オープンしてください。' : '。'));
    }
    // 欠員を登録する。2件以上なら group_id で束ね、1件なら空のまま（従来と同じ形）。
    // group_id は、ロックの中で採番する最初の欠員の番号から作る（PR #84 のレビュー）。以前は秒単位の時刻で作っていて、
    // 別々の欠勤が同じ秒に登録されると同じ group_id になり、片方の承諾で関係のない欠員まで確定しえた
    const groupId = block.length > 1 ? 'G' + nextId_(SHEET.VACANCIES, 'vacancy_id', 'V') : '';
    return block.map(function (c) {
      return appendRowWithId_(SHEET.VACANCIES, 'vacancy_id', 'V', {
        date: dateStr,
        course_id: String(c.course_id).trim(),
        absent_staff_id: absentId,
        notify_status: NOTIFY_STATUS_PENDING,
        result: '',
        group_id: groupId,
      });
    });
  });
  // 通知・回答の入口になる代表の欠員（かたまりの中心＝授業そのもの）
  const vacancyId = vacancyIds[block.indexOf(course)];

  const courseInfo = {
    course_id: course.course_id,
    day: course.day,
    period: String(course.period).trim(),
    periodLabel: periodLabelOf_(course.period, buildPeriodMap_()[String(course.period).trim()]),
    block: block.map(labelOfCourse_),
  };

  // 代行を募集せずに閉じる共通処理（候補0人・締切超過の両方から使う）。
  //
  // D22 でここは「自動決着」から「募集クローズ」に変わった。**result は書かない**。
  // 1人テイクで回すか職員が入るかは人員配置の判断であり、システムには決められない。
  // result を書いてしまうと欠員一覧から落ち、最も人手を要する欠員が最も見えなくなる。
  // システムがやるのは「募集しないと決めたことを記録し、職員へ決着を要求する」ところまで。
  const closeRecruitWithoutSubstitute_ = function (reason) {
    // 職員が決着させるときの手がかり（相方が残るか）。あくまで提案で、書き込みはしない。
    const suggestion = suggestSettleResult_(course, dateStr, absentId);
    // 締切到達を処理済みとしてマークし、時間トリガーが同じ欠員をもう一度拾わないようにする。
    try {
      vacancyIds.forEach(function (id) {
        updateRow_(SHEET.VACANCIES, 'vacancy_id', id, { close_notified_at: nowString_() });
      });
    } catch (e) { /* マークに失敗してもトリガー側が拾い直すだけなので握りつぶす */ }
    var closeNotify;
    try {
      closeNotify = notifyRecruitClosed_(vacancyId, reason, suggestion, byName);
    } catch (e) {
      closeNotify = { error: e.message };
    }
    return {
      vacancy_id: vacancyId,
      vacancy_ids: vacancyIds,
      course: courseInfo,
      candidates: [],
      recruitClosed: true,
      closeReason: reason,
      suggestion: suggestion,
      notify: closeNotify,
    };
  };

  // 授業（勤務）がもう終わっている → 終わった授業の代行は募集しない（D67。以前は授業開始30分前で区切っていた・D21）。
  // 欠勤の記録は残し、職員スペースへ知らせる。決着は職員が記録する。
  // 授業の30分前を過ぎていても、終わる前なら下でふつうに募集する（職員にも同時に知らせる・notifyNewVacancy_）。
  // かたまり（D45）は1つの募集なので、どれか1つでも終わっていれば募集しない（一覧・承諾・締切の知らせと揃える）
  if (block.some(function (c) { return isPastRecruitDeadline_(dateStr, c); })) {
    const late = closeRecruitWithoutSubstitute_(RECRUIT_CLOSE_REASON.PAST_DEADLINE);
    late.lateAbsence = true;
    return late;
  }

  // 代行候補を抽出（欠勤者と相方＋当日のダブルブッキングを除外）。
  // かたまりのときは**すべての枠に空きがある人だけ**（D45）。1枠でも空いていない人は
  // 一部しか受けられず、「その人じゃないと頼めない」という業務の形に合わない。
  const candidates = findCandidatesForBlock_(
    block, [course.staff_a_id, course.staff_b_id], dateStr);

  // 補充候補が0人 → 募集せずに閉じ、職員へ決着を要求する（review #4・D22）。
  // 以前はここで「1人テイク／職員対応」まで自動で書き込んでいた（D10）が、その判断は職員が行う。
  if (candidates.length === 0) {
    return closeRecruitWithoutSubstitute_(RECRUIT_CLOSE_REASON.NO_CANDIDATES);
  }

  // 職員スペース＋候補者へ通知（失敗しても欠員登録は確定させる）
  var notify;
  try {
    notify = notifyNewVacancy_(vacancyId, false, byName);
  } catch (e) {
    notify = { error: e.message };
  }

  return {
    vacancy_id: vacancyId,
    vacancy_ids: vacancyIds,
    course: courseInfo,
    candidates: candidates,
    notify: notify,
  };
}

/** コマ1件の呼び名（例：月2限 / 月移動介助）。画面と通知で同じ言い方に揃える */
function labelOfCourse_(course) {
  if (!course) return '';
  const p = buildPeriodMap_()[String(course.period).trim()];
  return String(course.day).trim() + periodLabelOf_(course.period, p);
}

// ─── 回答フロー（respond画面用）────────────────────────────

/**
 * 回答画面に表示する欠員情報を返す。ログインユーザーが候補かどうかも返す。
 * @param {string} vacancyId
 */
function getVacancyForRespond(vacancyId) {
  const user = getOpenUser_();
  if (!user) throw new Error('利用登録がありません。');

  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');

  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  const nameById = buildNameMap_();
  const periodById = buildPeriodMap_();
  const p = course ? (periodById[String(course.period).trim()] || {}) : {};

  // 自分の既存回答
  const mine = readRows_(SHEET.RESPONSES).filter(function (r) {
    return String(r.vacancy_id).trim() === String(vacancyId).trim() &&
           String(r.staff_id).trim() === user.staff_id;
  });

  return {
    vacancy_id: vacancyId,
    date: dateToStr_(vacancy.date),   // Date型のまま返すと google.script.run で null になるため文字列化
    day: course ? course.day : '',
    period: course ? String(course.period).trim() : '',
    periodLabel: course
      ? periodLabelOf_(course.period, buildPeriodMap_()[String(course.period).trim()]) : '',
    time: courseTimeText_(course),   // 移動を含む勤務時間（D58）
    // 判断に要るコマの情報（issue #53）。欠員一覧（getOpenVacancies）と同じ範囲。Chat の通知には入れない
    support_type: course ? String(course.support_type || '').trim() : '',
    user_student: course ? String(course.user_student || '').trim() : '',
    subject: course ? String(course.subject || '').trim() : '',
    room: course ? String(course.room || '').trim() : '',
    // かたまり（D45）で一緒に引き受ける、ほかの枠（承諾するとまとめて確定する）
    together: vacancyGroupOf_(vacancy).filter(function (v) {
      return String(v.vacancy_id).trim() !== String(vacancyId).trim() && !String(v.result || '').trim();
    }).map(function (v) {
      const c = findRow_(SHEET.COURSES, 'course_id', v.course_id);
      return c ? labelOfCourse_(c) : '';
    }).filter(Boolean),
    absentName: nameById[String(vacancy.absent_staff_id).trim()] || vacancy.absent_staff_id,
    closed: !!String(vacancy.result).trim(),       // 対応確定済みなら true
    deadlineClosed: course ? isRecruitClosed_(vacancy, course) : false, // 締切で募集終了（D22）
    eligible: course ? (isCandidate_(course, user.staff_id, vacancy.date) || isInvited_(vacancy, user.staff_id)) : false,
    myAnswer: mine.length ? mine[0].answer : '',
  };
}

/**
 * 代行依頼に回答する（承諾 / 辞退）＝先着自動確定（decisions.md D1）。
 *  - 「承諾」: まだ誰も確定していなければ、その場でこの回答者を代行に確定する（職員は介在しない）。
 *             同時承諾は claimIfEmpty_（LockService内の compare-and-set）で1人だけが確保。
 *  - 「辞退」: 記録のみ。欠員は開いたまま。
 * 回答者は Session から特定するため、URLのvacancy_idだけでは他人になりすませない。
 *
 * @return 次のいずれか：
 *   {ok:true,  answer:'承諾', confirmed:true,  notify} … 自分に確定
 *   {ok:true,  answer:'辞退', confirmed:false}        … 辞退を記録
 *   {ok:false, filled:true,   closed:true}            … 既に他の人で埋まった（受付終了）
 */
function respondToVacancy(vacancyId, answer) {
  const user = getOpenUser_();
  if (!user) throw new Error('利用登録がありません。');
  if (answer !== ANSWER.ACCEPT && answer !== ANSWER.DECLINE) throw new Error('回答内容が不正です。');

  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');

  // 対象日を過ぎた募集には回答不可（古いリンクからの後日承諾を弾く・backlog 10-9）。
  // 作成側 submitAbsence にしか過去日拒否が無かった非対称を是正する。
  assertVacancyNotPast_(vacancy.date);

  const course = findRow_(SHEET.COURSES, 'course_id', vacancy.course_id);
  if (!course) throw new Error('対象のコマが見つかりません。');

  // 候補資格チェック（候補か、職員が個別に依頼を送った人だけ・issue #79）
  if (!isCandidate_(course, user.staff_id, vacancy.date) && !isInvited_(vacancy, user.staff_id)) {
    throw new Error('あなたはこの欠員の代行候補ではありません。');
  }

  // 早期判定：既に確定済みなら受け付けない（権威ある判定は後段の claimIfEmpty_）
  if (String(vacancy.result).trim()) {
    return { ok: false, filled: true, closed: true };
  }

  // 授業（勤務）が終わった募集は受け付けない（D22・D67）。
  // ここを開けたままにすると、職員が決着に動き出した後に承諾が入って二重手配になる。
  // 「他の人で埋まった」とは理由が違うので、画面の文言も分ける（deadline フラグ）。
  if (isRecruitClosed_(vacancy, course)) {
    return { ok: false, closed: true, deadline: true, message: MSG_RECRUIT_CLOSED };
  }

  // 休講・授業の無い日の欠員には代行を確定させない（issue #46・PR #121）。ふだんは休講で「休講」に決着して上で弾かれるが、
  // 経路の漏れで開いたままでも、あとから授業の無い日になった欠員でも、ここで止める
  const cancelled = notHeldNotice_(course, dateToStr_(vacancy.date));
  if (cancelled) throw new Error(cancelled + '代行は要りません。');

  // 回答そのものは記録しておく（先着で負けても「承諾した事実」はログに残す）
  upsertRow_(
    SHEET.RESPONSES,
    { vacancy_id: vacancyId, staff_id: user.staff_id },
    { answer: answer, answered_at: nowString_() }
  );

  // 辞退は確定処理を動かさない
  if (answer === ANSWER.DECLINE) {
    return { ok: true, answer: answer, confirmed: false };
  }

  // 承諾 → 先着確保（かたまりごと・通知まで）
  const settled = settleBlockFor_(vacancy, user.staff_id);
  if (!settled.ok) return settled;   // 一瞬差で他の人に確定された → 受付終了
  return {
    ok: true, answer: answer, confirmed: true,
    also_confirmed: settled.also_confirmed,
    notify: settled.notify,
  };
}

/**
 * 欠員を staffId の代行として**先着で**確定し、関係者へ通知する。
 * 代行依頼への承諾（respondToVacancy）と、自分から入る（claimVacancy・D50）の共通部分。
 *
 * result が空のときだけ書く（settle 遷移・CAS）。throwしない低レベル版を使い、
 * 負けたら「埋まりました」を穏当に返す。
 *
 * かたまり（D45）のときは**まとめて確定させる**。授業と前後の移動介助は同じ人の仕事で、
 * 別々の人が受けると引き継ぎが成立しない。代表の欠員を先に確保してから残りを埋める。
 *
 * @return {{ok:false, filled:true, closed:true}|{ok:true, also_confirmed:Array, notify:Object}}
 */
function settleBlockFor_(vacancy, staffId) {
  const vacancyId = String(vacancy.vacancy_id).trim();
  const updates = { result: VACANCY_RESULT.FILLED, substitute_staff_id: staffId };

  const claim = tryTransitionVacancy_(vacancyId, 'settle', updates);
  if (!claim.ok) throw new Error('対象の欠員が見つかりません。');
  if (!claim.applied) return { ok: false, filled: true, closed: true };

  // 同じかたまりの残りも同じ人で確定する。代表を取れた時点でこの人に決まっているので、
  // ここは競合しない（取れなかった枠があれば、その枠だけ職員の決着に回る）。
  const groupIds = [];
  vacancyGroupOf_(vacancy).forEach(function (v) {
    const id = String(v.vacancy_id).trim();
    if (id === vacancyId) return;
    const more = tryTransitionVacancy_(id, 'settle', updates);
    if (more.ok && more.applied) groupIds.push(id);
  });

  // 確定できた → 関係者へ通知（通知失敗でも確定は確定）
  var notify;
  try {
    notify = notifyVacancyFilled_(vacancyId, staffId);
  } catch (e) {
    notify = { error: e.message };
  }
  return { ok: true, also_confirmed: groupIds, notify: notify };   // also_confirmed＝前後の移動介助（D45）
}

// ─── 自分から代行に入る（シフト表・欠員一覧・D50）────────────
//
// 代行依頼の通知は「空きコマを登録している人」にしか届かない（findCandidates_）。
// その日たまたま空いている学生スタッフも入れるように、シフト表の赤いコマと欠員一覧から
// **自分で手を挙げて先着で確定**できるようにする。確定の仕組みは承諾と同じ（settleBlockFor_）。
//
// 代行候補との違いは**空きコマ登録を見ないことだけ**。それ以外は同じ条件で弾く：
//   学生であること／自分の担当コマでないこと（欠勤者・相方）／スキル（D9）／
//   同じ時限に他の担当・代行が無いこと／締切（D21・D22）／対象日を過ぎていないこと。
// かたまり（D45）は**全部の枠で**この条件を満たす人だけが入れる（一部だけ受けられないため）。
// 空きコマを見ない代わりに、画面では「この時間に授業などの予定が無いか」を確認させる。

/**
 * staff がこの欠員（かたまりごと）に自分から入れるか。
 * @param {Object} vacancy vacancies の1行
 * @param {Object} staff   staffs の1行（本人）
 * @param {Object} [ctx]   {courses, vacancies, staffs}（一覧で何件も判定するとき用）
 * @return {string} 入れるなら ''、入れないならその理由（画面にそのまま出す）
 */
function selfClaimBlocker_(vacancy, staff, ctx) {
  if (!staff) return '利用登録がありません。';
  if (!worksAsStudent_(staff.role)) return '代行に入れるのは学生スタッフだけです。';
  if (String(vacancy.result || '').trim()) return 'この欠員はすでに対応が決まっています。';
  const dateStr = dateToStr_(vacancy.date);
  if (dateStr < todayJst_()) return 'この欠員は対象日を過ぎています。';

  const staffId = String(staff.staff_id).trim();
  const allCourses = (ctx && ctx.courses) || readRows_(SHEET.COURSES);
  const courseById = {};
  allCourses.forEach(function (c) { courseById[String(c.course_id).trim()] = c; });

  // かたまりのうち、まだ決まっていない枠すべて（代表を含む）
  const gid = String(vacancy.group_id || '').trim();
  const open = (gid
    ? ((ctx && ctx.vacancies) || readRows_(SHEET.VACANCIES)).filter(function (v) {
      return String(v.group_id || '').trim() === gid;
    })
    : [vacancy]
  ).filter(function (v) { return !String(v.result || '').trim(); });

  for (var i = 0; i < open.length; i++) {
    const v = open[i];
    const course = courseById[String(v.course_id).trim()];
    if (!course) return '対象のコマが見つかりません。';
    if (String(v.absent_staff_id).trim() === staffId) return 'あなたの欠勤です。';
    if (isAssigned_(course, staffId)) return 'あなたが担当しているコマです。';
    if (isRecruitClosed_(v, course)) return MSG_SELF_CLAIM_CLOSED;
    // 休講・授業の無い日には入れない（issue #46・PR #121）
    if (notHeldNotice_(course, dateToStr_(v.date), (ctx && ctx.cal) || null)) return 'この日のこのコマは休講か、授業がありません。代行は要りません。';
    if (!hasSkillFor_(staff, course.support_type)) {
      return '「' + String(course.support_type).trim() + '」はあなたの対応できる業務に入っていません。';
    }
    if (busyStaffIds_(course, v.date, ctx)[staffId]) {
      return 'この時間は、あなたの別の担当か代行が入っています。';
    }
  }
  return '';
}

/**
 * 自分から代行に入る（D50）。入れる条件は selfClaimBlocker_、確定は承諾と同じ先着。
 * 本人は Session から特定する（画面から送られた staff_id は使わない）。
 *
 * @return 次のいずれか：
 *   {ok:true,  confirmed:true, also_confirmed, notify} … 自分に確定
 *   {ok:false, filled:true,   closed:true}             … 既に他の人で埋まった
 *   {ok:false, message}                                … 入れない（理由つき）
 */
function claimVacancy(vacancyId) {
  const user = getOpenUser_();
  if (!user) throw new Error('利用登録がありません。');

  const vacancy = findRow_(SHEET.VACANCIES, 'vacancy_id', vacancyId);
  if (!vacancy) throw new Error('対象の欠員が見つかりません。');
  if (String(vacancy.result || '').trim()) return { ok: false, filled: true, closed: true };

  const staff = findRow_(SHEET.STAFFS, 'staff_id', user.staff_id);
  const blocker = selfClaimBlocker_(vacancy, staff);
  if (blocker) return { ok: false, message: blocker };

  // 欠員補充管理の回答状況に「この人が承諾した」と出るよう、承諾と同じ形で記録しておく
  upsertRow_(
    SHEET.RESPONSES,
    { vacancy_id: String(vacancy.vacancy_id).trim(), staff_id: user.staff_id },
    { answer: ANSWER.ACCEPT, answered_at: nowString_() }
  );

  const settled = settleBlockFor_(vacancy, user.staff_id);
  if (!settled.ok) return settled;
  return { ok: true, confirmed: true, also_confirmed: settled.also_confirmed, notify: settled.notify };
}

/**
 * 欠員一覧（vacancies 画面・D50）。今日以降の**まだ決まっていない欠員**を、
 * かたまり（D45）ごとに1件にまとめて返す。学生には「入れるか／入れない理由」も付ける。
 * 職員にも見せる（学生から見えている状態の確認用）。操作は従来どおり欠員補充管理で行う。
 */
function getOpenVacancies() {
  const user = getOpenUser_();
  if (!user) throw new Error('利用登録がありません。');

  const staffs = readRows_(SHEET.STAFFS);
  const courses = readRows_(SHEET.COURSES);
  const vacancies = readRows_(SHEET.VACANCIES);
  const ctx = { staffs: staffs, courses: courses, vacancies: vacancies };
  const today = todayJst_();
  const isStaff = canActAsStaff_(user.role);
  const canClaim = worksAsStudent_(user.role);   // 自分から代行に入れる人（学生・管理者・D66）

  const nameById = {};
  var me = null;
  staffs.forEach(function (s) {
    const id = String(s.staff_id).trim();
    nameById[id] = s.name;
    if (id === user.staff_id) me = s;
  });
  const courseById = {};
  courses.forEach(function (c) { courseById[String(c.course_id).trim()] = c; });
  const periodById = buildPeriodMap_();
  const periodOrder = {};
  readRows_(SHEET.PERIODS).forEach(function (p, i) { periodOrder[String(p.period).trim()] = i; });

  // かたまりごとにまとめる（group_id が空なら1件で1つ）
  const groups = {};
  const order = [];
  vacancies.forEach(function (v) {
    if (String(v.result || '').trim()) return;
    const date = dateToStr_(v.date);
    if (!date || date < today) return;
    if (!courseById[String(v.course_id).trim()]) return;
    const key = String(v.group_id || '').trim() || ('v:' + String(v.vacancy_id).trim());
    if (!groups[key]) { groups[key] = []; order.push(key); }
    groups[key].push(v);
  });

  var items = order.map(function (key) {
    const members = groups[key].slice().sort(function (a, b) {
      const pa = String(courseById[String(a.course_id).trim()].period).trim();
      const pb = String(courseById[String(b.course_id).trim()].period).trim();
      return (periodOrder[pa] || 0) - (periodOrder[pb] || 0);
    });
    const first = members[0];
    const main = courseById[String(first.course_id).trim()];
    const slots = members.map(function (v) {
      const c = courseById[String(v.course_id).trim()];
      const key2 = String(c.period).trim();
      const p = periodById[key2] || {};
      return {
        periodLabel: periodLabelOf_(c.period, p),
        time: courseTimeText_(c, periodById),   // 移動を含む勤務時間（D58）
        support_type: String(c.support_type || '').trim(),
      };
    });
    // 募集は授業（勤務）の終わりまで（D67）。後の移動があれば移動の終わり（D58）。かたまり（D45）は一番早い終わり
    // （isRecruitClosed_ はどれか1つが終われば閉じる）
    var deadlineMin = null;
    members.forEach(function (v) {
      const m = workEndMinutes_(courseById[String(v.course_id).trim()]);
      if (m !== null && (deadlineMin === null || m < deadlineMin)) deadlineMin = m;
    });
    const closed = members.some(function (v) {
      return isRecruitClosed_(v, courseById[String(v.course_id).trim()]);
    });

    const blocker = canClaim ? selfClaimBlocker_(first, me, ctx) : '';
    return {
      vacancy_id: String(first.vacancy_id).trim(),   // claimVacancy に渡す代表（かたまりごと確定される）
      date: dateToStr_(first.date),
      day: String(main.day || '').trim(),
      slots: slots,
      user_student: String(main.user_student || '').trim(),
      subject: String(main.subject || '').trim(),
      room: String(main.room || '').trim(),
      absentName: nameById[String(first.absent_staff_id).trim()] || String(first.absent_staff_id || ''),
      deadline: deadlineMin === null ? '' :
        pad2_(Math.floor(deadlineMin / 60)) + ':' + pad2_(deadlineMin % 60),
      closed: closed,
      claimable: canClaim && !blocker,
      reason: blocker,
    };
  });

  // 授業（勤務）が終わった欠員は並べない（D67）。もう入れず、職員が欠員補充管理で決着を記録する
  items = items.filter(function (it) { return !it.closed; });
  items.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.slots[0].time < b.slots[0].time ? -1 : (a.slots[0].time > b.slots[0].time ? 1 : 0);
  });
  return { isStaff: isStaff, canClaim: canClaim, today: today, items: items };
}

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

// ─── 欠員ライフサイクルの状態遷移（状態機械・backlog 11-2）──────
//
// 「未解決 → 補充済／1人テイク／職員対応 → 再オープン」という遷移を、
// 従来は respondToVacancy・confirmSubstitute・setVacancyResult・reopenVacancy・
// 自動決着に個別実装しており、CAS（先着確定との競合検査）や前提条件が
// 遷移ごとに抜けていた（10-1・10-4・10-9 はすべてこの構造が同じ原因）。
// result 列を「決着マーカー」とした compare-and-set を1箇所に集約し、
// 全ての result 書き込みをこの2関数だけに通す。
//
//   direction='settle' : 未決着(result空) → 決着（updates を書き込む・先着確保）
//   direction='reopen' : 決着済(result非空) → 未決着（result等をクリア）

/**
 * 遷移をCASで試みる（throwしない低レベル版）。先着で負けても例外にしないため、
 * respondToVacancy が「埋まりました」を穏当に返せる。
 * @return {{ok:boolean, applied:boolean, current:(Object|null)}}
 *   ok=false     : 対象の欠員が存在しない
 *   applied=true : 前提を満たし書き込んだ（current は書き込み前スナップショット）
 *   applied=false: 前提不成立で未書き込み（settle=既に決着 / reopen=まだ未決着）
 */
function tryTransitionVacancy_(vacancyId, direction, updates) {
  if (direction === 'settle') {
    const claim = claimIfEmpty_(SHEET.VACANCIES, 'vacancy_id', vacancyId, 'result', updates);
    return { ok: claim.ok, applied: claim.claimed, current: claim.current };
  }
  if (direction === 'reopen') {
    const res = updateRowIfGuard_(
      SHEET.VACANCIES, 'vacancy_id', vacancyId, 'result', 'notEmpty', updates
    );
    return { ok: res.ok, applied: res.applied, current: res.current };
  }
  throw new Error('未知の遷移です：' + direction);
}

/**
 * 遷移を実行し、前提不成立を職員向けメッセージで throw する（confirm/setResult/reopen 用）。
 * @return {{ok, applied, current}} applied は必ず true（失敗時は throw 済み）
 */
function transitionVacancyOrThrow_(vacancyId, direction, updates) {
  const res = tryTransitionVacancy_(vacancyId, direction, updates);
  if (!res.ok) throw new Error('対象の欠員が見つかりません。');
  if (!res.applied) {
    throw new Error(direction === 'reopen'
      ? 'この欠員はまだ未確定です（再オープン不要）。'
      : MSG_VACANCY_SETTLED);
  }
  return res;
}

/**
 * 欠員の対象日が過去でないことを確認する（過ぎた募集への操作を弾く・backlog 10-9）。
 * 古いChat通知リンクから、日付が過ぎた欠員に後日「承諾」されるのを防ぐ。
 */
function assertVacancyNotPast_(dateValue) {
  const dateStr = dateToStr_(dateValue);
  const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  if (dateStr && dateStr < today) {
    throw new Error('この募集は対象日を過ぎています。');
  }
}

// ─── 内部ヘルパー ────────────────────────────────────────────

/**
 * その業務でのそのスタッフの空きコマを配列で返す（D32）。
 *
 * テイクと介助で空いている時間は違う。同じ1本の available_slots で兼ねると、
 * 「テイクは空いているが介助はできない時間」に介助の依頼が飛ぶ（またはその逆）。
 *
 * ⚠️ **移行前のDBで黙って0件にしない。** assist_slots 列がまだ無いシートでは、
 * 素直に読むと介助の候補が**全員ぶん構造的に消える**（エラーは出ないので気づけない）。
 * 列の有無を見て、無ければ従来の1本へ寄せる（close_notified_at と同じ手当て）。
 */
function slotsOf_(staffRow, supportType) {
  var col = SLOT_COLUMN_BY_SUPPORT_TYPE[String(supportType || '').trim()] || DEFAULT_SLOT_COLUMN;
  if (col !== DEFAULT_SLOT_COLUMN && getHeaders_(SHEET.STAFFS).indexOf(col) === -1) {
    col = DEFAULT_SLOT_COLUMN;   // マイグレーション未実行のDB
  }
  return splitSlots_(staffRow && staffRow[col]);
}

/** '月1,火3' 形式を配列へ（空要素は捨てる） */
function splitSlots_(csv) {
  return String(csv || '').split(',')
    .map(function (x) { return x.trim(); })
    .filter(Boolean);
}

/** staffs の1行から「業務 → 空きコマ配列」を作る（D32） */
function slotsByTypeOf_(staff) {
  const out = {};
  SUPPORT_TYPES.forEach(function (type) {
    out[type] = splitSlots_(staff && staff[SLOT_COLUMN_BY_SUPPORT_TYPE[type]]);
  });
  return out;
}

/**
 * その時限が授業のあいだの**移動の枠**か（D33・D57）。
 *
 * 移動の枠を別のコマとしては 2026-11-16 から使わない（D57）。移動は介助の授業のコマの印で持つ（D58）。
 * `periods` の行は残すが、画面（時間割・シフト入力・空きコマ）には出さず、新しく登録もさせない。
 * 判定：キーが `移動前3` / `移動後2` の形か、選べる業務が限られている（`support_types` が全業務でない）。
 */
function isMovePeriod_(periodRow) {
  if (!periodRow) return false;
  if (declaredMoveAttachment_(periodRow.period)) return true;
  return SUPPORT_TYPES.some(function (t) { return !periodAllowsSupportType_(periodRow, t); });
}

// 介助のコマの「前の移動あり／後の移動あり」の印（D58）。シートで読める言葉にする
const MOVE_FLAG_VALUE = 'あり';

/** 移動の印が付いているか（空でなければあり） */
function hasMoveFlag_(v) {
  return !!String(v == null ? '' : v).trim();
}

/** 時限マスタの時刻（文字列 '9:15' でも Date でも）を 'HH:mm' にする。読めなければ元の文字 */
function hhmmText_(v) {
  const m = periodStartMinutes_(v);
  if (m === null) return String(v == null ? '' : v).trim();
  const pad = function (n) { return (n < 10 ? '0' : '') + n; };
  return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
}

/**
 * コマの**勤務時間**（D58）。授業の時刻に、印の付いた前後の移動の枠を足したもの。
 *
 * 移動介助は勤務時間に入る。以前は移動を別のコマ（移動の枠）として持っていたが、時間割がかさばるので
 * 介助の授業のコマの印（move_before / move_after）にした。移動の長さは時限マスタの移動の枠のまま
 * （授業の前15分・2限のあと食堂へ15分など・D35）。テイクには付かない。
 *
 * @param {Object} course  courses の行
 * @param {Object} [periodMap] buildPeriodMap_() の結果（無ければ読む）
 * @return {{start:*, end:*, label:string, hasMove:boolean, before:Object|null, after:Object|null}}
 *         start / end は時限マスタの値のまま（締切の計算に使う）。label は 'HH:mm〜HH:mm'
 */
function courseWorkSpan_(course, periodMap) {
  const map = periodMap || buildPeriodMap_();
  const p = map[String(course.period).trim()] || {};
  var start = p.start_time;
  var end = p.end_time;
  var before = null;
  var after = null;
  if (String(course.support_type || '').trim() === '介助') {
    if (hasMoveFlag_(course.move_before)) {
      before = attachedMovePeriod_(course.period, '介助', 'before');
      if (before && before.start_time) start = before.start_time;
    }
    if (hasMoveFlag_(course.move_after)) {
      after = attachedMovePeriod_(course.period, '介助', 'after');
      if (after && after.end_time) end = after.end_time;
    }
  }
  return {
    start: start, end: end,
    label: start ? hhmmText_(start) + '〜' + hhmmText_(end) : '',
    hasMove: !!(before || after), before: before, after: after,
  };
}

/** 画面・通知に出す時刻。移動を含むときは「10:45〜12:45・移動を含む」 */
function courseTimeText_(course, periodMap) {
  if (!course) return '';
  const span = courseWorkSpan_(course, periodMap);
  return span.label + (span.hasMove ? '・移動を含む' : '');
}

/** 移動の印の説明（「授業の前・あと」など）。印が無ければ空 */
function courseMoveText_(course) {
  if (String(course.support_type || '').trim() !== '介助') return '';
  const b = hasMoveFlag_(course.move_before);
  const a = hasMoveFlag_(course.move_after);
  if (b && a) return '授業の前とあとの移動';
  if (b) return '授業の前の移動';
  if (a) return '授業のあとの移動';
  return '';
}

/** 移動の枠のキーの集合（period → true） */
function movePeriodKeys_() {
  const set = {};
  readRows_(SHEET.PERIODS).forEach(function (p) {
    if (isMovePeriod_(p)) set[String(p.period).trim()] = true;
  });
  return set;
}

/**
 * 移動枠のキーが「どの授業のどちら側か」を宣言していれば返す（D35）。
 *
 *   移動前3 → 3限の前 ／ 移動後2 → 2限の後
 *
 * 時刻だけでは**前と後を見分けられない場合がある**。授業間が15分ちょうどだと
 * 「次の授業の前の枠」の開始時刻が「前の授業の終了時刻」と一致するため、
 * 1限のあとを探すと `移動前2` が拾われてしまう（実際に起きた）。
 * キーはどの授業の仕事かを明示しているので、こちらを先に見る。
 *
 * @return {{side:string, period:string}|null}
 */
function declaredMoveAttachment_(key) {
  const m = String(key == null ? '' : key).trim().match(/^移動(前|後)(.+)$/);
  if (!m) return null;
  return { side: m[1] === '前' ? 'before' : 'after', period: m[2].trim() };
}

/**
 * 欠勤の「かたまり」を返す（D45）。授業と、**その前後の移動介助のコマ**。
 *
 * 移動介助は必ず授業と同じ人が担当する（シフト入力がそう作る・D34/D35）。
 * したがって介助の担当が休むと、授業だけでなく前後の移動も同じ人の欠員になる。
 * 実務でも「どちらかに出られないならその日は休む」という運用（職員確認・2026-09-23）。
 *
 * **同じ人・同じ日・同じ利用者**のコマだけを束ねる。担当が違うなら別の人の仕事なので
 * かたまりに入れない（2限のあとの移動は2限の担当、3限の前の移動は3限の担当・D35）。
 *
 * @param {Object} course  中心になるコマ（授業）
 * @param {string} staffId 欠勤する人
 * @param {string} dateStr 欠勤日 'yyyy-MM-dd'
 * @return {Array<Object>} courses の行。前→授業→後の順。移動が無ければ授業1件だけ
 */
function absenceBlockOf_(course, staffId, dateStr) {
  const out = [];
  const type = String(course.support_type || '').trim();
  const id = String(staffId).trim();
  const all = readRows_(SHEET.COURSES);

  const attached = function (side) {
    const mv = attachedMovePeriod_(course.period, type, side);
    if (!mv) return null;
    const key = String(mv.period).trim();
    return all.filter(function (c) {
      if (String(c.period).trim() !== key) return false;
      if (String(c.quarter).trim() !== String(course.quarter).trim()) return false;
      if (String(c.day).trim() !== String(course.day).trim()) return false;
      if (String(c.user_student).trim() !== String(course.user_student).trim()) return false;
      if (!isAssigned_(c, id)) return false;                       // 同じ人の仕事だけ
      return occurrencesOverlap_(courseDate_(course), courseDate_(c));
    })[0] || null;
  };

  const before = attached('before');
  if (before) out.push(before);
  out.push(course);
  const after = attached('after');
  if (after) out.push(after);
  return out;
}

/** かたまりに含まれるコマの行（通知や候補抽出で使う・D45） */
function blockCoursesOfVacancy_(vacancy) {
  return vacancyGroupOf_(vacancy)
    .map(function (v) { return findRow_(SHEET.COURSES, 'course_id', String(v.course_id).trim()); })
    .filter(Boolean);
}

/** 同じ group_id の欠員をすべて返す（group_id が空なら自分だけ） */
function vacancyGroupOf_(vacancy) {
  const gid = String((vacancy && vacancy.group_id) || '').trim();
  if (!gid) return vacancy ? [vacancy] : [];
  return readRows_(SHEET.VACANCIES).filter(function (v) {
    return String(v.group_id || '').trim() === gid;
  });
}

/**
 * その授業に**くっついている移動枠**を返す（D34・D35）。無ければ null。
 *
 *   前 … 3限の担当が3限の開始前に動く（`移動前3`）
 *   後 … 2限の担当が2限のあと食堂へ運ぶ（`移動後2`）
 *
 * **1つのあいだに2つ入りうる**（2限の後と3限の前は別の人の仕事・D35）。
 * だから「あいだ」ではなく「授業の前／後」で引く。
 *
 * 探し方は2段階。
 *   1. **キーが宣言している所属**（`移動前3` / `移動後2`）で引く。これが正。
 *   2. 宣言の無いキー（職員が独自の名前で足した枠）は**時刻でつながっているか**で引く。
 *      このとき、別の授業に宣言済みの枠は候補から外す（取り違えを防ぐ）。
 *
 * @param {string} period       授業の時限
 * @param {string} supportType  その業務で選べる枠だけを対象にする
 * @param {string} side         'before' / 'after'
 * @return {Object|null} periods の1行
 */
function attachedMovePeriod_(period, supportType, side) {
  const key = String(period == null ? '' : period).trim();
  const rows = readRows_(SHEET.PERIODS).filter(function (p) {
    if (String(p.period).trim() === key) return false;
    // 通常の授業時限（support_types が空）は移動枠ではない
    if (!String(p.support_types || '').trim()) return false;
    return periodAllowsSupportType_(p, supportType);
  });

  // 1) キーが「この授業のこちら側」と宣言しているもの
  const declared = rows.filter(function (p) {
    const at = declaredMoveAttachment_(p.period);
    return at && at.side === side && at.period === key;
  })[0];
  if (declared) return declared;

  // 2) 宣言の無い枠だけを、時刻でつながっているかで探す
  const target = readRows_(SHEET.PERIODS).filter(function (p) {
    return String(p.period).trim() === key;
  })[0];
  if (!target) return null;
  const edge = String((side === 'after' ? target.end_time : target.start_time) || '').trim();
  if (!edge) return null;

  const hit = rows.filter(function (p) {
    if (declaredMoveAttachment_(p.period)) return false;   // 別の授業に宣言済み
    const other = String((side === 'after' ? p.start_time : p.end_time) || '').trim();
    return other === edge;
  })[0];
  return hit || null;
}

/** その授業の直前の移動枠（D34） */
function precedingMovePeriod_(period, supportType) {
  return attachedMovePeriod_(period, supportType, 'before');
}

/** その授業の直後の移動枠（D35。例：2限のあとの食堂への移動） */
function followingMovePeriod_(period, supportType) {
  return attachedMovePeriod_(period, supportType, 'after');
}

/**
 * 画面に出す時限の呼び名（D33）。`periods.label` があればそれ、無ければ従来どおり「3限」。
 *
 * 授業のあいだの移動介助のように「n限」と呼べない枠を時限マスタに足せるようにするため。
 * **画面側で `period + '限'` を組み立てない**こと（16か所に散っていたのをここへ寄せた）。
 */
function periodLabelOf_(period, periodRow) {
  const label = String((periodRow && periodRow.label) || '').trim();
  return label || (String(period == null ? '' : period).trim() + '限');
}

/**
 * その時限がその業務で選べるか（D32）。
 * `periods.support_types` が空なら全業務で使える（通常の授業時限）。
 * 「介助」だけを入れておけば、授業のあいだの移動枠のように**介助でしか選べない枠**を作れる。
 */
function periodAllowsSupportType_(periodRow, supportType) {
  const allowed = String((periodRow && periodRow.support_types) || '').split(',')
    .map(function (x) { return x.trim(); }).filter(Boolean);
  if (!allowed.length) return true;
  return allowed.indexOf(String(supportType || '').trim()) !== -1;
}

// スタッフが指定コマの担当（A or B）か
function courseDate_(course) {
  // セルがテキスト書式でないシートでは '2026-09-12' が**日付値**として保存され、
  // readRows_ が Date を返す。生の String() を掛けると
  // 'Sat Sep 12 2026 00:00:00 GMT+0900 (Japan Standard Time)' になり、
  // 時間割の照合（date === oneOffDate）が絶対に一致せず**そのコマが消える**。
  // エラーにならないので気づけない。10-6b（periods の時刻）と同じパターンなので、
  // 同じく「読む側で吸収する」形にしておく（dateToStr_ は Date も ISO 文字列も受ける）。
  if (!course || course.date === '' || course.date == null) return '';
  return dateToStr_(course.date).trim();
}

/**
 * 2つのコマの「開催回」が重なりうるか（D27・単発コマ）。
 *
 * courses は本来「毎週その曜日・その時限」の週パターンだが、date 列が入っていると
 * **その日1回だけ**の単発コマになる。同じ曜日・時限でも、別の日付の単発同士は
 * 実際には一度もぶつからない。二重起用チェックと候補抽出の busy 判定で、
 * これを取り違えると「ぶつかっていないのに登録できない／候補から外れる」が起きる。
 *
 *   毎週 × 毎週   → 毎週ぶつかる         → true
 *   毎週 × 単発   → その単発の日にぶつかる → true
 *   単発 × 単発   → 同じ日付のときだけ     → date が一致すれば true
 *
 * @param {string} dateA 空＝毎週 / 'yyyy-MM-dd'＝単発
 * @param {string} dateB 同上
 */
function occurrencesOverlap_(dateA, dateB) {
  const a = String(dateA || '').trim();
  const b = String(dateB || '').trim();
  if (a && b) return a === b;
  return true;   // 片方でも毎週なら必ず重なる
}

function isAssigned_(course, staffId) {
  return String(course.staff_a_id).trim() === String(staffId).trim() ||
         String(course.staff_b_id).trim() === String(staffId).trim();
}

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

// 'YYYY-MM-DD' から曜日（月〜日）を返す。形式不正なら空文字。
function weekdayOf_(dateStr) {
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
}

// 現在時刻を 'yyyy-MM-dd HH:mm:ss'（日本時間）の文字列で返す
function nowString_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
}

// 値がDate型でも文字列でも 'yyyy-MM-dd'（日本時間）の文字列に揃える。
// google.script.run は Date を含むオブジェクトを返すと null 化することがあるため。
function dateToStr_(d) {
  if (d instanceof Date) {
    return Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy-MM-dd');
  }
  return String(d == null ? '' : d).slice(0, 10);
}

// staff_id → 氏名 のマップ
function buildNameMap_() {
  const map = {};
  readRows_(SHEET.STAFFS).forEach(function (s) {
    map[String(s.staff_id).trim()] = s.name;
  });
  return map;
}

/**
 * 時限マスタの時刻セルを「0時からの分」に直す。読めなければ null。
 *
 * periods.start_time は **文字列（'09:15'）と Date の両方がありうる**。
 * Setup.js はテキスト書式を固定して文字列で書くが、その書式は既定の7行ぶんしか
 * 掛かっておらず（10-6 と同じパターン）、職員が8行目以降に時限を手で足すと
 * Sheets が '09:15' を時刻値として解釈し、読み戻すと Date になる。
 * 締切判定がその1点で黙って壊れる（＝常に「締切前」に倒れる）ため、両方を受ける。
 *
 * パースは Util.gs のヘルパーを使い分ける（hhmmToMin_ / jstMinutes_）。
 */
function periodStartMinutes_(value) {
  if (value instanceof Date) return jstMinutes_(value);
  // 'HH:mm:ss' や全角コロンでも読めるように整えてから渡す
  const s = String(value == null ? '' : value)
    .replace(/：/g, ':')
    .trim()
    .replace(/^(\d{1,2}:\d{2}).*$/, '$1');
  return hhmmToMin_(s);
}

// period → periodsレコード のマップ
function buildPeriodMap_() {
  const map = {};
  readRows_(SHEET.PERIODS).forEach(function (p) {
    map[String(p.period).trim()] = p;
  });
  return map;
}
