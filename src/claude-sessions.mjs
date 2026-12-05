// Claude Code の会話の記録（この Mac の ~/.claude などにあるもの）を読む係。
// アカウントごとに CLAUDE_CONFIG_DIR が違うので、しごと机（src/claude.js）から毎回べつのプロセスで呼ぶ。
// 読むだけで、記録は書き換えない。結果は JSON で標準出力に返す。
import { listSessions, getSessionMessages } from '@anthropic-ai/claude-agent-sdk';

const [cmd, a, b] = process.argv.slice(2);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
try {
  let value;
  if (cmd === 'list') {
    // しごと机の Claude 欄や左の欄の読み込み（SDK から動かしたもの）は除き、Codeタブやターミナルで話したものだけ
    value = await listSessions({ limit: 200, includeProgrammatic: false });
  } else if (cmd === 'messages' && UUID.test(a || '')) {
    value = await getSessionMessages(a, b ? { dir: b } : {});
  } else {
    throw new Error('使い方が違います');
  }
  process.stdout.write(JSON.stringify({ ok: true, value }));
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, message: String((e && e.message) || e).slice(0, 300) }));
}
