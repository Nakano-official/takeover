/**
 * 学年暦の取り込み（D53 の2回目・issue #73）
 *
 * 学期設定の「学年暦から日程を取り込む」。大学の学年暦のページを読み、
 *   - セメスター（前期・後期）の授業開始日・授業終了日
 *   - 授業の無い日（祝日・全学終日休講・〇講時以降休講・冬期休業）
 * を起こす。確認の窓を必ず挟み（全自動にしない）、職員が「学期を登録する」を押したときだけ書く。
 *
 * ■ 自分で答え合わせをする
 *   起こした日程から曜日ごとにクォーターの境目を計算し（ClassCalendar.gs）、学年暦に書かれた
 *   第2・第4クォーターの開始日と比べる。1つでも合わなければ登録させない（曜日の振替がある年など）。
 *   2020〜2026年度のページで確かめた（2020年度だけは曜日の振替で合わず、止まるのが正しい）。
 *
 * ■ ページ
 *   今年度は seta.html、前年度・来年度は seta{年度}.html にある（来年度の分は1月ごろに出る）。
 *   ページの名前が変わったら、窓の「別の URL から読む」で読める（大学の学年暦のページの下だけ）。
 *   ページの作りは少なくとも2018年度から同じ（月・日・行事の3列の表、タイトルに「（大学）（2026年度）」）。
 *   2027年4月に瀬田キャンパスは「びわ湖大津キャンパス」に改称するので、キャンパスの名前では確かめない。
 *
 * 検証は tools/sim-academic-calendar.js（2020〜2026年度の表の行で）。
 */

const ACADEMIC_CALENDAR_URL_PREFIX = 'https://www.ryukoku.ac.jp/campus_career/calendar/';
const ACADEMIC_CALENDAR_PAGE = 'seta';

/** 祝日の名前。「（授業実施日）」と付いていなければ授業は無い */
const HOLIDAY_NAMES_ = ['元日', '成人の日', '建国記念の日', '天皇誕生日', '春分の日', '昭和の日', '憲法記念日',
  'みどりの日', 'こどもの日', '海の日', '山の日', '敬老の日', '秋分の日', 'スポーツの日', '文化の日',
  '勤労感謝の日', '振替休日', '国民の休日'];

/** 読む順の URL（年度の名前のページ → 今年度のページ） */
function academicCalendarUrls_(year) {
  return [
    ACADEMIC_CALENDAR_URL_PREFIX + ACADEMIC_CALENDAR_PAGE + year + '.html',
    ACADEMIC_CALENDAR_URL_PREFIX + ACADEMIC_CALENDAR_PAGE + '.html',
  ];
}

/** 職員が入れた URL を確かめる。大学の学年暦のページの下だけ読む */
function checkAcademicCalendarUrl_(url) {
  const u = String(url == null ? '' : url).trim();
  const tail = u.indexOf(ACADEMIC_CALENDAR_URL_PREFIX) === 0 ? u.slice(ACADEMIC_CALENDAR_URL_PREFIX.length) : null;
  if (tail === null || !/^[A-Za-z0-9_-]+\.html$/.test(tail)) {
    throw new Error('読めるのは大学の学年暦のページ（' + ACADEMIC_CALENDAR_URL_PREFIX + '〜.html）だけです。');
  }
  return u;
}

// ─── 読み取り ──────────────────────────────────────────────

/** 全角の数字・記号を半角に。長音（ー）は変えない（「クォーター」が壊れる） */
function calNormalize_(s) {
  return String(s == null ? '' : s)
    .replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/[－―−‐]/g, '-').replace(/／/g, '/')
    .replace(/（/g, '(').replace(/）/g, ')');
}

function calStripTags_(s) {
  return String(s).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}

function calIso_(y, m, d) {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return '';   // 2/30 など
  return y + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
}

/**
 * 日の欄（「1、3-6」「28-8/4」「8/1-5」「31，11/1」など）を期間の並びにする。読めなければ null。
 * @param {number} fy 年度（1〜3月は次の年として読む）
 * @param {number} month 行の月
 */
function calParseDays_(fy, month, s) {
  const yOf = function (m) { return m <= 3 ? fy + 1 : fy; };
  const iso = function (m, d) { return calIso_(yOf(m), m, d); };
  const tokens = calNormalize_(s).replace(/\s+/g, '').split(/[、，,､]/).filter(function (t) { return t; });
  if (!tokens.length) return null;
  const out = [];
  for (var i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    var m, a, b;
    if ((m = /^(\d{1,2})$/.exec(t))) { a = iso(month, +m[1]); b = a; }
    else if ((m = /^(\d{1,2})\/(\d{1,2})$/.exec(t))) { a = iso(+m[1], +m[2]); b = a; }
    else if ((m = /^(\d{1,2})-(\d{1,2})$/.exec(t))) { a = iso(month, +m[1]); b = iso(month, +m[2]); }
    else if ((m = /^(\d{1,2})\/(\d{1,2})-(\d{1,2})$/.exec(t))) { a = iso(+m[1], +m[2]); b = iso(+m[1], +m[3]); }
    else if ((m = /^(\d{1,2})-(\d{1,2})\/(\d{1,2})$/.exec(t))) { a = iso(month, +m[1]); b = iso(+m[2], +m[3]); }
    else return null;
    if (!a || !b || b < a || dayGap_(b, a) > NO_CLASS_MAX_DAYS) return null;
    out.push({ start: a, end: b });
  }
  return out;
}

/** 期間の並びを1日ずつに */
function calEachDay_(ranges) {
  const out = [];
  ranges.forEach(function (r) {
    for (var d = r.start; d <= r.end; d = shiftDateStr_(d, 1)) out.push(d);
  });
  return out;
}

/** 授業の無い日の理由。休講の説明の括弧は落とし、40文字まで（addNoClassDay と同じ上限） */
function calReason_(text) {
  var r = String(text).replace(/\s*[（(][^（()）]*休講[^（()）]*[）)]\s*$/, '').trim();
  r = r.replace(/^[=+\-@]+/, '');   // 数式として読まれる先頭を落とす
  return r.slice(0, 40) || '授業なし';
}

/**
 * 学年暦のページを読む。
 * @param {string} html
 * @return {{year:number, title:string, semesters:Object, quarterStarts:Object, noClass:Array,
 *           skipped:Array<string>, unreadable:Array<string>, problems:Array<string>}}
 */
function parseAcademicCalendar_(html) {
  const text = String(html || '');
  const title = calStripTags_((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(text) || [])[1] || '');
  const nt = calNormalize_(title);
  const ym = /(\d{4})年度/.exec(nt);
  if (!ym) throw new Error('学年暦のページではないようです（タイトルに年度がありません：' + title + '）。');
  if (!/\(大学\)/.test(nt)) throw new Error('大学の学年暦のページではないようです（' + title + '）。');
  const fy = Number(ym[1]);

  const res = {
    year: fy, title: title,
    semesters: { '前期': {}, '後期': {} },
    quarterStarts: {},
    noClass: [], skipped: [], unreadable: [], problems: [],
  };
  const setSem = function (sem, key, date, label) {
    const cur = res.semesters[sem][key];
    if (cur && cur !== date) res.problems.push(sem + 'の' + (key === 'start' ? '授業開始' : '授業終了') + 'が2回書かれています（' + label + '）');
    res.semesters[sem][key] = date;
  };

  var month = 0;
  var winter = null, resume = '';
  const trs = text.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
  trs.forEach(function (tr) {
    const th = /<th[^>]*>([\s\S]*?)<\/th>/i.exec(tr);
    if (th) {
      const mm = calNormalize_(calStripTags_(th[1])).match(/(\d{1,2})\s*月/);
      if (mm) month = Number(mm[1]);
    }
    const tds = (tr.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || []).map(calStripTags_);
    if (tds.length < 2 || !month) return;
    const daysText = tds[0];
    const event = tds[1];
    const label = month + '月 ' + daysText + ' ' + event;
    const x = calNormalize_(event).replace(/\s+/g, ' ');
    const days = calParseDays_(fy, month, daysText);
    if (!days) { res.unreadable.push(label); return; }
    var m;

    if (/第1学期.*授業開始/.test(x)) setSem('前期', 'start', days[0].start, label);
    else if (/第2学期.*授業開始/.test(x)) setSem('後期', 'start', days[0].start, label);
    else if (/第1学期授業終了/.test(x)) setSem('前期', 'end', days[0].start, label);
    else if (/第2学期授業終了/.test(x)) setSem('後期', 'end', days[0].start, label);
    else if ((m = /第([1-4])クォーター授業開始/.exec(x))) {
      res.quarterStarts[m[1] + 'Q'] = (res.quarterStarts[m[1] + 'Q'] || []).concat(calEachDay_(days));
    } else if (/休講/.test(x) && /授業実施/.test(x)) {
      // 「全学終日休講」と「授業実施日」が並ぶ行（2020年度の龍谷祭など）。どちらか決められない
      res.unreadable.push(label);
    } else if (/全学終日休講/.test(x)) {
      const inner = /\(([^()]*?)全学終日休講\)/.exec(x);
      const innerDays = inner && /\d/.test(inner[1]) ? calParseDays_(fy, month, inner[1]) : days;
      if (!innerDays) { res.unreadable.push(label); return; }
      innerDays.forEach(function (d) {
        res.noClass.push({ start_date: d.start, end_date: d.end, from_period: 0, reason: calReason_(event) });
      });
    } else if ((m = /(\d)講時以降休講/.exec(x))) {
      const from = Number(m[1]);
      days.forEach(function (d) {
        res.noClass.push({ start_date: d.start, end_date: d.end, from_period: from, reason: calReason_(event) });
      });
    } else if (/集中補講/.test(x)) {
      // 集中補講日（「海の日（集中補講実施日）」も）は普段の授業が無い。学期の授業の回数を曜日ごとに数えると、
      // 集中補講日のある曜日だけ16回になる（2021〜2026年度）。補講への支援は「この日だけ」で入れる
      days.forEach(function (d) {
        res.noClass.push({ start_date: d.start, end_date: d.end, from_period: 0, reason: calReason_(event) });
      });
    } else if (/授業実施/.test(x)) {
      res.skipped.push(label + '（授業あり）');
    } else if (HOLIDAY_NAMES_.indexOf(x.trim()) !== -1) {
      days.forEach(function (d) {
        res.noClass.push({ start_date: d.start, end_date: d.end, from_period: 0, reason: x.trim() });
      });
    } else if (x.trim() === '冬期休業') {
      winter = days[0];
    } else if (x.trim() === '授業再開') {
      resume = days[0].start;
    } else {
      res.skipped.push(label);
    }
  });

  // 冬期休業は、授業再開の前日まで（休業の終わりから授業再開までの間も授業は無い・D53）
  if (winter) {
    const end = resume && resume > winter.start ? shiftDateStr_(resume, -1) : winter.end;
    res.noClass.push({ start_date: winter.start, end_date: end, from_period: 0, reason: '冬期休業' });
  }

  // 授業期間（前期・後期）の中だけ残す。夏期・春期休業は学期の外なので要らない
  const sems = [res.semesters['前期'], res.semesters['後期']].filter(function (s) { return s.start && s.end; });
  const inClass = res.noClass.filter(function (n) {
    return sems.some(function (s) { return n.end_date >= s.start && n.start_date <= s.end; });
  });
  // ほかの終日の行に含まれる行は落とす（冬期休業の中の元日など）。長い期間から入れていく
  inClass.sort(function (a, b) { return dayGap_(b.end_date, b.start_date) - dayGap_(a.end_date, a.start_date); });
  const kept = [];
  const covered = {};
  inClass.forEach(function (n) {
    const dates = calEachDay_([{ start: n.start_date, end: n.end_date }]);
    if (dates.every(function (d) { return covered[d]; })) return;
    kept.push(n);
    if (!n.from_period) dates.forEach(function (d) { covered[d] = true; });
  });
  res.noClass = kept.sort(function (a, b) { return a.start_date.localeCompare(b.start_date) || a.from_period - b.from_period; });
  return res;
}

/**
 * ページを取ってきて読む。url を渡せばそれだけ、無ければ seta{年度}.html → seta.html の順。
 * タイトルの年度が違うページは使わない。
 */
function fetchAcademicCalendar_(year, url) {
  const urls = url ? [checkAcademicCalendarUrl_(url)] : academicCalendarUrls_(year);
  const tried = [];
  for (var i = 0; i < urls.length; i++) {
    const u = urls[i];
    var res;
    try {
      res = UrlFetchApp.fetch(u, { muteHttpExceptions: true, followRedirects: true });
    } catch (e) {
      tried.push(u + '（読めませんでした）');
      continue;
    }
    const code = res.getResponseCode();
    if (code !== 200) { tried.push(u + '（HTTP ' + code + '）'); continue; }
    var parsed;
    try {
      parsed = parseAcademicCalendar_(res.getContentText('UTF-8'));
    } catch (e) {
      tried.push(u + '（' + e.message + '）');
      continue;
    }
    if (parsed.year !== Number(year)) { tried.push(u + '（' + parsed.year + '年度のページでした）'); continue; }
    parsed.url = u;
    return parsed;
  }
  throw new Error(year + '年度の学年暦のページが見つかりませんでした。まだ出ていないか、ページの名前が変わったのかもしれません。' +
    '「別の URL から読む」で学年暦のページを指定するか、学期の日付と授業の無い日を手で入れてください。\n' + tried.join('\n'));
}

// ─── 確認の中身（登録の前に必ず見せる）──────────────────────────

/**
 * 読んだ学年暦と、今の学期・授業の無い日から、登録したときの姿と答え合わせを組み立てる。
 * 確認の窓（previewAcademicCalendar）と登録（importAcademicCalendar）が同じものを使う。
 */
function buildAcademicCalendarPlan_(cal, terms, noClassRows) {
  const y = String(cal.year);
  const byId = {};
  (terms || []).forEach(function (t) { byId[t.term_id] = t; });

  const semesters = ['前期', '後期'].map(function (sem) {
    const id = y + '-' + sem;
    const cur = byId[id];
    const next = cal.semesters[sem] || {};
    return {
      term_id: id, label: sem,
      current: cur ? { start: cur.start_date, end: cur.end_date } : null,
      next: { start: next.start || '', end: next.end || '' },
      changed: !cur || cur.start_date !== next.start || cur.end_date !== next.end,
    };
  });

  // 登録済みの日：同じかより早い講時から休みとして登録されている日。登録するのは、まだの日だけ
  // （期間の一部だけ登録済みなら、まだの日をつながった期間ごとに足す。全体を足すと、あとで1行消しても休みが残る・PR #119 のレビュー）
  const existingIndex = noClassIndex_(noClassRows || []);
  const noClass = cal.noClass.map(function (n) {
    const dates = calEachDay_([{ start: n.start_date, end: n.end_date }]);
    const adds = [];
    dates.forEach(function (d) {
      const e = existingIndex[d];
      if (e && (!e.from || (n.from_period && Number(e.from) <= n.from_period))) return;
      const last = adds[adds.length - 1];
      if (last && shiftDateStr_(last.end_date, 1) === d) last.end_date = d;
      else adds.push({ start_date: d, end_date: d, from_period: n.from_period, reason: n.reason });
    });
    return {
      start_date: n.start_date, end_date: n.end_date, from_period: n.from_period, reason: n.reason,
      registered: adds.length === 0,                       // すべて登録済み
      partly: adds.length > 0 && adds.reduce(function (k, a) { return k + dayGap_(a.end_date, a.start_date) + 1; }, 0) < dates.length,
      adds: adds,
    };
  });

  // 登録したときの学期と授業の無い日で、クォーターの境目を計算する
  const template = yearTermsTemplate_(y);
  const nextTerms = (terms || []).filter(function (t) { return String(t.term_id).indexOf(y + '-') !== 0; })
    .concat(template.map(function (t) {
      const s = semesters.filter(function (x) { return x.term_id === t.term_id; })[0];
      return s ? { term_id: t.term_id, system: t.system, start_date: s.next.start, end_date: s.next.end } : t;
    }));
  const nextNoClass = (noClassRows || []).concat([].concat.apply([], noClass.map(function (n) { return n.adds; })));
  const ranges = computeTermRanges_(nextTerms, noClassIndex_(nextNoClass));

  const checks = ['2Q', '4Q'].map(function (q) {
    const listed = (cal.quarterStarts[q] || []).slice().sort();
    const r = ranges[y + '-' + q];
    const computedByDay = r && r.byDay ? r.byDay : {};
    const listedByDay = {};
    listed.forEach(function (d) { listedByDay[weekdayOf_(d)] = d; });
    const days = WORK_DAYS.filter(function (d) { return computedByDay[d] || listedByDay[d]; }).map(function (d) {
      const computed = computedByDay[d] ? computedByDay[d].start : '';
      return { day: d, computed: computed, listed: listedByDay[d] || '', ok: !!computed && computed === listedByDay[d] };
    });
    return {
      quarter: q, available: listed.length > 0,
      ok: listed.length > 0 && days.length > 0 && days.every(function (x) { return x.ok; }),
      days: days,
    };
  });
  // 第2・第4クォーターの両方を照合できたときだけ登録できる。開始日の行が抜けた・読めなかったときに、
  // 確かめないまま日程を書き換えない（PR #119 のレビュー）
  const available = checks.every(function (c) { return c.available; });
  const checkOk = checks.every(function (c) { return c.available && c.ok; });

  const problems = cal.problems.slice();
  semesters.forEach(function (s) {
    if (!s.next.start || !s.next.end) problems.push(s.label + 'の授業開始日・授業終了日が学年暦から読めませんでした');
    else if (s.next.start > s.next.end) problems.push(s.label + 'の授業開始日が授業終了日より後になっています');
  });

  const plan = {
    year: y, url: cal.url || '', title: cal.title,
    semesters: semesters,
    noClass: noClass,
    checks: checks,
    checkAvailable: available,
    checkOk: checkOk,
    skipped: cal.skipped, unreadable: cal.unreadable, problems: problems,
    canRegister: problems.length === 0 && checkOk,
  };
  // 確認した中身と登録する中身が同じかを、登録の時に確かめる（その間にページや学期設定が変わっていないか）
  plan.fingerprint = JSON.stringify([y,
    semesters.map(function (s) { return [s.term_id, s.next.start, s.next.end, s.current ? s.current.start + s.current.end : '']; }),
    noClass.map(function (n) { return [n.start_date, n.end_date, n.from_period, n.reason, n.adds.map(function (a) { return a.start_date + '~' + a.end_date; })]; })]);
  return plan;
}

function calYear_(year) {
  const y = String(year == null ? '' : year).trim();
  if (!/^\d{4}$/.test(y)) throw new Error('年度は西暦4桁で指定してください（例：2027）。');
  return y;
}

// ─── 学期設定の画面から（職員限定）────────────────────────────

/**
 * 学年暦を読み、確認の窓に出す中身を返す。まだ何も書かない。
 * @param {(string|number)} year 年度
 * @param {string} [url] 別の URL から読むとき（大学の学年暦のページの下だけ）
 */
function previewAcademicCalendar(year, url) {
  requireStaff_();
  const y = calYear_(year);
  const cal = fetchAcademicCalendar_(Number(y), url ? String(url) : '');
  return buildAcademicCalendarPlan_(cal, readTerms_(), readNoClassDays_());
}

/**
 * 確認した中身で登録する。学期（その年度の6件が無ければ作る）の前期・後期の日付を書き換え、
 * 登録済みでない授業の無い日を足し、クォーターの日付を計算し直す。
 * ページはもう一度読み、確認した中身と違えば登録しない。
 * @param {(string|number)} year
 * @param {string} url 確認の窓で読んだページ
 * @param {string} fingerprint 確認の窓の中身（previewAcademicCalendar の fingerprint）
 */
function importAcademicCalendar(year, url, fingerprint) {
  requireStaff_();
  const y = calYear_(year);
  if (!hasNoClassSheet_()) throw new Error('授業の無い日のシートがありません。GASエディタで migrateAddNoClassDaysSheet を実行してください。');
  const cal = fetchAcademicCalendar_(Number(y), url ? String(url) : '');

  const res = withLock_(function () {
    const plan = buildAcademicCalendarPlan_(cal, readTerms_(), readNoClassDays_());
    if (plan.fingerprint !== String(fingerprint || '')) {
      throw new Error('確認したあとに、学年暦か学期設定が変わりました。もう一度読み込んでください。');
    }
    if (!plan.canRegister) {
      throw new Error(plan.problems.length ? plan.problems.join('\n')
        : plan.checkAvailable ? 'クォーターの切り替わりが学年暦と合わないため、登録できません。学期の日付と授業の無い日を手で入れてください。'
          : '学年暦から第2・第4クォーターの開始日が読めず、確かめられないため、登録できません。学期の日付と授業の無い日を手で入れてください。');
    }
    appendYearTerms_(y);
    plan.semesters.forEach(function (s) {
      updateRow_(SHEET.TERMS, 'term_id', s.term_id, { start_date: s.next.start, end_date: s.next.end });
    });
    var added = 0;
    plan.noClass.forEach(function (n) {
      n.adds.forEach(function (a) {
        appendRowWithId_(SHEET.NO_CLASS_DAYS, 'no_class_id', 'N', {
          start_date: a.start_date, end_date: a.end_date === a.start_date ? '' : a.end_date,
          from_period: a.from_period ? String(a.from_period) : '', reason: a.reason,
        });
        added++;
      });
    });
    return { year: y, semesters: plan.semesters.filter(function (s) { return s.changed; }).length, noClassAdded: added };
  });
  syncQuarterDates_();
  // 授業が無くなった日の決まっていない欠員は「休講」で決着させる（PR #121 のレビュー）
  res.closedVacancies = closeNotHeldVacancies_().length;
  return res;
}
