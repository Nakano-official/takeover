/**
 * 画面の中の確認・お知らせ・入力の窓（shared-ask・PR #60）の検証 — Node 上で実行する
 *
 *     node tools/sim-ask.js
 *
 * 守りたいこと：
 *   1. 入力の窓は、Enter・Shift＋Enter・日本語の変換を確定する Enter では実行しない。ボタンを押したときだけ（#61）
 *      変換中の Escape では閉じない（変換の取り消しだけ）
 *   2. 代行に入ったとき、職員スペースへ Chat を送れたときだけ「知らせました」と言う（#62）
 *   3. 確認・お知らせの窓は、ヘルプ・詳細・編集の窓より上に出る（#63）。お知らせの窓に「やめる」を出さない
 *   4. シフト入力で、Ctrl＋クリックなど別タブで開く操作は止めない（このタブの入力は残る・#64）
 *
 * 画面は tools/page-vm.js で、本物の src/*.html のスクリプトを動かして確かめる。
 */
const fs = require('fs');
const path = require('path');
const { Harness } = require('./gas-harness');
const { loadPage } = require('./page-vm');

const h = new Harness();
const SRC = path.join(__dirname, '..', 'src');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
const noCache = { viewCacheLoad() {}, viewCacheLocked() { return false; }, viewCacheClear() {} };

console.log('===== 画面の中の確認・お知らせ・入力の窓（#61〜#64）=====');

h.section('1) 入力の窓は、ボタンを押したときだけ実行する（#61）');
{
  // 学期設定の「別の URL から読む」（以前はスタッフの登録の「却下」で確かめていた。申請は issue #113 で無くなった）
  const p = loadPage('terms', { globals: noCache });
  const reads = () => p.calls.filter((c) => c.name === 'previewAcademicCalendar');
  const URL = 'https://www.ryukoku.ac.jp/campus_career/calendar/seta2027.html';
  p.ctx.otherUrl();
  h.check(!!p.ask() && /別の URL/.test(p.ask().title), '「別の URL から読む」で URL の入力の窓が出る');
  const input = p.el('askInput');
  input.value = URL;
  p.fire('document', 'keydown', { key: 'Enter', isComposing: true, keyCode: 229, target: input });
  h.check(!!p.ask() && reads().length === 0, '★日本語の変換を確定する Enter では読まない（窓は開いたまま）');
  p.fire('document', 'keydown', { key: 'Enter', target: input });
  h.check(!!p.ask() && reads().length === 0, '★変換していない Enter でも読まない');
  p.fire('document', 'keydown', { key: 'Enter', shiftKey: true, target: input });
  h.check(!!p.ask() && reads().length === 0, '★Shift＋Enter でも読まない');
  p.fire('document', 'keydown', { key: 'Escape', isComposing: true, keyCode: 229, target: input });
  h.check(!!p.ask(), '変換中の Escape では閉じない（変換の取り消しだけ）');
  p.answer(true);
  h.check(reads().length === 1 && reads()[0].args[1] === URL, 'ボタンを押すと、入れた URL で読む');

  p.ctx.otherUrl();
  p.fire('document', 'keydown', { key: 'Escape', target: p.el('askInput') });
  h.check(!p.ask() && reads().length === 1, '変換していない Escape で閉じ、読まない');
}

h.section('2) 代行に入ったあとの知らせは、Chat の送信結果に合わせる（#62）');
[['vacancies', 'claim'], ['home', 'claimFromTable']].forEach(([file, fn]) => {
  const run = (res) => {
    const p = loadPage(file, { globals: noCache });
    p.ctx[fn]('V1', p.el('btnV1'));
    p.answer(true);
    const i = p.calls.findIndex((c) => c.name === 'claimVacancy');
    p.reply(i, res);
    return p.ask();
  };
  const ok = run({ ok: true, notify: { staff: true } });
  h.check(!!ok && /知らせました/.test(ok.text), file + '：送れたら「職員スペースへ Chat で知らせました」');
  const ng = run({ ok: true, notify: { staff: false, errors: ['職員スペース: 送れません'] } });
  h.check(!!ng && !/知らせました/.test(ng.text) && /確定しています/.test(ng.text) && /職員へ直接/.test(ng.text),
    '★' + file + '：送れなかったら「知らせました」と言わず、確定したことと職員へ伝えることを出す');
  const err = run({ ok: true, notify: { error: 'Webhook が見つかりません' } });
  h.check(!!err && !/知らせました/.test(err.text), file + '：送る処理が止まったときも「知らせました」と言わない');
});

h.section('2b) 欠員一覧：どの欠員の「代行に入る」かが分かる（PR #88 のレビュー）');
{
  const p = loadPage('vacancies', { globals: noCache });
  // 授業が終わった欠員は画面が外すので、先の日付にする（本当の時計で動く）
  const FUTURE = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  // 同じ時限・同じ科目で、利用者と教室だけが違う2件（カードでは見分けられる）
  const item = (id, user, room) => ({ vacancy_id: id, date: FUTURE, claimable: true, subject: '微分方程式', room: room,
    user_student: user, absentName: '欠勤 太郎', deadline: '12:30',
    slots: [{ periodLabel: '2限', time: '11:00〜12:30', support_type: 'テイク' }] });
  p.ctx.render({ isStaff: false, items: [item('V1', '利用者A', '講義室A'), item('V2', '利用者B', '講義室B')] });
  const html = p.el('content').innerHTML;
  const DL = p.ctx.dateLabel(FUTURE);
  h.check(html.indexOf('aria-label="' + DL + ' 2限 11:00〜12:30 テイク 微分方程式 利用者A 講義室A の代行に入る"') !== -1 &&
    /aria-label="[^"]*微分方程式 利用者B 講義室B の代行に入る"/.test(html), '★ボタンの読み上げの名前に、日付・コマ・科目・利用者・教室が入る（同じ時限・同じ科目の欠員も区別できる）');
  p.ctx.claim('V2', p.el('btnV2'));
  const ask = p.ask();
  h.check(!!ask && ask.text.indexOf('日付：' + DL) !== -1 && /2限　11:00〜12:30（テイク）/.test(ask.text) && /利用者B/.test(ask.text) && /講義室B/.test(ask.text) &&
    !/利用者A/.test(ask.text) && !/講義室A/.test(ask.text), '★確認の窓に、選んだ欠員の日付・コマ・科目を出す（ほかの欠員と取り違えない）');
  h.check(p.calls.every((c) => c.name !== 'claimVacancy'), '確認の前には確定しない');
}

h.section('3) 確認・お知らせの窓は、ほかの窓より上に出る（#63）');
{
  const z = (css, sel) => {
    const m = css.match(new RegExp(sel.replace(/[.#]/g, '\\$&') + '\\s*\\{[^}]*?z-index:\\s*(\\d+)'));
    return m ? Number(m[1]) : NaN;
  };
  const ask = z(read('shared-ask.html'), '#askModal.help-modal');
  const others = [
    ['ヘルプ（.help-modal）', z(read('shared-styles.html'), '.help-modal')],
    ['シフト確認の詳細（.modal）', z(read('home.html'), '.modal')],
    ['シフト入力の編集（.emodal）', z(read('input.html'), '.emodal')],
  ];
  others.forEach(([name, v]) => {
    h.check(ask > v, '★確認・お知らせの窓（' + ask + '）は ' + name + '（' + v + '）より上');
  });
  // .btn の display が hidden 属性に勝つので、明示して隠していないと、お知らせの窓に「やめる」が出る
  h.check(/\.ask-foot \.btn\[hidden\]\s*\{\s*display:\s*none/.test(read('shared-ask.html')),
    '★お知らせの窓では「やめる」を見えなくする（hidden を display: none にする指定がある）');
}

h.section('4) シフト入力：別タブで開く操作は止めない（#64）');
{
  const p = loadPage('input');
  p.ctx.FORM_DIRTY = true;   // 登録していない入力がある
  let clicked = 0;
  const link = { target: '', getAttribute(k) { return k === 'href' ? '?page=home' : null; }, click() { clicked++; } };
  const click = (ev) => p.fire('window', 'click', Object.assign({ button: 0, target: { closest: () => link } }, ev));

  ['ctrlKey', 'metaKey', 'shiftKey'].forEach((k) => {
    const e = click({ [k]: true });
    h.check(!e.defaultPrevented && !p.ask(), '★' + k + ' を押しながらのクリックは止めない（ブラウザが別タブ・別窓で開く）');
  });
  const alt = click({ altKey: true });
  h.check(alt.defaultPrevented && !!p.ask(), '★Alt＋クリックは止めて、画面の中の窓で確かめる（ブラウザで動きが違うため）');
  p.answer(false);
  link.target = '_blank';
  const blank = click({});
  h.check(!blank.defaultPrevented && !p.ask(), '別タブで開くリンク（target=_blank）は止めない');
  link.target = '';

  const plain = click({});
  h.check(plain.defaultPrevented && !!p.ask() && /離れますか/.test(p.ask().title), 'ふつうのクリックは止めて、画面の中の窓で確かめる');
  p.answer(false);
  h.check(clicked === 0 && p.ctx.LEAVING === false, '「入力に戻る」なら移動しない');
  click({});
  p.answer(true);
  h.check(clicked === 1 && p.ctx.LEAVING === true, '「入力を捨てて移動する」なら、同じリンクで移動する');
}

process.exit(h.report());
