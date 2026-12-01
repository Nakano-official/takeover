/**
 * 横断的な小道具置き場
 *
 * 特定の機能に属さない、**依存の無い純粋な関数**だけをここに置く。
 *
 * かつては機能モジュールに間借りしていた。`isChatWebhook_` は Google フォーム取り込みの
 * `Forms.gs` にあり、マイページ（`Profile.gs`）と利用登録の承認（`Registration.gs`）が
 * それを呼んでいた。この形だと**使わなくなった機能を消すときに、生きている関数が
 * 巻き添えになる**。実際 `Forms.gs` を廃止するとき（D39）にそれが起きた。
 *
 * 置いてよいもの：GAS API もシートも参照しない、入力→出力だけの関数。
 * 置いてはいけないもの：業務のルール（Constants.gs か、その機能のファイルへ）。
 */

// Google Chat の Incoming Webhook URL 形式かどうか（誤URL・別宛先の混入防止）
function isChatWebhook_(url) {
  return /^https:\/\/chat\.googleapis\.com\//.test(String(url).trim());
}

// ─── 入力の形（シートに書く前の確認）────────────────────────
//
// 先頭が = + - @ の文字は、スプレッドシートが式として扱う（文字列に固定した列を除く）。
// 自由に書ける欄は、書き込む前にここを通す。画面（input.html）にも同じ形の確認がある。
const FORMULA_LIKE_RE_ = /^[=+\-@＝＋－＠]/;

function assertNotFormula_(label, value) {
  if (FORMULA_LIKE_RE_.test(String(value == null ? '' : value).trim())) {
    throw new Error(label + 'の先頭に = + - @ は使えません（スプレッドシートで数式として扱われるため）。');
  }
}

/**
 * 人の名前として受け付けられるか（利用登録の氏名など）。
 * 名前は画面・Chat の通知・シートのあちこちに出るので、記号は最小限にする。
 * < > は Chat の文面でメンションやリンクの書式になるので使わせない。
 * @return {string} 前後の空白を除いた名前
 */
function validatePersonName_(label, value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) throw new Error(label + 'を入力してください。');
  if (s.length > 40) throw new Error(label + 'は40文字以内で入力してください。');
  if (/[<>"\\\u0000-\u001f\u007f]/.test(s)) {
    throw new Error(label + 'に使えない記号が含まれています（< > " \\ など）。');
  }
  assertNotFormula_(label, s);
  return s;
}

/**
 * 名前の空白を揃える：前後を除き、あいだの空白（全角・連続も）を半角スペース1つにする。
 * 「龍谷　太郎」「龍谷  太郎」→「龍谷 太郎」。スタッフの氏名（利用登録・D54）と同じ形。
 */
function normalizeNameSpaces_(value) {
  return String(value == null ? '' : value).replace(/[\s　]+/g, ' ').trim();
}

/** 同じ名前かを比べるための鍵（空白を全部除く）。「龍谷太郎」と「龍谷 太郎」は同じ鍵になる */
function nameKey_(value) {
  return String(value == null ? '' : value).replace(/[\s　]+/g, '');
}

/** 同じ鍵の書き方の中から、残す1つを選ぶ。空白のある形（「姓 名」）を優先し、無ければ先頭 */
function preferredNameSpelling_(spellings) {
  const list = (spellings || []).map(normalizeNameSpaces_).filter(Boolean);
  return list.filter(function (s) { return s.indexOf(' ') !== -1; })[0] || list[0] || '';
}

/**
 * 大学のメールアドレスから学籍番号と入学年度（下2桁）を読む（D61）。
 * 学籍番号は「英字 + 入学年度の下2桁 + 番号」（例：y240241 → 24）。読めなければ空。
 * 大学院生は年度の後に英字が付く（例：y24m012 → 24）。大学院生も同じ入学年度のまとまりに入れる（区別しない）。
 * 名簿を入学年度でまとめるのに使う。職員のアドレスなど、学籍番号でないものは空になる。
 * 「@」の無い値（contacts.account・D65）もそのまま読める（「@より前」だけを見るため）。
 * @return {{studentNo:string, entryYear:string}}
 */
function studentNoOfEmail_(email) {
  const local = String(email == null ? '' : email).trim().split('@')[0];
  // 年度の後は「数字3桁以上」（学部生）か「英字で始まる英数字」（大学院生 24m… など）
  const m = local.match(/^([A-Za-z]{0,3})(\d{2})(\d{3,}|[A-Za-z][A-Za-z0-9]{1,})$/);
  if (!m) return { studentNo: '', entryYear: '' };
  return { studentNo: local.toUpperCase(), entryYear: m[2] };
}

/**
 * 電話番号の形を揃える（090-1234-5678）。全角は半角に直す。空は許す（必須かどうかは呼び出し側）。
 * ハイフンの無い11桁（古い書き方）は 3-4-4 に分ける。
 * @return {string} 揃えた番号
 */
function validatePhone_(value) {
  const s = String(value == null ? '' : value).trim()
    .replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/[－ー‐−]/g, '-');
  if (!s) return '';
  if (/^\d{11}$/.test(s)) return s.slice(0, 3) + '-' + s.slice(3, 7) + '-' + s.slice(7);
  const digits = s.replace(/-/g, '').length;
  if (!/^0\d{1,4}-\d{1,4}-\d{4}$/.test(s) || digits < 10 || digits > 11) {
    throw new Error('電話番号は 090-1234-5678 の形で入れてください。');
  }
  return s;
}

/**
 * 時刻のパース（機能Aの締切判定が使う）。
 *
 * もとは Attendance.gs（機能B）にあり、`Vacancy.gs` の `periodStartMinutes_` が
 * 借りていた。機能Bを今回のリリースから外す（D41）にあたって、
 * **生きている機能が道連れにならないよう**ここへ移した。
 *
 * periods.start_time は文字列（'09:15'）と Date の両方がありうるので、両方を受ける。
 */
// 'H:mm' / 'HH:mm'（前後空白可）→ 0時からの分。空・不正なら null。
function hhmmToMin_(v) {
  const m = String(v == null ? '' : v).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

// Date を日本時間の「0時からの分」に変換
function jstMinutes_(d) {
  const hm = Utilities.formatDate(d, 'Asia/Tokyo', 'HH:mm');
  return hhmmToMin_(hm);
}

/**
 * contacts の行が「本人の確認がまだ」か（D64・StaffAdmin.gs）。
 * 列が無い（移行前）か値が入っていれば確認済み。**空になるのは職員が新しく登録した人だけ**。
 * 確認がまだの人には通知を送らない（Notify.gs の sendDms_）・学生の画面の関数も止める（getOpenUser_）。
 */
function isUnconfirmedContact_(contact) {
  if (!contact || !Object.prototype.hasOwnProperty.call(contact, CONFIRMED_COL)) return false;
  return !String(contact[CONFIRMED_COL] == null ? '' : contact[CONFIRMED_COL]).trim();
}

/** contacts に account 列があるか（D65 の移行が済んでいるか） */
function hasAccountColumn_() {
  return getHeaders_(SHEET.CONTACTS).map(function (x) { return String(x).trim(); }).indexOf(ACCOUNT_COL) !== -1;
}

/** 名簿から登録・修正する前に、移行が済んでいることを確かめる */
function assertAccountColumn_() {
  if (!hasAccountColumn_()) {
    throw new Error('連絡先DBに account 列がありません。GAS エディタから migrateContactsToAccount() を1回実行してください。');
  }
}

/**
 * ログインしたメールから、contacts.account の値を作る（D65）。大学のドメインでなければ空。
 * 「@より前」を大文字にそろえる（学籍番号は名簿の Excel でも大文字）。
 */
function accountOfEmail_(email) {
  const s = String(email == null ? '' : email).trim();
  const at = s.lastIndexOf('@');
  if (at <= 0) return '';
  if (s.slice(at + 1).toLowerCase() !== UNIVERSITY_MAIL_DOMAIN) return '';
  return s.slice(0, at).toUpperCase();
}

/**
 * contacts の1行の識別子（D65）。移行の前（account 列が無く email 列がある）は、email から作って返す（名簿の表示用）。
 */
function contactAccount_(contact) {
  if (!contact) return '';
  const acc = String(contact[ACCOUNT_COL] == null ? '' : contact[ACCOUNT_COL]).trim().toUpperCase();
  if (acc) return acc;
  return contact.email ? accountOfEmail_(contact.email) : '';
}

/** contacts.account から大学のメールを作る（D65）。DM の宛先にも使う */
function emailOfAccount_(account) {
  const a = String(account == null ? '' : account).trim();
  return a ? a.toLowerCase() + '@' + UNIVERSITY_MAIL_DOMAIN : '';
}

/**
 * 入力された識別子をそろえる（D65）。学籍番号でも、大学のメールアドレスでもよい（メールなら「@より前」を使う）。
 * 全角の英数字は半角に、英字は大文字に。形がおかしければ例外。
 * @param {string} value
 * @param {{studentOnly:boolean}} [opts] studentOnly … 学籍番号の形でなければ受け付けない（学生スタッフの登録・修正）
 */
function normalizeAccount_(value, opts) {
  var s = String(value == null ? '' : value).trim()
    .replace(/[０-９Ａ-Ｚａ-ｚ＠．＿－]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
  if (!s) throw new Error('学籍番号を入れてください。');
  if (s.indexOf('@') !== -1) {
    const acc = accountOfEmail_(s);
    if (!acc) throw new Error('大学のメール（@' + UNIVERSITY_MAIL_DOMAIN + '）ではありません：' + s);
    s = acc;
  }
  s = s.toUpperCase();
  if (s.length > 64 || !/^[A-Z0-9._-]+$/.test(s)) throw new Error('学籍番号の形が違います：' + s);
  if (opts && opts.studentOnly && !studentNoOfEmail_(s).studentNo) throw new Error('学籍番号の形が違います：' + s);
  return s;
}
