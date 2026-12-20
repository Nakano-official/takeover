/**
 * 代行募集の締切（授業＝勤務の終わり・D67）と、締切に達した募集を閉じる時間トリガー（D22）
 *
 * 欠勤連絡・回答・自分から代行に入る・欠員一覧・欠員補充管理・候補以外の人への依頼（Absence.gs・Vacancy.gs・Manage.gs・Outside.gs）から呼ばれる。Vacancy.gs から分けた（issue #114）。
 *  - isPastRecruitDeadline_ / isVacancyPastDeadline_ / isRecruitClosed_ : 締切を過ぎたか（保存せず毎回計算する）
 *  - isPastStaffAlert_ / wasStaffAlerted_ / markStaffAlerted_         : 職員へ「まだ決まっていません」を知らせる時刻と印
 *  - workStartMinutes_ / workEndMinutes_                               : 勤務の始まりと終わり（前後の移動を含む・D58）
 *  - closeExpiredRecruits                                              : 10分ごとの時間トリガーの入口
 */

/**
 * 代行募集の締切（**授業＝勤務の終わり**・D67）を過ぎているか。以前は授業開始の30分前だった（D21）。
 *
 * 締切は欠員行に保存せず、対象日＋時限マスタの終わりの時刻から**毎回算出する**。
 * こうしておくと定数を変えたときに既存の未解決欠員へも即反映され、
 * 「この欠員だけ締切が違う」という状態が生まれない（requirements §8）。
 *
 * 時限マスタに開始時刻が無い／形式が読めない場合は**判定不能**とみなし false を返す
 * （＝従来どおり代行募集を行う）。締切が読めないことを理由に募集を止めない、という安全側に倒す。
 * 時刻セルが文字列でも Date でも同じ結果になる（periodStartMinutes_）。
 *
 * @param {string} dateStr 'yyyy-MM-dd'
 * @param {(string|number)} period 時限
 * @return {boolean} 締切を過ぎていれば true
 */
function isPastRecruitDeadline_(dateStr, periodOrCourse) {
  const dm = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dm) return false;

  const endMin = workEndMinutes_(periodOrCourse);
  if (endMin === null) return false;
  return new Date().getTime() > minutesOnDate_(dm, endMin);
}

/**
 * 職員へ「まだ決まっていません」と知らせる時刻（授業開始の STAFF_ALERT_MIN_BEFORE 分前・D67）を過ぎているか。
 * 募集は閉じない。開始時刻が読めなければ false（知らせない）。
 */
function isPastStaffAlert_(dateStr, periodOrCourse) {
  const dm = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dm) return false;
  const startMin = workStartMinutes_(periodOrCourse);
  if (startMin === null) return false;
  return new Date().getTime() > minutesOnDate_(dm, startMin - STAFF_ALERT_MIN_BEFORE);
}

// 'yyyy-MM-dd' を分解したものと「0時からの分」から、その時刻のミリ秒を作る。
// スクリプトのタイムゾーンは Asia/Tokyo（appsscript.json）なので、
// 数値から組み立てた Date と new Date() の比較はそのまま日本時間の比較になる。
function minutesOnDate_(dm, minutes) {
  const midnight = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), 0, 0, 0);
  return midnight.getTime() + minutes * 60 * 1000;
}

/**
 * 勤務の終わり（0時からの分）。コマを渡すと、後の移動の印があれば移動の終わり（D58）。
 * 時限（文字列）を渡すと、その時限の終わり。読めなければ null。代行募集の締切（D67）に使う。
 */
function workEndMinutes_(periodOrCourse) {
  if (periodOrCourse && typeof periodOrCourse === 'object') {
    return periodStartMinutes_(courseWorkSpan_(periodOrCourse).end);
  }
  const p = buildPeriodMap_()[String(periodOrCourse).trim()];
  return p ? periodStartMinutes_(p.end_time) : null;
}

// 職員へ「まだ決まっていません」を送ったかの印（D67）。シートには持たず、キャッシュに置く（6時間で消える。
// 知らせるのは授業開始の30分前から終わりまでなので足りる）。キャッシュが消えると、まれにもう一度知らせることがある。
// かたまり（D45）は1つの募集なので、group_id ごとに1回。
const STAFF_ALERT_KEY_PREFIX_ = 'staffAlert:';
function staffAlertKey_(vacancy) {
  return STAFF_ALERT_KEY_PREFIX_ + (String(vacancy.group_id || '').trim() || String(vacancy.vacancy_id).trim());
}
function wasStaffAlerted_(vacancy) {
  return !!CacheService.getScriptCache().get(staffAlertKey_(vacancy));
}
function markStaffAlerted_(vacancy) {
  CacheService.getScriptCache().put(staffAlertKey_(vacancy), '1', 21600);
}

/**
 * 勤務の始まり（0時からの分）。コマを渡すと、前の移動の印があれば移動の始まり（D58）。
 * 時限（文字列）を渡すと、その時限の開始。読めなければ null。
 * 移動から入る人にとっては移動の始まりが仕事の始まりなので、職員への知らせ（D67）もそこから数える。
 */
function workStartMinutes_(periodOrCourse) {
  if (periodOrCourse && typeof periodOrCourse === 'object') {
    return periodStartMinutes_(courseWorkSpan_(periodOrCourse).start);
  }
  const p = buildPeriodMap_()[String(periodOrCourse).trim()];
  return p ? periodStartMinutes_(p.start_time) : null;
}

/**
 * この欠員の代行募集が「クローズ済み」か（D22）。
 *
 * クローズ状態は**保存しない**。締切そのもの（授業の終わり・D67）と同じく date + 時限マスタから毎回算出する
 * （isPastRecruitDeadline_ と同じ理由：定数を変えたときに既存の欠員へも即反映される）。
 * シートに保存するのは close_notified_at＝「締切到達を処理して職員へ通知したか」だけで、
 * これは状態ではなく副作用の記録（二重通知の防止）。
 *
 * 「決着済み（result あり）」とは別物。クローズ済みかつ未決着＝**職員の決着待ち**で、
 * これが manage 画面で最優先に見せるべき状態になる。
 *
 * @param {Object} vacancy vacancies の1行
 * @param {Object} course  対応する courses の1行（無ければ判定不能として false）
 * @return {boolean}
 */
function isRecruitClosed_(vacancy, course) {
  if (!vacancy || !course) return false;
  if (String(vacancy.result || '').trim()) return false;   // 決着済みは「募集中/クローズ」の軸の外
  return isVacancyPastDeadline_(vacancy, course);
}

/**
 * この欠員の募集の締切（授業の終わり・D67）を過ぎているか。result は見ない（再オープンの判定にも使う）。
 *
 * **かたまり（D45）は1つの募集**なので、どれか1つの枠（授業の前の移動介助など）が終わった時点で、まとめて締め切る。
 * 承諾すると全部の枠がまとめて決まる（settleBlockFor_）ので、終わった枠まで「補充済」にしないため。
 * 一覧・回答の画面・承諾・自分から入る・締切の知らせ・再オープンが、すべてここで同じ答えを返す（PR #80 のレビュー）。
 */
function isVacancyPastDeadline_(vacancy, course) {
  if (!vacancy || !course) return false;
  if (isPastRecruitDeadline_(dateToStr_(vacancy.date), course)) return true;
  if (!String(vacancy.group_id || '').trim()) return false;
  return vacancyGroupOf_(vacancy).some(function (m) {
    if (String(m.vacancy_id).trim() === String(vacancy.vacancy_id).trim()) return false;
    const c = findRow_(SHEET.COURSES, 'course_id', String(m.course_id).trim());
    return !!c && isPastRecruitDeadline_(dateToStr_(m.date), c);
  });
}

// ─── 締切到達の検知（時間トリガー・D22）───────────────────────

/**
 * 締切（授業の終わり・D67）に到達した代行募集をクローズし、職員へ決着を要求する（時間トリガーの入口）。
 * あわせて、授業開始の STAFF_ALERT_MIN_BEFORE 分前になってもまだ決まっていない募集を、職員へ知らせる
 * （募集は閉じない。学生の応募と職員の電話で一緒に探すため・D67）。
 *
 * **この関数は result を書かない。** 締切（授業の終わり）に
 * 達したら募集を閉じる＝もう候補は増えない、というところまでがシステムの責務で、
 * 「1人テイクで回すのか職員が入るのか」は人員配置の判断なので職員が manage 画面で決める（D22）。
 *
 * なぜトリガーが要るか：締切判定は従来 submitAbsence の1回しか走らなかったため、
 * 「締切前に登録され、誰も承諾しないまま締切に達した」欠員を閉じる契機が存在しなかった。
 * 補充できずに当日を迎える欠員こそ職員が最も早く知る必要があるのに、通知が一切出なかった。
 *
 * 二重通知の防止：close_notified_at が空のときだけ処理者になる（claimIfEmpty_ の CAS）。
 * マークしてから通知するので、通知の途中で実行が落ちたときは「通知が届かない」側に倒れる。
 * 逆順（通知→マーク）にすると落ちるたびに全員へ再送されるため、こちらを選ぶ。
 *
 * @param {boolean} [verbose] true のときだけログを出す（GASエディタから手で実行するとき用）。
 *   時間トリガーは第1引数にイベントオブジェクトを渡してくるため、=== true で厳密に判定する。
 * @param {Array<string>} [onlyVacancyIds] 対象をこの欠員IDだけに限定する（e2e 検証用）。
 *   省略時は全欠員を走査する＝トリガーからの通常動作。テストが実データの欠員を
 *   「通知済み」にしてしまわないよう、e2e からは必ず指定する。
 * @return {{scanned:number, notified:Array, marked:Array, alerted:Array, errors:Array}}
 */
function closeExpiredRecruits(verbose, onlyVacancyIds) {
  const out = { scanned: 0, notified: [], marked: [], alerted: [], errors: [] };
  const say = function (m) { if (verbose === true) Logger.log(m); };
  const only = onlyVacancyIds
    ? onlyVacancyIds.map(function (x) { return String(x).trim(); })
    : null;

  // 学期ごとの空きコマの出し直し（D71・SlotsCycle.gs）。1日1回（9時を過ぎてから）。
  // トリガーを増やすと installTriggers() のやり直しが要るので、この10分ごとのトリガーに乗せる。失敗しても締切の処理は続ける。
  // この関数は画面からも呼べる入口なので、本当に時間トリガーから呼ばれたかは向こうで確かめる（第1引数のイベント・PR #134 のレビュー）
  if (!only) {
    try { runSlotsCycleIfDue_(verbose); } catch (e) { console.error('空きコマの出し直し（SlotsCycle）: ' + e.message); }
  }

  // close_notified_at 列が無いDB（マイグレーション未実行）では CAS のガード列が引けない。
  // 例外で落ちるとトリガーの失敗メールが毎回飛ぶだけなので、理由を出して静かに戻る。
  if (getHeaders_(SHEET.VACANCIES).indexOf('close_notified_at') === -1) {
    const msg = 'vacancies に close_notified_at 列がありません。' +
      'Setup.js の migrateAddVacancyCloseNotifiedAt() を1回実行してください。';
    out.errors.push(msg);
    say('❌ ' + msg);
    console.error('closeExpiredRecruits のエラー: ' + msg);   // トリガーからでも残す（PR #112 のレビュー）
    return out;
  }

  const today = todayJst_();
  const courseById = {};
  readRows_(SHEET.COURSES).forEach(function (c) {
    courseById[String(c.course_id).trim()] = c;
  });
  // その日に授業が無くなった欠員は、先に「休講」で決着させる（授業の無い日の登録のあと・学期の日付を直したあとの取りこぼし）。
  // 決着したものは下で result があるので飛ばす＝「まだ決まっていません」も決着の依頼も送らない（PR #121 のレビュー）
  try {
    closeNotHeldVacancies_(only).forEach(function (vid) { say('・' + vid + ' はその日に授業が無いため「休講」で決着'); });
  } catch (e) {
    out.errors.push('授業の無い日の欠員の決着: ' + e.message);
  }

  readRows_(SHEET.VACANCIES).forEach(function (v) {
    const vid = String(v.vacancy_id).trim();
    if (!vid) return;
    if (only && only.indexOf(vid) === -1) return;             // e2e で対象を限定しているとき
    if (String(v.result || '').trim()) return;                // 決着済み（募集の軸の外）
    if (String(v.close_notified_at || '').trim()) return;     // この欠員は処理済み
    const course = courseById[String(v.course_id).trim()];
    if (!course) return;                                      // コマが消えている＝判定不能
    const dateStr = dateToStr_(v.date);
    if (!isVacancyPastDeadline_(v, course)) {
      // まだ募集中。授業開始の30分前を過ぎても決まっていなければ、職員へ一度だけ知らせる（D67）。
      // **送れてから**印を付ける（PR #80 のレビュー）。一時的に送れなかったときは、次の実行（10分後）でもう一度送る。
      // かたまり（D45）は印が group_id ごとなので、同じ実行の中でも2つ目からは送らない
      if (dateStr === today && isPastStaffAlert_(dateStr, course) && !wasStaffAlerted_(v)) {
        try {
          const sent = notifyStaffUnfilled_(vid);
          if (sent && sent.staff) {
            markStaffAlerted_(v);
            out.alerted.push(vid);
            say('・' + vid + '（' + dateStr + ' ' + course.day + course.period + '限）はまだ決まっていないので職員へ知らせた');
          } else {
            out.errors.push(vid + ': 職員スペースへ送れませんでした（' + ((sent && sent.errors) || []).join(' / ') + '）');
          }
        } catch (e) {
          out.errors.push(vid + ': ' + e.message);
        }
      }
      return;
    }
    out.scanned++;

    const claim = claimIfEmpty_(SHEET.VACANCIES, 'vacancy_id', vid, 'close_notified_at',
      { close_notified_at: nowString_() });
    if (!claim.ok || !claim.claimed) return;  // 別の実行が先に処理した

    // 導入前から未決着で残っている過去日の欠員は、マークするだけで通知しない。
    // 初回実行で古い欠員ぶんの通知が一斉に流れるのを防ぐ（授業はもう終わっている）。
    if (dateStr && dateStr < today) {
      out.marked.push(vid);
      say('・' + vid + '（' + dateStr + '）は過去日のため通知せずマークのみ');
      return;
    }

    try {
      notifyRecruitClosed_(vid, RECRUIT_CLOSE_REASON.DEADLINE_REACHED,
        suggestSettleResult_(course, dateStr, String(v.absent_staff_id).trim()));
      out.notified.push(vid);
      say('・' + vid + '（' + dateStr + ' ' + course.day + course.period + '限）の募集をクローズ、職員へ通知');
    } catch (e) {
      out.errors.push(vid + ': ' + e.message);
      say('・' + vid + ' の通知に失敗: ' + e.message);
    }
  });

  say('締切チェック完了: 対象 ' + out.scanned + '件 / 通知 ' + out.notified.length + '件 / まだ決まっていない知らせ ' + out.alerted.length +
    '件 / 過去分マーク ' + out.marked.length + '件 / エラー ' + out.errors.length + '件');
  // トリガーから動くときは verbose でないので、エラーは何も残らなかった（2026-12-08）。clasp logs で読めるように残す
  // 外の応答の本文は出さない（logReason_・PR #112 のレビュー）。返り値の out.errors はそのまま（エディタからの確認用）
  if (out.errors.length) console.error('closeExpiredRecruits のエラー: ' + out.errors.map(logReason_).join(' / '));
  return out;
}
