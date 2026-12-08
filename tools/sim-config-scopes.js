/**
 * showConfig（src/Tests.gs）が「足りない権限」を出すときの権限の一覧が、マニフェストと同じかの検証 — Node 上で実行する
 *
 *     node tools/sim-config-scopes.js
 *
 * ■ なぜ
 *   2026-12-08、デプロイした人のアカウントの許可にスプレッドシートが入っておらず、本番の画面がすべて止まった。
 *   showConfig は、そのアカウントが許可した権限と、足りない権限を出し、足りなければ許可の画面を出させる。
 *   比べる相手（REQUIRED_SCOPES_）がマニフェスト（appsscript.json の oauthScopes）とずれると、足りない権限を見落とす。
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
let failed = 0;
function check(ok, label) {
  console.log((ok ? '  ✅ ' : '  ❌ ') + label);
  if (!ok) failed++;
}

const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'appsscript.json'), 'utf8'));
const tests = fs.readFileSync(path.join(SRC, 'Tests.gs'), 'utf8');
const m = tests.match(/const REQUIRED_SCOPES_ = \[([\s\S]*?)\];/);
const listed = m ? (m[1].match(/'[^']+'/g) || []).map((s) => s.slice(1, -1)) : [];
const want = (manifest.oauthScopes || []).slice().sort();

console.log('--- showConfig の権限の一覧 ---');
check(!!m, 'Tests.gs に REQUIRED_SCOPES_ がある');
check(JSON.stringify(listed.slice().sort()) === JSON.stringify(want),
  '★REQUIRED_SCOPES_ がマニフェストの oauthScopes と同じ（ずれると足りない権限を見落とす）');
const fn = tests.slice(tests.indexOf('function showConfig('));
const body = fn.slice(0, fn.indexOf('\n}\n'));
check(/getAuthorizationInfo\(ScriptApp\.AuthMode\.FULL\)/.test(body) && /getAuthorizedScopes\(\)/.test(body),
  '許可済みの権限を GAS に聞く');
check(body.indexOf('ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL)') > body.indexOf("'===== 診断終了 ====='"),
  '★許可の画面を出させるのは、診断を全部出したあと（止まる前にログを残す）');
check(/if \(granted == null\)/.test(body) && /取得できません/.test(body),
  '★一覧が取れない（null）ときは「取得できません」と出し、全部足りないとは言わない（PR #110 のレビュー）');
check(!/if \(missing[A-Za-z]*\.length\) \{\s*[^}]*requireAllScopes/.test(body),
  '★許可の画面を出すかを一覧で判断しない（requireAllScopes に任せる。足りていれば何もしない）');
check(body.indexOf('requireEditorRun_()') !== -1 && body.indexOf('requireEditorRun_()') < body.indexOf('getAuthorizationInfo'),
  'エディタから実行したときだけ動く');

if (failed) {
  console.log('\n❌ ' + failed + ' 件失敗');
  process.exit(1);
}
console.log('\n✅ 全件成功');
