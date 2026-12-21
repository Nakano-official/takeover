/**
 * 欠勤連絡（シフト確認（home.html）のコマの詳細から・欠勤連絡の画面はなくした・2026-12-04。職員が代わりに登録するときも）
 *
 * 欠勤を登録し、代行の候補を選んで募集を始めるところまで。Vacancy.gs から分けた（issue #114）。
 *  - submitAbsence         : 学生本人が欠勤を出す
 *  - submitAbsenceByStaff  : 職員が電話などで受けた欠勤を代わりに登録する（issue #67）
 *  - getAbsenceTargets     : 職員の「代わりに登録する」の窓に出す、休む人の候補
 *  - submitAbsenceAs_      : 登録の本体（確かめる・かたまり（D45）で欠員を書く・候補を選ぶ・通知する）
 * 候補選びは Candidates.gs、締切の判定は Deadline.gs、決着の提案は Manage.gs、通知は Notify.gs。
 */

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
