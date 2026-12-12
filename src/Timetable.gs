/**
 * Timetable.gs — シフト確認（home）の画面へ渡すデータ（google.script.run から呼ぶ）。
 *
 * code.js から移した（issue #114 の「getTimetable を別のファイルに移す」）。中身は変えていない。
 * GAS では全ファイルが同じ名前空間なので、呼び出し側は何も変わらない。
 */

/**
 * 1人テイクで決着した日に、実際にテイクをした人の名前（issue #126）。
 * コマの担当（A・B）から、その日に休んだ人を除き、その日に代行が決まった人を足す。
 * @param {Object} course   courses の行
 * @param {Object[]} related その日のそのコマの欠員（vacancies の行）
 * @param {Object} nameById staff_id → 氏名
 * @return {string[]}
 */
function soloTakersOf_(course, related, nameById) {
  if (!course) return [];
  const absentIds = {};
  related.forEach(function (v) {
    const a = String(v.absent_staff_id || '').trim();
    if (a) absentIds[a] = true;
  });
  const ids = [];
  [course.staff_a_id, course.staff_b_id].forEach(function (x) {
    const id = String(x || '').trim();
    if (id && !absentIds[id] && ids.indexOf(id) === -1) ids.push(id);
  });
  related.forEach(function (v) {
    const sub = String(v.substitute_staff_id || '').trim();
    if (sub && String(v.result).trim() === VACANCY_RESULT.FILLED && !absentIds[sub] && ids.indexOf(sub) === -1) ids.push(sub);
  });
  return ids.map(function (id) { return nameById[id] || id; });
}

/**
 * シフト確認画面（home）用のダッシュボードデータを返す。
 * courses に staffs(氏名)・periods(時刻)・vacancies(状況) を結合する。
 */
function getDashboardData() {
  // 読み取り専用画面だが、未登録ユーザーには返さない
  if (!getOpenUser_()) throw new Error('利用登録がありません。');   // 準備中の学生も止める（D56）

  const nameById = {};
  readRows_(SHEET.STAFFS).forEach(function (s) {
    nameById[String(s.staff_id).trim()] = s.name;
  });

  const periodById = {};
  readRows_(SHEET.PERIODS).forEach(function (p) {
    periodById[String(p.period).trim()] = p;
  });

  const vacancies = readRows_(SHEET.VACANCIES);

  return readRows_(SHEET.COURSES).map(function (c) {
    const courseId = String(c.course_id).trim();
    const p = periodById[String(c.period).trim()] || {};

    // このコマに紐づく欠員から状況を判定する
    const related = vacancies.filter(function (v) {
      return String(v.course_id).trim() === courseId;
    });
    var status = COURSE_VACANCY_STATUS.NORMAL;
    var substitute = '';
    const open = related.filter(function (v) { return !String(v.result).trim(); });
    if (open.length > 0) {
      status = COURSE_VACANCY_STATUS.OPEN;
    } else if (related.length > 0) {
      const latest = related[related.length - 1];
      status = String(latest.result).trim(); // 補充済 / 1人テイク / 職員対応
      const subId = String(latest.substitute_staff_id || '').trim();
      if (subId) substitute = nameById[subId] || subId;
    }

    return {
      course_id: courseId,
      quarter: c.quarter,
      day: c.day,
      period: String(c.period).trim(),
      time: p.start_time ? p.start_time + '〜' + p.end_time : '',
      staffA: nameById[String(c.staff_a_id).trim()] || c.staff_a_id || '',
      staffB: nameById[String(c.staff_b_id).trim()] || c.staff_b_id || '',
      status: status,
      substitute: substitute,
    };
  });
}

/**
 * 時間割ビュー（home）用データ。利用者中心の courses（D8）に
 * 担当氏名・時限の時刻・欠員状況を結合して返す。
 * クォーターで絞り込み（未指定なら最新クォーター）。
 *
 * 欠員（vacancies）は**特定の日付**に紐づくのに対し、courses は曜日×時限の
 * 週パターンなので、表示する「週」を決めないと日付を捨てることになる（D23）。
 * ここでは週を決め打ちせず、欠員を「course_id|日付」の索引（vacancy）として渡し、
 * どの週を表示するかはクライアントに任せる。週送りでサーバーへ往復しないで済む。
 *
 * @param {string} [quarter] 表示する学期（省略可）
 */
function getTimetable(quarter) {
  const user = getOpenUser_();
  if (!user) throw new Error('利用登録がありません。');

  const nameById = {};
  readRows_(SHEET.STAFFS).forEach(function (s) {
    nameById[String(s.staff_id).trim()] = s.name;
  });

  // ログイン中スタッフの「対応可能な内容（スキル）」と「空きコマ」。
  // クライアントで「自分が入れる募集中」を判定するために返す（D8③）。
  const meRow = findRow_(SHEET.STAFFS, 'staff_id', user.staff_id);
  const splitList = function (v) {
    return String(v || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  };
  const me = {
    name: user.name,
    role: user.role,
    isStaff: canActAsStaff_(user.role),   // 職員の操作（欠員補充管理・代わりの欠勤・休講）を出す
    works: worksAsStudent_(user.role),    // 学生スタッフとして勤務する（自分の担当・代行に入る）。管理者は両方（D66）
    skills: meRow ? splitList(meRow.skills) : [],
    // 業務ごとの空きコマ（D32）。home は「テイクの空き枠」しか出さないが、
    // 判定をこちらに寄せておけば介助を出すときに画面側だけで足りる。
    slotsByType: meRow ? slotsByTypeOf_(meRow) : {},
  };

  // 時限マスタ（表示名・時刻・並び順・その枠を使える業務）
  const periodTime = {};
  const periodIndex = {};
  const periodRowById = {};
  // 移動の枠は時間割に出さない（D57）。15分の細い行が並ぶと授業が読み取りにくいため。
  // 残っている移動の枠のコマも出さない（シフト入力の「まとめて消す」で片付ける）
  const moveKeys = {};
  readRows_(SHEET.PERIODS).forEach(function (p, i) {
    const key = String(p.period).trim();
    if (isMovePeriod_(p)) { moveKeys[key] = true; return; }
    periodTime[key] = p.start_time ? p.start_time + '〜' + p.end_time : '';
    periodIndex[key] = i;
    periodRowById[key] = p;
  });

  const vacancies = readRows_(SHEET.VACANCIES);
  const allCourses = readRows_(SHEET.COURSES);

  const sysMap = termSystemMap_(); // term_id → system（詳細表示で体系を出すため）

  // 学期の開講期間（term_id → {start, end}）。
  // 週表示では「その週のその日が学期の期間内か」をコマ単位で判定する。
  // これが無いと、後期の終了後の週へ送っても後期のコマが並び続ける
  // （授業が無い日に授業があるように見える）。
  // クォーターは曜日ごとに範囲が違う（D53）。byDay があれば画面はそちらを使う。
  const cal = classCalendar_();
  const termRange = {};
  Object.keys(cal.ranges).forEach(function (id) {
    const r = cal.ranges[id];
    termRange[id] = { start: r.start, end: r.end, byDay: r.byDay || null };
  });

  // **学期では絞らない（D37）。** 表示する範囲を決めるのは「見ている週」だけ。
  //
  // 週送り（D23）を入れた時点で、学期フィルタは二重チェックになっていた。
  // 二重だったせいで「サーバー側の学期だけが未来へ飛び、週では出るはずのコマが消える」
  // という食い違いが起き、実際に3Qのコマが丸ごと消えた（D36）。軸を1本にすれば起きない。
  //
  // 代わりに**終了が1年以上前の学期は送らない**。courses は過去分を消さない運用なので、
  // 何もしないと年々重くなる。1年より前の時間割を画面で見る場面は無いと判断した。
  const cutoff = shiftDateStr_(todayJst_(), -365);
  const courses = allCourses
    .filter(function (c) {
      if (moveKeys[String(c.period).trim()]) return false;   // 移動の枠のコマ（D57）
      if (courseDate_(c)) return true;                   // 単発コマは date が出す週を決める（D27）
      const r = termRange[String(c.quarter).trim()];
      if (!r) return true;                               // 日付未設定の学期は落とさない（画面で警告する）
      return r.end >= cutoff;
    })
    .map(function (c) {
      const courseId = String(c.course_id).trim();
      const term = String(c.quarter).trim();
      return {
        course_id: courseId,
        term: term,                          // 学期ID（例：2026-2Q / 2026-前期）
        system: sysMap[term] || '',          // quarter / semester（詳細表示用）
        day: String(c.day).trim(),
        period: String(c.period).trim(),
        support_type: String(c.support_type || '').trim(),
        user_student: String(c.user_student || '').trim(),
        subject: String(c.subject || '').trim(),
        instructor: String(c.instructor || '').trim(),
        room: String(c.room || '').trim(),
        staffA: nameById[String(c.staff_a_id).trim()] || String(c.staff_a_id || '').trim(),
        staffB: nameById[String(c.staff_b_id).trim()] || String(c.staff_b_id || '').trim(),
        note: String(c.note || '').trim(),
        oneOffDate: courseDate_(c),          // 単発コマの実施日（空＝毎週・D27）
        periodLabel: periodLabelOf_(c.period, periodRowById[String(c.period).trim()]),
        // 前後の移動の印があるときだけ、移動を含む勤務時間と説明（D58）
        workTime: courseWorkSpan_(c, periodRowById).hasMove ? courseWorkSpan_(c, periodRowById).label : '',
        // 勤務の終わり（HH:mm・後の移動を含む）。過ぎたコマを薄く出すのに使う（画面の時計と比べる）
        workEnd: hhmmText_(courseWorkSpan_(c, periodRowById).end),
        // 自分の担当コマで、欠勤すると一緒に休む前後の移動介助（D45・古い形の移動のコマがあるときだけ）。
        // シフト確認から欠勤を出すときの確認に出す（以前は欠勤連絡の画面が getMyCourses で受け取っていた）
        attached: (user.staff_id && isAssigned_(c, String(user.staff_id).trim()))
          ? absenceBlockOf_(c, String(user.staff_id).trim(), '').filter(function (x) { return x !== c; }).map(labelOfCourse_)
          : [],
        moveText: courseMoveText_(c),
        // status / substitute / absent / date は週によって変わるのでサーバーでは埋めない。
        // 下の vacancy（course_id|日付 の索引）から、クライアントが表示中の週ぶんだけ組み立てる。
      };
    });

  // 欠員の重ね合わせを「course_id|日付」で表示対象ぶんまとめて返す（D23）。
  //
  // 週を送るたびに getTimetable を呼び直すと、変わらない courses/staffs/periods/terms まで
  // 毎回読み直して往復1回ぶん待たされる。週で変わるのはこの重ね合わせだけなので、
  // 先に全部渡してクライアント側で週を切り替える（往復ゼロ）。
  // 件数は欠勤の発生回数ぶんで、コマ数に比べて十分小さい。
  const courseIdSet = {};
  courses.forEach(function (c) { courseIdSet[c.course_id] = true; });
  const rawCourseById = {};   // 授業が終わったかの判定に使う（courses の行そのもの）
  allCourses.forEach(function (c) { rawCourseById[String(c.course_id).trim()] = c; });

  const byCourseDate = {};
  vacancies.forEach(function (v) {
    const cid = String(v.course_id).trim();
    if (!courseIdSet[cid]) return; // 表示対象外のコマ（別学期など）は返さない
    const key = cid + '|' + dateToStr_(v.date);
    if (!byCourseDate[key]) byCourseDate[key] = [];
    byCourseDate[key].push(v);
  });

  // 自分から代行に入れるか（D50）。学生スタッフとして勤務する人（学生・管理者）だけ判定する（職員は欠員補充管理で確定する）。
  const claimCtx = { courses: allCourses, vacancies: vacancies };
  const isStudent = worksAsStudent_(user.role);
  const today = todayJst_();

  const vacancy = {};
  Object.keys(byCourseDate).forEach(function (key) {
    const related = byCourseDate[key];
    const absent = [];
    related.forEach(function (v) {
      const a = String(v.absent_staff_id).trim();
      if (a) absent.push(nameById[a] || a);
    });

    var status = COURSE_VACANCY_STATUS.NORMAL;
    var substitute = '';
    const open = related.filter(function (v) { return !String(v.result).trim(); });
    // 授業（勤務）が終わって募集を閉じた欠員（D67）。職員が決着を記録するまでは未解決のまま残る
    const ended = open.filter(function (v) {
      const vc = rawCourseById[String(v.course_id).trim()];
      return !!vc && isVacancyPastDeadline_(v, vc);
    });
    if (open.length > 0) {
      // まだ募集している欠員が1件でもあれば「欠員対応中」。全部授業が終わっていれば「欠員（授業終了）」
      status = ended.length === open.length ? COURSE_VACANCY_STATUS.ENDED : COURSE_VACANCY_STATUS.OPEN;
    } else {
      // 同じ日に複数件（A・B両方欠勤など）あるときは最後の行を代表にする。
      // 日付が同一なので「いつの話か分からない」問題は起きない。
      const latest = related[related.length - 1];
      status = String(latest.result).trim(); // 補充済 / 1人テイク / 職員対応
      // 1人テイクの欠員があり、その日に**実際に入る人が残っている**なら、行の順にかかわらず「1人テイク」で出す
      // （issue #126・PR #127 のレビュー）。例：A の欠員が1人テイク、あとから出た B の欠員が補充済 → B の代行が1人でテイクをした。
      // 残っていない（A は1人テイク、あとから B も休んで職員対応）なら、1人テイクでは出さず、ほかの決着（職員対応）を出す
      const isSolo = function (v) { return String(v.result).trim() === VACANCY_RESULT.SOLO; };
      if (related.some(isSolo)) {
        const others = related.filter(function (v) { return !isSolo(v); });
        if (soloTakersOf_(rawCourseById[key.split('|')[0]], related, nameById).length) status = VACANCY_RESULT.SOLO;
        else if (others.length) status = String(others[others.length - 1].result).trim();
      }
      const filled = related.filter(function (v) {
        return String(v.result).trim() === VACANCY_RESULT.FILLED && String(v.substitute_staff_id || '').trim();
      });
      const subId = String((status === VACANCY_RESULT.SOLO && filled.length ? filled[filled.length - 1] : latest).substitute_staff_id || '').trim();
      if (subId) substitute = nameById[subId] || subId;
    }
    // まだ決まっていない欠員（テイクで2人とも休むと2件ある）。今日以降のものだけ、
    // 入れるか・入れない理由を付ける。過去の欠員には手を挙げる意味が無いので付けない。
    const openForClaim = open
      .filter(function (v) { return dateToStr_(v.date) >= today && ended.indexOf(v) === -1; })   // 授業が終わった欠員には手を挙げる意味が無い
      .map(function (v) {
        const reason = isStudent ? selfClaimBlocker_(v, meRow, claimCtx) : '';
        return { id: String(v.vacancy_id).trim(), claimable: isStudent && !reason, reason: reason };
      });
    // 1人テイクで決着した日に、実際にテイクをした人（issue #126）。
    // 休んだ人の名前だけでは、その日だれが入ったのか分からないため。
    // ＝コマの担当から、その日に休んだ人を除き、代行が決まった人を足す
    const solo = status === VACANCY_RESULT.SOLO ? soloTakersOf_(rawCourseById[key.split('|')[0]], related, nameById) : [];
    vacancy[key] = { status: status, substitute: substitute, absent: absent, solo: solo, open: openForClaim };
  });

  // 軸は「時間割の枠」として固定する。月〜日の全曜日と時限マスタの全時限を常に並べ、
  // コマが無い曜日・時限も空欄の枠として残す。
  // 週表示にした以上、週の途中の曜日が抜けている方が不自然なので土日も枠として出す
  // （日曜に授業が入ることはほぼ無いが、枠としては置く）。
  // ※ シフト入力の選択肢は WORK_DAYS（月〜土・D17）で、ここは表示の枠だけの話。
  //   日曜は WORK_DAYS に無いので登録できないが、枠としてはここに出る。
  const DAY_ORDER = ['月', '火', '水', '木', '金', '土', '日'];
  const daySet = {};
  DAY_ORDER.forEach(function (d) { daySet[d] = true; });
  const periodSet = {};
  Object.keys(periodIndex).forEach(function (p) { periodSet[p] = true; }); // 時限マスタ全件
  courses.forEach(function (c) { daySet[c.day] = true; periodSet[c.period] = true; });
  const days = DAY_ORDER.filter(function (d) { return daySet[d]; });
  const periods = Object.keys(periodSet)
    .sort(function (a, b) {
      const ia = periodIndex[a] !== undefined ? periodIndex[a] : 999;
      const ib = periodIndex[b] !== undefined ? periodIndex[b] : 999;
      return ia - ib;
    })
    .map(function (p) {
      const row = periodRowById[p];
      // limited＝特定の業務でしか使えない枠（移動介助など・D33）。時間割では
      // 授業と同じ高さの行にすると、ほぼ空の行で表が倍近くに伸びるため細い帯で描く。
      const types = SUPPORT_TYPES.filter(function (t) {
        return periodAllowsSupportType_(row, t);
      });
      return {
        period: p,
        label: periodLabelOf_(p, row),
        time: periodTime[p] || '',
        supportTypes: types,
        limited: types.length < SUPPORT_TYPES.length,
      };
    });

  // 日付が未設定の学期にコマがぶら下がっていると、どの週に出すか判定できず
  // **毎週出続ける**。黙って毎週出すと「先週も来週も同じ授業がある」ことになるので、
  // 画面で名指しの警告を出せるようにここで拾っておく（学期設定へ誘導する）。
  const undatedTerms = [];
  courses.forEach(function (c) {
    if (c.oneOffDate) return;
    if (c.term && !termRange[c.term] && undatedTerms.indexOf(c.term) === -1) {
      undatedTerms.push(c.term);
    }
  });

  return {
    days: days, periods: periods, courses: courses, me: me,
    vacancy: vacancy,   // 'course_id|yyyy-MM-dd' → {status, substitute, absent[], open[{id, claimable, reason}]}
    termRange: termRange,     // term_id → {start, end, byDay}（週が開講期間内かの判定用・byDay は曜日ごと）
    noClass: noClassFrom_(cal.noClass, cutoff),   // 授業の無い日（日付 → {from, reason}・D53）
    cancelled: cancelledFrom_(cal.cancelled, courseIdSet, cutoff),   // 個別の休講 'course_id|日付' → 理由（D60）
    undatedTerms: undatedTerms, // 日付未設定のまま使われている学期（警告用）
    today: todayJst_(), // 「今週」の基準（端末の時計ではなくサーバーのJSTで判定する）
  };
}

/** 時間割へ渡す休講（表示するコマ・1年以内のもの）。'course_id|日付' → 理由 */
function cancelledFrom_(cancelled, courseIdSet, cutoff) {
  const out = {};
  Object.keys(cancelled || {}).forEach(function (k) {
    const parts = k.split('|');
    if (courseIdSet[parts[0]] && parts[1] >= cutoff) out[k] = cancelled[k].reason || '休講';
  });
  return out;
}

/** 授業の無い日のうち、指定日以降だけ（画面へ渡す量を抑える） */
function noClassFrom_(index, fromDate) {
  const out = {};
  Object.keys(index || {}).forEach(function (d) { if (d >= fromDate) out[d] = index[d]; });
  return out;
}
