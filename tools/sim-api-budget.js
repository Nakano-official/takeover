/**
 * 主な操作のシートの呼び出し回数が上限を超えていないか（issue #114 の項目1）— Node 上で実行する
 *
 *     node tools/sim-api-budget.js
 *
 * 数えるのは tools/count-api.js（本物の src をそのまま動かし、GAS のサービスだけ数える偽物にする）。
 * ここは run-all に拾わせるための入口で、count-api.js を --check で呼ぶだけ。上限は count-api.js の BUDGET。
 * GAS の遅さは呼び出しの回数で決まる（1回 0.2〜0.4 秒）ので、増えたら PR の時点で失敗させる。
 */
const path = require('path');
const { spawnSync } = require('child_process');

const res = spawnSync(process.execPath, [path.join(__dirname, 'count-api.js'), '--check'], { stdio: 'inherit' });
process.exitCode = res.status === 0 ? 0 : 1;
