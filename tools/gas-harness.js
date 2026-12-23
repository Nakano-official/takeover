/**
 * GAS コードを Node 上で動かすためのテストハーネス
 *
 * `src/*.gs` を**書き換えずにそのまま**読み込み、GAS 固有のもの（SpreadsheetApp・
 * Utilities・Logger・PropertiesService・UrlFetchApp）と Sheets.gs のデータアクセス層だけを
 * 差し替えて実行する。スプレッドシートはメモリ上の配列で代用する。
 *
 * ■ なぜこれがあるか
 *   GAS のテスト関数（`testVacancy` / `e2eVacancyFlow` 等）を1回動かすには
 *   clasp push → GASエディタを開く → 関数を選ぶ → 実行 → ログを読む、が毎回必要で、
 *   しかも実スプレッドシートを書き換えるので後片付けが要る。ロジックの確認のたびに
 *   これをやるのは重すぎて、結果として「変更したが確かめていない」が増える。
 *   ここで回せるものはここで回し、GAS 側には**GAS でしか確かめられないもの**
 *   （実 LockService の競合・実 Chat 送信・実カレンダー）だけを残す。
 *
 * ■ ここで確かめられないこと（GAS 側の e2e が必要）
 *   - LockService の実際の排他制御（ここでは単一スレッドなので CAS の分岐しか見ていない）
 *   - Sheets.gs の実行内キャッシュと withLock_ の相互作用
 *   - 本人確認キャッシュ（D48）の実 CacheService と、変更トリガーが手の編集で発火すること
 *   - 実 Chat 送信・実カレンダー・実 CSV の文字コード
 *   - HTML 画面の挙動
 *
 * ■ 使い方
 *     const { Harness } = require('./gas-harness');
 *     const h = new Harness();
 *     h.load(['Constants.gs', 'Vacancy.gs', 'Candidates.gs', 'Deadline.gs', 'Manage.gs', 'Absence.gs', 'Outside.gs']);
 *     h.add('staffs', { staff_id: 'S1', name: '…', role: '学生' });
 *     h.setUser({ staff_id: 'S1', name: '…', role: '学生' });
 *     h.G.submitAbsence('C001', h.time.today());
 *     h.check(cond, '説明');
 *     process.exitCode = h.report();
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC_DIR = path.join(__dirname, '..', 'src');

// 本番のシート構成（Setup.js のヘッダーと一致させること）。
// 列が増えたらここも足す。ハーネスは「ヘッダーに無い列は書かない」という
// writeRowUpdates_ の挙動を再現するので、ここが古いと本番と違う結果になる。
const DEFAULT_HEADERS = {
  staffs: ['staff_id', 'name', 'role', 'skills', 'available_slots', 'assist_slots',
    'personal_code', 'slots_updated_at'],
  courses: ['course_id', 'quarter', 'day', 'period', 'support_type', 'user_student',
    'subject', 'instructor', 'room', 'staff_a_id', 'staff_b_id', 'note', 'date', 'move_before', 'move_after'],
  vacancies: ['vacancy_id', 'date', 'course_id', 'absent_staff_id', 'notify_status',
    'result', 'substitute_staff_id', 'close_notified_at', 'group_id'],
  responses: ['vacancy_id', 'staff_id', 'answer', 'answered_at'],
  periods: ['period', 'start_time', 'end_time', 'support_types', 'label'],
  terms: ['term_id', 'system', 'start_date', 'end_date'],
  no_class_days: ['no_class_id', 'start_date', 'end_date', 'from_period', 'reason'],
  cancellations: ['cancellation_id', 'course_id', 'date', 'reason', 'created_by', 'created_at'],
  contacts: ['staff_id', 'name', 'account', 'phone', 'confirmed_at'],
};

function pad(n) { return String(n).padStart(2, '0'); }
function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

// ── 時計を「今日の昼12時」に止める ─────────────────────────
//
// 検証は「今から90分後に授業が始まる」のように、今の時刻からの相対で時刻を作る（time.hhmmIn）。
// 夜に回すとそれが夜0時をまたいで HH:mm が翌日の朝になり、「授業がもう終わった」などと判定が狂って、
// 夜（21時ごろ以降）だけ sim-vacancy などが落ちていた。日付は今日のまま、時刻だけ昼12時に止める。
//   - Node 側（time のヘルパー）と、読み込んだ GAS のコード（vm の中の Date）の両方を同じ時計にする
//   - 先に自分で時計を止めている道具（help-shots/render.js・count-api.js は架空データの日時に止める）は、そのまま使う
//     （FakeDate.fixedClock が付いていれば止め直さない）
//   - 本物の時計で回したいときは HARNESS_REAL_CLOCK=1
function fixedClock(RealDate, nowMs) {
  function FakeDate() {
    const args = Array.prototype.slice.call(arguments);
    const d = args.length ? new (Function.prototype.bind.apply(RealDate, [null].concat(args)))() : new RealDate(nowMs);
    Object.setPrototypeOf(d, FakeDate.prototype);
    return d;
  }
  FakeDate.prototype = Object.create(RealDate.prototype);
  FakeDate.prototype.constructor = FakeDate;
  FakeDate.now = function () { return nowMs; };
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  FakeDate.fixedClock = true;
  return FakeDate;
}
if (!global.Date.fixedClock && !process.env.HARNESS_REAL_CLOCK) {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  global.Date = fixedClock(Date, noon.getTime());
}

// テスト側で使う時刻ヘルパー。スクリプトのタイムゾーンは Asia/Tokyo 前提だが、
// ハーネスは「実行環境のローカル時刻」で一貫させる（相対時刻しか使わないので判定は同じ）。
const time = {
  today: function () { return ymd(new Date()); },
  dateIn: function (days) { return ymd(new Date(Date.now() + days * 86400000)); },
  // 「今から n 分後」の HH:mm。授業開始時刻を動かして締切判定を試すのに使う
  hhmmIn: function (minutes) {
    const d = new Date(Date.now() + minutes * 60000);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  },
  dayJp: function (offsetDays) {
    const d = new Date(Date.now() + (offsetDays || 0) * 86400000);
    return ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
  },
};

function copy(o) { return JSON.parse(JSON.stringify(o)); }

class Harness {
  constructor(options) {
    const opts = options || {};
    this.headers = copy(opts.headers || DEFAULT_HEADERS);
    this.db = {};
    this.notifyLog = [];      // 送信の代わりに記録される通知（種別・宛先の確認用）
    // CacheService.getScriptCache() の中身（キー → {value, ttl}）。期限切れは起きない。
    // 追い出し・期限切れを試すときはテスト側で cache.delete(key) する。
    this.cache = new Map();
    // スクリプトのプロパティ（PropertiesService）。書いていないキーは Webhook の URL を返す
    this.props = {};
    this.user = null;         // getCurrentUser_ が返す人
    this.time = time;
    this._pass = 0;
    this._fail = 0;
    this._failures = [];
    this.reset();
    this.context = vm.createContext(this._buildStubs());
    this.G = this.context;    // 読み込んだ GAS の関数はここに生える
  }

  // ── データ操作 ──────────────────────────────────────────
  reset() {
    this.db = {};
    Object.keys(this.headers).forEach((k) => { this.db[k] = []; });
    this.notifyLog.length = 0;
    this.cache.clear();
    Object.keys(this.props).forEach((k) => { delete this.props[k]; });
  }

  blank(sheet) {
    const o = {};
    this.headers[sheet].forEach((h) => { o[h] = ''; });
    return o;
  }

  /** 1行追加する。指定しなかった列は空文字で埋まる（本番の appendRow_ と同じ） */
  add(sheet, row) {
    const o = this.blank(sheet);
    // contacts は、指定しなければ「本人の確認済み」（D64）。今いる人を表す。確認がまだの人は confirmed_at: '' を渡す
    if (sheet === 'contacts' && !Object.prototype.hasOwnProperty.call(row, 'confirmed_at')) o.confirmed_at = '2026-01-01 00:00:00';
    Object.keys(row).forEach((k) => { o[k] = row[k]; });
    // contacts はメールを持たず account（「@より前」の大文字）を持つ（D65）。検証では email で書いてもよいように、
    // account 列がある表では大学のメールから作り、email は捨てる
    if (sheet === 'contacts' && this.headers.contacts.indexOf('account') !== -1 && 'email' in row && !('account' in row)) {
      const m = String(row.email || '').match(/^(.+)@mail\.ryukoku\.ac\.jp$/i);
      o.account = m ? m[1].toUpperCase() : '';
      delete o.email;
    }
    this.db[sheet].push(o);
    return o;
  }

  /** keyColumn=keyValue の行をそのまま返す（テスト側で中身を直接見る用） */
  row(sheet, keyColumn, keyValue) {
    return this.db[sheet].filter(
      (x) => String(x[keyColumn]).trim() === String(keyValue).trim())[0];
  }

  setUser(user) {
    this.user = user;
    if (user && user.email) this.email = user.email;
  }

  /** 名簿に無いアカウントを表す（Session のメールだけ設定する・D28 の申請フロー用） */
  setEmail(email) {
    this.email = email;
    this.user = null;
  }

  /** 記録された通知を種別で絞る */
  notifiesOf(kind) { return this.notifyLog.filter((n) => n.kind === kind); }

  /**
   * Chat API の偽物を入れる（Notify.gs を読み込んだあとで呼ぶ）。本物の sendDms_ がこれを通して
   * DM の場所を探し・作り・送る。送った DM は this.chat.log に {email, space, text} で残る。
   *   this.chat.fail[email] = true … その人への送信を失敗させる（403）
   *   this.chat.down = true         … 通信ごと失敗させる（例外）
   *   this.chat.accepted[email] = true … その人が DM を承認した（参加者の状態が JOINED になる）
   * 宛先のメールは「学籍番号を小文字にしたもの＋@mail.ryukoku.ac.jp」。dmOf('S1') で取り出せる
   */
  fakeChat() {
    const chat = { log: [], spaces: {}, fail: {}, accepted: {}, down: false, calls: 0 };
    this.chat = chat;
    this.context.chatApiFetchAll_ = function (reqs) {
      if (!reqs.length) return [];   // 本物と同じく、空なら呼ばない
      if (chat.down) throw new Error('Chat API に接続できません（試験）');
      chat.calls++;
      return reqs.map(function (r) {
        const ok = function (json) { return { code: 200, json: json, text: JSON.stringify(json) }; };
        const ng = function (code, msg) { return { code: code, json: { error: { message: msg } }, text: msg }; };
        if (r.path.indexOf('spaces:findDirectMessage?name=') === 0) {
          const email = decodeURIComponent(r.path.split('=')[1]).replace(/^users\//, '');
          return chat.spaces[email] ? ok({ name: chat.spaces[email] }) : ng(404, 'The specified direct message doesn\'t exist.');
        }
        if (r.path === 'spaces:setup') {
          const email = r.body.memberships[0].member.name.replace(/^users\//, '');
          chat.spaces[email] = 'spaces/DM-' + email.split('@')[0];
          return ok({ name: chat.spaces[email] });
        }
        // 参加者の状態：送る側はいつも JOINED。相手は chat.accepted[email] が true なら JOINED、そうでなければ INVITED
        const mm = /^(spaces\/[^/]+)\/members\?/.exec(r.path);
        if (mm) {
          const email = Object.keys(chat.spaces).filter(function (e) { return chat.spaces[e] === mm[1]; })[0];
          return ok({ memberships: [
            { member: { name: 'users/sender' }, state: 'JOINED' },
            { member: { name: 'users/' + email }, state: chat.accepted[email] ? 'JOINED' : 'INVITED' },
          ] });
        }
        const m = /^(spaces\/[^/]+)\/messages$/.exec(r.path);
        if (m) {
          const email = Object.keys(chat.spaces).filter(function (e) { return chat.spaces[e] === m[1]; })[0];
          if (chat.fail[email]) return ng(403, 'The caller does not have permission');
          chat.log.push({ email: email, space: m[1], text: r.body.text });
          return ok({ name: m[1] + '/messages/' + chat.log.length });
        }
        return ng(400, 'unknown path: ' + r.path);
      });
    };
    this.context.ScriptApp = Object.assign({}, this.context.ScriptApp || {}, { getOAuthToken: function () { return 'token'; } });
    return chat;
  }

  /** fakeChat で送られた DM のうち、学籍番号（または staff_id を学籍番号にした人）宛ての最後の1通 */
  dmOf(account) {
    const email = String(account).toLowerCase() + '@mail.ryukoku.ac.jp';
    const list = (this.chat ? this.chat.log : []).filter((x) => x.email === email);
    return list[list.length - 1];
  }

  // ── GAS コードの読み込み ────────────────────────────────
  /** src/ のファイルをこの順に読み込む（GAS の連結と同じで、順序が意味を持つ） */
  load(files) {
    files.forEach((f) => {
      const code = fs.readFileSync(path.join(SRC_DIR, f), 'utf8');
      vm.runInContext(code, this.context, { filename: f });
    });
    return this;
  }

  /**
   * 読み込んだコードの中で式を評価して結果を返す。
   *
   * `.gs` のトップレベル `const`（WORK_DAYS・VACANCE_RESULT 等）は、GAS では
   * グローバルだが Node の vm では**コンテキストのプロパティにならない**（レキシカル束縛）。
   * つまり `h.G.WORK_DAYS` は undefined になる。同じコンテキスト内の関数からは見えるので
   * 関数呼び出しには影響しないが、定数そのものをテストから読むときはこれを使う。
   *
   *     h.value('WORK_DAYS')            // → ['月','火',…]
   *     h.value('VACANCY_RESULT.SOLO')  // → '1人テイク'
   */
  value(expression) {
    return vm.runInContext('(' + expression + ')', this.context, { filename: 'harness:value' });
  }

  /** 追加のスタブを差し込む（読み込み前に呼ぶこと。関数宣言は後勝ちで上書きされる） */
  stub(obj) {
    Object.assign(this.context, obj);
    return this;
  }

  // ── 期待値チェック ──────────────────────────────────────
  section(title) { console.log('\n--- ' + title + ' ---'); }

  check(cond, message) {
    if (cond) { this._pass++; }
    else { this._fail++; this._failures.push(message); console.log('  ❌ ' + message); }
  }

  /** 結果を出力し、終了コード（0=成功 / 1=失敗）を返す */
  report() {
    console.log('\n=====================================');
    if (this._fail === 0) {
      console.log('✅ 全 ' + this._pass + ' 件成功');
      return 0;
    }
    console.log('❌ ' + this._fail + ' 件失敗（成功 ' + this._pass + ' 件）');
    this._failures.forEach((f) => { console.log('   - ' + f); });
    return 1;
  }

  // ── GAS ランタイムと Sheets.gs の差し替え ───────────────
  _buildStubs() {
    const self = this;
    const H = () => self.headers;
    const DB = () => self.db;

    return {
      console: console,
      Logger: { log: function () {} },
      // 読み込んだ GAS のコードも、Node 側と同じ止めた時計を使う（上の fixedClock）
      Date: global.Date,

      // ログイン中のアカウント。名簿に無い人（利用登録の申請・D28）も表せるよう、
      // getCurrentUser_ とは別に「メールだけ」を持てるようにしてある。
      Session: {
        getActiveUser: function () {
          return { getEmail: function () { return self.email || (self.user && self.user.email) || ''; } };
        },
        // 実行者（Web アプリでは「デプロイした人」）。deployerEmail を入れると利用者と別人にできる
        getEffectiveUser: function () {
          return { getEmail: function () { return self.deployerEmail || self.email || 'harness@example.invalid'; } };
        },
      },

      Utilities: {
        formatDate: function (d, tz, fmt) {
          const Y = d.getFullYear(), M = pad(d.getMonth() + 1), D = pad(d.getDate());
          const h = pad(d.getHours()), m = pad(d.getMinutes()), s = pad(d.getSeconds());
          if (fmt === 'yyyy') return String(Y);
          if (fmt === 'yyyy-MM-dd') return Y + '-' + M + '-' + D;
          if (fmt === 'yyyy-MM-dd HH:mm:ss') return Y + '-' + M + '-' + D + ' ' + h + ':' + m + ':' + s;
          if (fmt === 'HH:mm') return h + ':' + m;
          throw new Error('ハーネス未対応の日付書式: ' + fmt);
        },
        // Utilities.parseCsv 相当。引用符つきフィールドと "" エスケープ、CRLF を扱う。
        // Attendance.gs の CSV パーサを動かすために必要。
        parseCsv: function (text, delimiter) {
          const sep = delimiter || ',';
          const rows = [];
          var row = [], field = '', inQuotes = false, i = 0;
          const src = String(text);
          while (i < src.length) {
            const c = src[i];
            if (inQuotes) {
              if (c === '"') {
                if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
                inQuotes = false; i++; continue;
              }
              field += c; i++; continue;
            }
            if (c === '"') { inQuotes = true; i++; continue; }
            if (c === sep) { row.push(field); field = ''; i++; continue; }
            if (c === '\r') { i++; continue; }
            if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
            field += c; i++;
          }
          if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
          return rows;
        },
      },

      PropertiesService: {
        getScriptProperties: function () {
          // 書いた値は覚える。書いていないキーは今まで通り Webhook の URL を返す
          // （CHAT_WEBHOOK_URL などを1つずつ用意しなくて済むように）
          const props = self.props;
          return {
            getProperty: function (k) {
              return Object.prototype.hasOwnProperty.call(props, k) ? props[k] : 'https://example.invalid/hook';
            },
            setProperty: function (k, v) { props[k] = String(v); },
            deleteProperty: function (k) { props[k] = null; },
          };
        },
      },

      // 本人確認キャッシュ（Identity.gs・D48）が使う。実行をまたいで残る点は本物と同じ
      CacheService: {
        getScriptCache: function () {
          const store = self.cache;
          return {
            get: function (k) { return store.has(k) ? store.get(k).value : null; },
            getAll: function (keys) {
              const out = {};
              keys.forEach(function (k) { if (store.has(k)) out[k] = store.get(k).value; });
              return out;
            },
            put: function (k, v, ttl) { store.set(k, { value: String(v), ttl: ttl }); },
            remove: function (k) { store.delete(k); },
          };
        },
      },

      // 実送信は絶対にしない。呼ばれたら失敗させる（通知は下のスタブで捕まえる想定）
      UrlFetchApp: {
        fetch: function () { throw new Error('ハーネスから外部送信は行いません'); },
        fetchAll: function () { throw new Error('ハーネスから外部送信は行いません'); },
      },

      // ── Sheets.gs 相当 ──
      // 実行内キャッシュは持たない（毎回実データを見る）。CAS の判定結果は変わらない。
      SHEET: {
        STAFFS: 'staffs', COURSES: 'courses', VACANCIES: 'vacancies', RESPONSES: 'responses',
        PERIODS: 'periods', TERMS: 'terms', CONTACTS: 'contacts',
        NO_CLASS_DAYS: 'no_class_days',
        CANCELLATIONS: 'cancellations',
      },
      readRows_: function (s) { return copy(DB()[s]); },
      getHeaders_: function (s) { return H()[s].slice(); },
      findRow_: function (s, col, val) {
        const r = self.row(s, col, val);
        return r ? copy(r) : null;
      },
      findRowCI_: function (s, col, val) {
        const target = String(val).trim().toLowerCase();
        const r = DB()[s].filter(function (x) {
          return String(x[col]).trim().toLowerCase() === target;
        })[0];
        return r ? copy(r) : null;
      },
      filterRows_: function (s, col, val) {
        return copy(DB()[s].filter((x) => String(x[col]).trim() === String(val).trim()));
      },
      updateRow_: function (s, col, val, updates) {
        const r = self.row(s, col, val);
        if (!r) return false;
        // ヘッダーに無い列は書かない（本番の writeRowUpdates_ と同じ）
        Object.keys(updates).forEach((k) => { if (H()[s].indexOf(k) !== -1) r[k] = updates[k]; });
        return true;
      },
      updateRowIfGuard_: function (s, col, val, guard, mode, updates) {
        if (H()[s].indexOf(guard) === -1) throw new Error('ガード列が存在しません：' + guard);
        const r = self.row(s, col, val);
        if (!r) return { ok: false, applied: false, current: null };
        const before = copy(r);
        const filled = !!String(r[guard] || '').trim();
        const satisfies = (mode === 'empty') ? !filled : filled;
        if (!satisfies) return { ok: true, applied: false, current: before };
        Object.keys(updates).forEach((k) => { if (H()[s].indexOf(k) !== -1) r[k] = updates[k]; });
        return { ok: true, applied: true, current: before };
      },
      claimIfEmpty_: function (s, col, val, guard, updates) {
        const res = self.context.updateRowIfGuard_(s, col, val, guard, 'empty', updates);
        return { ok: res.ok, claimed: res.applied, current: res.current };
      },
      appendRow_: function (s, row) { self.add(s, row); return true; },
      // 次に振る ID（Sheets.gs の nextId_ と同じ：その接頭辞の最大の番号＋1）。appendRowWithId_ が振る ID と同じになる
      nextId_: function (s, idCol, prefix) {
        const max = DB()[s].reduce((m, r) => {
          const id = String(r[idCol]);
          if (id.indexOf(prefix) !== 0) return m;
          const n = parseInt(id.slice(prefix.length), 10);
          return isNaN(n) ? m : Math.max(m, n);
        }, 0);
        return prefix + String(max + 1).padStart(3, '0');
      },
      appendRowWithId_: function (s, idCol, prefix, row) {
        const max = DB()[s].reduce((m, r) => {
          const n = parseInt(String(r[idCol]).slice(prefix.length), 10);
          return isNaN(n) ? m : Math.max(m, n);
        }, 0);
        const id = prefix + String(max + 1).padStart(3, '0');
        const o = self.blank(s);
        o[idCol] = id;
        Object.keys(row).forEach((k) => { o[k] = row[k]; });
        DB()[s].push(o);
        return id;
      },
      // 何行もまとめて追記する（本番の appendRows_・appendRowsWithIds_ と同じ：1行ずつ足したときと同じ行と ID になる）
      appendRows_: function (s, rows) { rows.forEach((row) => self.add(s, row)); return true; },
      appendRowsWithIds_: function (s, idCol, prefix, rows) {
        return rows.map((row) => self.context.appendRowWithId_(s, idCol, prefix, row));
      },
      upsertRow_: function (s, matchObj, row) {
        const hit = DB()[s].filter((x) => Object.keys(matchObj).every(
          (k) => String(x[k]).trim() === String(matchObj[k]).trim()))[0];
        if (hit) {
          Object.keys(row).forEach((k) => { hit[k] = row[k]; });
          return 'updated';
        }
        const o = self.blank(s);
        Object.keys(matchObj).forEach((k) => { o[k] = matchObj[k]; });
        Object.keys(row).forEach((k) => { o[k] = row[k]; });
        DB()[s].push(o);
        return 'inserted';
      },
      deleteRowByKey_: function (s, col, val) {
        const before = DB()[s].length;
        self.db[s] = DB()[s].filter((x) => String(x[col]).trim() !== String(val).trim());
        return before - self.db[s].length;
      },
      deleteRowsByKeys_: function (s, col, vals) {
        const keys = vals.map((v) => String(v).trim());
        const before = DB()[s].length;
        self.db[s] = DB()[s].filter((x) => keys.indexOf(String(x[col]).trim()) === -1);
        return before - self.db[s].length;
      },
      replaceInColumns_: function (s, cols, from, to) {
        var n = 0;
        DB()[s].forEach((x) => cols.forEach((c) => {
          if (String(x[c] == null ? '' : x[c]).trim() === String(from).trim()) { x[c] = to; n++; }
        }));
        return n;
      },
      invalidateSheetCache_: function () {},
      flushSheets_: function () {},   // メモリ上のシートは書いた時点で反映済み
      withLock_: function (fn) { return fn(); },
      // シートそのもの。表示形式の設定（列をテキスト固定にする）だけを受け付ける。値の読み書きは上の関数を通す
      getSheet_: function (s) {
        if (!DB()[s]) throw new Error('シートがありません: ' + s);
        return {
          getMaxRows: function () { return DB()[s].length + 1000; },
          getRange: function () { return { setNumberFormat: function () {} }; },
        };
      },

      // ── code.js / Terms.gs 相当（画面・権限まわり）──
      getCurrentUser_: function () { return self.user; },
      requireStaff_: function () {
        if (!self.user) throw new Error('利用登録がありません。');
        if (self.user.role !== '職員') throw new Error('職員権限が必要です。');
        return self.user;   // 本番の requireStaff_ は user を返す（呼び出し側が staff_id を使う）
      },
      // code.js の requireEditorRun_ と同じ判定（code.js を読み込めば本物で上書きされる）
      requireEditorRun_: function () {
        const active = String(self.context.Session.getActiveUser().getEmail() || '').toLowerCase();
        const effective = String(self.context.Session.getEffectiveUser().getEmail() || '').toLowerCase();
        if (!active || active !== effective) throw new Error('この関数はスクリプトエディタから実行してください。');
      },
      getAppUrl_: function () { return 'https://example.invalid/app'; },
      // Chat に入れる公開用の URL（code.js を読み込まない検証用。本物は code.js・tools/sim-appurl.js で確かめる）
      getPublicAppUrl_: function () { return 'https://example.invalid/app'; },
      readTerms_: function () { return copy(DB().terms); },
      todayJst_: function () { return time.today(); },
      // 学期ごとの空きコマの出し直し（D71）。SlotsCycle.gs を読み込まない検証では何もしない（読み込めば本物で上書きされる）
      runSlotsCycleIfDue_: function () { return null; },

      // ── Notify.gs 相当 ──
      // 実送信の代わりに notifyLog へ積む。宛先と種別が正しいかをテスト側で見る。
      notifyNewVacancy_: function (id, reopened) {
        self.notifyLog.push({ kind: 'new', id: id, reopened: !!reopened });
        return { staff: true, candidates: [], errors: [] };
      },
      notifyVacancyFilled_: function (id, sub) {
        self.notifyLog.push({ kind: 'filled', id: id, sub: sub });
        return { staff: true, substitute: true, others: [], errors: [] };
      },
      notifyVacancyClosed_: function (id, label) {
        self.notifyLog.push({ kind: 'closed', id: id, label: label });
        return { others: [], errors: [] };
      },
      // 職員が代わりに欠勤を登録したとき、休む本人へ DM で知らせる（issue #67）。Notify.gs を読み込まない検証・デモ用
      notifyAbsenceByStaff_: function (id, staffId, byName) {
        self.notifyLog.push({ kind: 'absenceByStaff', id: id, staffId: staffId, by: byName });
        return { sent: true, reason: '' };
      },
      notifySubstituteReleased_: function (id, sub) {
        self.notifyLog.push({ kind: 'released', id: id, sub: sub });
        return { sent: true, reason: '' };
      },
      // 学生への DM（D65）。Notify.gs を読み込まない検証用に、宛先と本文を記録して「送れた」と返す。
      // Notify.gs を読み込む検証は本物の sendDms_ を使い、h.fakeChat() で Chat API だけを偽物にする
      sendDms_: function (targets) {
        const out = {};
        (targets || []).forEach(function (t) {
          self.notifyLog.push({ kind: 'dm', key: String(t.key), text: t.text });
          out[String(t.key)] = { sent: true, reason: '', phone: '' };
        });
        return out;
      },
      // 個別送信（承認時の疎通確認などで使う）。実送信はせず記録する。
      postToWebhook_: function (url, text) {
        self.notifyLog.push({ kind: 'post', url: url, text: text });
        return true;
      },
      notifyRecruitClosed_: function (id, reason, suggestion) {
        self.notifyLog.push({ kind: 'recruitClosed', id: id, reason: reason, suggestion: suggestion });
        return { staff: true, others: [], errors: [] };
      },
      // 授業開始の30分前になってもまだ決まっていない募集を職員へ知らせる（D67）
      notifyStaffUnfilled_: function (id) {
        self.notifyLog.push({ kind: 'staffAlert', id: id });
        return { staff: true, errors: [] };
      },
    };
  }
}

module.exports = { Harness, DEFAULT_HEADERS, time, SRC_DIR, fixedClock };
