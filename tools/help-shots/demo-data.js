/**
 * ヘルプ撮影用の架空データ（D51）— スクショ用の「仮のスプレッドシート」
 *
 * 本物の Google スプレッドシートは作らない。/dev は本番DBを見ているので、撮影のために
 * DB を差し替えるのは危険。代わりに検証ハーネス（tools/gas-harness.js）のメモリ上のシートへ
 * この架空データを入れ、本物の src/*.gs をそのまま動かして画面を組み立てる（render.js）。
 *
 * ■ 決まりごと
 *   - **ひと目で架空と分かる名前にする**。ヘルプの画像に写ったとき、実在の人と取り違えられないため。
 *       学生スタッフ … 見本によく使う氏名（山田 太郎 など。有名人と重なる名前は避ける）
 *       職員         … 「支援室 職員」
 *       利用学生     … 「利用者A」「利用者B」（架空でも人名に見えないほうが安全）
 *       教室         … 「講義室A」など（「1-201」のような番号は実在の教室と重なりうる）
 *     このリポジトリは Public。実在の人・部屋・電話番号を書かない。
 *   - 日時は NOW（2026-11-10 火曜 11:00）に固定する。いつ撮っても同じ画面になる。
 *     1限（9:15〜10:45）が終わったあと・2限の途中。代行の募集は授業の終わりまで（D67）なので、
 *     1限の欠員は「決着待ち」、1限の欠勤連絡は「授業が終わってから（募集しない）」になる
 *   - ヘルプで見せたい状態をひととおり入れてある（下の「この週の出来事」）。
 *     ヘルプの説明を足すときは、写したい状態がここに無ければ足す。
 *
 * ■ この週の出来事（NOW 時点）
 *   月 … 山田（見る人）の担当テイク
 *   火 … 1限：中村が欠勤 → 授業が終わって（10:45）「決着待ち」（職員の画面用・D67）
 *         2限：高橋（介助・前後の移動あり）が欠勤 → 「欠員対応中」（勤務は移動を含む 10:45〜12:45・D58）
 *   水 … 2限：中村が欠勤 → 「欠員対応中」。山田は空きコマ登録が無いが自分から入れる（D50）
 *         3限：田中が欠勤 → 小林が代行に入って「補充済」
 *         他に緑の「あと1名 募集中」
 *         （火）1限の山田の担当テイク C12 は、授業が終わってからの欠勤連絡＝代行を募集しない、の説明に使う
 *   木 … 山田の担当テイク（欠勤連絡の説明に使う。佐藤・田中が代行候補になる）
 *   金 … 小林の担当の介助（前の移動あり）
 *   土 … 2限：教員の都合で休講（休講の取り消しの説明に使う・D60）
 */

// 2026-11-10（火）11:00。月は 0 始まり
const NOW = new Date(2026, 10, 10, 11, 0, 0);
const TERM = '2026-後期';

// 曜日 → この週の日付（NOW の週の月曜から）
const WEEK = { 月: '2026-11-09', 火: '2026-11-10', 水: '2026-11-11', 木: '2026-11-12', 金: '2026-11-13', 土: '2026-11-14' };

const STAFFS = [
  // staff_id, 氏名, role, skills, テイクの空きコマ, 介助の空きコマ
  // 最後の列は学籍番号（contacts.account・D65。入学年度でまとまる・D61）。番号はすべて架空
  ['S01', '山田 太郎', '学生', 'テイク,介助', '月1,木4', '', 'y250101'],
  ['S02', '佐藤 花子', '学生', 'テイク', '月1,水3,水2,木4', '', 'y240102'],
  ['S03', '田中 一郎', '学生', 'テイク', '月3,水2,水3,木4', '', 't240103'],
  ['S04', '高橋 次郎', '学生', '介助', '', '火2', 'y260104'],
  ['S05', '中村 さくら', '学生', 'テイク', '火1,水2', '', 'e250105'],
  ['S06', '小林 健太', '学生', 'テイク,介助', '水2,水3', '金1,火2', 'y240106'],
  ['S07', '松本 美咲', '学生', 'テイク', '火1,木4', '', 'y260107'],
  ['T01', '支援室 職員', '職員', '', '', '', 'shienshitsu'],
];

const COURSES = [
  // course_id, 曜日, 時限, 内容, 利用者, 科目, 教室, 担当A, 担当B, 備考, 移動（前／後／前後・介助だけ・D58）
  ['C01', '月', '1', 'テイク', '利用者A', '線形代数', '講義室A', 'S01', 'S02', ''],
  ['C02', '月', '3', 'テイク', '利用者A', 'データ構造', '講義室B', 'S03', '', ''],
  ['C10', '火', '1', 'テイク', '利用者A', '確率論', '講義室C', 'S05', 'S07', ''],
  // 授業が終わってからの欠勤連絡（代行を募集しない・D67）を撮るための、山田の担当コマ。10:45 に終わる＝NOW では締切後
  ['C12', '火', '1', 'テイク', '利用者B', '情報科学概論', '講義室F', 'S01', 'S06', ''],
  ['C21', '火', '2', '介助', '利用者B', '経済学入門', '講義室D', 'S04', '', '2限のあと食堂へ', '前後'],
  ['C30', '水', '2', 'テイク', '利用者A', '英語コミュニケーション', '講義室E', 'S03', 'S05', ''],
  ['C31', '水', '3', 'テイク', '利用者A', '統計学', '講義室B', 'S02', 'S03', ''],
  ['C32', '水', '4', 'テイク', '利用者A', 'プログラミング演習', '演習室A', 'S07', '', ''],
  ['C40', '木', '4', 'テイク', '利用者A', '微分方程式', '講義室A', 'S01', 'S07', ''],
  ['C51', '金', '1', '介助', '利用者B', '情報リテラシー', '演習室B', 'S06', '', '', '前'],
  ['C60', '土', '2', 'テイク', '利用者C', '日本語表現', '講義室G', 'S02', 'S03', ''],
];

const VACANCIES = [
  // vacancy_id, 曜日（この週の日付になる）, course_id, 欠勤者, result, 代行, group_id
  ['V001', '火', 'C10', 'S05', '', '', ''],
  ['V003', '火', 'C21', 'S04', '', '', ''],
  ['V005', '水', 'C30', 'S05', '', '', ''],
  ['V006', '水', 'C31', 'S03', '補充済', 'S06', ''],
];

const RESPONSES = [
  ['V005', 'S02', '辞退'],
  ['V006', 'S06', '承諾'],
];

/**
 * ハーネスのメモリ上のシートへ架空データを入れる。
 * 時限は本番と同じ並び（Setup.js の MOVE_PERIOD_ROWS_）で作る。
 */
function seed(h) {
  h.reset();
  h.value('MOVE_PERIOD_ROWS_()').forEach(function (r) {
    h.add('periods', { period: r[0], start_time: r[1], end_time: r[2], support_types: r[3], label: r[4] });
  });
  h.add('terms', { term_id: TERM, system: 'semester', start_date: '2026-09-21', end_date: '2027-01-30' });
  // 授業の無い日（D53・学期設定の画面を撮るため）。ヘルプを撮る週（11/9〜13）には当てない
  h.add('no_class_days', { no_class_id: 'N1', start_date: '2026-11-23', end_date: '', from_period: '', reason: '勤労感謝の日' });
  h.add('no_class_days', { no_class_id: 'N2', start_date: '2026-12-29', end_date: '2027-01-06', from_period: '', reason: '冬期休業' });

  // 承認待ちの申請（利用登録の承認画面を撮るため）
  h.add('registrations', {
    registration_id: 'R001', email: 'taro.shinjin@example.jp', name: '新人 太郎', phone: '090-0000-1100',
    webhook_url: 'https://chat.googleapis.com/v1/spaces/DEMO/messages', skills: 'テイク', slots: '月1,水2,木3',
    assist_slots: '',
    note: '', status: '申請中', applied_at: '2026-11-09 18:00',
  });
  // クォーター（先端理工）。シフト入力のカードに学期を付けて撮るため（D52）
  h.add('terms', { term_id: '2026-3Q', system: 'quarter', start_date: '2026-09-21', end_date: '2026-11-20' });
  h.add('terms', { term_id: '2026-4Q', system: 'quarter', start_date: '2026-11-21', end_date: '2027-01-30' });

  STAFFS.forEach(function (s, i) {
    h.add('staffs', {
      staff_id: s[0], name: s[1], role: s[2], skills: s[3],
      available_slots: s[4], assist_slots: s[5],
      // 名簿の「本人未更新」の例として、1人だけ未提出にする
      slots_updated_at: s[0] === 'S07' ? '' : '2026-09-15 20:00:00',
    });
    h.add('contacts', {
      staff_id: s[0], name: s[1], account: s[6].toUpperCase(),   // 学籍番号（D65・架空の番号）
      // 090-0000-xxxx は架空と分かる並び（実在の番号に当たらないよう 0000 を入れる）
      phone: '090-0000-' + String(1001 + i),
      webhook_url: 'https://chat.googleapis.com/v1/spaces/DEMO' + i + '/messages?key=k&token=t',
    });
  });
  // 職員が名簿から登録したばかりで、本人がまだ「あなたは〇〇さんですか？」に答えていない学生（D64）。
  // 確認の画面と、名簿の「確認まだ」を撮るため。空きコマ・通知先はまだ無い
  h.add('staffs', { staff_id: 'S08', name: '新人 花子', role: '学生', skills: '', available_slots: '', assist_slots: '', slots_updated_at: '' });
  // 支援室の名簿に電話番号は無いので、名簿から登録したばかりの人は電話番号も空（本人が確認のあとに入れる・D65）
  h.add('contacts', { staff_id: 'S08', name: '新人 花子', account: 'Y260108', phone: '',
    webhook_url: '', confirmed_at: '' });
  COURSES.forEach(function (c) {
    h.add('courses', {
      course_id: c[0], quarter: TERM, day: c[1], period: c[2], support_type: c[3],
      user_student: c[4], subject: c[5], room: c[6], staff_a_id: c[7], staff_b_id: c[8], note: c[9],
      instructor: c[5] ? '担当 教員' : '',
      move_before: /前/.test(c[10] || '') ? 'あり' : '',
      move_after: /後/.test(c[10] || '') ? 'あり' : '',
    });
  });
  VACANCIES.forEach(function (v) {
    h.add('vacancies', {
      vacancy_id: v[0], date: WEEK[v[1]], course_id: v[2], absent_staff_id: v[3],
      result: v[4], substitute_staff_id: v[5], group_id: v[6], notify_status: '送信済',
    });
  });
  // 個別の休講（D60）
  h.add('cancellations', { cancellation_id: 'X001', course_id: 'C60', date: WEEK['土'], reason: '教員の都合',
    created_by: 'T01', created_at: '2026-11-09 17:00:00' });
  RESPONSES.forEach(function (r) {
    h.add('responses', { vacancy_id: r[0], staff_id: r[1], answer: r[2], answered_at: '2026-11-09 21:10:00' });
  });
}

/** 画面を見る人（render.js が切り替える） */
const VIEWERS = {
  student: 'S01',     // 山田 太郎（学生）
  candidate: 'S06',   // 小林 健太（水曜2限の代行候補。代行依頼への回答画面を撮る）
  staff: 'T01',       // 支援室 職員
  newcomer: null,     // 名簿に無いアカウント（「まだ登録されていません」の案内）
  fresh: 'S08',       // 新人 花子（職員が登録したばかり・本人の確認がまだ・D64）
};
const NEWCOMER_EMAIL = 'newcomer@example.jp';

module.exports = { NOW, WEEK, seed, VIEWERS, STAFFS, NEWCOMER_EMAIL };
