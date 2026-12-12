/**
 * MasterCache.gs — ほとんど変わらないシート（periods・terms）を、実行をまたいで持つ（issue #114 の「3. 最適化」）
 *
 * ■ なぜ要るか
 *   シートの読み込みは1回 200〜400ms（2026-10-28 実測）。periods（時限）はシフト確認・欠勤連絡・回答・欠員一覧・
 *   欠員補充管理と、よく使う画面のほぼすべてで毎回読んでいる。terms（学期）もシフト確認と欠員補充管理で読む。
 *   どちらも年に数回しか変わらないので、本人確認（D48・Identity.gs）と同じ世代つきのスクリプトキャッシュに持つ。
 *   no_class_days・cancellations は、計算した結果を ClassCalendar.gs がすでに持っている（D53）。
 *
 * ■ 使うとき・使わないとき（Sheets.gs の readSheetData_ から呼ぶ）
 *   - 使うのはロックの外の読み取りだけ。ロックの中（書き込みの判断）は必ずシートを読む（CLAUDE.md の 9 と同じ前提）
 *   - 本人確認の世代（identity:gen）が無いときは使わない。世代はトリガーが作って延ばすので、
 *     トリガーが止まっていれば最長1時間でキャッシュも止まり、シートを毎回読む従来の動きに戻る
 *
 * ■ 捨て方（世代）
 *   各項目には「書いたときの世代」を入れ、今の世代と違えば使わない。
 *   - シートが手で直された … 変更トリガー（onDbSheetChange）が世代を進める（本人確認と同じ）
 *   - プログラムから書いた … Sheets.gs の書き込みが invalidateSheetCache_(シート名) を呼ぶので、そこで印を付け、
 *     **一番外の withLock_ がシートへ反映（flush）したあとに**世代を進める。
 *     反映の前に進めると、ほかの実行が新しい世代で古い中身を読んで持ってしまうため
 *   世代を進めると本人確認のキャッシュも捨てられるが、periods・terms を書くのは年に数回なので構わない。
 *
 * ■ 日付
 *   CacheService には文字列しか置けない。JSON にすると Date が文字列に変わり、読む側の型が変わってしまうので、
 *   Date は {"\u0000d": ミリ秒} にして持ち、取り出すときに Date に戻す（シートから読んだときと同じ型にする）。
 */

const MASTER_CACHE_SHEETS_ = ['periods', 'terms'];   // SHEET.PERIODS・SHEET.TERMS（Sheets.gs より先に読まれても困らないよう文字で書く）
const MASTER_CACHE_PREFIX_ = 'master:';
const MASTER_CACHE_TTL_SEC_ = 21600;     // CacheService の上限（6時間）。実際は世代（1時間・トリガーが延ばす）で止まる
const MASTER_CACHE_MAX_CHARS_ = 90000;   // 1項目の上限（100KB）より少し小さく。超えたら持たない
const MASTER_DATE_TAG_ = '\u0000d';

var MASTER_CACHE_DIRTY_ = false;   // この実行で periods・terms を書いた（一番外の withLock_ の最後に世代を進める）

function isMasterCachedSheet_(sheetName) {
  return MASTER_CACHE_SHEETS_.indexOf(sheetName) !== -1;
}

/**
 * キャッシュにあれば {headers, values} を、無ければ null を返す。
 * @param {string} sheetName
 * @param {function(): {headers:Array, values:Array<Array>}} load シートから読む処理（キャッシュに無いときだけ呼ぶ）
 */
function cachedMasterData_(sheetName, load) {
  const cache = CacheService.getScriptCache();
  const key = MASTER_CACHE_PREFIX_ + sheetName;
  var got;
  try { got = cache.getAll([IDENTITY_GEN_KEY, key]); } catch (e) { return load(); }
  const gen = got[IDENTITY_GEN_KEY];
  if (gen && got[key]) {
    try {
      const entry = JSON.parse(got[key], reviveMasterDate_);
      if (entry.gen === gen && Array.isArray(entry.values)) return { headers: entry.values.length ? entry.values[0] : [], values: entry.values };
    } catch (e) { /* 壊れていたら読み直す（下で上書きされる） */ }
  }
  const data = load();
  if (!gen) return data;   // 世代が無い＝トリガーが動いていないかもしれない。持たない
  try {
    const text = JSON.stringify({ gen: gen, values: data.values }, encodeMasterDate_);
    if (text.length <= MASTER_CACHE_MAX_CHARS_) cache.put(key, text, MASTER_CACHE_TTL_SEC_);
  } catch (e) { /* 持たないだけ */ }
  return data;
}

/**
 * periods・terms を書いた印を付ける（Sheets.gs の invalidateSheetCache_(シート名) から）。
 * シート名なしの invalidateSheetCache_() は withLock_ がロックを跨ぐたびに呼ぶもので、書いた印ではないので来ない。
 * ロックの外で呼ばれたとき（Setup.js の migrate が SpreadsheetApp で直接書いたあとなど）は、
 * 空の withLock_ を通して、ロックの中と同じ「反映（flush）→ 世代があれば進める」をその場で行う。
 */
function markMasterWritten_(sheetName) {
  if (!isMasterCachedSheet_(sheetName)) return;
  MASTER_CACHE_DIRTY_ = true;
  if (LOCK_DEPTH_ > 0) return;   // 一番外の withLock_ の最後で進める
  var locked = false;
  try {
    withLock_(function () { locked = true; });
  } catch (e) {
    if (locked) throw e;   // ロックは取れたが反映（flush）に失敗した。世代は withLock_ が止めている。呼び出し元へ返す
    dropMasterCacheMark_();   // ロックが取れなければキャッシュを止める（古い時限・学期を使い続けない）
  }
}

/**
 * Sheets.gs を通さずに periods・terms を書き換える処理（Setup.js の移行など）を包む（PR #144 のレビュー）。
 * 途中で例外になっても、書いたかもしれないシートのキャッシュを捨ててから、元の例外を返す。
 * 権限の確認（requireEditorRun_）は包む前に行う。断った呼び出しでロックを取ったり世代を進めたりしないため。
 * うまく終わったときは、中の処理が書いたあとで自分で invalidateSheetCache_ を呼ぶ（書いたあとにまた読むものがあるため）。
 * 捨てるのに失敗したときも、世代はもう消しにいっている（markMasterWritten_ → dropMasterCacheMark_）ので、元の例外のほうを返す。
 */
function guardDirectMasterWrite_(sheetNames, fn) {
  try {
    return fn();
  } catch (e) {
    sheetNames.forEach(function (name) {
      try { invalidateSheetCache_(name); } catch (e2) { /* 世代は消えている */ }
    });
    throw e;
  }
}

/** 書いた印があれば、世代を消してキャッシュを止める（反映できたか分からないとき・ロックが取れないとき） */
function dropMasterCacheMark_() {
  if (!MASTER_CACHE_DIRTY_) return;
  MASTER_CACHE_DIRTY_ = false;
  try { CacheService.getScriptCache().remove(IDENTITY_GEN_KEY); } catch (e) { /* 次の延長まで最長1時間 */ }
}

/**
 * 書いた印があれば世代を進める。一番外の withLock_ が flush したあと・ロックを外す前に呼ぶ
 * （世代を書き換えるのはロックの中だけ・Identity.gs）。世代が無ければ何もしない（作るのはトリガー側だけ）。
 */
function flushMasterCacheMark_() {
  if (!MASTER_CACHE_DIRTY_) return;
  MASTER_CACHE_DIRTY_ = false;
  const cache = CacheService.getScriptCache();
  try {
    if (cache.get(IDENTITY_GEN_KEY)) cache.put(IDENTITY_GEN_KEY, newIdentityGen_(), IDENTITY_GEN_TTL_SEC);
  } catch (e) {
    // 進められなければ世代を消してキャッシュを止める（古い時限・学期を使い続けない）
    try { cache.remove(IDENTITY_GEN_KEY); } catch (e2) { /* 次の延長まで最長1時間 */ }
  }
}

function encodeMasterDate_(k, v) {
  // JSON.stringify は Date の toJSON を先に呼ぶので、this[k]（変換前の値）で Date かを見る
  const raw = this[k];
  if (raw instanceof Date) { const o = {}; o[MASTER_DATE_TAG_] = raw.getTime(); return o; }
  return v;
}

function reviveMasterDate_(k, v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 &&
      typeof v[MASTER_DATE_TAG_] === 'number') return new Date(v[MASTER_DATE_TAG_]);
  return v;
}
