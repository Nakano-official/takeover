/**
 * 学期ごとの空きコマの出し直し（D71・issue #133）
 *
 * 空きコマは学期で変わる（履修が変わる）。前の学期の空きコマが残ったままだと、もう空いていないコマで
 * 代行の依頼が届く。そこで次の3つを、時間トリガー（closeExpiredRecruits・10分ごと）に乗せて1日1回まわす。
 *
 *   1. セメスター（前期・後期）が終わった翌日 … 学生スタッフの空きコマ（テイク・介助）と更新日を消す
 *   2. 次のセメスターの開始の7日前           … 学生スタッフ全員へ「今期の空きコマを登録してください」の DM
 *   3. 次のセメスターの開始日                 … まだ登録していない人にだけ、もう一度 DM
 *
 * ■ 決まりごと
 *   - 見るのはセメスターだけ（terms.system が semester）。クォーター制の学生も、春に前期・1Q・2Q、
 *     秋に後期・3Q・4Q をまとめて履修登録するので、出し直しはセメスターのリズムで足りる（CLAUDE.md「人材プール」）
 *   - 消さないもの：対応できる業務（skills）と電話番号。消すのは available_slots・assist_slots・slots_updated_at
 *   - 学期が終わったあとに出し直した人（早めに登録した人）の空きコマは消さない（更新日で見分ける）
 *   - 同じ学期で2回動かない：済んだことをスクリプトプロパティ SLOTS_CYCLE に記録する
 *   - 入れたばかりのときに、昔の学期でまとめて動かない：終わってから SLOTS_CLEAR_WITHIN_DAYS 日を過ぎた学期は消さない。
 *     お知らせも、開始日を SLOTS_REMIND_WITHIN_DAYS 日過ぎた学期には送らない
 *   - 本人の確認がまだの人（D64）には送らない（sendDms_ が止める）
 *
 * 学期のあいだ（夏休み・春休み）は空きコマが空なので、出し直すまでその人は代行の候補に出ない。授業が無い時期なので困らない。
 */

const SLOTS_NOTICE_DAYS_BEFORE = 7;     // 次のセメスターの開始の何日前に「登録してください」を送るか
const SLOTS_CYCLE_HOUR = 9;             // この時刻（JST）を過ぎてから、その日の分を1回だけ動かす
const SLOTS_CLEAR_WITHIN_DAYS = 30;     // 終わってからこの日数を過ぎた学期は、もう消さない（入れたばかりのとき用）
const SLOTS_REMIND_WITHIN_DAYS = 7;     // 開始日からこの日数を過ぎた学期には、もう知らせない
const SLOTS_CYCLE_PROP = 'SLOTS_CYCLE';          // 済んだこと {cleared:[], notified:[], reminded:[]}（term_id）
const SLOTS_CYCLE_DAY_PROP = 'SLOTS_CYCLE_DAY';  // 最後にまわした日（1日1回にする）
const SLOTS_CYCLE_SKIP_PROP = 'SLOTS_CYCLE_SKIP'; // 利用者のメールが取れずに動かなかったのをログに残した日（1日1回にする）

/**
 * 時間トリガー（closeExpiredRecruits）から呼ぶ。その日の9時を過ぎて、まだまわしていなければ1回まわす。
 * 失敗しても締切の処理は止めない（呼ぶ側で受け止める）。
 *
 * closeExpiredRecruits は名前が _ で終わらないので、画面（google.script.run）からも呼べる。
 * 全員の空きコマを消し、全員へ DM を送る処理なので、**時間トリガーから呼ばれたとき**だけ動かす（PR #134 のレビュー）。
 *   - **実行しているアカウントで見分ける（引数は見ない）**：時間トリガーは、トリガーを入れた人のアカウントで、
 *     その人の許可で動く。利用者（active）と実行者（effective）が**どちらも取れて同じ**ときだけ動かす。
 *     画面から呼ぶと、利用者は画面を開いた人、実行者はデプロイした人なので動かない。
 *     利用者のメールが空のときは、画面から呼ばれた可能性を消せないので動かさない（PR #134 のレビュー）。
 *     時間トリガーで空になって動かなかったときは、1日1回ログに残す（console.error・clasp logs で見られる）
 *   - 画面から呼べないハンドラ（名前が _ で終わる関数）は、時間トリガーで呼べるかがはっきりしないので使わない。
 *     名前が _ で終わらない関数はどれも画面から呼べるので、入口を分けても判断はここで要る
 *   - あわせて、第1引数のイベントの triggerUid が、このプロジェクトの closeExpiredRecruits の時間トリガーかを見る
 *     （エディタからの手動実行・締切の確認の runDeadlineCheckNow では動かさない）
 * 二重の実行：その日の実行権は、ロックの中で「今日の印」を読んで書いて取る。担当の引き継ぎで古いトリガーが残り、
 * 2つの実行が同時に来ても、印を書けた1つだけが進む（PR #134 のレビュー）。
 * @param {Object=} e 時間トリガーのイベント（closeExpiredRecruits の第1引数）
 */
function runSlotsCycleIfDue_(e) {
  const uid = e && typeof e === 'object' ? String(e.triggerUid || '') : '';
  if (!uid) return null;
  const now = new Date();
  const hour = Number(Utilities.formatDate(now, 'Asia/Tokyo', 'HH:mm').slice(0, 2));
  if (hour < SLOTS_CYCLE_HOUR) return null;
  const today = todayJst_();
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(SLOTS_CYCLE_DAY_PROP) === today) return null;   // ロックを取る前の軽い確かめ（ふだんはここで帰る）
  const who = scriptRunner_();
  if (!who.owner) {
    // 時間トリガーなのに利用者のメールが取れなかったときは、ずっと動かないことになるので、1日1回ログに残す
    if (!who.active && props.getProperty(SLOTS_CYCLE_SKIP_PROP) !== today && isOwnTimeTrigger_(uid, 'closeExpiredRecruits')) {
      props.setProperty(SLOTS_CYCLE_SKIP_PROP, today);
      console.error('空きコマの出し直し（SlotsCycle）: 時間トリガーで利用者のメールが取れないため、動かしませんでした');
    }
    return null;
  }
  // 1日1回だけここまで来るので、トリガーの一覧を読むのも1日1回で済む
  if (!isOwnTimeTrigger_(uid, 'closeExpiredRecruits')) return null;
  const claimed = withLock_(function () {
    if (props.getProperty(SLOTS_CYCLE_DAY_PROP) === today) return false;
    props.setProperty(SLOTS_CYCLE_DAY_PROP, today);   // 先に書く：途中で失敗しても、その日は何度もまわさない
    return true;
  });
  if (!claimed) return null;
  const res = runSlotsCycle_(today);
  // 時間トリガーがここまで来たことを、1日1回ログに残す（本番で判定を通るかを clasp logs で確かめる・PR #134 のレビュー）
  console.log('空きコマの出し直し（SlotsCycle）: ' + today + ' の分をまわしました（消した学期 ' + res.cleared.length +
    '・1回目の DM ' + res.notified.length + '・2回目の DM ' + res.reminded.length + '）');
  return res;
}

/**
 * 実行しているのが、このスクリプトの実行者本人か（時間トリガー・エディタからの実行）。
 * owner は、利用者（active）と実行者（effective）のメールがどちらも取れて同じときだけ true。画面を開いた人の実行・メールが空なら false
 */
function scriptRunner_() {
  const active = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  const effective = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
  return { active: active, owner: !!active && active === effective };
}

/** uid がこのプロジェクトの handler の時間トリガーか（トリガーを入れた人の実行でだけ一覧に出る） */
function isOwnTimeTrigger_(uid, handler) {
  return ScriptApp.getProjectTriggers().some(function (t) {
    return String(t.getUniqueId()) === String(uid) && t.getHandlerFunction() === handler &&
      t.getEventType() === ScriptApp.EventType.CLOCK;
  });
}

/**
 * その日にやることをやる（テストからはこれを直接呼ぶ）。
 * @param {string} today 'yyyy-MM-dd'
 * @return {{cleared:Array, notified:Array, reminded:Array, errors:Array<string>}}
 */
function runSlotsCycle_(today) {
  const out = { cleared: [], notified: [], reminded: [], errors: [] };
  const terms = readTerms_();
  const semesters = terms.filter(function (t) { return t.system === 'semester' && t.start_date && t.end_date; });
  if (!semesters.length) return out;
  const done = readSlotsCycleDone_();

  // 1. 終わったセメスター：翌日から SLOTS_CLEAR_WITHIN_DAYS 日のあいだに1回だけ消す
  semesters.forEach(function (s) {
    if (done.cleared.indexOf(s.term_id) !== -1) return;
    if (!(s.end_date < today)) return;
    if (dayGap_(today, s.end_date) > SLOTS_CLEAR_WITHIN_DAYS) return;
    try {
      const n = clearStudentSlots_(s.end_date);
      done.cleared.push(s.term_id);
      writeSlotsCycleDone_(done);
      out.cleared.push({ term_id: s.term_id, count: n });
      postSlotsCycleToStaff_('🗓 *' + s.term_id + 'が終わったので、学生スタッフ ' + n + ' 人の空きコマを消しました。*\n' +
        '次の学期の開始の ' + SLOTS_NOTICE_DAYS_BEFORE + ' 日前に、学生へ「今期の空きコマを登録してください」の DM を送ります。\n' +
        'まだ登録していない人は、スタッフ管理の「本人未更新」で分かります。\nスタッフ管理: ' + appLink_('roster'), out);
    } catch (e) {
      out.errors.push(s.term_id + ' の空きコマを消せませんでした: ' + e.message);
      // 消したことは記録していないので、明日もう一度試す。職員にも知らせる
      postSlotsCycleToStaff_('⚠️ *' + s.term_id + 'が終わったので学生スタッフの空きコマを消そうとしましたが、途中で止まりました。*\n' +
        '明日もう一度試します。理由: ' + e.message + '\nスタッフ管理: ' + appLink_('roster'), out);
    }
  });

  // 2・3. これから始まるセメスター：7日前に全員へ、開始日に未登録の人へ
  semesters.forEach(function (s) {
    const untilStart = dayGap_(s.start_date, today);   // 開始まであと何日（過ぎていれば負）
    if (untilStart > SLOTS_NOTICE_DAYS_BEFORE || -untilStart > SLOTS_REMIND_WITHIN_DAYS) return;
    const isRemind = untilStart <= 0;          // 開始日（を過ぎた）＝2回目の日
    const firstTime = done.notified.indexOf(s.term_id) === -1;
    if (isRemind ? done.reminded.indexOf(s.term_id) !== -1 : !firstTime) return;
    // 開始日になっても1回目を送っていなければ（入れたのが遅かった等）、1回目として全員へ送る（2回目は送らない）
    const remindOnly = isRemind && !firstTime;
    try {
      // 送る前に「済んだ」を書く。途中で落ちたときは、同じ学生にもう一度送るより、届かない側に倒す
      // （締切の知らせの close_notified_at と同じ考え方。送れなかった人は職員スペースへの知らせで分かる）
      const cleared = done.cleared.slice();
      if (firstTime) done.notified.push(s.term_id);
      if (isRemind) done.reminded.push(s.term_id);
      writeSlotsCycleDone_(done);
      const res = sendSlotsNotice_(s, terms, today, remindOnly, { cleared: cleared });
      out[remindOnly ? 'reminded' : 'notified'].push({ term_id: s.term_id, count: res.count, failed: res.failed });
    } catch (e) {
      out.errors.push(s.term_id + ' の空きコマの知らせを送れませんでした: ' + e.message);
      // 「送った」は先に書いてあるので、自動ではもう送らない。誰に届いたか分からないことを職員へ知らせる（PR #134 のレビュー）
      postSlotsCycleToStaff_('⚠️ *' + s.term_id + 'の「今期の空きコマを登録してください」の DM を' +
        (remindOnly ? '（開始日の2回目）' : '') + '送る途中で止まりました。*\n' +
        '誰に届いたかは分かりません。同じ学生へ2通届かないよう、自動ではもう送りません。\n' +
        'スタッフ管理の「本人未更新」で、まだ登録していない人に声をかけてください。\n' +
        '理由: ' + e.message + '\nスタッフ管理: ' + appLink_('roster'), out);
    }
  });

  if (out.errors.length) console.error('空きコマの出し直し（SlotsCycle）: ' + out.errors.join(' / '));
  return out;
}

/**
 * 学生スタッフ（学生・管理者）の空きコマを消す。endDate より後に出し直した人は消さない。
 * @param {string} endDate 終わったセメスターの終了日 'yyyy-MM-dd'
 * @return {number} 消した人数
 */
function clearStudentSlots_(endDate) {
  const limit = endDate + ' 23:59:59';
  // 本人の保存（updateMyProfile）と同じロックの中で、最新の更新日を読み直してから消す（PR #134 のレビュー）。
  // ロックの外で選ぶと、選んだあとに本人が出し直した空きコマまで消してしまう（本人には「登録できました」と出たまま）。
  // withLock_ は入るときにシートのキャッシュを捨てるので、ここの readRows_ はロックの中の最新を読む
  return withLock_(function () {
    const targets = readRows_(SHEET.STAFFS).filter(function (s) {
      const id = String(s.staff_id || '').trim();
      if (!id || !worksAsStudent_(s.role)) return false;
      const updated = String(s.slots_updated_at || '').trim();
      if (updated && updated > limit) return false;   // 学期が終わったあとに出し直した（早めに登録した）
      return !!(String(s.available_slots || '').trim() || String(s.assist_slots || '').trim() || updated);
    });
    targets.forEach(function (s) {
      updateRow_(SHEET.STAFFS, 'staff_id', String(s.staff_id).trim(),
        { available_slots: '', assist_slots: '', slots_updated_at: '' });
    });
    return targets.length;
  });
}

/**
 * 「今期の空きコマを登録してください」を DM で送る。
 * remindOnly … 開始日の2回目。まだ登録していない人（更新日が前のセメスターの終わりより前・空）にだけ送る
 */
function sendSlotsNotice_(semester, terms, today, remindOnly, done) {
  const label = slotsTermLabel_(semester, terms);
  const since = previousSemesterEnd_(semester, terms);
  // 前のセメスターの空きコマを消してあるか（消していなければ「消してあります」とは書かない）
  const prev = terms.filter(function (t) { return t.system === 'semester' && t.end_date === since; })[0];
  const cleared = !!prev && done.cleared.indexOf(prev.term_id) !== -1;
  const targets = [];
  const nameById = {};
  readRows_(SHEET.STAFFS).forEach(function (s) {
    const id = String(s.staff_id || '').trim();
    if (!id || !worksAsStudent_(s.role)) return;
    const name = String(s.name || '').trim();
    nameById[id] = name;
    if (remindOnly && slotsRegisteredSince_(s, since)) return;
    targets.push({ id: id, name: name });
  });
  const startText = jpDateWithDay_(semester.start_date);
  const result = sendDms_(targets.map(function (p) {
    return {
      key: p.id,
      text: p.name + ' さん\n' +
        (remindOnly
          ? '今日から' + label + 'の授業が始まりました。*まだ今期の空きコマが登録されていません*。'
          : label + 'の授業が ' + startText + ' から始まります。*今期の空きコマを登録してください*。') + '\n' +
        (cleared ? '前の学期の空きコマは消してあるので、登録するまで代行のお願いは届きません。'
                 : '前の学期のままだと、空いていないコマに代行のお願いが届きます。') +
        '履修が変わったら、あとから直せます。\n' +
        appLink_('slots'),
    };
  }));
  const failed = Object.keys(result).filter(function (k) { return !result[k].sent; });
  const sent = Object.keys(result).length - failed.length;
  postSlotsCycleToStaff_('🗓 *' + label + 'の空きコマの' + (remindOnly ? '登録がまだの人へ、もう一度' : '登録のお願いを') +
    '学生 ' + sent + ' 人へ DM で送りました。*' + dmFailureText_(result, nameById) +
    '\nスタッフ管理: ' + appLink_('roster'), null);
  return { count: sent, failed: failed.length };
}

/** 「2027-前期（1Q・2Q）」のように、セメスターと、それに入るクォーターを並べる */
function slotsTermLabel_(semester, terms) {
  const sys = {};
  terms.forEach(function (t) { sys[t.term_id] = t.system; });
  const quarters = overlappingTermIds_(semester.term_id, terms).filter(function (id) {
    return id !== semester.term_id && sys[id] === 'quarter';
  });
  return semester.term_id + (quarters.length ? '（' + quarters.join('・') + '）' : '');
}

/** そのセメスターの前に終わったセメスターの終了日（無ければ開始日の90日前）。これより後の更新＝今期ぶんの登録 */
function previousSemesterEnd_(semester, terms) {
  var best = '';
  terms.forEach(function (t) {
    if (t.system !== 'semester' || !t.end_date || t.term_id === semester.term_id) return;
    if (t.end_date < semester.start_date && t.end_date > best) best = t.end_date;
  });
  return best || shiftDateStr_(semester.start_date, -90);
}

/** その人が since（'yyyy-MM-dd'）より後に空きコマを出したか */
function slotsRegisteredSince_(staffRow, since) {
  const updated = String(staffRow.slots_updated_at || '').trim();
  return !!updated && updated > since + ' 23:59:59';
}

/**
 * マイページ・空きコマの登録の画面に出す「いつの空きコマか」。
 * 開始の SLOTS_NOTICE_DAYS_BEFORE 日前から開始日のあとまでは、これから始まる（始まった）セメスター。
 * それ以外は今日を含むセメスター。どちらも無ければ空。
 */
function slotsCollectTermLabel_() {
  const terms = readTerms_();
  const today = todayJst_();
  const sems = terms.filter(function (t) { return t.system === 'semester' && t.start_date && t.end_date; });
  const soon = sems.filter(function (s) {
    const d = dayGap_(s.start_date, today);
    return d >= 0 && d <= SLOTS_NOTICE_DAYS_BEFORE;
  })[0];
  const cur = soon || sems.filter(function (s) { return s.start_date <= today && today <= s.end_date; })[0];
  return cur ? slotsTermLabel_(cur, terms) : '';
}

/** '2027-04-10' → '4/10（土）' */
function jpDateWithDay_(iso) {
  const p = String(iso).split('-');
  const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  return Number(p[1]) + '/' + Number(p[2]) + '（' + '日月火水木金土'.charAt(d.getDay()) + '）';
}

function readSlotsCycleDone_() {
  var v = null;
  try { v = JSON.parse(PropertiesService.getScriptProperties().getProperty(SLOTS_CYCLE_PROP) || 'null'); } catch (e) { v = null; }
  v = v || {};
  return { cleared: v.cleared || [], notified: v.notified || [], reminded: v.reminded || [] };
}

function writeSlotsCycleDone_(done) {
  // 古いものから捨てる（年2回なので、各10件＝5年ぶん残れば足りる）
  const keep = function (a) { return a.slice(-10); };
  PropertiesService.getScriptProperties().setProperty(SLOTS_CYCLE_PROP,
    JSON.stringify({ cleared: keep(done.cleared), notified: keep(done.notified), reminded: keep(done.reminded) }));
}

/** 職員スペースへ知らせる。送れなくても止めない（out があれば理由を残す） */
function postSlotsCycleToStaff_(text, out) {
  try {
    postToWebhook_(getStaffSpaceWebhook_(), text);
  } catch (e) {
    if (out) out.errors.push('職員スペース: ' + e.message);
    console.error('空きコマの出し直しを職員スペースへ知らせられませんでした: ' + e.message);
  }
}
