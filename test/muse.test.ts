// Muse Code の会話表示の試験（Muse Code は起動せず、画面に送る形と決まりごとを確かめる）。npm test で実行。
import assert from 'node:assert';
import * as muse from '../src/main/muse';
import type { Settings } from '../src/main/store';
const t = muse._test;

(async () => {
  // ---------- 起動コマンドから muse の場所を取り出す ----------
  assert.strictEqual(t.firstWord('muse'), 'muse');
  assert.strictEqual(t.firstWord('  muse --model x'), 'muse');
  assert.strictEqual(t.firstWord("'/Applications/Muse Code/muse' --x"), '/Applications/Muse Code/muse');
  assert.strictEqual(t.firstWord(''), '');

  // ---------- 発言の振り分け：自分は右、Muse Code は左、ツールは小さく ----------
  assert.deepStrictEqual(
    t.viewItem({ itemId: 'u1', kind: 'userMessage', status: 'completed', text: '生', displayText: 'こんにちは', revision: 1 }),
    { id: 'u1', status: 'completed', at: '', role: 'user', text: 'こんにちは', retracted: false },
  );
  const a = t.viewItem({ itemId: 'a1', kind: 'agentMessage', status: 'inProgress', text: '調べます', messagePhase: 'commentary', revision: 1 });
  assert.strictEqual(a.role, 'muse');
  assert.strictEqual(a.sub, true, '途中の一言は控えめに出す');
  assert.strictEqual(t.viewItem({ itemId: 'r1', kind: 'reasoning', status: 'completed', revision: 1 }), null, '考えている途中は出さない');
  assert.strictEqual(t.viewItem({ itemId: 'h1', kind: 'hookRun', status: 'completed', fallbackText: 'x', revision: 1 }), null, '内部の記録は出さない');
  assert.strictEqual(t.viewItem(null), null);

  const tool = { itemId: 't1', kind: 'toolCall', status: 'inProgress', tool: 'shell', args: '{"command":"ls   -la"}', displayLabel: { active: 'Running', done: 'Ran', neutral: 'Run' }, revision: 1 };
  const tv = t.viewItem(tool);
  assert.strictEqual(tv.role, 'tool');
  assert.strictEqual(tv.label, 'Running');
  assert.strictEqual(tv.detail, 'ls -la');
  assert.strictEqual(t.toolLabel({ ...tool, status: 'completed' }), 'Ran');
  assert.strictEqual(t.toolLabel({ ...tool, status: 'failed' }), 'Run');
  assert.strictEqual(t.toolDetail({ args: '壊れたJSON' }), '');
  assert.strictEqual(t.toolDetail({ args: '{"path":"src/app.js"}' }), 'src/app.js');
  assert.strictEqual(t.viewItem({ itemId: 'c1', kind: 'compaction', status: 'inProgress', revision: 1 }), null);
  assert.strictEqual(t.viewItem({ itemId: 'c1', kind: 'compaction', status: 'completed', revision: 2 }).role, 'notice');
  assert.strictEqual(t.viewItem({ itemId: 'c1', kind: 'compaction', status: 'completed', outcome: 'compacted', revision: 2 }).text, '会話の前半を要約しました。');
  assert.strictEqual(t.viewItem({ itemId: 'c1', kind: 'compaction', status: 'failed', outcome: 'failed', revision: 2 }).text, '会話の要約ができませんでした。');
  assert.strictEqual(t.viewItem({ itemId: 'c1', kind: 'compaction', status: 'completed', outcome: 'noop', revision: 2 }), null, '要約するものが無かったときは出さない');
  assert.strictEqual(t.viewItem({ itemId: 'n1', kind: 'systemNotice', status: 'completed', fallbackText: 'お知らせ', revision: 1 }).text, 'お知らせ');

  // ---------- 許可の確認：選択肢は Muse Code が出したものだけ。ラベルは日本語にする ----------
  assert.strictEqual(t.choiceLabel({ choiceId: 'x', decision: 'approved', scope: 'once', label: 'Allow once' }), '今回だけ許可');
  assert.strictEqual(t.choiceLabel({ choiceId: 'x', decision: 'approved', scope: 'session', label: 'Allow' }), 'この会話の間は許可');
  assert.strictEqual(t.choiceLabel({ choiceId: 'x', decision: 'approvedPolicyAmendment', scope: 'localPersistent', label: 'Always' }), '今後も許可（保存）');
  assert.strictEqual(t.choiceLabel({ choiceId: 'x', decision: 'denied', scope: 'once', label: 'Reject' }), '許可しない');
  assert.strictEqual(t.choiceLabel({ choiceId: 'x', decision: 'somethingNew', scope: 'once', label: 'New' }), 'New', '知らない選択肢は元の名前で出す');

  const req = {
    approvalId: 'p1', itemId: 't1', toolName: 'shell', rawArgs: '{}', protectedWrite: false,
    subject: { kind: 'shell', command: 'rm -rf build' },
    availableChoices: [
      { choiceId: 'allow_once', decision: 'approved', scope: 'once', label: 'Allow once' },
      { choiceId: 'reject', decision: 'denied', scope: 'once', label: 'Reject' },
    ],
  };
  const av = t.approvalView(req);
  assert.strictEqual(av.title, 'コマンドを実行しようとしています');
  assert.strictEqual(av.detail, 'rm -rf build');
  assert.deepStrictEqual(av.choices.map((c) => [c.id, c.approve]), [['allow_once', true], ['reject', false]]);
  assert.strictEqual(t.approvalTitle({ subject: { kind: 'fileAccess', access: 'write' } }), 'ファイルを書き換えようとしています');
  assert.strictEqual(t.approvalDetail({ subject: { kind: 'network', host: 'example.com', protocol: 'https', port: 8443 } }), 'https://example.com:8443');
  assert.strictEqual(t.approvalTitle({ toolName: 'mystery', subject: { kind: 'brandNew' } }), '「mystery」を使おうとしています');
  assert.strictEqual(t.approvalDetail({ rawArgs: '{"a":1}', subject: { kind: 'brandNew' } }), '{"a":1}');

  // ---------- 失敗の伝え方 ----------
  assert.ok(t.turnErrorMessage({ kind: 'authRequired', message: 'x', retryable: false }).includes('ログイン'));
  assert.ok(t.turnErrorMessage({ kind: 'stepLimit', message: 'x', retryable: false }).includes('続けて'));
  assert.ok(t.turnErrorMessage({ kind: 'modelError', message: 'x', retryable: true, quota: {} }).includes('利用上限'));
  // 時間がたった会話の続き：前の考えた内容の期限切れ（2026-12-05 に実際に出た文言）
  const expired = 'API error 400 [request_id=a3a7281c]: reasoning `encrypted_content` has expired (invalid_request_error)';
  assert.ok(t.turnErrorMessage({ kind: 'modelError', message: expired, retryable: false }).includes('期限が切れて'));
  assert.ok(t.isExpired({ message: expired }), '期限切れとわかる');
  assert.ok(!t.isExpired({ message: 'API error 500' }), 'ほかのエラーは期限切れにしない');
  assert.strictEqual(t.startProblem({ failure: { kind: 'spawnFailed', error: { code: 'ENOENT' } } }).code, 'noMuse');
  assert.strictEqual(t.startProblem({ failure: { kind: 'hostExited', exit: { kind: 'sdkSurfaceUnavailable', exitCode: 5, stderrTail: [] } } }).code, 'noSdkSurface');
  assert.ok(t.startProblem({ failure: { kind: 'hostExited', exit: { kind: 'configError', exitCode: 3, stderrTail: ['a', 'bad config'] } } }).message.includes('bad config'));
  assert.strictEqual(t.startProblem({ name: 'SchemaCompatibilityError', message: 'x' }).code, 'schema');
  assert.ok(t.exitMessage({ kind: 'crash', exitCode: null, exitSignal: 'SIGKILL', stderrTail: [] }).includes('止まりました'));

  // ---------- 使用状況の形 ----------
  const u = t.shapeUsage({ observedAtMs: 1000, tier: 'pro', window: { resetsAtMs: 5000, usedPercent: 42, windowDurationMins: 300 }, weekly: { resetsAtMs: 9000, usedPercent: 7 } });
  assert.deepStrictEqual(u.rows, [{ label: '5時間ごとの枠', percent: 42, resetsAt: 5000 }, { label: '1週間の枠', percent: 7, resetsAt: 9000 }]);
  assert.strictEqual(u.observedAt, 1000);
  assert.strictEqual(t.shapeUsage({ window: { usedPercent: 3, windowDurationMins: 90, resetsAtMs: 1 } }).rows[0].label, '90分ごとの枠');
  assert.deepStrictEqual(t.shapeUsage(null).rows, []);

  // ---------- 送る前の確かめ（Muse Code は起動しない） ----------
  muse.init(() => {}, { get: () => ({ museDir: '~', museCmd: 'muse' }) as unknown as Settings });
  assert.strictEqual((await muse.send({ text: '   ' })).ok, false, '空の発言は送らない');
  assert.strictEqual(muse.answerApproval('nope', 'allow_once').ok, false, '知らない確認には答えない');
  assert.strictEqual((await muse.answerQuestion('nope', [])).ok, false);

  // ---------- モデルと考える深さ ----------
{
  const row = { modelId: 'muse-spark-1.3', displayLabel: 'Muse Spark', description: null, isDefault: true, isActive: false, providerId: 'meta', profileId: null,
    variants: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultReasoningEffort: 'high', reasoningEffortVariants: [{ tier: 'ultra', description: 'multi-agent' }] };
  const other = { modelId: 'muse-lite', displayLabel: 'Muse Lite', description: 'fast', isDefault: false, isActive: true, providerId: 'meta', profileId: null, variants: 'unknown' };
  const v = t.toModel(row);
  assert.deepStrictEqual([v.id, v.label, v.description, v.isDefault, v.defaultEffort], ['muse-spark-1.3', 'Muse Spark', '', true, 'high']);
  assert.strictEqual(v.efforts.length, 7);
  assert.deepStrictEqual(v.efforts[6], { tier: 'ultra', description: 'multi-agent' });
  assert.deepStrictEqual(t.toModel(other).efforts, [], '深さがわからないモデルは選べる深さなし');
  // 送るときの深さ：そのモデルで選べるものだけ付ける
  assert.strictEqual(t.effortFor([row, other], 'muse-spark-1.3', 'xhigh'), 'xhigh');
  assert.strictEqual(t.effortFor([row, other], 'muse-spark-1.3', 'none'), '', '選べない深さは付けない');
  assert.strictEqual(t.effortFor([row, other], 'muse-lite', 'high'), '', '深さがわからないモデルには付けない');
  assert.strictEqual(t.effortFor([row, other], '', 'low'), '', 'モデルが既定のときは、今のモデル（muse-lite）で確かめる');
  assert.strictEqual(t.effortFor([], '', 'low'), '', '一覧が無ければ付けない');
}
console.log('ok: Muse Codeの会話表示の試験に通りました');
})().catch((e) => { console.error(e); process.exit(1); });
