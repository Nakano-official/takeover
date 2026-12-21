/**
 * 学年暦の取り込み（D53 の2回目・issue #73）の検証 — Node 上で実行する
 *
 *     node tools/sim-academic-calendar.js
 *
 * 資料は tools/fixtures/academic-calendar/{年度}.tsv。大学の学年暦のページ（瀬田）の表の行
 * （月の見出し・日・行事）とタイトルだけを写したもの（2020〜2023年度は Internet Archive の保存から）。
 * 公開されている日付だけで、個人の情報は含まない。
 *
 * 守りたいこと：
 *   1. 2021〜2026年度は、起こした日程から計算したクォーターの切り替わりが、学年暦の第2・第4クォーターの
 *      開始日と全曜日一致し、登録できる（読めない行も無い）
 *   2. 2020年度（曜日の振替・後期の開始が2回）は、答え合わせで止まり、登録できない
 *   3. 祝日（授業実施日は除く）・全学終日休講（括弧の日だけ）・〇講時以降休講・冬期休業（授業再開の前日まで）を読む。
 *      集中補講日も授業の無い日にする（普段の授業は無い）。入試・試験は読まない。夏期・春期休業は学期の外なので登録しない
 *   4. 登録済みの日は重ねて登録しない。確認のあとに中身が変われば登録しない
 *   5. 読むのは大学の学年暦のページだけ。年度の違うページ・大学院のページは使わない
 */
const fs = require('fs');
const path = require('path');
const { Harness } = require('./gas-harness');

const h = new Harness();
h.load(['Constants.gs', 'Util.gs', 'Terms.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs', 'ClassCalendar.gs', 'Cancellation.gs',
  'Input.gs', 'Setup.js', 'AcademicCalendar.gs']);   // code.js は読まない（職員かどうかはハーネスの requireStaff_ で見る）
const G = h.G;

const FIX = path.join(__dirname, 'fixtures', 'academic-calendar');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** 資料（タイトル＋表の行）からページの HTML を組み立てる */
function pageOf(year, opts) {
  const lines = fs.readFileSync(path.join(FIX, year + '.tsv'), 'utf8').replace(/\r/g, '').split('\n').filter(Boolean);
  let title = lines[0].replace(/^# /, '');
  if (opts && opts.title) title = opts.title;
  const rows = lines.slice(1).filter((l) => !(opts && opts.drop && opts.drop.test(l))).map((l) => {
    const [m, d, e] = l.split('\t');
    return '<tr>' + (m ? '<th rowspan="3">' + esc(m) + '</th>' : '') + '<td>' + esc(d) + '</td><td>' + esc(e) + '</td></tr>';
  });
  return '<html><head><title>' + esc(title) + '</title></head><body><table>' + rows.join('\n') + '</table></body></html>';
}

// 大学のサイトの代わり。URL → [HTTP の番号, 本文]
let SITE = {};
const fetched = [];
h.context.UrlFetchApp = {
  fetch(url) {
    fetched.push(url);
    const hit = SITE[url] || [404, 'not found'];
    return { getResponseCode: () => hit[0], getContentText: () => hit[1] };
  },
  fetchAll() { throw new Error('使わない'); },
};
const BASE = 'https://www.ryukoku.ac.jp/campus_career/calendar/';

const asStaff = () => h.setUser({ staff_id: 'T1', name: '職員 花子', role: '職員', email: 't1@mail.ryukoku.ac.jp' });
const errOf = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
const plain = (x) => JSON.parse(JSON.stringify(x));
function reset() {
  h.reset();
  h.db.terms = [];
  h.db.no_class_days = [];
  asStaff();
}

console.log('===== 学年暦の取り込み（D53 の2回目・#73）=====');

h.section('1) 2021〜2026年度：答え合わせが全曜日一致し、登録できる');
['2021', '2022', '2023', '2024', '2025', '2026'].forEach((y) => {
  reset();
  SITE = { [BASE + 'seta' + y + '.html']: [200, pageOf(y)] };
  const p = plain(G.previewAcademicCalendar(y));
  const mism = p.checks.map((c) => c.days.filter((d) => !d.ok).map((d) => c.quarter + d.day + ' 計算' + d.computed + '/学年暦' + d.listed).join(' ')).join(' ').trim();
  h.check(p.canRegister && p.checkAvailable && p.checkOk && p.unreadable.length === 0 && p.problems.length === 0,
    '★' + y + '年度：第2・第4クォーターの開始が全曜日一致・読めない行なし' + (mism ? '（' + mism + '）' : '') +
    (p.unreadable.length ? ' 読めない行: ' + p.unreadable.join(' / ') : '') + (p.problems.length ? ' ' + p.problems.join(' / ') : ''));
  h.check(p.checks.every((c) => c.days.length === 6), y + '年度：月〜土の6曜日を比べている');
});

h.section('2) 2026年度の中身');
reset();
SITE = { [BASE + 'seta.html']: [200, pageOf('2026')] };
let p = plain(G.previewAcademicCalendar('2026'));
h.check(p.url === BASE + 'seta.html' && fetched.slice(-2).join() === BASE + 'seta2026.html,' + BASE + 'seta.html',
  '★年度の名前のページが無ければ、今年度のページ（seta.html）を読む');
const sem = (label) => p.semesters.filter((s) => s.label === label)[0];
h.check(sem('前期').next.start === '2026-04-07' && sem('前期').next.end === '2026-07-27', '前期 4/7〜7/27');
h.check(sem('後期').next.start === '2026-09-18' && sem('後期').next.end === '2027-01-20', '後期 9/18〜1/20（1月は次の年として読む）');
h.check(sem('前期').current === null && sem('前期').changed, 'まだ無い学期は「未登録」として出す');
const nc = (d) => p.noClass.filter((n) => n.start_date === d)[0];
h.check(nc('2026-05-13') && nc('2026-05-13').from_period === 5 && nc('2026-05-13').reason === '降誕会', '★5講時以降休講は講時つきで、理由は括弧を落とす');
h.check(nc('2026-10-24') && nc('2026-10-24').end_date === '2026-10-24' && nc('2026-10-24').reason === '龍谷祭（瀬田）',
  '★全学終日休講は括弧の中の日だけ（龍谷祭（瀬田）24-25 のうち 24 だけ）');
h.check(nc('2026-10-30') && nc('2026-10-31') && !nc('2026-11-01'), '龍谷祭（深草）は 10/30・10/31 だけ');
h.check(nc('2026-12-29') && nc('2026-12-29').end_date === '2027-01-06', '★冬期休業は授業再開（1/7）の前日まで');
h.check(!nc('2027-01-01'), '冬期休業に含まれる元日は別に登録しない');
h.check(nc('2026-11-23') && nc('2026-11-23').reason === '勤労感謝の日' && nc('2027-01-11'), '祝日を読む');
h.check(!nc('2026-04-29') && !nc('2026-07-20') && !nc('2026-11-03'), '★「授業実施日」の祝日は登録しない');
h.check(!nc('2026-11-28') && !p.noClass.some((n) => n.reason === '入試'), '★入試の日は登録しない（11/28 は第4クォーターの土曜の開始日）');
h.check(!p.noClass.some((n) => n.start_date >= '2026-07-28' && n.start_date < '2026-09-18'), '★夏期休業（学期の外）は登録しない');
h.check(!p.skipped.some((s) => /集中補講/.test(s)) && p.skipped.some((s) => /水曜日7回目分/.test(s)) &&
  p.skipped.some((s) => /サマーセッション/.test(s)), '★読まない行（曜日の振替・サマーセッション）は一覧に出す。集中補講日は出さない');
h.check(p.noClass.some((n) => n.start_date === '2026-07-24' && n.end_date === '2026-07-25' && !n.from_period && n.reason === '集中補講日'),
  '★集中補講日（7/24〜7/25）は終日の授業の無い日');
{
  // 集中補講日を休みにすると、2026年度はどの曜日も前期・後期それぞれ15回になる
  const idx = G.noClassIndex_(p.noClass);
  const WDS = ['月', '火', '水', '木', '金', '土'];
  const counts = p.semesters.map((sm) => {
    const c = {};
    for (let d = sm.next.start; d <= sm.next.end; d = G.shiftDateStr_(d, 1)) {
      const w = G.weekdayOf_(d);
      if (w !== '日' && !(idx[d] && !idx[d].from)) c[w] = (c[w] || 0) + 1;
    }
    return { label: sm.label, c };
  });
  h.check(counts.every((x) => WDS.every((w) => x.c[w] === 15)),
    '★2026年度はどの曜日も15回：' + counts.map((x) => x.label + ' ' + WDS.map((w) => w + x.c[w]).join(' ')).join(' / '));
}
// 今の学期設定（tools/sim-calendar.js で手で入れた後期の授業の無い日）＋ 集中補講日
const late = p.noClass.filter((n) => n.start_date >= '2026-09-18').map((n) => n.start_date + (n.end_date !== n.start_date ? '~' + n.end_date : '')).join(' ');
h.check(late === '2026-09-22 2026-09-23 2026-10-24 2026-10-30 2026-10-31 2026-11-23 2026-12-29~2027-01-06 2027-01-11 2027-01-14~2027-01-15',
  '後期の授業の無い日：' + late);

h.section('3) 2020年度：答え合わせで止まる');
reset();
SITE = { [BASE + 'seta2020.html']: [200, pageOf('2020')] };
p = plain(G.previewAcademicCalendar('2020'));
h.check(!p.canRegister, '★2020年度は登録できない');
h.check(p.checks.filter((c) => c.quarter === '4Q')[0].ok === false, '第4クォーターの切り替わりが合わない（曜日の振替がある年）');
h.check(p.problems.some((x) => /後期の授業開始が2回/.test(x)), '後期の授業開始が2回書かれていることを出す');
h.check(p.unreadable.some((x) => /龍谷祭/.test(x)), '「全学終日休講」と「授業実施日」が並ぶ行は、決めずに「読めなかった行」に出す');
h.check(/登録できません|2回/.test(errOf(() => G.importAcademicCalendar('2020', '', p.fingerprint)) || ''), 'サーバーも登録を止める');
h.check(h.db.no_class_days.length === 0 && h.db.terms.length === 0, '止めたときは何も書かない');

h.section('4) 登録');
reset();
h.add('no_class_days', { no_class_id: 'N1', start_date: '2026-11-23', end_date: '', from_period: '', reason: '勤労感謝の日' });
h.add('terms', { term_id: '2026-後期', system: 'semester', start_date: '2026-09-18', end_date: '2027-01-28' });
SITE = { [BASE + 'seta.html']: [200, pageOf('2026')] };
p = plain(G.previewAcademicCalendar('2026'));
h.check(p.noClass.filter((n) => n.start_date === '2026-11-23')[0].registered === true, '★登録済みの日に印を付ける');
h.check(sem.call(null, '後期') && p.semesters[1].current.end === '2027-01-28' && p.semesters[1].changed, '今の値と違う学期に印を付ける');
const before = p.noClass.filter((n) => !n.registered).length;
let r = plain(G.importAcademicCalendar('2026', p.url, p.fingerprint));
h.check(r.noClassAdded === before && h.db.no_class_days.length === before + 1, '★登録済みでない日だけ足す（重ねて登録しない）：' + r.noClassAdded + '件');
h.check(h.db.terms.length === 6, 'その年度の学期6件を作る');
const term = (id) => h.row('terms', 'term_id', id);
h.check(term('2026-前期').start_date === '2026-04-07' && term('2026-後期').end_date === '2027-01-20', '★前期・後期の日付を学年暦に書き換える');
const cal = G.classCalendar_();
const starts = (id) => ['月', '火', '水', '木', '金', '土'].map((d) => d + cal.ranges[id].byDay[d].start.slice(5)).join(' ');
h.check(starts('2026-4Q') === '月11-16 火11-24 水11-25 木11-19 金11-20 土11-28', '★登録したあとのクォーターの切り替わりが学年暦どおり：' + starts('2026-4Q'));
h.check(term('2026-4Q').start_date === '2026-11-16', 'クォーターの行の日付も計算し直す');
const n513 = h.db.no_class_days.filter((n) => n.start_date === '2026-05-13')[0];
h.check(n513 && n513.from_period === '5' && n513.end_date === '', '講時は文字で、1日だけなら終わりの日は空で書く');
// もう一度取り込んでも増えない
p = plain(G.previewAcademicCalendar('2026'));
h.check(p.noClass.every((n) => n.registered) && p.semesters.every((s) => !s.changed), 'もう一度読むと、すべて登録済み・変更なし');
r = plain(G.importAcademicCalendar('2026', p.url, p.fingerprint));
h.check(r.noClassAdded === 0 && h.db.no_class_days.length === before + 1, '2回取り込んでも重ならない');

h.section('5) 確認のあとに中身が変わったら登録しない');
reset();
SITE = { [BASE + 'seta.html']: [200, pageOf('2026')] };
p = plain(G.previewAcademicCalendar('2026'));
h.add('no_class_days', { no_class_id: 'N9', start_date: '2026-05-21', end_date: '', from_period: '', reason: '創立記念日' });
h.check(/もう一度読み込んで/.test(errOf(() => G.importAcademicCalendar('2026', p.url, p.fingerprint)) || ''),
  '★確認のあとに学期設定が変わったら、登録しない');
h.check(h.db.terms.length === 0, '何も書かない');

h.section('5b) クォーターの開始日が読めないページは登録しない（PR #119 のレビュー）');
[['第2クォーターだけ無い', /第2クォーター授業開始/], ['第4クォーターだけ無い', /第4クォーター授業開始/], ['両方無い', /第[24]クォーター授業開始/]].forEach(([label, drop]) => {
  reset();
  SITE = { [BASE + 'seta.html']: [200, pageOf('2026', { drop })] };
  const q = plain(G.previewAcademicCalendar('2026'));
  h.check(!q.canRegister && !q.checkAvailable, '★' + label + '：確かめられないので登録できない');
  h.check(/確かめられない/.test(errOf(() => G.importAcademicCalendar('2026', q.url, q.fingerprint)) || '') && h.db.terms.length === 0,
    label + '：サーバーも止め、何も書かない');
});

h.section('5c) 期間の一部だけ登録済みなら、まだの日だけ足す（PR #119 のレビュー）');
reset();
h.add('no_class_days', { no_class_id: 'N1', start_date: '2026-12-31', end_date: '', from_period: '', reason: '手で入れた日' });
h.add('no_class_days', { no_class_id: 'N2', start_date: '2026-05-13', end_date: '', from_period: '4', reason: '手で入れた日' });
h.add('no_class_days', { no_class_id: 'N3', start_date: '2026-05-21', end_date: '', from_period: '3', reason: '手で入れた日' });
SITE = { [BASE + 'seta.html']: [200, pageOf('2026')] };
p = plain(G.previewAcademicCalendar('2026'));
const winter = p.noClass.filter((n) => n.reason === '冬期休業')[0];
h.check(winter.partly && !winter.registered && winter.adds.map((a) => a.start_date + '~' + a.end_date).join() === '2026-12-29~2026-12-30,2027-01-01~2027-01-06',
  '★冬期休業の 12/31 だけ登録済みなら、12/29〜12/30 と 1/1〜1/6 に分けて足す：' + winter.adds.map((a) => a.start_date + '~' + a.end_date).join());
h.check(p.noClass.filter((n) => n.start_date === '2026-05-13')[0].registered, '4講時以降が登録済みなら、5講時以降は登録済み');
const d521 = p.noClass.filter((n) => n.start_date === '2026-05-21')[0];
h.check(!d521.registered && d521.adds.length === 1 && d521.adds[0].from_period === 0, '3講時以降しか無い日に終日休講なら、終日を足す');
G.importAcademicCalendar('2026', p.url, p.fingerprint);
const days = (from, to) => h.db.no_class_days.filter((n) => n.start_date >= from && n.start_date <= to)
  .map((n) => n.start_date + (n.end_date ? '~' + n.end_date : '')).sort().join(' ');
h.check(days('2026-12-29', '2027-01-10') === '2026-12-29~2026-12-30 2026-12-31 2027-01-01~2027-01-06',
  '★登録しても日が重ならない（あとで1行消せば、その日は授業日に戻る）：' + days('2026-12-29', '2027-01-10'));
{
  const { loadPage } = require('./page-vm');
  const page = loadPage('terms', { globals: {} });
  reset();
  h.add('no_class_days', { no_class_id: 'N1', start_date: '2026-12-31', end_date: '', from_period: '', reason: '手で入れた日' });
  SITE = { [BASE + 'seta.html']: [200, pageOf('2026', { drop: /第4クォーター授業開始/ })] };
  const plan = plain(G.previewAcademicCalendar('2026'));
  page.ctx.IMP = { year: plan.year, url: plan.url, plan: plan, busy: false };
  page.ctx.renderImport();
  const html = page.el('impBody').innerHTML;
  h.check(page.el('impRegister').disabled && /確かめられないため、登録できません/.test(html), '画面も、確かめられないときは押せず理由を出す');
  h.check(html.indexOf('一部登録済み（登録するのは 12' + String.fromCharCode(47) + '29（火）〜12' + String.fromCharCode(47) + '30（水）・1' + String.fromCharCode(47) + '1（金）〜1' + String.fromCharCode(47) + '6（水））') >= 0, '画面に「一部登録済み」と、登録する日を出す');
}

h.section('6) 読むページ');
reset();
SITE = { [BASE + 'seta.html']: [200, pageOf('2026')] };
h.check(/2027年度の学年暦のページが見つかりませんでした/.test(errOf(() => G.previewAcademicCalendar('2027')) || ''),
  '★来年度のページがまだ無いとき、今年度のページ（2026年度）を来年度として使わない');
h.check(/大学の学年暦のページ/.test(errOf(() => G.previewAcademicCalendar('2026', 'https://example.com/seta.html')) || ''),
  '★別の URL は大学の学年暦のページの下だけ');
h.check(/大学の学年暦のページ/.test(errOf(() => G.previewAcademicCalendar('2026', BASE + '../index.html')) || ''), 'ページの外へは出られない');
SITE[BASE + 'biwako.html'] = [200, pageOf('2026', { title: 'びわ湖大津（大学）（2026年度）｜龍谷大学' })];
h.check(plain(G.previewAcademicCalendar('2026', BASE + 'biwako.html')).canRegister, '★キャンパスの名前が変わっても読める（別の URL から）');
SITE[BASE + 'graduate.html'] = [200, pageOf('2026', { title: '瀬田（大学院）（2026年度）｜龍谷大学' })];
h.check(/大学の学年暦のページではない/.test(errOf(() => G.previewAcademicCalendar('2026', BASE + 'graduate.html')) || ''), '★大学院の学年暦は読まない');
h.setUser({ staff_id: 'S1', name: '学生 一郎', role: '学生', email: 's1@mail.ryukoku.ac.jp' });
h.check(errOf(() => G.previewAcademicCalendar('2026')) !== null && errOf(() => G.importAcademicCalendar('2026', '', '')) !== null,
  '職員だけが使える');

h.section('7) 確認の窓（本物の terms.html のスクリプト）');
{
  const { loadPage } = require('./page-vm');
  asStaff();
  const page = loadPage('terms', { globals: {} });
  const show = (plan) => {
    page.ctx.IMP = { year: plan.year, url: plan.url, plan: plan, busy: false };
    page.ctx.renderImport();
    return { html: page.el('impBody').innerHTML, disabled: page.el('impRegister').disabled };
  };
  reset();
  SITE = { [BASE + 'seta.html']: [200, pageOf('2026')], [BASE + 'seta2020.html']: [200, pageOf('2020')] };
  let v = show(plain(G.previewAcademicCalendar('2026')));
  h.check(!v.disabled && /学年暦と一致/.test(v.html) && /降誕会/.test(v.html) && /5講時以降/.test(v.html) && /seta\.html/.test(v.html),
    '★合う年は「学期を登録する」を押せ、授業の無い日・答え合わせ・読んだページを出す');
  v = show(plain(G.previewAcademicCalendar('2020')));
  h.check(v.disabled && /合わない曜日があります/.test(v.html) && /登録できません/.test(v.html) && /読めなかった行/.test(v.html),
    '★合わない年は「学期を登録する」を押せず、理由を出す');
}

h.section('8) 日の欄の読み方');
h.check(JSON.stringify(G.calParseDays_(2023, 7, '28-29、31、8/1-5')) ===
  JSON.stringify([{ start: '2023-07-28', end: '2023-07-29' }, { start: '2023-07-31', end: '2023-07-31' }, { start: '2023-08-01', end: '2023-08-05' }]),
  '「8/1-5」の形を読む（2023年度）');
h.check(G.calParseDays_(2018, 1, '23-29､2/2').length === 2, '「､」の区切りを読む（2018年度）');
h.check(G.calParseDays_(2026, 12, '29-1/5')[0].end === '2027-01-05', '年をまたぐ期間');
h.check(G.calParseDays_(2026, 2, '30') === null, 'ありえない日付は読めない扱い');

process.exit(h.report());
