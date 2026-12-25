# tools — 開発用（GASには送られない）

`.clasp.json` の `rootDir` は `src` なので、このディレクトリは **`clasp push` の対象外**。
本番の動作には一切関係しない、開発中に手元で回すための道具置き場。

Node の標準モジュール（`fs` / `path` / `vm` / `child_process`）だけで動く。
**`npm install` は不要**で `package.json` も `node_modules` も持たない。

```
node tools/run-all.js         # ← push 前にこれ1つ（構文チェック＋全ロジック検証）
```

個別に回すこともできる。

```
node tools/check-syntax.js    # src/ 全体の構文チェック
node tools/check-pages.js     # 画面が未定義の関数・存在しないサーバー関数を呼んでいないか
node tools/check-entrypoints.js # サーバー関数の名前の決まり（画面から呼べる関数は呼び出した人を確かめる）
node tools/sim-vacancy.js     # 欠員補充（機能A）のロジック
node tools/sim-oneoff.js      # 単発コマ（特別授業・イベント・D27）
node tools/sim-profile.js     # マイページ（本人が変更できる項目の境界・D28）
node tools/sim-registration.js # 利用登録の申請と承認（D28）
node tools/sim-roster.js      # スタッフ管理（職員が全員を確認する画面・D30）
node tools/sim-terms.js       # 学期の解決（現在（開講中）の範囲・学期の境目・D16/D36）
node tools/sim-identity.js    # 本人確認キャッシュ（古い権限が残らないこと・D48）
node tools/sim-master-cache.js # 時限・学期の実行をまたぐキャッシュ（書いたら反映のあとに捨てる・ロックの中は使わない・#114）
node tools/sim-selfclaim.js   # 自分から代行に入る（入れない人を弾く・先着・かたまり・D50）
node tools/sim-timetable-pdf.js # 時間割PDFの読み取り（架空の座標データ・集中/通年/学期の振り分け・D52）
node tools/sim-help.js        # 全画面で同じヘルプの一覧を開けるか・職員向けの話題が学生に出ないか（D51）
node tools/sim-calendar.js    # 授業の無い日とクォーターの境目（2026年度の学年暦と一致するか・欠勤連絡・学期設定・D53）
node tools/sim-access.js      # 学生への公開の切り替え（準備中は学生がマイページだけ・サーバー関数も止まる・D56）
node tools/sim-cancel.js      # 個別の休講（その日だけ・削除とは別・欠勤連絡と欠員・Chat に利用学生の名前を書かない・D60）
node tools/sim-settle.js      # 決着の選択肢（介助に1人テイクを出さない）・判断に要る情報・欠勤連絡の確認（#52〜#54）
node tools/sim-appurl.js      # Chat に入れるリンクは公開用の /exec（/dev から操作しても /dev を送らない）
node tools/sim-staffreg.js    # 職員がスタッフを登録する（スタッフ管理の「＋ スタッフを登録」）・本人の確認まで通知を送らない・名簿から貼った内容の読み取り（D64）
node tools/help-shots/render.js # ヘルプ撮影用に、架空データで画面を書き出す（D51・検証ではない）
node tools/help-shots/shoot.js  # ヘルプの画像を撮り直して埋め込む（初回は tools/help-shots で npm install）
node tools/demo-site/build.js   # GitHub Pages のデモ（架空データで全画面を行き来できる・D62）を書き出す
node tools/count-api.js         # 操作ごとの API の呼び出し回数の表（--detail で内訳・--check で上限を見る）
node tools/sim-api-budget.js    # 主な操作のシートの回数が上限を超えていないか（count-api.js --check・issue #114）
```

いずれも失敗時は終了コード 1 を返す。

---

## なぜ手元で回すのか

GAS のテスト関数を1回動かすには、`clasp push` → GASエディタを開く → 関数をドロップダウンから
選ぶ → 実行 → ログを読む、が毎回必要で、しかも実スプレッドシートを書き換えるので後片付けが要る。
ロジックを1行変えるたびにこれをやるのは重すぎて、「変更したが確かめていない」が溜まる。

さらに、GAS 側のテストの多くは**結果を Logger に出して人がログを読み比べる**形だった
（「期待: 2件」と出るが、実際が3件でも赤くならない）。手元へ移したものは期待値を assert にしてある。

そこで**手元で確かめられるものは手元で確かめ**、GAS 側には
**GAS でしか確かめられないもの**だけを残す、という分担にしている。

| | 何を確かめるか | どこで |
|---|---|---|
| `check-syntax.js` | 構文エラー（`.gs`・`.js`・HTML内の `<script>`） | 手元・1秒 |
| `sim-*.js` | ドメインロジック（候補抽出・締切・状態遷移・CSV解析・突合・画面へ返す値） | 手元・1秒 |
| `src/Tests.gs` | 実シート読み書き・実 Chat 送信・実カレンダー・実 PropertiesService | GASエディタ |
| `src/E2E.gs` | 実 LockService の競合・通しの状態遷移（一時データを作って消す） | GASエディタ |
| ブラウザ | 画面の見た目と操作 | Web App |

---

## check-syntax.js

`src/` の `.gs` / `.js` と、`.html` の `<script>` 内 JavaScript を**構文解析だけ**する（実行しない）。

GAS は構文エラーを「push した後、その関数を呼んだとき」にしか教えてくれない。
HTML 内の JS に至っては、画面を開いて操作するまで気づけない。
文字列の閉じ忘れ1つで push → エディタ → 画面操作を往復するのは高くつくので、その前段に置く。

テンプレートのスクリプトレット（`<?= x ?>` 等）は JavaScript ではないため、識別子1つに置換して評価する。

**検出できないこと**：未定義の関数・変数、GAS API の誤用、ロジックの誤り。構文だけを見る。

## check-pages.js

`src/*.html` の `<script>` が**存在しないものを呼んでいないか**を調べる。

`check-syntax.js` は構文しか見ないので、未定義の関数呼び出しは素通りする。これは画面を開くまで
分からないうえ、描画関数の中で起きると**画面が「読み込み中…」のまま固まる**（例外は握られず、
見た目には何も出ない）。2026-09-17 に `input.html` で `escapeAttr` が未定義のまま呼ばれ、
実際にこれが起きた。そのとき足したのがこれ。

| 見るもの | 拾える事故 |
|---|---|
| HTML内で呼んでいる関数が、その HTML か既知のグローバルに在るか | ヘルパーの移植忘れ・タイプミス |
| `google.script.run.〇〇()` の 〇〇 が `src/*.gs` / `*.js` に在るか | サーバー関数名のタイプミス・改名漏れ |

`<?!= include('shared-cache') ?>` のような**共通部品の読み込みは展開してから**調べる（D49）。
部品に置いた関数は、読み込んでいる画面でだけ「定義済み」になる。読み込みを忘れた画面は止まる。

構文解析器は使わず、文字列・コメント・**正規表現リテラル**を空白に潰したうえで走査する。
正規表現の扱いを省くと `/'/g` のようなクォートを含む正規表現を文字列の開始と誤認し、
そこから先の解析が丸ごとずれる（作った当日に `terms.html` で全定義を見失った）。

**検出できないこと**：変数の未定義、引数の個数、実行時の型、DOM 要素の有無。
迷ったら通す側に倒してあるので、これが緑でも画面確認は要る。

## check-entrypoints.js

名前が `_` で終わらないサーバー関数は `google.script.run` で画面から呼べる入口になる（GAS の仕様）。
そうした関数が、先頭で呼び出した人を確かめているか（`requireStaff_` / `getCurrentUser_` /
`requireEditorRun_` / `Session.getActiveUser`）を静的に見る。確かめなくてよいもの（`doGet`・
トリガーの受け口など）は、スクリプト内の `ALLOW` に理由つきで載せる。

あわせて `requireEditorRun_` が「画面からの呼び出し（利用者≠実行者）を通さず、エディタからの実行は通す」ことを
`Harness` で確かめる（`h.deployerEmail` で実行者を別人にできる）。

新しいサーバー関数を足して ❌ になったら、内部用なら名前を `_` で終わらせ、画面から呼ぶなら先頭で確かめる。

## sim-vacancy.js（機能A）

`Constants.gs` / `Vacancy.gs` / `Absence.gs` / `Outside.gs` / `Candidates.gs` / `Deadline.gs` / `Manage.gs` などを読み込み、欠員補充の中核を検証する。
D1（先着確定）・D21（締切）・D22（募集クローズ／決着は職員）・D25（辞退の扱い）・D26（再オープンは職員のみ）。

業務ごとの空きコマ（D32）もここで見る。**テイクは available_slots・介助は assist_slots** で
絞ること、`assist_slots` 列がまだ無いDBでは従来の1本へ寄せること（列を素直に読むと
**介助の候補が全員ぶん消え、しかもエラーが出ない**）。

**検出できないこと**：実 LockService の排他制御（ここは単一スレッドなので CAS の分岐しか見ていない）、
`Sheets.gs` の実行内キャッシュと `withLock_` の相互作用、実 Chat 送信、HTML 画面の挙動。

## sim-attendance.js（機能B）は**ここには無い**

機能B（勤怠整合性チェック）は今回のリリース対象外で、`Attendance.gs` ごと
`future/feature-b/` へ退避してある（D41）。`run-all.js` も走らせない。
再開するときの手順は `future/feature-b/README.md`。

## sim-oneoff.js（単発コマ・D27）

`courses.date` が入った「その日1回だけ」のコマを、毎週の時間割と同じ `courses` に同居させている。
**学期で絞っている経路**と**曜日×時限で衝突を見ている経路**の両方が単発を正しく扱えるかを見る。
曜日の導出・`occurrencesOverlap_` の衝突判定・実施日以外の欠勤拒否・学期外での成立・
過ぎた単発の非表示・候補抽出・入力一覧の並び順。

**検出できないこと**：時間割の週表示（`home.html` の `weekStateOf`）と入力画面の出し分け。ブラウザ確認が要る。

## sim-profile.js / sim-registration.js（D28）

`Profile.gs`（マイページ）と `Registration.gs`（利用登録の申請・承認）を検証する。
見ているのはどちらも**境界**で、機能そのものより「越えてはいけない線」を守れているか。

- `sim-profile.js` … 本人が変更できるのは電話・Webhook・空きコマ・対応できる業務の4つだけ（D31）。
  payload に `role` や `name` を混ぜても無視されること、`staff_id` が必ず Session から取られること、
  実在しないスロットを弾くこと。加えて **`skills` を全部外した保存を弾く**こと
  （空欄は D9 で「全対応」扱いなので、外したつもりが**全依頼を受ける**側に倒れる）。
- `sim-registration.js` … **承認するまで `staffs` / `contacts` に一切書かない**こと、
  **`role` を申請者が決められない**こと、メールが Session 由来であること、
  二重承認・重複メール・却下後の再申請。

**検出できないこと**：画面の見た目と操作（申請フォーム・承認画面）。ブラウザ確認が要る。

## sim-roster.js（スタッフ管理・D30）

`Roster.gs` を検証する。読み取り専用の画面なので、壊れ方は「書き換え」ではなく**見落とし**に出る。

- **職員限定**であること（連絡先を含むため学生には返さない）
- **Webhook URL そのものを返さない**こと（届くかどうかだけ返す）
- 「欠けていること」を取りこぼさないこと（空きコマ未登録・本人未更新・通知先なし・
  連絡先DBの行が無い）。どれも**気づかれないまま動かない**種類の欠落なので、ここが唯一の検出点になる
- **個人コード（`personal_code`）を返さない**こと。機能Bを実装しない方針になり（2026-09-13）
  読む相手がいなくなった。列はシートに残るので、うっかり画面へ戻さないようここで固定する
- 担当コマ数が今の学期範囲だけを数え、終わった単発コマ（D27）を数えないこと
- `slots_updated_at` が Date で読み戻されても壊れないこと

**検出できないこと**：画面の見た目と操作（絞り込み・行を開いたときの詳細）。ブラウザ確認が要る。

---

## sim-terms.js（学期の解決・D16/D36）

`Terms.gs` の「いま表示すべき学期の集合」を検証する。クォーター制（先端理工）と
セメスター制（他学部）が同じ暦の上で同時に走るため、前期⊇1Q+2Q／後期⊇3Q+4Q の入れ子になる。

ここが外れると**登録したコマが時間割から丸ごと消える**。エラーは出ないので、職員からは
「登録したのに出ない＝壊れている」としか見えない。実際 2026-09-17、後期開始の数日前に開いたとき、
寄せ先が 4Q になって 3Q のコマが全部消えた（D36）。**学期の境目は毎年必ず来る**ので、
その時期の挙動をここで固定してある。

- 学期の境目（どの学期にも入っていない日）に、直近の学期へ寄せること
- 開講中は 後期＋3Q＋4Q のように内包するクォーターまで含めること
- 年度が終わったあと・日付未設定の学期が混ざるとき・学期マスタが空のとき

**検出できないこと**：週送りの表示（`weekStateOf` は home.html 側）。ブラウザ確認が要る。

## sim-timetable-pdf.js（時間割PDFの読み取り・D52）

`src/shared-timetable-pdf.html` の読み取り（`tpdfParsePages`）と振り分け（`tpdfPlan`）を検証する。
GAS のコードではないので `Harness` は使わず、画面の `<script>` をそのまま `vm` で読む。

渡すのは pdf.js が返すのと同じ「文字＋座標」で、**架空の受講登録確認表を手で組み立てたもの**。
本物の PDF は学籍番号と氏名が載っているので使わない・置かない。座標の並び（見出しは中央寄せ・
中身は左寄せ・科目名だけ少し上・見出しは字を離して書く）は 2026-09 の実物に合わせてある。

- 1行＝1コマで読み、全角の時限・字の離れた見出し・2コマ続きの2つ目（単位が空）を扱えること
- 集中講義・設定に無い曜日や時限・学期マスタに無い学期は**カードにせず理由を出す**こと
- 通年は PDF の学期で扱い、学期が混ざる PDF（前期・1Q・2Q など）は1回で全部、学期つきのカードにすること
- `addCourse` が学期マスタに無い学期を受け付けず、担当の二重起用を期間の重なる学期どうしでも止めること
  （境目の1日だけ重なる 1Q と 2Q は止めない）
- 同じ利用者・曜日・時限の登録済みコマは作らないこと（二重登録の防止）
- 2ページ目・余白のずれ・2024年までの格子の形（読まずに理由を出す）
- 先頭が `=` `+` `-` `@` の科目名などを `Input.gs` が弾くこと（PDF は学生が送ってくるので、
  数式として動く値をシートに書かせない）。ここだけ `Harness` で本物の `addCourse` を呼ぶ

**検出できないこと**：pdf.js 自体（CDN から読む部分）と画面の操作。ブラウザ確認が要る。

## help-images/（Webhook 案内の画像・D46）

ここだけ Node ではなく Python（Pillow）。`src/help-webhook.html`（ヘルプの話題）の画像を作り直す。
検証ではないので `run-all.js` からは呼ばない。使い方は `tools/help-images/README.md`。

## count-api.js（API の呼び出し回数）

GAS の遅さはデータの量より呼び出しの回数で決まる（シートを開く・読む・書くが1回 0.2〜0.4 秒・2026-10-28 実測）。
呼び出しを減らす手を入れたあとに、今どうなっているかを同じ物差しで見るための表を出す。

- 本物の `src/*.gs` を、`Sheets.gs`（実行内キャッシュ・ロック）・`Identity.gs`（本人確認キャッシュ）・`Notify.gs` も含めてそのまま動かし、
  GAS のサービス（SpreadsheetApp・PropertiesService・CacheService・LockService・UrlFetchApp）だけを数える偽物にする。Chat API は `fakeChat()`
- データは公開デモの架空データ（`help-shots/demo-data.js`）に架空の学生を足したもの（`N_EXTRA=100` のように人数を変えられる）
- 回数だけで、時間は測らない。表を出すだけなら `run-all.js` には入らない
- **`--check` で、主な操作のシートの回数が上限（`BUDGET`）を超えたら失敗する**（issue #114）。`run-all.js` は
  `sim-api-budget.js` からこれを呼ぶ。上限は 2026-12-12 の回数から始め、#144 で減った分は 2026-12-22 に実際の回数まで下げた（人数は `N_EXTRA=50` に固定）。
  回数を減らしたら `BUDGET` も下げる（下げないと、あとで元に戻っても気づけない）。増やすときは理由を PR に書いてから上げる
- 前の操作がキャッシュを空にしたまま次を数えると、ふだんより多い回数が出る。読むだけの操作は `warm: true` で1回先に済ませてから数え、
  キャッシュが切れたときの回数は `emptyCache: true`（本人確認だけ載せ、ほかのキャッシュを空にする）で別の行にする（シフト確認がこの形）
- 操作を足すときは、末尾の `run(…)` の並びに足す。**成り立ったかを戻り値で確かめる**（`ok`）。
  例外や拒否（承諾が「受付終了」になった等）があると、その行に ⚠ を付けて終了コード 1（拒否された経路の回数を正しい値として出さないため）
- 欠勤連絡のあとの回答・承諾は、欠勤連絡が返した欠員 ID と候補で数える。`N_EXTRA=0` でもデモの候補で動く。
  名簿の「DM の承認を確かめる」は1回 300 人まで（`DM_STATES_MAX`）なので、超えるときは先頭の 300 人で数え、行にそう書く

## 新しい検証を足すとき

`tools/sim-〇〇.js` という名前で置けば `run-all.js` が自動で拾う。中身は `gas-harness.js` の `Harness` を使う。

**時計は「今日の昼12時」に止まっている**（`gas-harness.js` の `fixedClock`）。「今から90分後に授業が始まる」のような
相対の時刻（`h.time.hhmmIn`）が夜0時をまたいで壊れ、夜にだけ検証が落ちていたため（2026-12-02）。日付は今日のまま。
読み込んだ GAS のコードも同じ時計を使う。本物の時計で回したいときは `HARNESS_REAL_CLOCK=1`。
自分で別の日時に止める道具（`help-shots/render.js`・`count-api.js`）は、止めた Date に `fixedClock = true` を付ける（ハーネスが止め直さない）。

```js
const { Harness } = require('./gas-harness');

const h = new Harness();
h.load(['Constants.gs', 'Terms.gs']);   // 読み込み順は GAS の連結順と同じ意味を持つ
h.add('terms', { term_id: '2026-前期', system: 'semester', start_date: '2026-04-01', end_date: '2026-09-20' });
h.setUser({ staff_id: 'T1', name: '職員', role: '職員' });

h.section('現在の学期');
h.check(h.G.currentTermIds_(h.G.readTerms_()).length === 1, '今日を含む学期が1つ解決される');

process.exitCode = h.report();
```

- `h.G` … 読み込んだ GAS の**関数**が生えている場所
- `h.value('WORK_DAYS')` … トップレベルの `const` を読むときはこちら。
  `.gs` の `const` は GAS ではグローバルだが Node の `vm` では**コンテキストのプロパティにならない**ため、
  `h.G.WORK_DAYS` は `undefined` になる（同じコンテキスト内の関数からは見えるので呼び出しには影響しない）
- `h.db` / `h.add(sheet, row)` / `h.row(sheet, col, val)` … メモリ上のシート
- `h.notifyLog` / `h.notifiesOf(kind)` … 送られた（ことになっている）通知
- `h.time` … `today()` / `dateIn(days)` / `hhmmIn(minutes)` / `dayJp()`
- `h.stub({...})` … スタブの追加・上書き（`load` の**前**に呼ぶ）
- `h.check(cond, msg)` / `h.section(title)` / `h.report()`

外部送信（`UrlFetchApp`）は呼ばれたら例外になるようにしてある。実送信は絶対に起きない。

### 画面のスクリプトを動かす（page-vm.js）

サーバーのテストだけでは、**画面とサーバーの判定の食い違い**（issue #49）や、**確認の前にサーバーを呼んでいないか**
（issue #54）は見つからない。`tools/page-vm.js` の `loadPage` で、本物の `src/*.html` のスクリプトを
最小限の DOM の代わりで動かし、画面の関数を直接呼んで確かめる（`sim-cancel.js`・`sim-settle.js` が使う）。

```js
const { loadPage } = require('./page-vm');
const p = loadPage('absence', { include: ['shared-dialog'] });   // 中身を入れる include だけ挙げる
p.ctx.COURSES = G.getMyCourses();          // サーバーの返り値をそのまま渡す
p.el('course').value = 'C1';
p.ctx.submit();
p.calls      // google.script.run の呼び出し（呼んだ関数名と引数）
p.confirms   // confirm() で聞かれた文（答えは p.confirmAnswer）
```

`getElementById` はどの id にも値・`innerHTML`・`hidden` を持つ箱を返すだけで、`innerHTML` の中の要素は作らない。
**見た目・フォーカス・画面の移動は確かめられない**ので、そこはブラウザで確かめる。

> ⚠️ **シート列を増やしたら `gas-harness.js` の `DEFAULT_HEADERS` も更新すること。**
> ハーネスは本番の `writeRowUpdates_` と同じく「ヘッダーに無い列は書かない」挙動を再現するため、
> ここが古いと**本番では書けるのに手元では書けない**（あるいはその逆）という食い違いが出る。
