/**
 * エントリポイント（Web App）
 *
 * doGet が ?page= パラメータを見て画面を振り分ける。
 * すべてのリクエストでログインユーザーを特定し、職員限定画面のアクセス制御を行う。
 *
 * Web App は「自分（デプロイした職員）として実行」でデプロイする。
 * これにより学生が連絡先DBへの直接権限を持たなくても処理が動く。
 * その代わり、ロール判定をこのコードで必ず行う（architecture.md §7）。
 */

// 画面定義：page パラメータ → HTMLファイル名・タイトル・職員限定フラグ
//
// hideInStaffNav: 職員のナビには出さない画面。アクセス自体は禁止しない
//   （staffOnly とは別の概念。URLで開けば従来どおり動く）。
// noHelp: ヘッダーに「？ ヘルプ」を出さない（見せる話題が無い画面）。ヘルプの一覧はほかの全画面で同じ（D51）。
// helpOnly: ヘッダーのボタンは出さず、画面の中のボタンから開く話題だけを持つ（申請画面の「詳細はこちら」・D54）。
const PAGES = {
  home:    { file: 'home',    title: 'シフト確認',         staffOnly: false },
  input:   { file: 'input',   title: 'シフト入力',         staffOnly: true  },
  // 欠勤連絡は「学生スタッフが自分の担当コマの欠勤を出す」画面。職員には担当コマが
  // 無く常に空になるため、職員のナビには並べない。
  respond: { file: 'respond', title: '代行依頼への回答',   staffOnly: false },
  // まだ決まっていない欠員の一覧（D50）。学生はここから自分で代行に入れる（先着）。
  // 職員にも出す（学生から見えている状態の確認用。確定・決着は manage で行う）。
  vacancies: { file: 'vacancies', title: '欠員一覧',     staffOnly: false },
  manage:  { file: 'manage',  title: '欠員補充管理',       staffOnly: true  },
  terms:   { file: 'terms',   title: '学期設定',           staffOnly: true  },
  // マイページ（D28）。本人が自分の連絡先と空きコマを直す画面なので、職員・学生とも入れる。
  // 編集できる項目はサーバー側（Profile.gs）で固定してあり、画面からは増やせない。
  mypage:  { file: 'mypage',  title: 'マイページ',         staffOnly: false },
  // 今期の空きコマの登録（D71・issue #133）。学期が変わる前の DM のリンクから開く。ナビには出さない（マイページでも直せる）
  slots:   { file: 'slots',   title: '今期の空きコマ',     staffOnly: false },
  // スタッフ管理（職員限定）。登録済みスタッフの一覧。連絡先を含むので staffOnly。
  // 職員がここで学生スタッフを登録し（支援室の名簿の Excel を貼る）、氏名・電話・学籍番号を直す（D64・D65・StaffAdmin.gs）。
  // 学生への公開のスイッチ（D56）もここ。以前の「スタッフの登録」の画面（staffreg）をまとめた（D70・2026-12-11）。
  // 空きコマ・業務は本人がマイページで直す。
  roster:  { file: 'roster',  title: 'スタッフ管理',       staffOnly: true  },
  // 名簿（contacts）に無いアカウントで開いたときの案内。**名簿に無くても開ける唯一の画面**。
  // doGet が未登録者をここへ回す。以前は利用登録の申請画面だったが、職員が登録する形にしたので案内だけ（D64）。
  signup:  { file: 'signup',  title: '登録がありません',   staffOnly: false, noHelp: true },
  // M5Stack への USB 中継用（別担当）。職員がログイン済みのPCでこの画面を開いたままにし、
  // PC側の中継プログラムが window.readShiftUsbSummary() を読んで USB で端末へ送る。
  // ナビには出さない（人が操作する画面ではなく、中継が開きっぱなしにする画面のため）。
  deviceRelay: { file: 'device-relay', title: 'USB欠員通知', staffOnly: true, noHelp: true },
};

// ヘルプの話題（D51）。中身は src/help-*.html（書き方はそのファイルの冒頭）。
// **画面の HTML には埋め込まない**。押したときに getHelp で取り寄せる。画像を base64 で持つので、
// 埋め込むとナビを押すたびに全員がその分を受け取り、画面遷移が重くなる（D48 で縮めた分が消える）。
// staffOnly: 学生の画面ではボタンの一覧に出さない（中身は秘密ではないので取得は拒否しない）。
const HELP_TOPICS = {
  shift:      { file: 'help-shift',      title: 'シフトの見方' },
  absence:    { file: 'help-absence',    title: '欠勤を連絡する' },
  substitute: { file: 'help-substitute', title: '代行に入る' },
  mypage:     { file: 'help-mypage',     title: 'マイページの使い方' },
  staff:      { file: 'help-staff',      title: '職員の操作', staffOnly: true },
  cancel:     { file: 'help-cancel',     title: '休講を登録する', staffOnly: true },
  roster:     { file: 'help-roster',     title: 'スタッフ管理の見方', staffOnly: true },
  staffreg:   { file: 'help-staffreg',   title: 'スタッフを登録する', staffOnly: true },
  terms:      { file: 'help-terms',      title: '学期を設定する', staffOnly: true },
};

// 未登録アカウントを受け止める画面。PAGES のキーと合わせること。
const SIGNUP_PAGE = 'signup';
// ヘッダー右上のユーザーアイコンから開く画面。ナビには並べない。
const MYPAGE_PAGE = 'mypage';
// 学生への公開が「準備中」のときに学生へ出す画面（D56）。PAGES には入れない（?page= では開けない）
const CLOSED_PAGE = { file: 'closed', title: '準備中', staffOnly: false };
// 職員が登録した人が初めて開いたときの「あなたは〇〇さんですか？」（D64）。PAGES には入れない（?page= では開けない）
const CONFIRM_PAGE = { file: 'confirm', title: 'はじめに', staffOnly: false, noHelp: true };

// ナビに並べる画面（この順で表示する）。
// respond は通知リンクから ?vacancy= 付きで開く画面なので、ナビには出さない。
// ここに足せば全画面のナビに一斉に反映される（staffOnly は PAGES 側で自動判定）。
// マイページはここに入れない。ヘッダー右上のユーザーアイコンから入る（renderChrome_）。
// 欠勤連絡の画面はなくした（2026-12-04）。欠勤はシフト確認のコマの詳細から出す。古い ?page=absence はシフト確認が開く（PAGES に無い画面は DEFAULT_PAGE）
const NAV_PAGES = ['home', 'vacancies', 'input', 'manage', 'roster', 'terms'];

// 名前を変えた・まとめた画面の古い page キー → 今の画面（ブックマークや Chat に残ったリンクのため）
const PAGE_ALIASES = { staffreg: 'roster' };   // 「スタッフの登録」はスタッフ管理にまとめた（D70）

const DEFAULT_PAGE = 'home';
// ROLE_STAFF（'職員'）はドメイン定数なので Constants.gs にある（関数内から参照すること）。

// ─── エントリポイント ────────────────────────────────────────

function doGet(e) {
  const params = (e && e.parameter) || {};

  // 物理アラート端末（M5Stack）用の軽量エンドポイント（decisions.md D6）。
  // ?device=alert&token=（秘密文字列）で叩く。返すのは件数＋最新欠員番号のみ＝個人情報なし（D3と整合）。
  // 画面のルーティングより前に処理し、ログイン不要（トークンで保護）にする。
  if (params.device === 'alert') {
    return handleDevicePoll_(params);
  }

  // `/exec` で開かれたら、その URL を Chat のリンク用に覚える（`/dev` のときは何もしない）
  rememberPublicAppUrl_();

  // 未知の page は既定画面へフォールバックするが、必ず以降の共通ガード
  // （null ユーザー拒否 → staffOnly 判定）を通す。ここで renderPage_ を直接呼ぶと
  // 未登録ユーザーが ?page=xxx で利用登録ゲートを素通りできてしまう（旧実装のバグ）。
  const asked = PAGE_ALIASES[params.page] || params.page;
  const pageKey = PAGES[asked] ? asked : DEFAULT_PAGE;
  const config = PAGES[pageKey];

  const user = getCurrentUser_();

  // DM の送り主の許可（Google の同意画面）から戻ってきた（D69・DmSender.gs）。職員かは中で確かめる
  if (isDmAuthReturn_(params)) {
    return handleDmAuthReturn_(params, user);
  }

  // 名簿（contacts）に無いアカウントは「登録がありません」の画面へ（支援室へ連絡するよう案内する）。
  // 以前は本人が利用登録を申請していた（D28）が、職員が名簿から登録するようになった（D64）
  if (!user) {
    return renderPage_(PAGES[SIGNUP_PAGE], SIGNUP_PAGE, null, params);
  }

  // 職員が登録して、本人がまだ確かめていない人は、どの画面を開いても確認の画面を出す（D64）
  if (user.confirmed === false) {
    return renderPage_(CONFIRM_PAGE, 'confirm', user, params);
  }

  // 登録済みの人に申請画面は用が無いので既定画面へ送る
  if (pageKey === SIGNUP_PAGE) {
    return renderPage_(PAGES[DEFAULT_PAGE], DEFAULT_PAGE, user, params);
  }

  // 学生への公開が「準備中」なら、学生にはマイページだけを開かせる（D56・Access.gs）。
  // 職員はいつも通り使える。サーバー関数の側でも getOpenUser_ で止めている
  if (isClosedFor_(user) && PAGES_OPEN_WHILE_CLOSED.indexOf(pageKey) === -1) {
    return renderPage_(CLOSED_PAGE, 'closed', user, params);
  }

  // 職員限定画面のアクセス制御
  if (config.staffOnly && !canActAsStaff_(user.role)) {
    return renderMessage_(
      'アクセス権限がありません',
      'この画面は職員のみが利用できます。'
    );
  }

  return renderPage_(config, pageKey, user, params);
}

// ─── ユーザー特定（ロール判定）──────────────────────────────

/**
 * ログイン中のユーザーを特定して { email, staff_id, name, role } を返す。
 * contacts でメールの「@より前」（account・D65）→ staff_id を引き、staffs で role を引く。
 * 登録が無ければ null。
 *
 * 結果は実行をまたいでキャッシュする（Identity.gs・D48）。シートが手で直されたら
 * 変更トリガーが捨てるので、権限を外せば次の操作から効く。
 * 毎回新しいオブジェクトを返す（呼び出し側が書き換えてもキャッシュに影響しない）。
 */
function getCurrentUser_() {
  const email = Session.getActiveUser().getEmail();
  if (!email) return null;

  const who = cachedIdentity_(email, function () { return lookupIdentity_(email); });
  if (!who) return null;
  // confirmed：本人の確認（D64）。false のときだけ「まだ」。キャッシュに無い古い値（undefined）は確認済みとして扱う
  return { email: email, staff_id: who.staff_id, name: who.name, role: who.role, confirmed: who.confirmed !== false };
}

// シートから本人を引く（キャッシュに無いときだけ呼ばれる）
// contacts はメールを持たず account（「@より前」）を持つ（D65）。email 列は消した（issue #113）
function lookupIdentity_(email) {
  const account = accountOfEmail_(email);
  if (!account) return null;   // 大学のアカウントでない
  const contact = findRowCI_(SHEET.CONTACTS, ACCOUNT_COL, account);
  if (!contact) return null;

  const staff = findRow_(SHEET.STAFFS, 'staff_id', contact.staff_id);
  // 卒業・退職した人（issue #135）はログインさせない。学籍番号が残っていても「登録がありません」になる
  if (staff && isGraduated_(staff.role)) return null;
  return {
    // staff_id は正規化して返す（Vacancy.gs 等が String().trim() 済みIDと === で比較するため、
    // contacts のセルが数値や前後空白付きだと自己除外・重複欠勤チェック・相方表示が不成立になる）。
    staff_id: String(contact.staff_id).trim(),
    name: staff ? staff.name : contact.name,
    role: staff ? String(staff.role).trim() : '',
    confirmed: !isUnconfirmedContact_(contact),   // 職員が登録して、本人がまだ確かめていなければ false（D64）
  };
}

// findRowCI_（大文字小文字を無視した行検索）はデータアクセスなので Sheets.gs にある。

// 呼び出し側が職員かどうかを保証する（google.script.run で呼ぶサーバー関数の先頭で使う）
function requireStaff_() {
  const user = getCurrentUser_();
  if (!user) throw new Error('利用登録がありません。');
  if (!canActAsStaff_(user.role)) throw new Error('職員権限が必要です。');
  return user;
}

/**
 * GASエディタ（または時間トリガー）から実行されたときだけ通す。保守・診断・テスト用の関数の先頭で使う。
 *
 * Web アプリは「デプロイした人として実行」なので、画面からの呼び出しでは
 * 実行者（effective）＝デプロイした人、利用者（active）＝画面を開いた人、で2人が違う。
 * エディタから自分で実行したときは2人が同じになる。
 * 保守用の関数はエディタのメニューから選べるよう名前に _ を付けていないので、この確認で入口を絞る。
 */
function requireEditorRun_() {
  const active = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  const effective = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
  if (!active || active !== effective) {
    throw new Error('この関数はスクリプトエディタから実行してください。');
  }
}

// ─── 画面描画 ────────────────────────────────────────────────

function renderPage_(config, pageKey, user, params) {
  var template;
  try {
    template = HtmlService.createTemplateFromFile(config.file);
  } catch (err) {
    // HTMLが未作成でもエラーで落とさず「準備中」を出す（段階的に画面を足すため）
    return renderMessage_('準備中', '「' + config.title + '」画面は現在準備中です。');
  }

  // テンプレートから参照できる値を渡す
  template.user = user || {};
  template.pageKey = pageKey;
  template.params = params;
  // 今期の空きコマの登録（D71）：どの学期の空きコマかを見出しに出す。読めなくても画面は出す
  if (pageKey === 'slots') {
    try { template.slotsTerm = slotsCollectTermLabel_(); } catch (e) { template.slotsTerm = ''; }
  }
  template.appUrl = getAppUrl_();
  // ヘッダー＋ナビはここで組み立て、各画面は <?!= chrome ?> で貼るだけにする。
  // 画面ごとに手書きしないので、ナビの抜け漏れ（学期設定リンクが無い等）が起きない。
  template.chrome = renderChrome_(config, pageKey, user);

  return template
    .evaluate()
    .setTitle(config.title + ' | 支援室シフト管理')
    .setFaviconUrl(FAVICON_URL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

// タブのアイコン。Web アプリは Google の枠の中で開かれるので、画面の <link rel="icon"> は効かず、ここで指定する。
// Google のサーバーが取りに行くので、だれでも開ける https の URL に置く：公開デモ（GitHub Pages・D62）と同じ場所。
// 元の画像は tools/demo-site/favicon.png（main に入ると demo-site.yml が載せる）
const FAVICON_URL = 'https://nakano-official.github.io/takeover/favicon.png';

/**
 * 全画面共通のヘッダー＋ナビHTMLを組み立てる。
 *
 * ナビの中身は PAGES / NAV_PAGES から生成するので、画面を1つ足せば全画面のナビに載る。
 * 学生には staffOnly の画面を出さない（サーバー側のアクセス制御 doGet と同じ判定を使う）。
 * 見た目のCSSは shared-styles.html 側（.appbar / .appnav）にある。
 *
 * @param {Object} config  表示中の画面定義（PAGES の値）
 * @param {string} pageKey 表示中の page キー（現在地のハイライト用）
 * @param {Object} user    ログイン中ユーザー（role でナビを出し分ける）
 * @return {string} ヘッダー＋ナビのHTML
 */
function renderChrome_(config, pageKey, user) {
  const appUrl = getAppUrl_();
  const isStaff = !!user && canActAsStaff_(user.role);

  // 未登録者（申請画面）にはナビを出さない。行ける画面がまだ無いので、
  // リンクを並べても押した先で弾かれるだけになる。
  // 準備中の学生にも出さない。行ける画面がマイページだけで、それは右上から入れる（D56）
  const visible = (!user || isClosedFor_(user) || user.confirmed === false) ? [] : NAV_PAGES.filter(function (key) {
    const p = PAGES[key];
    if (!p) return false;
    if (p.staffOnly && !isStaff) return false;       // 職員限定画面は学生に出さない
    if (p.hideInStaffNav && isStaff) return false;   // 学生専用の画面は職員に出さない
    return true;
  });

  const links = visible.map(function (key) {
    const current = key === pageKey;
    return '<a' + (current ? ' class="on" aria-current="page"' : '') +
      ' href="' + escapeHtml_(appUrl) + '?page=' + encodeURIComponent(key) + '">' +
      escapeHtml_(PAGES[key].title) + '</a>';
  }).join('');

  const help = renderHelp_(config, isStaff);

  // ナビ（issue #68）：時間割を画面の主役にするため、ナビの段をやめた。
  //   PC     … 画面の左に細い縦の列（.appnav を左に固定）。1クリックで移れる。今いる画面は色で示す
  //   スマホ … ヘッダーの「≡ メニュー」で開け閉めする一覧（開いたときだけ出す）
  // 今いる画面の名前は、いつもヘッダーの見出し（h1）にも出る。
  // ヘッダーは画面の上に張り付け、スマホでは下へスクロールすると隠し、上へスクロールすると出す（shared-chrome.html）
  return '' +
    '<div class="appchrome' + (links ? ' hasnav' : '') + '" id="appChrome">' +
      '<header class="appbar">' +
        (links ? // 狭い画面では「メニュー」の文字を隠して「≡」だけにするので、読み上げ用の名前はボタンに付ける（PR #85 のレビュー）
          '<button type="button" class="navtoggle" id="navToggle" aria-label="メニュー" aria-expanded="false" aria-controls="appNav">' +
          '<span class="nt-icon" aria-hidden="true">≡</span><span class="nt-label">メニュー</span></button>' : '') +
        '<h1>' + escapeHtml_(config.title) + '</h1>' +
        '<div class="appbar-right">' + help.button + renderUserChip_(appUrl, pageKey, user) + '</div>' +
      '</header>' +
      // 行ける画面が無い人（申請画面・準備中の学生）には、ナビもメニューのボタンも出さない
      (links ? '<nav class="appnav" id="appNav" aria-label="画面の切り替え">' +
        '<div class="appnav-brand">支援室シフト管理</div>' + links + '</nav>' : '') +
    '</div>' +
    include('shared-chrome') +
    // 窓のキーボード操作（shared-dialog）と、画面の中の確認・お知らせ（shared-ask）。ブラウザの confirm / alert は使わない
    include('shared-dialog') + include('shared-ask') +
    help.body;
}

/**
 * ヘッダーの「？ ヘルプ」ボタンと、押したときの説明の入れ物（D51）。
 * 話題の中身はここでは入れない（getHelp で取り寄せる）。入れ物と操作は shared-help.html。
 * @return {{button:string, body:string}} ヘルプの無い画面では両方とも空
 */
function renderHelp_(config, isStaff) {
  if (config.noHelp) return { button: '', body: '' };
  // どの画面からでも同じ一覧を開ける（ほかの画面の使い方も見られるように）。職員向けは職員にだけ出す
  const topics = (config.helpOnly || Object.keys(HELP_TOPICS))
    .filter(function (key) { return !(HELP_TOPICS[key].staffOnly && !isStaff); })
    .map(function (key) { return { key: key, title: HELP_TOPICS[key].title }; });

  // </script> を含む値で閉じられないよう < をエスケープして渡す
  const json = JSON.stringify(topics).replace(/</g, '\\u003c');
  return {
    button: config.helpOnly ? '' : '<button type="button" class="help-btn" onclick="openHelp()" aria-haspopup="dialog" aria-label="ヘルプ">' +
      '<span class="help-q" aria-hidden="true">?</span><span class="help-label">ヘルプ</span></button>',
    body: '<script>var HELP_TOPICS_HERE = ' + json + ';</script>' + include('shared-help'),
  };
}

/**
 * ヘルプの話題を1つ返す（D51・shared-help.html が押されたときに呼ぶ）。
 * シートは読まない。受け付けるのは HELP_TOPICS のキーだけ（任意のファイルは読ませない）。
 */
function getHelp(topic) {
  const key = String(topic == null ? '' : topic).trim();
  const t = Object.prototype.hasOwnProperty.call(HELP_TOPICS, key) ? HELP_TOPICS[key] : null;
  if (!t) throw new Error('ヘルプが見つかりません。');
  return { key: key, title: t.title, html: include(t.file) };
}

/**
 * ヘッダー右上のユーザー表示を作る。
 *
 * 登録済みなら**マイページへのリンク**にする。ナビの項目数を増やさずに導線を置けるうえ、
 * 「自分の情報を直す」は他の画面（時間割・欠員管理）と並ぶ性質のものではないため。
 * 未登録（申請画面）ではリンクにしない — 行ける先がまだ無い。
 */
function renderUserChip_(appUrl, pageKey, user) {
  if (!user) return '<span class="user">まだ利用登録がありません</span>';
  const current = pageKey === MYPAGE_PAGE ? ' on' : '';
  return '<a class="user' + current + '" href="' + escapeHtml_(appUrl) +
    '?page=' + encodeURIComponent(MYPAGE_PAGE) + '" title="マイページ（連絡先・空きコマの変更）">' +
    '<span class="avatar" aria-hidden="true">👤</span>' +
    '<span class="uname">' + escapeHtml_(user.name || '') +
      '<small>' + escapeHtml_(user.role || '') + '</small></span>' +
    '</a>';
}

// 簡易メッセージ画面（エラー・準備中など）
function renderMessage_(heading, message) {
  const safeHeading = escapeHtml_(heading);
  const safeMessage = escapeHtml_(message);
  // 共通スタイル（shared-styles）はテンプレート外なので、ここだけは最小限のCSSを直書きする。
  // トークンの値は shared-styles.html の :root と揃えておくこと。
  const html =
    '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<style>body{font-family:"Helvetica Neue",Arial,"Hiragino Sans","Noto Sans JP",' +
    '"Yu Gothic",sans-serif;margin:0;padding:1.5rem;background:#f4f6fa;color:#1b2430;' +
    'line-height:1.7;-webkit-font-smoothing:antialiased;}' +
    '.box{max-width:480px;margin:3rem auto;background:#fff;border:1px solid #e3e8ef;' +
    'border-radius:10px;padding:2rem;box-shadow:0 1px 2px rgba(16,24,40,.05),0 1px 3px rgba(16,24,40,.07);}' +
    'h1{font-size:1.15rem;margin:0 0 .75rem;color:#1f47a8;}' +
    'p{margin:0;color:#667281;}</style></head>' +
    '<body><div class="box"><h1>' + safeHeading + '</h1><p>' + safeMessage + '</p></div></body></html>';
  return HtmlService.createHtmlOutput(html)
    .setTitle(heading + ' | 支援室シフト管理')
    .setFaviconUrl(FAVICON_URL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// HTMLテンプレートから他ファイル（CSS/JS断片）を読み込む共通ヘルパー
// 使い方： HTML内で <?!= include('style') ?>
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// このWeb App自身のURL（画面間リンクの生成に使う）
/** 授業の無い日のうち、指定日以降だけ（画面へ渡す量を抑える） */
function noClassFrom_(index, fromDate) {
  const out = {};
  Object.keys(index || {}).forEach(function (d) { if (d >= fromDate) out[d] = index[d]; });
  return out;
}

/**
 * いま開いている Web App の URL。**画面の中のリンク（ナビなど）にだけ使う**。
 * `/dev`（テスト用のデプロイ）で開いていれば `/dev` を返すので、検証中は `/dev` の中で移動できる。
 * Chat など画面の外へ送るリンクには使わない（getPublicAppUrl_ を使う）。
 */
function getAppUrl_() {
  return ScriptApp.getService().getUrl();
}

// ─── 公開用の URL（Chat に入れるリンク）────────────────────────
//
// getUrl() は、その操作が `/dev` から行われていれば `/dev` の URL を返す。`/dev` はスクリプトの編集権限がある人しか
// 開けないので、それを Chat に入れると、学生が開いたときに「アクセス権が必要です」になり、
// 「リクエスト」を押すとスクリプトの持ち主（支援室のアカウント）へ共有のリクエストが届いていた。
// そこで、`/exec` で画面が開かれたときにその URL を覚えておき（APP_URL）、Chat のリンクは必ずそれを使う。
// `/dev` と `/exec` は URL の中の ID が違う（スクリプトID／デプロイID）ので、`/dev` から作り替えることはできない。
const APP_URL_PROP = 'APP_URL';

function isExecUrl_(url) {
  return /^https:\/\/script\.google\.com\/.+\/exec$/.test(String(url || ''));
}

/** `/exec` で開かれたら、その URL を覚える（doGet から呼ぶ・変わったときだけ書く）。失敗しても画面は止めない */
function rememberPublicAppUrl_() {
  try {
    const url = getAppUrl_();
    if (!isExecUrl_(url)) return;
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty(APP_URL_PROP) !== url) props.setProperty(APP_URL_PROP, url);
  } catch (e) { /* 覚えられなくても、次に開かれたときに覚える */ }
}

/**
 * Chat など**画面の外へ送る**リンクの URL。覚えてある `/exec` の URL を使い、無ければ getUrl()（従来どおり）。
 * 覚えた値は `/exec` の形のときだけ使う（手で入れ間違えた値でリンクを壊さない）。
 */
function getPublicAppUrl_() {
  try {
    const saved = PropertiesService.getScriptProperties().getProperty(APP_URL_PROP);
    if (isExecUrl_(saved)) return saved;
  } catch (e) { /* 読めなければ getUrl() */ }
  return getAppUrl_();
}

// ─── 画面用データAPI（google.script.run から呼ぶ）───────────

/**
 * 1人テイクで決着した日に、実際にテイクをした人の名前（issue #126）。
 * コマの担当（A・B）から、その日に休んだ人を除き、その日に代行が決まった人を足す。
 * @param {Object} course   courses の行
 * @param {Object[]} related その日のそのコマの欠員（vacancies の行）
 * @param {Object} nameById staff_id → 氏名
 * @return {string[]}
 */
function soloTakersOf_(course, related, nameById) {
  if (!course) return [];
  const absentIds = {};
  related.forEach(function (v) {
    const a = String(v.absent_staff_id || '').trim();
    if (a) absentIds[a] = true;
  });
  const ids = [];
  [course.staff_a_id, course.staff_b_id].forEach(function (x) {
    const id = String(x || '').trim();
    if (id && !absentIds[id] && ids.indexOf(id) === -1) ids.push(id);
  });
  related.forEach(function (v) {
    const sub = String(v.substitute_staff_id || '').trim();
    if (sub && String(v.result).trim() === VACANCY_RESULT.FILLED && !absentIds[sub] && ids.indexOf(sub) === -1) ids.push(sub);
  });
  return ids.map(function (id) { return nameById[id] || id; });
}

/**
 * シフト確認画面（home）用のダッシュボードデータを返す。
 * courses に staffs(氏名)・periods(時刻)・vacancies(状況) を結合する。
 */
function getDashboardData() {
  // 読み取り専用画面だが、未登録ユーザーには返さない
  if (!getOpenUser_()) throw new Error('利用登録がありません。');   // 準備中の学生も止める（D56）

  const nameById = {};
  readRows_(SHEET.STAFFS).forEach(function (s) {
    nameById[String(s.staff_id).trim()] = s.name;
  });

  const periodById = {};
  readRows_(SHEET.PERIODS).forEach(function (p) {
    periodById[String(p.period).trim()] = p;
  });

  const vacancies = readRows_(SHEET.VACANCIES);

  return readRows_(SHEET.COURSES).map(function (c) {
    const courseId = String(c.course_id).trim();
    const p = periodById[String(c.period).trim()] || {};

    // このコマに紐づく欠員から状況を判定する
    const related = vacancies.filter(function (v) {
      return String(v.course_id).trim() === courseId;
    });
    var status = COURSE_VACANCY_STATUS.NORMAL;
    var substitute = '';
    const open = related.filter(function (v) { return !String(v.result).trim(); });
    if (open.length > 0) {
      status = COURSE_VACANCY_STATUS.OPEN;
    } else if (related.length > 0) {
      const latest = related[related.length - 1];
      status = String(latest.result).trim(); // 補充済 / 1人テイク / 職員対応
      const subId = String(latest.substitute_staff_id || '').trim();
      if (subId) substitute = nameById[subId] || subId;
    }

    return {
      course_id: courseId,
      quarter: c.quarter,
      day: c.day,
      period: String(c.period).trim(),
      time: p.start_time ? p.start_time + '〜' + p.end_time : '',
      staffA: nameById[String(c.staff_a_id).trim()] || c.staff_a_id || '',
      staffB: nameById[String(c.staff_b_id).trim()] || c.staff_b_id || '',
      status: status,
      substitute: substitute,
    };
  });
}

/**
 * 時間割ビュー（home）用データ。利用者中心の courses（D8）に
 * 担当氏名・時限の時刻・欠員状況を結合して返す。
 * クォーターで絞り込み（未指定なら最新クォーター）。
 *
 * 欠員（vacancies）は**特定の日付**に紐づくのに対し、courses は曜日×時限の
 * 週パターンなので、表示する「週」を決めないと日付を捨てることになる（D23）。
 * ここでは週を決め打ちせず、欠員を「course_id|日付」の索引（vacancy）として渡し、
 * どの週を表示するかはクライアントに任せる。週送りでサーバーへ往復しないで済む。
 *
 * @param {string} [quarter] 表示する学期（省略可）
 */
function getTimetable(quarter) {
  const user = getOpenUser_();
  if (!user) throw new Error('利用登録がありません。');

  const nameById = {};
  readRows_(SHEET.STAFFS).forEach(function (s) {
    nameById[String(s.staff_id).trim()] = s.name;
  });

  // ログイン中スタッフの「対応可能な内容（スキル）」と「空きコマ」。
  // クライアントで「自分が入れる募集中」を判定するために返す（D8③）。
  const meRow = findRow_(SHEET.STAFFS, 'staff_id', user.staff_id);
  const splitList = function (v) {
    return String(v || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  };
  const me = {
    name: user.name,
    role: user.role,
    isStaff: canActAsStaff_(user.role),   // 職員の操作（欠員補充管理・代わりの欠勤・休講）を出す
    works: worksAsStudent_(user.role),    // 学生スタッフとして勤務する（自分の担当・代行に入る）。管理者は両方（D66）
    skills: meRow ? splitList(meRow.skills) : [],
    // 業務ごとの空きコマ（D32）。home は「テイクの空き枠」しか出さないが、
    // 判定をこちらに寄せておけば介助を出すときに画面側だけで足りる。
    slotsByType: meRow ? slotsByTypeOf_(meRow) : {},
  };

  // 時限マスタ（表示名・時刻・並び順・その枠を使える業務）
  const periodTime = {};
  const periodIndex = {};
  const periodRowById = {};
  // 移動の枠は時間割に出さない（D57）。15分の細い行が並ぶと授業が読み取りにくいため。
  // 残っている移動の枠のコマも出さない（シフト入力の「まとめて消す」で片付ける）
  const moveKeys = {};
  readRows_(SHEET.PERIODS).forEach(function (p, i) {
    const key = String(p.period).trim();
    if (isMovePeriod_(p)) { moveKeys[key] = true; return; }
    periodTime[key] = p.start_time ? p.start_time + '〜' + p.end_time : '';
    periodIndex[key] = i;
    periodRowById[key] = p;
  });

  const vacancies = readRows_(SHEET.VACANCIES);
  const allCourses = readRows_(SHEET.COURSES);

  const sysMap = termSystemMap_(); // term_id → system（詳細表示で体系を出すため）

  // 学期の開講期間（term_id → {start, end}）。
  // 週表示では「その週のその日が学期の期間内か」をコマ単位で判定する。
  // これが無いと、後期の終了後の週へ送っても後期のコマが並び続ける
  // （授業が無い日に授業があるように見える）。
  // クォーターは曜日ごとに範囲が違う（D53）。byDay があれば画面はそちらを使う。
  const cal = classCalendar_();
  const termRange = {};
  Object.keys(cal.ranges).forEach(function (id) {
    const r = cal.ranges[id];
    termRange[id] = { start: r.start, end: r.end, byDay: r.byDay || null };
  });

  // **学期では絞らない（D37）。** 表示する範囲を決めるのは「見ている週」だけ。
  //
  // 週送り（D23）を入れた時点で、学期フィルタは二重チェックになっていた。
  // 二重だったせいで「サーバー側の学期だけが未来へ飛び、週では出るはずのコマが消える」
  // という食い違いが起き、実際に3Qのコマが丸ごと消えた（D36）。軸を1本にすれば起きない。
  //
  // 代わりに**終了が1年以上前の学期は送らない**。courses は過去分を消さない運用なので、
  // 何もしないと年々重くなる。1年より前の時間割を画面で見る場面は無いと判断した。
  const cutoff = shiftDateStr_(todayJst_(), -365);
  const courses = allCourses
    .filter(function (c) {
      if (moveKeys[String(c.period).trim()]) return false;   // 移動の枠のコマ（D57）
      if (courseDate_(c)) return true;                   // 単発コマは date が出す週を決める（D27）
      const r = termRange[String(c.quarter).trim()];
      if (!r) return true;                               // 日付未設定の学期は落とさない（画面で警告する）
      return r.end >= cutoff;
    })
    .map(function (c) {
      const courseId = String(c.course_id).trim();
      const term = String(c.quarter).trim();
      return {
        course_id: courseId,
        term: term,                          // 学期ID（例：2026-2Q / 2026-前期）
        system: sysMap[term] || '',          // quarter / semester（詳細表示用）
        day: String(c.day).trim(),
        period: String(c.period).trim(),
        support_type: String(c.support_type || '').trim(),
        user_student: String(c.user_student || '').trim(),
        subject: String(c.subject || '').trim(),
        instructor: String(c.instructor || '').trim(),
        room: String(c.room || '').trim(),
        staffA: nameById[String(c.staff_a_id).trim()] || String(c.staff_a_id || '').trim(),
        staffB: nameById[String(c.staff_b_id).trim()] || String(c.staff_b_id || '').trim(),
        note: String(c.note || '').trim(),
        oneOffDate: courseDate_(c),          // 単発コマの実施日（空＝毎週・D27）
        periodLabel: periodLabelOf_(c.period, periodRowById[String(c.period).trim()]),
        // 前後の移動の印があるときだけ、移動を含む勤務時間と説明（D58）
        workTime: courseWorkSpan_(c, periodRowById).hasMove ? courseWorkSpan_(c, periodRowById).label : '',
        // 勤務の終わり（HH:mm・後の移動を含む）。過ぎたコマを薄く出すのに使う（画面の時計と比べる）
        workEnd: hhmmText_(courseWorkSpan_(c, periodRowById).end),
        // 自分の担当コマで、欠勤すると一緒に休む前後の移動介助（D45・古い形の移動のコマがあるときだけ）。
        // シフト確認から欠勤を出すときの確認に出す（以前は欠勤連絡の画面が getMyCourses で受け取っていた）
        attached: (user.staff_id && isAssigned_(c, String(user.staff_id).trim()))
          ? absenceBlockOf_(c, String(user.staff_id).trim(), '').filter(function (x) { return x !== c; }).map(labelOfCourse_)
          : [],
        moveText: courseMoveText_(c),
        // status / substitute / absent / date は週によって変わるのでサーバーでは埋めない。
        // 下の vacancy（course_id|日付 の索引）から、クライアントが表示中の週ぶんだけ組み立てる。
      };
    });

  // 欠員の重ね合わせを「course_id|日付」で表示対象ぶんまとめて返す（D23）。
  //
  // 週を送るたびに getTimetable を呼び直すと、変わらない courses/staffs/periods/terms まで
  // 毎回読み直して往復1回ぶん待たされる。週で変わるのはこの重ね合わせだけなので、
  // 先に全部渡してクライアント側で週を切り替える（往復ゼロ）。
  // 件数は欠勤の発生回数ぶんで、コマ数に比べて十分小さい。
  const courseIdSet = {};
  courses.forEach(function (c) { courseIdSet[c.course_id] = true; });
  const rawCourseById = {};   // 授業が終わったかの判定に使う（courses の行そのもの）
  allCourses.forEach(function (c) { rawCourseById[String(c.course_id).trim()] = c; });

  const byCourseDate = {};
  vacancies.forEach(function (v) {
    const cid = String(v.course_id).trim();
    if (!courseIdSet[cid]) return; // 表示対象外のコマ（別学期など）は返さない
    const key = cid + '|' + dateToStr_(v.date);
    if (!byCourseDate[key]) byCourseDate[key] = [];
    byCourseDate[key].push(v);
  });

  // 自分から代行に入れるか（D50）。学生スタッフとして勤務する人（学生・管理者）だけ判定する（職員は欠員補充管理で確定する）。
  const claimCtx = { courses: allCourses, vacancies: vacancies };
  const isStudent = worksAsStudent_(user.role);
  const today = todayJst_();

  const vacancy = {};
  Object.keys(byCourseDate).forEach(function (key) {
    const related = byCourseDate[key];
    const absent = [];
    related.forEach(function (v) {
      const a = String(v.absent_staff_id).trim();
      if (a) absent.push(nameById[a] || a);
    });

    var status = COURSE_VACANCY_STATUS.NORMAL;
    var substitute = '';
    const open = related.filter(function (v) { return !String(v.result).trim(); });
    // 授業（勤務）が終わって募集を閉じた欠員（D67）。職員が決着を記録するまでは未解決のまま残る
    const ended = open.filter(function (v) {
      const vc = rawCourseById[String(v.course_id).trim()];
      return !!vc && isVacancyPastDeadline_(v, vc);
    });
    if (open.length > 0) {
      // まだ募集している欠員が1件でもあれば「欠員対応中」。全部授業が終わっていれば「欠員（授業終了）」
      status = ended.length === open.length ? COURSE_VACANCY_STATUS.ENDED : COURSE_VACANCY_STATUS.OPEN;
    } else {
      // 同じ日に複数件（A・B両方欠勤など）あるときは最後の行を代表にする。
      // 日付が同一なので「いつの話か分からない」問題は起きない。
      const latest = related[related.length - 1];
      status = String(latest.result).trim(); // 補充済 / 1人テイク / 職員対応
      // 1人テイクの欠員があり、その日に**実際に入る人が残っている**なら、行の順にかかわらず「1人テイク」で出す
      // （issue #126・PR #127 のレビュー）。例：A の欠員が1人テイク、あとから出た B の欠員が補充済 → B の代行が1人でテイクをした。
      // 残っていない（A は1人テイク、あとから B も休んで職員対応）なら、1人テイクでは出さず、ほかの決着（職員対応）を出す
      const isSolo = function (v) { return String(v.result).trim() === VACANCY_RESULT.SOLO; };
      if (related.some(isSolo)) {
        const others = related.filter(function (v) { return !isSolo(v); });
        if (soloTakersOf_(rawCourseById[key.split('|')[0]], related, nameById).length) status = VACANCY_RESULT.SOLO;
        else if (others.length) status = String(others[others.length - 1].result).trim();
      }
      const filled = related.filter(function (v) {
        return String(v.result).trim() === VACANCY_RESULT.FILLED && String(v.substitute_staff_id || '').trim();
      });
      const subId = String((status === VACANCY_RESULT.SOLO && filled.length ? filled[filled.length - 1] : latest).substitute_staff_id || '').trim();
      if (subId) substitute = nameById[subId] || subId;
    }
    // まだ決まっていない欠員（テイクで2人とも休むと2件ある）。今日以降のものだけ、
    // 入れるか・入れない理由を付ける。過去の欠員には手を挙げる意味が無いので付けない。
    const openForClaim = open
      .filter(function (v) { return dateToStr_(v.date) >= today && ended.indexOf(v) === -1; })   // 授業が終わった欠員には手を挙げる意味が無い
      .map(function (v) {
        const reason = isStudent ? selfClaimBlocker_(v, meRow, claimCtx) : '';
        return { id: String(v.vacancy_id).trim(), claimable: isStudent && !reason, reason: reason };
      });
    // 1人テイクで決着した日に、実際にテイクをした人（issue #126）。
    // 休んだ人の名前だけでは、その日だれが入ったのか分からないため。
    // ＝コマの担当から、その日に休んだ人を除き、代行が決まった人を足す
    const solo = status === VACANCY_RESULT.SOLO ? soloTakersOf_(rawCourseById[key.split('|')[0]], related, nameById) : [];
    vacancy[key] = { status: status, substitute: substitute, absent: absent, solo: solo, open: openForClaim };
  });

  // 軸は「時間割の枠」として固定する。月〜日の全曜日と時限マスタの全時限を常に並べ、
  // コマが無い曜日・時限も空欄の枠として残す。
  // 週表示にした以上、週の途中の曜日が抜けている方が不自然なので土日も枠として出す
  // （日曜に授業が入ることはほぼ無いが、枠としては置く）。
  // ※ シフト入力の選択肢は WORK_DAYS（月〜土・D17）で、ここは表示の枠だけの話。
  //   日曜は WORK_DAYS に無いので登録できないが、枠としてはここに出る。
  const DAY_ORDER = ['月', '火', '水', '木', '金', '土', '日'];
  const daySet = {};
  DAY_ORDER.forEach(function (d) { daySet[d] = true; });
  const periodSet = {};
  Object.keys(periodIndex).forEach(function (p) { periodSet[p] = true; }); // 時限マスタ全件
  courses.forEach(function (c) { daySet[c.day] = true; periodSet[c.period] = true; });
  const days = DAY_ORDER.filter(function (d) { return daySet[d]; });
  const periods = Object.keys(periodSet)
    .sort(function (a, b) {
      const ia = periodIndex[a] !== undefined ? periodIndex[a] : 999;
      const ib = periodIndex[b] !== undefined ? periodIndex[b] : 999;
      return ia - ib;
    })
    .map(function (p) {
      const row = periodRowById[p];
      // limited＝特定の業務でしか使えない枠（移動介助など・D33）。時間割では
      // 授業と同じ高さの行にすると、ほぼ空の行で表が倍近くに伸びるため細い帯で描く。
      const types = SUPPORT_TYPES.filter(function (t) {
        return periodAllowsSupportType_(row, t);
      });
      return {
        period: p,
        label: periodLabelOf_(p, row),
        time: periodTime[p] || '',
        supportTypes: types,
        limited: types.length < SUPPORT_TYPES.length,
      };
    });

  // 日付が未設定の学期にコマがぶら下がっていると、どの週に出すか判定できず
  // **毎週出続ける**。黙って毎週出すと「先週も来週も同じ授業がある」ことになるので、
  // 画面で名指しの警告を出せるようにここで拾っておく（学期設定へ誘導する）。
  const undatedTerms = [];
  courses.forEach(function (c) {
    if (c.oneOffDate) return;
    if (c.term && !termRange[c.term] && undatedTerms.indexOf(c.term) === -1) {
      undatedTerms.push(c.term);
    }
  });

  return {
    days: days, periods: periods, courses: courses, me: me,
    vacancy: vacancy,   // 'course_id|yyyy-MM-dd' → {status, substitute, absent[], open[{id, claimable, reason}]}
    termRange: termRange,     // term_id → {start, end, byDay}（週が開講期間内かの判定用・byDay は曜日ごと）
    noClass: noClassFrom_(cal.noClass, cutoff),   // 授業の無い日（日付 → {from, reason}・D53）
    cancelled: cancelledFrom_(cal.cancelled, courseIdSet, cutoff),   // 個別の休講 'course_id|日付' → 理由（D60）
    undatedTerms: undatedTerms, // 日付未設定のまま使われている学期（警告用）
    today: todayJst_(), // 「今週」の基準（端末の時計ではなくサーバーのJSTで判定する）
  };
}

/** 時間割へ渡す休講（表示するコマ・1年以内のもの）。'course_id|日付' → 理由 */
function cancelledFrom_(cancelled, courseIdSet, cutoff) {
  const out = {};
  Object.keys(cancelled || {}).forEach(function (k) {
    const parts = k.split('|');
    if (courseIdSet[parts[0]] && parts[1] >= cutoff) out[k] = cancelled[k].reason || '休講';
  });
  return out;
}

// 文字列をHTMLエスケープする（メッセージ画面用）
function escapeHtml_(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ─── デバッグ用 ──────────────────────────────────────────────

// GASエディタから実行してログイン特定とロール判定を確認する
function whoAmI() {
  requireEditorRun_();
  const email = Session.getActiveUser().getEmail();
  Logger.log('ログインメール: ' + (email || '(取得できず)'));
  const user = getCurrentUser_();
  if (!user) {
    Logger.log('→ 未登録（contacts にこのメールがありません）');
    Logger.log('  ※ テスト中は contacts のいずれかの email を自分のアドレスに変更すると登録扱いになります。');
    return;
  }
  Logger.log('→ staff_id: ' + user.staff_id);
  Logger.log('→ 氏名: ' + user.name);
  Logger.log('→ ロール: ' + user.role + (String(user.role).trim() === ROLE_ADMIN ? '（管理者：全画面可・代行の候補にもなる）'
    : canActAsStaff_(user.role) ? '（職員：全画面可）' : '（学生：一般画面のみ）'));
}
