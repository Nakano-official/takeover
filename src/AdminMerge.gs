/**
 * AdminMerge.gs — 管理者の行に、同じ人の学生の行をまとめる（D66・issue #78）。GAS エディタから実行する。
 *
 * 管理者（職員＋学生スタッフ）ができる前は、職員として入る人が学生スタッフとしても勤務するには、
 * 名簿に「職員の行」と「学生の行」を別々に持つしかなかった。学籍番号（contacts.account）は1つの行にしか
 * 入れられないので、学生の行には DM が届かず、空きコマも本人が直せなかった。
 *
 * 手順（docs/guides/setup.md にも書く）：
 *   1. staffs で、その人の職員の行の role を「管理者」に書き換える
 *   2. previewMergeAdminStudentRows() を実行し、ログで「何が・どう変わるか」を確かめる（何も書き換えない）
 *   3. mergeAdminStudentRows() を実行する
 *
 * まとめる相手（学生の行）は、次のすべてに当てはまる行：
 *   - staffs の role が「学生」で、氏名が管理者の行と同じ（空白は見ない）
 *   - contacts の account が空（だれもその行では入れない＝使われていない重複の行）
 *   1人の管理者に当てはまる行が2つ以上あれば、どれか分からないので何もしない。
 *
 * まとめる中身：
 *   - staffs：業務・空きコマ（テイク・介助）・空きコマの更新日。**管理者の行が空のときだけ**写す
 *   - contacts：電話番号。管理者の行が空のときだけ写す
 *   - courses の担当・vacancies の欠勤者と代行者・responses の回答者：学生の行の staff_id を管理者の staff_id へ付け替える
 *   - 最後に学生の行（staffs・contacts）を消す
 * 次のときは何もせずに止める（PR #124 のレビュー）：
 *   - 同じ授業の担当・同じ欠員の欠勤者と代行者に、学生の行と管理者の行の両方が入っている（付け替えると1人が2回入る）
 *   - 同じ欠員に、学生の行と管理者の行の両方の回答がある（付け替えると同じ人の回答が2行になり、承諾・辞退を取り違える）
 *   - 1つの学生の行が、2人以上の管理者（同姓同名）の相手になる
 *   - 使う列（付け替える列・写す列）の見出しが無い（途中まで書き換えた状態を作らない）
 */

const ADMIN_MERGE_STAFF_COLS = ['skills', 'available_slots', 'assist_slots', 'slots_updated_at'];
const ADMIN_MERGE_REFS = [
  { sheet: 'courses', cols: ['staff_a_id', 'staff_b_id'] },
  { sheet: 'vacancies', cols: ['absent_staff_id', 'substitute_staff_id'] },
  { sheet: 'responses', cols: ['staff_id'] },
];

/** 何が・どう変わるかをログに出すだけ（何も書き換えない） */
function previewMergeAdminStudentRows() {
  requireEditorRun_();
  const plan = planAdminMerge_();
  logAdminMergePlan_(plan);
  if (plan.pairs.length && !plan.errors.length) {
    Logger.log('→ よければ mergeAdminStudentRows() を実行してください。');
  }
  return plan;
}

/** まとめる。止める理由が1つでもあれば、何も書き換えない */
function mergeAdminStudentRows() {
  requireEditorRun_();
  const done = withLock_(function () {
    const plan = planAdminMerge_();   // ロックの中で数え直す（プレビューのあとで変わっていてもよいように）
    logAdminMergePlan_(plan);
    if (plan.errors.length || !plan.pairs.length) return null;
    applyAdminMerge_(plan);
    return plan;
  });
  if (!done) {
    Logger.log('何も書き換えていません。');
    return;
  }
  advanceIdentityGen_();   // 名簿の行を消したので、本人確認のキャッシュを捨てる
  Logger.log('✅ まとめました：' + done.pairs.map(function (p) { return p.name + '（' + p.studentId + ' → ' + p.adminId + '）'; }).join('・'));
}

// 氏名の比べ方：空白（全角・半角）を見ない
function adminMergeNameKey_(name) {
  return String(name || '').replace(/[\s　]+/g, '');
}

/** まとめる組と、書き換える中身を数える（書き換えない） */
function planAdminMerge_() {
  const staffs = readRows_(SHEET.STAFFS);
  const contacts = readRows_(SHEET.CONTACTS);
  const contactById = {};
  contacts.forEach(function (c) { contactById[String(c.staff_id || '').trim()] = c; });

  const plan = { pairs: [], errors: [], notes: [] };

  // 使う列がそろっているか。1つでも欠けていれば、どこも書き換えない。
  // 判定に使う列（account・role・name・responses.vacancy_id）も見る：account が無いと、学籍番号のある学生の行まで
  // 「空」に見えて、その人の行を消してしまう（PR #124 のレビュー）。
  // 見出しは書き込み（replaceInColumns_ / updateRow_）と同じく**完全一致**で見る。空白の入った見出しを通すと、
  // 途中のシートまで書き換えてから止まる
  const need = [{ sheet: SHEET.STAFFS, cols: ['staff_id', 'name', 'role'].concat(ADMIN_MERGE_STAFF_COLS) },
    { sheet: SHEET.CONTACTS, cols: ['staff_id', 'phone', ACCOUNT_COL] }].concat(ADMIN_MERGE_REFS.map(function (ref) {
    return ref.sheet === 'responses' ? { sheet: ref.sheet, cols: ref.cols.concat(['vacancy_id']) } : ref;
  }));
  need.forEach(function (n) {
    const headers = getHeaders_(n.sheet).map(function (x) { return String(x); });
    const missing = n.cols.filter(function (c) { return headers.indexOf(c) === -1; });
    if (missing.length) plan.errors.push(n.sheet + ' に ' + missing.join('・') + ' の列がありません。見出しを直してから実行してください。');
  });
  if (plan.errors.length) return plan;

  staffs.forEach(function (admin) {
    if (String(admin.role || '').trim() !== ROLE_ADMIN) return;
    const adminId = String(admin.staff_id || '').trim();
    const key = adminMergeNameKey_(admin.name);
    if (!adminId || !key) return;
    const twins = staffs.filter(function (s) {
      const id = String(s.staff_id || '').trim();
      if (!id || id === adminId) return false;
      if (String(s.role || '').trim() !== ROLE_STUDENT) return false;
      if (adminMergeNameKey_(s.name) !== key) return false;
      const c = contactById[id];
      return !c || !String(c[ACCOUNT_COL] || '').trim();
    });
    if (!twins.length) {
      plan.notes.push(admin.name + '（' + adminId + '）：まとめる学生の行はありません。');
      return;
    }
    if (twins.length > 1) {
      plan.errors.push(admin.name + '（' + adminId + '）：学籍番号が空の同じ氏名の学生の行が ' + twins.length + ' つあります（' +
        twins.map(function (s) { return s.staff_id; }).join('・') + '）。どれをまとめるか分からないので、要らない行を直してから実行してください。');
      return;
    }
    const student = twins[0];
    const studentId = String(student.staff_id).trim();
    const adminContact = contactById[adminId] || null;
    const studentContact = contactById[studentId] || null;

    const staffUpdates = {};
    ADMIN_MERGE_STAFF_COLS.forEach(function (col) {
      const from = String(student[col] == null ? '' : student[col]).trim();
      const to = String(admin[col] == null ? '' : admin[col]).trim();
      if (!from) return;
      if (!to) staffUpdates[col] = student[col];
      else if (from !== to) plan.notes.push(admin.name + '：' + col + ' は管理者の行の値（' + to + '）を残し、学生の行の値（' + from + '）は写しません。');
    });
    const contactUpdates = {};
    const sPhone = studentContact ? String(studentContact.phone || '').trim() : '';
    if (sPhone && adminContact && !String(adminContact.phone || '').trim()) contactUpdates.phone = sPhone;
    if (!adminContact) plan.errors.push(admin.name + '（' + adminId + '）：連絡先DBに管理者の行がありません。');

    const refs = [];
    ADMIN_MERGE_REFS.forEach(function (ref) {
      readRows_(ref.sheet).forEach(function (row) {
        const cols = ref.cols.filter(function (col) { return String(row[col] || '').trim() === studentId; });
        if (!cols.length) return;
        refs.push({ sheet: ref.sheet, cols: cols });
        if (ref.sheet === 'courses' || ref.sheet === 'vacancies') {
          const both = ref.cols.some(function (col) { return String(row[col] || '').trim() === adminId; });
          if (both && ref.sheet === 'courses') {
            plan.errors.push(admin.name + '：授業 ' + row.course_id + ' の担当に、学生の行と管理者の行の両方が入っています。' +
              'シフト入力でどちらかを外してから実行してください。');
          } else if (both) {
            plan.errors.push(admin.name + '：欠員 ' + row.vacancy_id + ' の欠勤者と代行者に、学生の行と管理者の行の両方が入っています。' +
              '欠員補充管理で直してから実行してください。');
          }
        }
      });
    });
    // 同じ欠員に両方の回答がある（付け替えると同じ人の回答が2行になる）
    const answered = {};
    readRows_(SHEET.RESPONSES).forEach(function (r) {
      const sid = String(r.staff_id || '').trim();
      if (sid === studentId || sid === adminId) {
        const vid = String(r.vacancy_id || '').trim();
        answered[vid] = answered[vid] || {};
        answered[vid][sid] = true;
      }
    });
    Object.keys(answered).forEach(function (vid) {
      if (answered[vid][studentId] && answered[vid][adminId]) {
        plan.errors.push(admin.name + '：欠員 ' + vid + ' に、学生の行と管理者の行の両方の回答があります。' +
          'responses のどちらかの行を消してから実行してください（残すほうの回答を確かめて）。');
      }
    });
    plan.pairs.push({
      name: String(admin.name || '').trim(), adminId: adminId, studentId: studentId,
      staffUpdates: staffUpdates, contactUpdates: contactUpdates, refs: refs, hasStudentContact: !!studentContact,
    });
  });
  const byStudent = {};
  plan.pairs.forEach(function (p) { (byStudent[p.studentId] = byStudent[p.studentId] || []).push(p.adminId); });
  Object.keys(byStudent).forEach(function (sid) {
    if (byStudent[sid].length > 1) {
      plan.errors.push('学生の行 ' + sid + ' が、同じ氏名の管理者 ' + byStudent[sid].join('・') + ' のどれの行か分かりません。' +
        'どちらかの氏名を直す（または学生の行を手で直す）してから実行してください。');
    }
  });
  return plan;
}

function logAdminMergePlan_(plan) {
  plan.notes.forEach(function (m) { Logger.log('・' + m); });
  plan.pairs.forEach(function (p) {
    Logger.log('■ ' + p.name + '：学生の行 ' + p.studentId + ' → 管理者の行 ' + p.adminId);
    const cols = Object.keys(p.staffUpdates);
    Logger.log('  staffs に写す：' + (cols.length ? cols.join('・') : 'なし'));
    Logger.log('  contacts に写す：' + (p.contactUpdates.phone ? '電話番号' : 'なし'));
    const count = {};
    p.refs.forEach(function (r) { count[r.sheet] = (count[r.sheet] || 0) + 1; });
    Logger.log('  付け替える行：' + ADMIN_MERGE_REFS.map(function (ref) { return ref.sheet + ' ' + (count[ref.sheet] || 0) + ' 行'; }).join('・'));
    Logger.log('  消す行：staffs の ' + p.studentId + (p.hasStudentContact ? '・contacts の ' + p.studentId : ''));
  });
  plan.errors.forEach(function (m) { Logger.log('❌ ' + m); });
  if (!plan.pairs.length && !plan.errors.length) Logger.log('まとめるものはありません（管理者の行が無い・まとめる学生の行が無い）。');
}

/** 書き換える（ロックの中で呼ぶ） */
function applyAdminMerge_(plan) {
  plan.pairs.forEach(function (p) {
    // 付け替え：学生の行の staff_id を、管理者の staff_id へ（キーの無い responses もまとめて直す）
    ADMIN_MERGE_REFS.forEach(function (ref) {
      replaceInColumns_(ref.sheet, ref.cols, p.studentId, p.adminId);
    });
    if (Object.keys(p.staffUpdates).length) updateRow_(SHEET.STAFFS, 'staff_id', p.adminId, p.staffUpdates);
    if (Object.keys(p.contactUpdates).length) updateRow_(SHEET.CONTACTS, 'staff_id', p.adminId, p.contactUpdates);
    // 連絡先（別のスプレッドシート）を先に消し、学生の staffs の行を最後に消す（PR #124 のレビュー）。
    // staffs の行が残っていれば、途中で止まってもう一度実行したときに同じ組を見つけて続きを済ませられる。
    // 逆の順だと、連絡先だけが残ったときに組を見つけられず、片付けられない
    if (p.hasStudentContact) deleteRowByKey_(SHEET.CONTACTS, 'staff_id', p.studentId);
    deleteRowByKey_(SHEET.STAFFS, 'staff_id', p.studentId);
  });
}
