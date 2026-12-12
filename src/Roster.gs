/**
 * スタッフ管理の一覧 — 登録済みのスタッフを職員が一覧で確認する（職員限定・画面は roster.html）
 *
 * これまで「誰が登録済みか」「その人は代行候補に出られる状態か」を見るには、
 * スプレッドシートを2つ（staffs と 連絡先DB）開いて staff_id で目視突合するしかなかった。
 * 承認（approvals・D28）は**申請の入口**しか見えず、承認後に何が欠けたままかは分からない。
 *
 * ■ この画面が答える問い
 *   - 学生スタッフは今何人登録されているか
 *   - **その人は代行依頼が届くか**（DM を承認したか。画面の「DM の承認を確かめる」で Chat API に聞く・D65）・**職員から電話できるか**（phone）
 *   - **代行候補に出られるか**（空きコマ。空だと構造的に永久に出てこない・backlog 10-5）。
 *     空きコマは**業務ごと**に持つので、テイクは埋まっているのに介助が空、も見分けられる（D32）
 *   - **本人が今学期の空きコマを出し直したか**（slots_updated_at。空＝職員が入れたまま・D28）
 *   - 今学期に何コマ持っているか
 *
 * ■ 名簿の登録と修正（2026-11-21・D64）
 *   ここ（getStaffRoster）は読むだけ。名簿の画面から、職員が学生を登録し（registerStaff）、
 *   氏名・電話・メールを直す（updateStaffContact）。どちらも StaffAdmin.gs にある。
 *   空きコマ・電話番号・対応できる業務は本人がマイページで直す（Profile.gs）。通知は DM（D65）
 *   以前（D28）は、名簿を作るのは承認だけ・連絡先を直すのはマイページだけとしていた。
 *
 * ■ 個人コード（personal_code）は出さない
 *   機能B（勤怠整合性チェック）を実装しない方針になったため（2026-09-13）、この列を読む相手が
 *   いなくなった。入力画面も無いまま「未入力」と警告し続けると、直しようのない赤が並ぶだけになる。
 *
 * ■ 個人情報
 *   連絡先（メール・電話）を含むので **職員限定**。requireStaff_() を先頭で必ず通す。
 */

/**
 * 名簿の一覧を返す（職員限定）。
 *
 * @return {{rows:Array<Object>, orphanContacts:Array<Object>, summary:Object,
 *           termScope:Array<string>, generatedAt:string}}
 */
function getStaffRoster() {
  requireStaff_();

  const staffs = readRows_(SHEET.STAFFS);
  const contacts = readRows_(SHEET.CONTACTS);
  const courses = readRows_(SHEET.COURSES);

  // staff_id → 連絡先。連絡先DBに行が無い人は**ログインできない**ので、
  // 名簿にいても使えていない（承認の途中で片側だけ作られた等）。それが分かるように保持する。
  const contactBy = {};
  contacts.forEach(function (c) {
    const id = String(c.staff_id || '').trim();
    if (id) contactBy[id] = c;
  });

  const scopeIds = rosterTermIds_(courses);
  const assigned = rosterAssignedCounts_(courses, scopeIds);

  const rows = staffs.map(function (s) {
    const staffId = String(s.staff_id || '').trim();
    const role = String(s.role || '').trim();
    // 卒業した人（issue #135）は学生にも職員にも数えない。区分「卒業した人」でだけ見る
    const graduated = isGraduated_(role);
    const isStudent = !isStaffOnly_(role) && !graduated;   // 管理者も学生スタッフとして並べる（空きコマ・DM を見る・D66）
    const contact = contactBy[staffId] || null;

    const slotsByType = slotsByTypeOf_(s);
    const mySkills = splitSkills_(s.skills);
    // 対応できる業務の空きコマだけを数える。skills 空欄は「まだ選んでいない」（D65）なので、どの業務も数えない
    const relevantTypes = SUPPORT_TYPES.filter(function (t) {
      return mySkills.indexOf(t) !== -1;
    });
    const missingSlotTypes = relevantTypes.filter(function (t) {
      return !slotsByType[t].length;
    });
    const slotCount = relevantTypes.reduce(function (n, t) {
      return n + slotsByType[t].length;
    }, 0);
    const phone = contact ? String(contact.phone || '').trim() : '';
    const updatedAt = rosterTimestamp_(s.slots_updated_at);

    // 「欠けていること」をコードで返す。文言は画面側に置く（ここはデータだけ返す）。
    const issues = [];
    // 卒業した人には依頼も通知も届かない（届かせない）ので、欠けていることを並べない
    if (!contact && !graduated) issues.push('contact');
    // 職員が登録して、本人がまだ確かめていない（D64）。確かめるまで通知は送らない
    const unconfirmed = isUnconfirmedContact_(contact);
    if (unconfirmed && !graduated) issues.push('unconfirmed');
    if (isStudent) {
      // 業務を選んでいない人には、どの依頼も届かない（D65）。空きコマより先に直すことなので、空きコマの問題は重ねない
      if (!mySkills.length) issues.push('skills');
      // 空きコマが無い人は、候補抽出のどの経路にも乗らない＝依頼が一生飛ばない。
      // 対応する業務のうち1つでも空なら出す（テイクは埋めたが介助は空、を見逃さない）。
      else if (missingSlotTypes.length) issues.push('slots');
      // 空きコマはあるが本人の更新履歴が無い＝職員が入れたまま。学期をまたぐと古い値のまま残る。
      else if (!updatedAt) issues.push('slotsStale');
      // 連絡先の行ごと無い人に「電話が無い」まで並べても、直す手順は
      // 「行を作る」の1つしかない。根本の contact だけを出して重ねない。
      if (contact && !phone) issues.push('phone');
    }

    // 入学年度（学籍番号から・D61）。名簿を「24」「25」…でまとめる
    const account = contactAccount_(contact);
    const sno = studentNoOfEmail_(account);

    return {
      staff_id: staffId,
      name: String(s.name || '').trim(),
      role: role,
      isStudent: isStudent,
      isGraduated: graduated,
      canGraduate: role === ROLE_STUDENT,   // 卒業にできるのは区分「学生」だけ（Graduation.gs）
      isAdmin: role === ROLE_ADMIN,   // 名簿に「管理者」と出し、学籍番号（ログインの識別子）を直させない
      studentNo: sno.studentNo,
      entryYear: sno.entryYear,
      skills: String(s.skills || '').trim(),   // 空欄は「まだ選んでいない」（どの依頼も届かない・D65）
      account: account,   // 学籍番号（ログインの識別子・D65）
      phone: phone,
      // 通知は DM（D65）。届くか（DM を承認したか）は、画面の「DM の承認を確かめる」で Chat API に聞く。
      // Webhook URL（知っていれば誰でも投稿できる値）は、移行のあいだ列に残っていても返さない
      hasContact: !!contact,
      confirmed: !!contact && !unconfirmed,
      slotsByType: slotsByType,
      slotCounts: SUPPORT_TYPES.map(function (t) {
        return { type: t, count: slotsByType[t].length, relevant: relevantTypes.indexOf(t) !== -1 };
      }),
      missingSlotTypes: missingSlotTypes,
      slotCount: slotCount,
      slots_updated_at: updatedAt,
      courseCount: assigned[staffId] || 0,
      issues: issues,
    };
  }).filter(function (r) { return r.staff_id; });

  // 学生を先に、次に氏名順。要対応を先頭へ寄せる並べ替えにはしない
  // （見るたびに行が動くと「さっき見た人」を見失うため。強調は画面側の色で足りる）。
  rows.sort(function (a, b) {
    if (a.isGraduated !== b.isGraduated) return a.isGraduated ? 1 : -1;   // 卒業した人は最後
    if (a.isStudent !== b.isStudent) return a.isStudent ? -1 : 1;
    const byName = String(a.name).localeCompare(String(b.name), 'ja');
    if (byName) return byName;
    return String(a.staff_id).localeCompare(String(b.staff_id));
  });

  return {
    rows: rows,
    orphanContacts: rosterOrphanContacts_(staffs, contacts),
    summary: rosterSummary_(rows),
    supportTypes: SUPPORT_TYPES.slice(),
    termScope: scopeIds,
    generatedAt: nowString_(),
  };
}

// ─── 内部 ──────────────────────────────────────────────────

/**
 * 担当コマ数を数える対象の学期。**今日授業がある学期**だけ（12月なら「後期・4Q」）。欠勤連絡で選べる範囲と同じ。
 * 以前は home と同じ「現在の範囲」（前期なら終わった 1Q も含む・D16）を使っていたので、クォーター制の担当は
 * 終わったクォーターのコマまで足されていた（issue #131）。
 * 学期のあいだ（春休みなど）は、いちばん近い学期で数える（activeTermIds_ のフォールバック。全員0コマにならないように）。
 */
function rosterTermIds_(courses) {
  return activeTermIds_(courses.map(function (c) { return String(c.quarter || '').trim(); }));
}

/** staff_id → 今学期の担当コマ数。過ぎた単発コマ（D27）は数えない */
function rosterAssignedCounts_(courses, scopeIds) {
  const inScope = {};
  scopeIds.forEach(function (id) { inScope[id] = true; });
  const today = todayJst_();

  const counts = {};
  courses.forEach(function (c) {
    if (!inScope[String(c.quarter || '').trim()]) return;
    const date = courseDate_(c);          // 単発なら実施日・毎週なら空
    if (date && date < today) return;     // 終わった単発は「今持っているコマ」ではない
    [c.staff_a_id, c.staff_b_id].forEach(function (raw) {
      const id = String(raw || '').trim();
      if (id) counts[id] = (counts[id] || 0) + 1;
    });
  });
  return counts;
}

/**
 * 名簿（staffs）に対応する行が無い連絡先。
 * 承認は staffs → contacts の順に作るので通常は出ないが、途中で失敗すると
 * 逆向き（staffs だけ）が残る。どちらの片側残りも気づけるように両方見る
 * （staffs 側の欠けは各行の hasContact=false で出る）。
 */
function rosterOrphanContacts_(staffs, contacts) {
  const known = {};
  staffs.forEach(function (s) {
    const id = String(s.staff_id || '').trim();
    if (id) known[id] = true;
  });
  return contacts.map(function (c) {
    return {
      staff_id: String(c.staff_id || '').trim(),
      name: String(c.name || '').trim(),
      account: contactAccount_(c),
    };
  }).filter(function (c) {
    if (!c.account && !c.name && !c.staff_id) return false;   // 空行
    return !c.staff_id || !known[c.staff_id];
  });
}

/** 学生スタッフの状態を数え上げる（画面上部のサマリー用） */
function rosterSummary_(rows) {
  const students = rows.filter(function (r) { return r.isStudent; });
  const graduated = rows.filter(function (r) { return r.isGraduated; }).length;
  const count = function (code) {
    return students.filter(function (r) { return r.issues.indexOf(code) !== -1; }).length;
  };
  return {
    total: rows.length - graduated,   // 卒業した人は数えない（issue #135）
    students: students.length,
    staffMembers: rows.length - students.length - graduated,
    graduated: graduated,
    needsAction: students.filter(function (r) { return r.issues.length > 0; }).length,
    noContact: count('contact'),
    noSkills: count('skills'),
    noSlots: count('slots'),
    slotsStale: count('slotsStale'),
    noPhone: count('phone'),
    unconfirmed: count('unconfirmed'),
  };
}

/**
 * 日時セルを文字列へ。google.script.run は Date を含む戻り値を null 化するため、
 * ここで必ず文字列にしてから返す（slots_updated_at はシートの書式次第で Date になる）。
 */
function rosterTimestamp_(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
  }
  return String(value == null ? '' : value).trim();
}
