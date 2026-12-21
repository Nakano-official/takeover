/**
 * 架空データで画面を組み立て、ブラウザで開ける HTML に書き出す（D51・ヘルプ撮影の土台）
 *
 *     node tools/help-shots/render.js
 *     → tools/help-shots/out/student-home.html など（ブラウザで直接開ける）
 *
 * ■ 何をしているか
 *   1. 検証ハーネスに架空データ（demo-data.js）を入れ、時刻を NOW に固定する
 *   2. src/*.html のテンプレート（<?= ?> / <?!= ?>）を展開する。ナビとヘルプのボタンは
 *      本物の renderChrome_ で作る
 *   3. 画面が読み込み時に呼ぶサーバー関数（getTimetable など）を**本物のコードで先に実行**し、
 *      結果を HTML に埋め込む。google.script.run はその結果を返す偽物に差し替える
 *   → サーバーへは一切つながず、本番と同じロジックで描いた画面が手元で開ける。
 *
 * ■ できないこと
 *   - ボタンを押したときの書き込み（欠勤の登録・代行に入る等）は「成功した」と返すだけ。
 *     画面は変わらない。撮りたい状態は demo-data.js の側で作る
 *   - ナビのリンク先は example.invalid（押しても移動しない）
 *
 * out/ は .gitignore 済み。架空データしか入らないが、成果物は撮った画像の方なので置かない。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DEMO = require('./demo-data');

// ── 時刻を NOW に固定する ──────────────────────────────────
// ハーネスの時刻ヘルパー（todayJst_ の差し替え等）は Node 側の Date を、
// 読み込んだ GAS のコード（締切判定など）は vm の中の Date を使う。両方を同じ時刻にする。
function fixedDate(RealDate, nowMs) {
  function FakeDate() {
    const args = Array.prototype.slice.call(arguments);
    const d = args.length ? new (Function.prototype.bind.apply(RealDate, [null].concat(args)))()
      : new RealDate(nowMs);
    Object.setPrototypeOf(d, FakeDate.prototype);
    return d;
  }
  FakeDate.prototype = Object.create(RealDate.prototype);
  FakeDate.prototype.constructor = FakeDate;
  FakeDate.now = function () { return nowMs; };
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  FakeDate.fixedClock = true;   // ハーネスが昼12時に止め直さないように（gas-harness.js の fixedClock）
  return FakeDate;
}
const NOW_MS = DEMO.NOW.getTime();
global.Date = fixedDate(Date, NOW_MS);

const { Harness } = require('../gas-harness');

const SRC = path.join(__dirname, '..', '..', 'src');
const OUT = path.join(__dirname, 'out');

const h = new Harness();
h.stub({
  Date: fixedDate(h.value('Date'), NOW_MS),
  // code.js の getAppUrl_ が使う（ナビのリンク先。手元では押しても移動しない）
  ScriptApp: { getService: function () { return { getUrl: function () { return 'https://example.invalid/app'; } }; } },
  // include() と renderChrome_ のヘルプが使う。中身はテンプレートとして評価しない（GAS と同じ）
  HtmlService: {
    createHtmlOutputFromFile: function (name) {
      const text = fs.readFileSync(path.join(SRC, name + '.html'), 'utf8');
      return { getContent: function () { return text; } };
    },
  },
});
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'Access.gs', 'ClassCalendar.gs', 'Cancellation.gs', 'Input.gs', 'Profile.gs', 'Roster.gs', 'StaffAdmin.gs',
  'Setup.js', 'code.js', 'Timetable.gs', 'Identity.gs', 'AcademicCalendar.gs', 'SlotsCycle.gs']);
const G = h.G;

// 学年暦の取り込み（issue #73）。大学のページの代わりに、テスト用の資料（tools/fixtures・2026年度の表の行）を読ませる
h.context.UrlFetchApp = {
  fetch: function (url) {
    if (!/\/seta\.html$/.test(url)) return { getResponseCode: function () { return 404; }, getContentText: function () { return ''; } };
    const lines = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'academic-calendar', '2026.tsv'), 'utf8')
      .replace(/\r/g, '').split('\n').filter(Boolean);
    const esc = function (x) { return String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'); };
    const html = '<title>' + esc(lines[0].replace(/^# /, '')) + '</title><table>' + lines.slice(1).map(function (l) {
      const c = l.split('\t');
      return '<tr>' + (c[0] ? '<th>' + esc(c[0]) + '</th>' : '') + '<td>' + esc(c[1]) + '</td><td>' + esc(c[2]) + '</td></tr>';
    }).join('') + '</table>';
    return { getResponseCode: function () { return 200; }, getContentText: function () { return html; } };
  },
};

/** 画面を見る人に切り替える（本物の getCurrentUser_ が contacts から引く） */
function viewAs(staffId) {
  if (!staffId) {           // 名簿に無いアカウント（利用登録の申請画面を見る人）
    h.setEmail(DEMO.NEWCOMER_EMAIL);
    return null;
  }
  const s = h.row('staffs', 'staff_id', staffId);
  // ログインのメールは学籍番号から作る（D65。contacts はメールを持たない）
  h.setUser({ staff_id: staffId, name: s.name, role: s.role, email: G.emailOfAccount_(h.row('contacts', 'staff_id', staffId).account) });
  return G.getCurrentUser_();
}

// ── 画面が読み込み時に呼ぶサーバー関数 ──────────────────────
// 引数ごとに結果を変えるもの（回答画面の欠員・ヘルプの話題）は 'name|引数' のキーで持つ。
function precompute(pages, params, opts) {
  opts = opts || {};
  const out = {};
  const tryPut = function (key, fn) {
    try { out[key] = JSON.parse(JSON.stringify(fn())); } catch (e) { if (process.env.RENDER_DEBUG) console.log('  x', key, e.message); }
  };
  tryPut('getTimetable', function () { return G.getTimetable(null); });
  tryPut('getOpenVacancies', function () { return G.getOpenVacancies(); });
  tryPut('getVacanciesForManage', function () { return G.getVacanciesForManage(); });
  tryPut('getInputData', function () { return G.getInputData(null); });
  tryPut('getMyProfile', function () {
    // 確認の画面（D64）は「はい」で確認済みにしてから読む。デモは「はい」が書き込まないので、確認済みとして中身を作る
    // （getMyProfile は確認がまだの人には返さない・D65）
    const me = G.getCurrentUser_();
    if (!me || me.confirmed !== false) return G.getMyProfile();
    const c = h.row('contacts', 'staff_id', me.staff_id);
    const was = c.confirmed_at;
    c.confirmed_at = '2026-11-10 09:00:00';
    h.cache.clear();
    try { return G.getMyProfile(); } finally { c.confirmed_at = was; h.cache.clear(); }
  });
  tryPut('getStaffRoster', function () { return G.getStaffRoster(); });
  // 名簿の「DM の送り主」（issue #75）。鍵は Google とのやり取りなので、許可済みの形を架空のアカウントで出す
  tryPut('getDmSenderStatus', function () {
    return { mode: 'key', sender: 'shienshitsu@example.invalid', senderRole: '職員', deployer: 'developer@example.invalid', brokenAt: '', brokenReason: '',
      ready: true, authUrl: '#', redirectUri: 'https://script.google.com/macros/d/SCRIPT_ID/usercallback' };
  });
  tryPut('getRegisteredAccounts', function () { return G.getRegisteredAccounts(); });
  // DM を承認したか（D65）。デモには Chat が無いので架空の答えを入れる（先に入れておかないと「保存されません」と出る）。
  // 学生は「まだ承認していない」として帯を見せる。職員の名簿・欠員補充管理では、学生を交互に承認済み・未承認にする
  (function () {
    const me = G.getCurrentUser_();
    // 確認の画面（確認がまだの人）は「はい」のあとに聞くので、確認がまだでも学生なら「未承認」で書き出す
    out.getMyDmStatus = (me && me.role !== '職員')
      ? { state: 'invited', url: 'https://chat.google.com/' } : { state: 'staff', url: '' };
    const states = {};
    h.db.staffs.filter(function (x) { return String(x.role).trim() === '学生'; }).forEach(function (x, i) {
      states[x.staff_id] = { state: i % 3 === 1 ? 'invited' : 'joined', url: 'https://chat.google.com/', reason: '' };
    });
    out.getDmStates = states;
  })();
  // シフト確認の「欠勤を登録する（代わりに）」（issue #67・職員だけ）。この週のコマごとに、休む人の候補を作っておく
  h.db.courses.forEach(function (c) {
    const d = DEMO.WEEK[String(c.day).trim()];
    if (d) tryPut('getAbsenceTargets|' + c.course_id + '|' + d, function () { return G.getAbsenceTargets(c.course_id, d); });
  });
  // 欠員補充管理の「候補以外から選ぶ」（issue #76・#79）。まだ決着していない欠員ごとに一覧を作っておく
  h.db.vacancies.filter(function (v) { return !String(v.result || '').trim(); }).forEach(function (v) {
    tryPut('getOutsideOptions|' + v.vacancy_id, function () { return G.getOutsideOptions(v.vacancy_id); });
  });
  tryPut('getStudentAccess', function () { return G.getStudentAccess(); });
  // スイッチを押した後の返事（書き込みはしない。押せば表示が切り替わるのを見るため）
  out['setStudentAccess|true'] = { open: true };
  out['setStudentAccess|false'] = { open: false };
  tryPut('getTermsAdmin', function () { return G.getTermsAdmin(); });
  tryPut('previewAcademicCalendar|2026', function () { return G.previewAcademicCalendar('2026'); });
  if (params.vacancy) {
    tryPut('getVacancyForRespond|' + params.vacancy, function () { return G.getVacancyForRespond(params.vacancy); });
  }
  // デモサイト（tools/demo-site）はヘルプを別ファイルから取り寄せるので埋め込まない（画像で重くなるため）
  if (!opts.helpBase) {
    Object.keys(h.value('HELP_TOPICS')).forEach(function (key) {
      tryPut('getHelp|' + key, function () { return G.getHelp(key); });
    });
  }
  // シフト確認から欠勤を連絡したあとの結果を撮るため、自分の担当コマごとに登録の返事も本物で作る（欠勤連絡の画面はなくした）。
  // データを書き換えるので**最後に**呼ぶ（renderPage が画面ごとにデータを入れ直す）
  if (pages.indexOf('home') !== -1) {
    const me = G.getCurrentUser_();
    if (me && me.role !== '職員') {
      h.db.courses.filter(function (c) {
        return String(c.staff_a_id).trim() === me.staff_id || String(c.staff_b_id).trim() === me.staff_id;
      }).forEach(function (c) {
        const d = DEMO.WEEK[String(c.day).trim()];
        if (d) tryPut('submitAbsence|' + c.course_id + '|' + d + '|true', function () { return G.submitAbsence(c.course_id, d, true); });
      });
    }
  }
  return out;
}

/**
 * 画面の中の時計を NOW に合わせる（読み込んだ時点を NOW とし、そこから進める）。
 * 合わせないと、過ぎたコマを薄くする判断（home.html の isPastClass）などがブラウザの本当の日付で動き、
 * 架空データの週のコマが全部「終わった」扱いになる。ヘルプの画像（shoot.js）とデモ（demo-site）の両方で使う。
 */
function clockShim() {
  return '<script>(function () {\n' +
    '  var R = Date, shift = ' + DEMO.NOW.getTime() + ' - R.now();\n' +
    '  function D() {\n' +
    '    var a = Array.prototype.slice.call(arguments);\n' +
    '    if (!(this instanceof D)) return new R(R.now() + shift).toString();\n' +
    '    var d = a.length ? new (Function.prototype.bind.apply(R, [null].concat(a)))() : new R(R.now() + shift);\n' +
    '    Object.setPrototypeOf(d, D.prototype);\n' +
    '    return d;\n' +
    '  }\n' +
    '  D.prototype = R.prototype;\n' +
    '  D.now = function () { return R.now() + shift; };\n' +
    '  D.UTC = R.UTC; D.parse = R.parse;\n' +
    '  window.Date = D;\n' +
    '})();</script>';
}

// 日付で結果が変わるので、先に作った日付・組み合わせでしか答えない呼び出し（issue #96）。値は作っていないときの言葉
const NO_DEMO_DATES = 'デモでは、この日付の結果は出せません（11/10 の週と、その次の週だけ用意しています）。';
const NO_DEMO = {
  submitAbsence: NO_DEMO_DATES,
  submitAbsenceByStaff: NO_DEMO_DATES,
  getAbsenceTargets: NO_DEMO_DATES,
  // 貼った名簿の中身で結果が変わる（学籍番号の形の確認・登録済みの人を飛ばす）ので、先に作れない。
  // 「新しく登録する人はいませんでした」と成功を装わない
  registerStaff: 'デモでは登録の結果は出せません（本番では学籍番号の形を確かめ、登録済みの人を飛ばして登録します）。',
  // 学年暦の取り込み（issue #73）。デモはテスト用の資料の2026年度だけ読める
  previewAcademicCalendar: 'デモでは2026年度の学年暦だけ読めます（本番では大学の学年暦のページを読みます）。',
};

/** 欠勤の返事を作る日付（デモの週と次の週）。曜日 → ['yyyy-MM-dd', …] */
function demoDatesByDay() {
  const out = {};
  Object.keys(DEMO.WEEK).forEach(function (day) {
    const d = new Date(DEMO.WEEK[day] + 'T00:00:00Z');
    const next = new Date(d.getTime() + 7 * 86400000).toISOString().slice(0, 10);
    out[day] = [DEMO.WEEK[day], next];
  });
  return out;
}

// google.script.run の偽物。先に計算した結果を少し遅らせて返す（本物と同じく非同期）
// helpBase を渡すと、getHelp は埋め込みではなく helpBase + 話題 + '.json' を取り寄せる（デモサイト用）
function gasStub(responses, helpBase) {
  return '<script>(function () {\n' +
    '  var R = ' + JSON.stringify(responses).replace(/</g, '\\u003c') + ';\n' +
    '  var HELP_BASE = ' + JSON.stringify(helpBase || '') + ';\n' +
    '  var NO_DEMO = ' + JSON.stringify(NO_DEMO) + ';\n' +
    '  function runner(ok, ng) {\n' +
    '    return new Proxy({}, { get: function (_, name) {\n' +
    '      if (name === "withSuccessHandler") return function (f) { return runner(f, ng); };\n' +
    '      if (name === "withFailureHandler") return function (f) { return runner(ok, f); };\n' +
    '      if (name === "withUserObject") return function () { return runner(ok, ng); };\n' +
    '      return function () {\n' +
    '        var arg = arguments.length ? String(arguments[0]) : "";\n' +
    '        if (name === "getHelp" && HELP_BASE) {\n' +
    '          fetch(HELP_BASE + encodeURIComponent(arg) + ".json").then(function (r) {\n' +
    '            if (!r.ok) throw new Error("ヘルプが見つかりません。");\n' +
    '            return r.json();\n' +
    '          }).then(function (res) { if (ok) ok(res); }, function (e) { if (ng) ng(e); });\n' +
    '          return;\n' +
    '        }\n' +
    // 引数で結果が変わるもの（承諾／辞退・欠勤の日付など）は 'name|引数1|引数2|…' で引く。長い（引数の多い）ほうから探す
    '        var args = Array.prototype.slice.call(arguments).map(function (a) { return String(a); });\n' +
    '        var key = name;\n' +
    '        for (var n = args.length; n > 0; n--) {\n' +
    '          var k = [name].concat(args.slice(0, n)).join("|");\n' +
    '          if (k in R) { key = k; break; }\n' +
    '        }\n' +
    // 日付などで結果が変わる呼び出し（NO_DEMO）は、先に作っていない組み合わせなら成功と出さない（issue #96）。
    // 別の日の結果を出したり、書き込みでもないのに「保存されません」と成功を装ったりしない
    '        if (!(key in R) && NO_DEMO[name]) {\n' +
    '          setTimeout(function () { if (ng) ng(new Error(NO_DEMO[name])); }, 30);\n' +
    '          return;\n' +
    '        }\n' +
    '        var res = key in R ? JSON.parse(JSON.stringify(R[key])) : { ok: true };\n' +
    // 先に計算していない呼び出し＝書き込み。デモサイトはこれを見て「保存されません」と知らせる
    '        if (!(key in R)) window.dispatchEvent(new CustomEvent("demo-write", { detail: name }));\n' +
    '        setTimeout(function () { if (ok) ok(res); }, 30);\n' +
    '      };\n' +
    '    } });\n' +
    '  }\n' +
    '  window.google = { script: { run: runner(null, null) } };\n' +
    '})();</script>';
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * GAS の HtmlTemplate 相当。<?= x ?> はエスケープして、<?!= x ?> はそのまま出す。
 * <? 文 ?>（出力なし）は src/ で使っていないので受け付けない（使い始めたらここを足す）。
 */
function evaluate(template, scope) {
  Object.keys(scope).forEach(function (k) { h.context[k] = scope[k]; });
  return template.replace(/<\?(!?=)?([\s\S]*?)\?>/g, function (all, mode, code) {
    if (!mode) throw new Error('出力なしのスクリプトレットには未対応です: ' + all.slice(0, 40));
    const v = vm.runInContext('(' + code.trim() + ')', h.context, { filename: 'template' });
    return mode === '!=' ? String(v == null ? '' : v) : escapeHtml(v);
  });
}

/**
 * @param {Object=} opts デモサイト（tools/demo-site）用。
 *   helpBase … ヘルプを取り寄せる場所（埋め込まない）
 *   extra    … 先に計算しておく返事を足す関数（responses を受け取って書き足す。データを書き換えてよい）
 */
function renderPage(viewerKey, pageKey, params, opts) {
  opts = opts || {};
  DEMO.seed(h);   // 画面ごとに入れ直す（前の画面で書き込んだもの＝欠勤の登録などを持ち越さない）
  // 学生への公開を「準備中」にした状態（D56）。seed のあとに入れる
  h.props.STUDENT_ACCESS = (params && params.closed) ? 'closed' : null;
  const user = viewAs(DEMO.VIEWERS[viewerKey]);
  // 準備中の画面（closed）は PAGES に無い（?page= では開けない）ので別に引く
  const config = pageKey === 'closed' ? h.value('CLOSED_PAGE')
    : pageKey === 'confirm' ? h.value('CONFIRM_PAGE') : h.value('PAGES')[pageKey];
  const html = evaluate(fs.readFileSync(path.join(SRC, config.file + '.html'), 'utf8'), {
    user: user,
    params: params || {},
    pageKey: pageKey,
    appUrl: G.getAppUrl_(),
    chrome: G.renderChrome_(config, pageKey, user),
    // 今期の空きコマの登録（D71）の見出し。本番は code.js の renderPage_ が入れる
    slotsTerm: pageKey === 'slots' ? G.slotsCollectTermLabel_() : '',
  });
  const responses = precompute([pageKey], params || {}, opts);
  if (opts.extra) opts.extra(responses);
  const stub = gasStub(responses, opts.helpBase);
  // 画面のスクリプトより前に差し込む（読み込み直後に google.script.run を呼ぶため）。
  // 画面の時計も NOW に合わせる（過ぎたコマを薄くする判断などが、ブラウザの本当の日付で動かないように）
  return html.replace(/<head>/i, function () { return '<head>\n' + clockShim() + stub; });
}

// 書き出す画面（ヘルプで写す画面）。ファイル名 → [見る人, page, パラメータ]
const SHOTS = {
  'student-home': ['student', 'home', {}],
  'student-vacancies': ['student', 'vacancies', {}],
  'candidate-respond': ['candidate', 'respond', { vacancy: 'V005' }],
  'staff-home': ['staff', 'home', {}],
  'staff-manage': ['staff', 'manage', {}],
  'staff-input': ['staff', 'input', {}],
  'staff-vacancies': ['staff', 'vacancies', {}],
  'student-mypage': ['student', 'mypage', {}],
  'student-slots': ['student', 'slots', {}],                        // 今期の空きコマの登録（D71・学期が変わる前の DM から開く）
  'newcomer-signup': ['newcomer', 'signup', {}],
  'staff-roster': ['staff', 'roster', {}],
  'staff-roster-closed': ['staff', 'roster', { closed: true }],     // 準備中のスイッチと、スタッフを登録する窓を写す（D56・D70）
  'student-closed': ['student', 'closed', { closed: true }],       // 準備中に学生が開いたとき
  'fresh-confirm': ['fresh', 'confirm', {}],                        // 職員が登録した人が初めて開いたとき（D64）
  'staff-terms': ['staff', 'terms', {}],
};

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  Object.keys(SHOTS).forEach(function (name) {
    const s = SHOTS[name];
    const html = renderPage(s[0], s[1], s[2]);
    fs.writeFileSync(path.join(OUT, name + '.html'), html);
    console.log('✅ ' + path.relative(process.cwd(), path.join(OUT, name + '.html')));
  });
  console.log('\nブラウザで開いて確認できます（日時は ' + DEMO.NOW.toLocaleString('ja-JP') + ' に固定）。');
}

if (require.main === module) main();

module.exports = { demoDatesByDay, main, renderPage, SHOTS, OUT, h, G, viewAs, DEMO };
