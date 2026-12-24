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
    // 文字を HTML に入れるときのエスケープ（escapeHtml / escapeAttr）。どの画面のスクリプトからも呼ぶので、ほかの部品より先に置く
    include('shared-escape') +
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
