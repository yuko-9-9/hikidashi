(() => {
  'use strict';
  const desk = window.desk;
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const pad = (n) => String(n).padStart(2, '0');
  const hm = (d) => `${d.getHours()}:${pad(d.getMinutes())}`;
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const DOW = ['日', '月', '火', '水', '木', '金', '土'];
  const isHttps = (u) => typeof u === 'string' && /^https:\/\//.test(u);
  const linkBtn = (label, url, cls = 'item') => {
    const b = el('button', cls, label); b.type = 'button';
    if (isHttps(url)) b.onclick = () => desk.openExternal(url); else b.disabled = true;
    return b;
  };

  let settings = null;
  const state = { events: null, cw: null, notion: null };

  // ---------- Claude のアカウントの見分け（会社＝濃いオレンジ／個人＝紫苑色） ----------
  const KIND_LABEL = { work: '会社', personal: '個人' };
  const profileOf = (id) => (settings && settings.profiles.find((p) => p.id === id)) || null;
  const kindOf = (id) => { const p = profileOf(id); return p && p.kind === 'personal' ? 'personal' : 'work'; };
  function setChip(node, id, text) { const k = kindOf(id); node.className = `acct-chip ${k}`; node.textContent = text(KIND_LABEL[k], profileOf(id)); }
  function applyAccount() {
    const id = settings.activeProfile;
    document.body.dataset.acct = kindOf(id);
    setChip($('#acct-chip'), id, (k) => k);
    setChip($('#claude-acct'), id, (k, p) => `${k}のClaude${p ? `（${p.name}）` : ''}`);
    setChip($('#usage-claude-acct'), id, (k) => k);
    setChip($('#notion-acct'), id, (k, p) => `${k}${p ? `：${p.name}` : ''}`);
    $('#profile').title = `${KIND_LABEL[kindOf(id)]}のアカウント`;
  }

  // ---------- 時計 ----------
  let today = ymd(new Date());
  function tick() {
    const d = new Date();
    $('#day').textContent = `${d.getMonth() + 1}月${d.getDate()}日`;
    $('#dow').textContent = `${DOW[d.getDay()]}曜日`;
    $('#clock').textContent = hm(d);
    if (ymd(d) !== today) { today = ymd(d); loadCalendar(); }
    if (state.events) renderCalendar();
  }

  // 各欄を、トークンで直接読むか、claude.ai のコネクタ経由（Claude）で読むか
  const SECRET = { cal: 'icalUrl', cw: 'chatworkToken', notion: 'notionToken' };
  const viaClaude = (k) => !(settings && settings.secretsSet && settings.secretsSet[SECRET[k]]);
  const isTransient = (r) => r.code === 'network' || !!r.transient;
  const LOADING = 'Claudeで読み込み中…';
  const FAILED = '・更新できませんでした';
  const last = { cal: 0, cw: 0, notion: 0 };          // 最後に読みに行った時刻（Claude経由は、本体が読みに行き始めた時刻）
  const retrySoon = { cal: false, cw: false, notion: false }; // 一時的に読めなかった欄は早めに取り直す

  function stamp(id, r) {
    const s = $(id);
    s.replaceChildren(document.createTextNode(`${hm(new Date((r && r.at) || Date.now()))} 更新`));
    const sec = s.closest('.sec');
    if (r && r.via === 'claude') {
      // どのアカウントの Claude で読んだかを、札と欄の左の線の色で見せる
      const pid = r.profileId || settings.activeProfile;
      const chip = el('span'); setChip(chip, pid, (k) => `${k}のClaude経由`);
      s.append(chip);
      sec.dataset.acct = kindOf(pid);
    } else delete sec.dataset.acct;
    s.title = '';
  }
  // 一時的に読めなかったときは、前回の内容を残したまま、そのことだけ示す
  function stampFail(id, r) {
    const s = $(id);
    if (s.textContent && !s.textContent.endsWith(FAILED)) s.append(document.createTextNode(FAILED));
    s.title = r.message || '';
  }
  // Claude経由は時間がかかるので、読んでいる間は「読み込み中」と出す
  async function fetchPane(k, stampId, call) {
    last[k] = Date.now();
    const s = $(stampId);
    const prev = [...s.childNodes];
    const t = viaClaude(k) ? setTimeout(() => { s.textContent = LOADING; }, 400) : null;
    try {
      const r = await call();
      if (r && r.at) last[k] = r.at;
      retrySoon[k] = !!r && !r.ok && isTransient(r);
      return r;
    } catch (e) {
      return { ok: false, code: 'error', message: String((e && e.message) || e) };
    } finally {
      if (t) clearTimeout(t);
      if (s.textContent === LOADING) s.replaceChildren(...prev);
    }
  }
  function updateCounts() {
    $('#c-cal').textContent = state.events ? state.events.length : '–';
    $('#c-cw').textContent = state.cw ? state.cw.unreadTotal : '–';
    const n = state.notion ? state.notion.reduce((s, x) => s + (x.items ? x.items.length : 0), 0) : 0;
    const c = state.cw ? state.cw.tasks.length : 0;
    $('#c-task').textContent = (state.notion || state.cw) ? n + c : '–';
  }
  function setupNote(box, msg, isErr) {
    const b = el('button', 'btn small', '設定を開く'); b.type = 'button'; b.onclick = openSettings;
    box.replaceChildren(el('p', isErr ? 'note err' : 'note', msg), b);
  }
  function showError(box, r) {
    if (r.code === 'not_configured') setupNote(box, r.message);
    else if (r.code === 'not_logged_in' || r.code === 'no_connector') setupNote(box, r.message, true);
    else box.replaceChildren(el('p', 'note err', r.message));
  }
  // 読めなかったとき：一時的な失敗で前回の内容があれば残す。そうでなければ欄に理由を出す
  function failed(k, stampId, hasState, box, r) {
    if (isTransient(r) && hasState) { stampFail(stampId, r); return false; }
    showError(box, r); $(stampId).textContent = ''; $(stampId).title = '';
    return true;
  }

  // ---------- 予定 ----------
  async function loadCalendar(opts) {
    const r = await fetchPane('cal', '#st-cal', () => desk.data.calendar(opts));
    if (!r.ok) { if (failed('cal', '#st-cal', !!state.events, $('#cal-body'), r)) state.events = null; updateCounts(); return; }
    state.events = r.value.map((e) => ({ ...e, start: new Date(e.start), end: e.end ? new Date(e.end) : null }));
    renderCalendar(); stamp('#st-cal', r); updateCounts();
  }
  function renderCalendar() {
    const box = $('#cal-body');
    if (!state.events.length) { box.replaceChildren(el('p', 'note', '今日の予定はありません。')); return; }
    const now = new Date();
    const ul = el('ul', 'tl');
    let lineDrawn = false;
    for (const ev of state.events) {
      if (!ev.allDay && !lineDrawn && ev.start > now) { const nl = el('li'); nl.append(el('div', 'nowline', `いま ${hm(now)}`)); ul.append(nl); lineDrawn = true; }
      const li = el('li');
      if (!ev.allDay && ev.end && ev.end <= now) li.classList.add('past');
      if (!ev.allDay && ev.end && ev.start <= now && now < ev.end) { li.classList.add('now'); lineDrawn = true; }
      li.append(el('div', 't', ev.allDay ? '終日' : hm(ev.start)));
      const body = el('div', 'ev');
      body.append(el('div', 'title', ev.title));
      const meta = el('div', 'meta');
      if (!ev.allDay && ev.end) meta.append(el('span', null, `〜${hm(ev.end)}`));
      if (ev.location) meta.append(el('span', null, ev.location));
      if (isHttps(ev.join)) meta.append(linkBtn('会議に入る', ev.join, 'linkish'));
      if (meta.childNodes.length) body.append(meta);
      li.append(body); ul.append(li);
    }
    box.replaceChildren(ul);
  }

  // ---------- Chatwork ----------
  async function loadChatwork(opts) {
    const r = await fetchPane('cw', '#st-cw', () => desk.data.chatwork(opts));
    if (!r.ok) {
      if (failed('cw', '#st-cw', !!state.cw, $('#cw-rooms'), r)) { state.cw = null; $('#cw-tasks').replaceChildren(); }
      updateCounts(); return;
    }
    state.cw = r.value; renderChatwork(); stamp('#st-cw', r); updateCounts();
  }
  function renderChatwork() {
    const rooms = $('#cw-rooms');
    if (!state.cw.rooms.length) rooms.replaceChildren(el('p', 'note', '未読はありません。'));
    else {
      const ul = el('ul', 'list');
      for (const r of state.cw.rooms) {
        const li = el('li'); const main = el('div', 'main');
        main.append(linkBtn(r.name || '（名前なし）', `https://www.chatwork.com/#!rid${encodeURIComponent(r.id)}`));
        li.append(main);
        if (r.mention) li.append(el('span', 'pill mention', `To ${r.mention}`));
        li.append(el('span', 'pill', `未読 ${r.unread}`));
        ul.append(li);
      }
      rooms.replaceChildren(ul);
    }
    const tasks = $('#cw-tasks');
    if (!state.cw.tasks.length) { tasks.replaceChildren(el('p', 'note', '未完了のタスクはありません。')); return; }
    const now = Date.now() / 1000;
    const ul = el('ul', 'list');
    for (const t of state.cw.tasks) {
      const li = el('li'); const main = el('div', 'main');
      const body = t.body || '（本文なし）';
      const url = t.roomId ? `https://www.chatwork.com/#!rid${encodeURIComponent(t.roomId)}${t.messageId ? '-' + encodeURIComponent(t.messageId) : ''}` : '';
      main.append(linkBtn(body.length > 70 ? body.slice(0, 70) + '…' : body, url));
      if (t.roomName) main.append(el('div', 'meta', t.roomName));
      li.append(main);
      if (t.limit) { const d = new Date(t.limit * 1000); li.append(el('span', 'due' + (t.limit < now ? ' over' : ''), `${d.getMonth() + 1}/${d.getDate()}`)); }
      ul.append(li);
    }
    tasks.replaceChildren(ul);
  }

  // ---------- Notion ----------
  async function loadNotion(opts) {
    const box = $('#notion-body');
    if (!settings.notionSources.length) { last.notion = Date.now(); state.notion = null; setupNote(box, '設定でタスクリストを追加すると、自分が担当の未完了タスクが出ます。'); $('#st-notion').textContent = ''; updateCounts(); return; }
    const r = await fetchPane('notion', '#st-notion', () => desk.data.notion(opts));
    if (!r.ok) { if (failed('notion', '#st-notion', !!state.notion, box, r)) state.notion = null; updateCounts(); return; }
    state.notion = r.value; renderNotion(); stamp('#st-notion', r); updateCounts();
  }
  function renderNotion() {
    const box = $('#notion-body');
    const frag = document.createDocumentFragment();
    const todayStr = ymd(new Date());
    for (const src of state.notion) {
      if (state.notion.length > 1) frag.append(el('div', 'sub', src.name || 'タスクリスト'));
      if (src.error) { frag.append(el('p', 'note err', src.error)); continue; }
      if (!src.items.length) { frag.append(el('p', 'note', '担当の未完了タスクはありません。')); continue; }
      const ul = el('ul', 'list');
      for (const t of src.items) {
        const li = el('li'); const main = el('div', 'main');
        main.append(linkBtn(t.title, t.url));
        main.append(el('div', 'meta', t.status || 'ステータス未設定'));
        li.append(main);
        if (t.due) { const ds = t.due.slice(0, 10); const [, m, d] = ds.split('-'); li.append(el('span', 'due' + (ds < todayStr ? ' over' : ''), `${Number(m)}/${Number(d)}`)); }
        ul.append(li);
      }
      frag.append(ul);
    }
    box.replaceChildren(frag);
  }

  // force：Claude経由の欄も、覚えている結果を使わずに取り直す（「左の欄を更新」ボタン）
  function loadAll(opts) { loadCalendar(opts); loadChatwork(opts); loadNotion(opts); }

  // ---------- Claude ----------
  let busy = false;
  let bot = null;          // 返事を書いている吹き出し
  let botText = '';
  function contextText() {
    const lines = [`参考：しごと机に出ている今日の情報（${new Date().toLocaleString('ja-JP')}時点）`];
    if (state.events) {
      lines.push('予定：');
      if (!state.events.length) lines.push('- なし');
      for (const ev of state.events) lines.push(`- ${ev.allDay ? '終日' : hm(ev.start) + (ev.end ? '〜' + hm(ev.end) : '')} ${ev.title}`);
    }
    if (state.cw) {
      lines.push('Chatworkの未読：' + (state.cw.rooms.length ? state.cw.rooms.map((r) => `${r.name}（${r.unread}件）`).join('、') : 'なし'));
      lines.push('Chatworkの自分のタスク：');
      if (!state.cw.tasks.length) lines.push('- なし');
      for (const t of state.cw.tasks) lines.push(`- ${t.body.slice(0, 80)}${t.limit ? `（期限 ${new Date(t.limit * 1000).toLocaleDateString('ja-JP')}）` : ''}`);
    }
    if (state.notion) {
      lines.push('Notionの担当タスク：');
      const all = state.notion.flatMap((s) => s.items || []);
      if (!all.length) lines.push('- なし');
      for (const t of all) lines.push(`- ${t.title}（${t.status || '未設定'}${t.due ? '、期日 ' + t.due.slice(0, 10) : ''}）`);
    }
    return lines.length > 1 ? lines.join('\n') : '';
  }

  // Claude の返事は文字として扱い、よく使う書式だけ組み立てる
  function inline(parent, text) {
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0; let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(document.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      parent.append(tok.startsWith('**') ? el('strong', null, tok.slice(2, -2)) : el('code', null, tok.slice(1, -1)));
      last = m.index + tok.length;
    }
    if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
  }
  function renderMd(node, text) {
    node.replaceChildren();
    String(text).split(/```[^\n]*\n?/).forEach((part, i) => {
      if (i % 2 === 1) { const pre = el('pre'); pre.append(el('code', null, part.replace(/\n$/, ''))); node.append(pre); return; }
      let list = null; let para = null;
      for (const raw of part.split('\n')) {
        const line = raw.replace(/\s+$/, '');
        const bullet = line.match(/^\s*(?:[-*・])\s+(.*)$/);
        const num = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
        const head = line.match(/^#{1,6}\s+(.*)$/);
        if (bullet || num) {
          const tag = bullet ? 'ul' : 'ol';
          if (!list || list.tagName.toLowerCase() !== tag) { list = el(tag); node.append(list); }
          const li = el('li'); inline(li, bullet ? bullet[1] : num[2]); list.append(li); para = null; continue;
        }
        list = null;
        if (!line.trim()) { para = null; continue; }
        if (head) { const h = el('div', 'h'); inline(h, head[1]); node.append(h); para = null; continue; }
        if (!para) { para = el('p'); node.append(para); } else para.append(el('br'));
        inline(para, line);
      }
    });
  }
  const chat = () => $('#chat');
  function scrollChat() { const c = chat(); c.scrollTop = c.scrollHeight; }
  function setBusy(b) { busy = b; $('#send').disabled = b || hist.claude.readonly; $('#stop').hidden = !b; }
  function ensureBot() {
    if (!bot) {
      bot = el('div', 'msg bot');
      bot.tools = el('div', 'tools'); bot.tools.hidden = true;
      bot.body = el('div');
      bot.status = el('div', 'status', '考えています…');
      bot.append(bot.tools, bot.body, bot.status);
      chat().append(bot);
    }
    return bot;
  }
  const TOOL_LABEL = { Read: 'ファイルを読む', Glob: 'ファイルを探す', Grep: '中身を探す', WebSearch: 'Web検索', WebFetch: 'Webページを読む', Bash: 'コマンド', Write: 'ファイルを書く', Edit: 'ファイルを直す', TodoWrite: '段取りを整理' };
  const toolLabel = (name) => TOOL_LABEL[name] || (name.startsWith('mcp__') ? name.replace(/^mcp__/, '').replace(/__/, '：') : name);

  async function sendAsk() {
    const box = $('#ask');
    const q = box.value.trim();
    if (!q || busy || hist.claude.readonly) return;
    $('#chat-empty').hidden = true;
    chat().append(el('div', 'msg user', q));
    box.value = ''; autosize();
    bot = null; botText = '';
    ensureBot(); scrollChat();
    setBusy(true);
    const r = await desk.claude.send({ text: q, context: settings.shareCtx ? contextText() : '' });
    if (!r.ok) { bot.status.remove(); bot.append(el('div', 'err', r.message)); setBusy(false); bot = null; }
  }
  desk.claude.onDelta(({ text }) => {
    const b = ensureBot(); if (b.status.isConnected) b.status.remove();
    botText += text; renderMd(b.body, botText); scrollChat();
  });
  desk.claude.onTool(({ name }) => {
    const b = ensureBot(); b.tools.hidden = false;
    b.tools.append(el('span', 'tool-chip', toolLabel(name)));
    if (botText && !botText.endsWith('\n\n')) botText += '\n\n';
  });
  desk.claude.onPermission(({ id, tool, detail }) => {
    const card = el('div', 'ask-card'); card.dataset.id = id;
    card.append(el('div', 'what', `Claudeが「${toolLabel(tool)}」を使おうとしています`));
    if (detail) card.append(el('pre', null, detail));
    const row = el('div', 'row');
    const yes = el('button', 'btn primary', '許可する'); yes.type = 'button';
    const no = el('button', 'btn', '許可しない'); no.type = 'button';
    yes.onclick = () => { desk.claude.answer(id, true); card.replaceChildren(el('div', 'status', `許可しました：${toolLabel(tool)}`)); };
    no.onclick = () => { desk.claude.answer(id, false); card.replaceChildren(el('div', 'status', `許可しませんでした：${toolLabel(tool)}`)); };
    row.append(yes, no); card.append(row);
    chat().append(card); scrollChat(); yes.focus();
  });
  desk.claude.onPermissionClosed(({ id }) => {
    const card = chat().querySelector(`.ask-card[data-id="${CSS.escape(id)}"]`);
    if (card && card.querySelector('button')) card.replaceChildren(el('div', 'status', '取り消されました。'));
  });
  const PROBLEM = {
    authentication_failed: 'このアカウントでログインできていません。設定の「ログイン」から /login してください。',
    oauth_org_not_allowed: 'このアカウントの組織では、ここからClaudeを使えない設定になっています。',
    billing_error: 'プランか支払いの状態のため使えません。claude.aiの設定を確認してください。',
    rate_limit: '利用上限に達しました。時間をおいて送ってください。',
    overloaded: 'Claudeが混み合っています。少し待って送ってください。',
    account_on_hold: 'アカウントが保留中になっています。',
  };
  desk.claude.onProblem(({ code, message, stderr }) => {
    const b = ensureBot(); if (b.status.isConnected) b.status.remove();
    if (code === 'cancelled') { b.append(el('div', 'status', '止めました。')); return; }
    let text = PROBLEM[code] || message || '途中で止まりました。もう一度送ってください。';
    if (/login|log in|authenticat|API key/i.test(`${message || ''} ${stderr || ''}`) && !PROBLEM[code]) text = 'このアカウントでログインできていないようです。設定の「ログイン」から /login してください。';
    b.append(el('div', 'err', text));
    scrollChat();
  });
  desk.claude.onDone(({ ok, subtype }) => {
    const b = ensureBot(); if (b.status.isConnected) b.status.remove();
    if (!ok && subtype && subtype !== 'success') {
      const t = subtype === 'error_max_turns' ? '手順が長くなりすぎたので止まりました。続けるなら「続けて」と送ってください。' : '最後まで答えられませんでした。';
      b.append(el('div', 'err', t));
    }
  });
  desk.claude.onIdle(() => { if (bot && bot.status.isConnected) bot.status.remove(); setBusy(false); bot = null; $('#ask').focus(); });
  desk.claude.onAccount(({ profileId, email, organization, plan }) => {
    if (profileId !== settings.activeProfile) return;
    $('#account-who').textContent = [email, organization, plan].filter(Boolean).join(' / ');
  });
  function autosize() { const t = $('#ask'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 200) + 'px'; }

  // ---------- 端末（Muse Code とログイン） ----------
  const terms = {};
  function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }
  function termTheme() { return { background: cssVar('--term-bg'), foreground: cssVar('--term-fg'), cursor: cssVar('--term-cursor'), selectionBackground: 'rgba(151,177,205,.35)' }; }
  function makeTerm(id) {
    if (terms[id]) return terms[id];
    const t = new window.Terminal({ fontFamily: cssVar('--term-mono'), fontSize: 13, lineHeight: 1.2, cursorBlink: true, theme: termTheme(), scrollback: 5000 });
    const fit = new window.FitAddon.FitAddon();
    t.loadAddon(fit);
    t.open($(`#term-${id}`));
    t.onData((d) => desk.term.write(id, d));
    const refit = () => { try { fit.fit(); desk.term.resize(id, t.cols, t.rows); } catch { /* 非表示中 */ } };
    new ResizeObserver(refit).observe($(`#term-${id}`));
    terms[id] = { t, fit, refit, running: false };
    return terms[id];
  }
  desk.term.onData(({ id, data }) => { if (terms[id]) terms[id].t.write(data); });
  desk.term.onExit(({ id, exitCode }) => {
    if (!terms[id]) return;
    terms[id].running = false;
    terms[id].t.write(`\r\n[終了しました（${exitCode}）]\r\n`);
    if (id === 'muse') museState('停止中', false);
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { for (const x of Object.values(terms)) x.t.options.theme = termTheme(); });

  function museState(text, running) { $('#muse-state').textContent = text; $('#muse-start').disabled = running; $('#muse-stop').disabled = !running; }
  async function startTerm(id, opts) {
    const x = makeTerm(id);
    x.refit();
    const r = await desk.term.start(id, { ...opts, cols: x.t.cols, rows: x.t.rows });
    if (!r.ok) { x.t.write(`\r\n${r.message}\r\n`); return false; }
    x.running = true; x.t.focus();
    return true;
  }
  $('#muse-start').onclick = async () => {
    setMuseView('term');
    selectTab('muse');
    museState('起動中…', true);
    if (await startTerm('muse', { kind: 'muse' })) museState('動いています', true); else museState('停止中', false);
  };
  $('#muse-stop').onclick = () => desk.term.kill('muse');

  async function openLogin(profile) {
    if (terms.login && terms.login.running) { await desk.term.kill('login'); await new Promise((r) => setTimeout(r, 300)); }
    $('#tab-login').hidden = false;
    $('#login-hint').textContent = `「${profile.name}」でログインします。初めてのときは、表示に従って進めるとログインまで終わります（ログイン方法は「Claude account with subscription」、最後の「このフォルダを信頼しますか」は No でOK）。入れ直すときは /login。終わったら「閉じる」。`;
    closeSettings();
    selectTab('login');
    makeTerm('login').t.clear();
    startTerm('login', { kind: 'login', profileId: profile.id });
  }
  $('#login-close').onclick = async () => { await desk.term.kill('login'); $('#tab-login').hidden = true; selectTab('claude'); };

  // ---------- Muse Code（会話の表示。LINE風に、左が Muse Code・右が自分） ----------
  const mchat = () => $('#muse-chat');
  let museBusy = false;
  let museConnected = false;
  let museVer = '';
  let museTyping = null;
  let museNoted = false;
  const museRows = new Map();   // itemId -> 行
  const museEchoes = [];        // 送ったが、まだ Muse Code から戻ってきていない自分の発言
  const MUSE_ST = { inProgress: '実行中', completed: '完了', failed: '失敗', rejected: '許可されませんでした', cancelled: '中止', timedOut: '時間切れ' };

  function museScroll() { const c = mchat(); c.scrollTop = c.scrollHeight; }
  function timeOf(at) { const d = at ? new Date(at) : new Date(); return hm(Number.isNaN(d.getTime()) ? new Date() : d); }
  function lastRow() { const c = mchat(); return c.lastElementChild; }
  function museChatState(text) { $('#muse-chat-state').textContent = text; }
  function museIdleState() { museChatState(museConnected ? `つながっています${museVer ? `（Muse Code ${museVer}）` : ''}` : '未接続'); }
  function setMuseBusy(b) {
    museBusy = b;
    $('#muse-send').disabled = b || hist.muse.readonly;
    $('#muse-halt').hidden = !b;
    if (b) museChatState(museConnected ? '返事を書いています…' : 'Muse Codeを起動しています…'); else museIdleState();
  }
  function museStart(dateIso) {
    $('#muse-empty').hidden = true;
    if (!mchat().querySelector('.line-date')) {
      const d0 = dateIso ? new Date(dateIso) : new Date();
      const d = Number.isNaN(d0.getTime()) ? new Date() : d0;
      mchat().append(el('div', 'line-date', `${d.getMonth() + 1}月${d.getDate()}日（${DOW[d.getDay()]}）`));
    }
  }
  function meRow(text, at) {
    const row = el('div', 'line me');
    row.append(el('span', 'line-time', timeOf(at)), el('div', 'bubble', text));
    return row;
  }
  // Muse Code 側の行。続けて話すときは、LINEのようにアイコンと名前を最初の1回だけ出す
  function themRow(cls) {
    const prev = lastRow();
    const cont = !!(prev && prev.classList.contains('them'));
    const row = el('div', `line them${cls ? ` ${cls}` : ''}${cont ? ' cont' : ''}`);
    const av = el('div', 'avatar', 'M'); av.setAttribute('aria-hidden', 'true');
    const main = el('div', 'line-main');
    if (!cont) main.append(el('div', 'line-name', 'Muse Code'));
    row.append(av, main);
    row.main = main;
    return row;
  }
  // 「入力中…」の吹き出し。返事を待っていて、まだ文字が流れてきていないときだけ出す
  function updateTyping() {
    if (museTyping) { museTyping.remove(); museTyping = null; }
    const last = lastRow();
    const streaming = last && last.classList.contains('them') && last.dataset.live === '1';
    // 許可や質問の答えを待っているあいだは「入力中」を出さない
    const waiting = !!mchat().querySelector('.ask-card:not(.done)');
    if (museBusy) museChatState(waiting ? '許可・答えを待っています' : museConnected ? '返事を書いています…' : 'Muse Codeを起動しています…');
    if (museBusy && !streaming && !waiting) {
      museTyping = themRow('typing');
      const b = el('div', 'bubble dots'); b.setAttribute('aria-label', '返事を書いています');
      b.append(el('i'), el('i'), el('i'));
      museTyping.main.append(b);
      mchat().append(museTyping);
    }
  }
  function addRow(make) {
    if (museTyping) { museTyping.remove(); museTyping = null; }
    museStart();
    const row = make();
    mchat().append(row);
    updateTyping();
    museScroll();
    return row;
  }
  function closeCard(card, text) { card.replaceChildren(el('div', 'status', text)); card.classList.add('done'); updateTyping(); museScroll(); }
  function museErr(text) { addRow(() => { const r = themRow(''); r.main.append(el('div', 'err', text)); return r; }); }
  function museNotice(text) { addRow(() => el('div', 'line-notice', text)); }

  async function sendMuse() {
    const box = $('#muse-ask');
    const q = box.value.trim();
    if (!q || museBusy || hist.muse.readonly) return;
    const row = addRow(() => meRow(q));
    museEchoes.push({ text: q, row });
    box.value = ''; autosizeMuse();
    setMuseBusy(true); updateTyping(); museScroll();
    const r = await desk.muse.send({ text: q });
    if (!r.ok) {
      const i = museEchoes.findIndex((e) => e.row === row);
      if (i >= 0) museEchoes.splice(i, 1);
      setMuseBusy(false); updateTyping();
      museErr(r.message);
    }
  }
  desk.muse.onItem((v) => renderMuseItem(v, false));
  function renderMuseItem(v, replay) {
    let row = museRows.get(v.id);
    if (v.role === 'user') {
      if (row) { row.classList.toggle('retracted', !!v.retracted); return; }
      const i = museEchoes.findIndex((e) => e.text === v.text);
      if (i >= 0) { museRows.set(v.id, museEchoes.splice(i, 1)[0].row); return; }
      museRows.set(v.id, addRow(() => meRow(v.text, v.at))); // ここ以外から送られた発言
      return;
    }
    if (v.role === 'muse') {
      if (!row) {
        row = addRow(() => {
          const r = themRow(v.sub ? 'sub' : '');
          const g = el('div', 'line-row');
          r.bubble = el('div', 'bubble');
          g.append(r.bubble, el('span', 'line-time', timeOf(v.at)));
          r.main.append(g);
          return r;
        });
        museRows.set(v.id, row);
      }
      row.dataset.live = !replay && v.status === 'inProgress' ? '1' : '0';
      renderMd(row.bubble, v.text || '…');
      if (v.cutOff && !row.querySelector('.err')) row.main.append(el('div', 'err', '返事が途中で切れました。'));
      updateTyping(); museScroll();
      return;
    }
    if (v.role === 'tool') {
      if (!row) {
        row = addRow(() => { const r = themRow('tool'); r.info = el('div', 'tool-line'); r.main.append(r.info); return r; });
        museRows.set(v.id, row);
      }
      row.info.replaceChildren(el('span', 'tool-name', v.label));
      if (v.detail) row.info.append(el('span', 'tool-detail', v.detail));
      const st = MUSE_ST[v.status] || v.status;
      if (st) row.info.append(el('span', `tool-st st-${v.status}`, st));
      row.info.title = v.reason || '';
      return;
    }
    if (v.role === 'notice') {
      if (row) row.textContent = v.text; else museRows.set(v.id, addRow(() => el('div', 'line-notice', v.text)));
    }
  }
  desk.muse.onApproval(({ id, title, detail, reason, protectedWrite, choices }) => {
    addRow(() => {
      const r = themRow('ask');
      const card = el('div', 'ask-card'); card.dataset.id = id;
      card.append(el('div', 'what', `Muse Codeが${title}`));
      if (detail) card.append(el('pre', null, detail));
      if (reason) card.append(el('div', 'note', reason));
      if (protectedWrite) card.append(el('div', 'note', '守られているファイルへの書き込みです。'));
      const row = el('div', 'row wrap');
      for (const c of choices) {
        const b = el('button', c.approve ? 'btn primary' : 'btn', c.label); b.type = 'button';
        const tip = [c.raw, c.preview].filter(Boolean).join(' / ');
        if (tip) b.title = tip;
        b.onclick = async () => {
          for (const x of row.querySelectorAll('button')) x.disabled = true;
          const res = await desk.muse.answer(id, c.id);
          closeCard(card, res.ok ? `「${c.label}」を選びました。` : res.message);
        };
        row.append(b);
      }
      card.append(row);
      r.main.append(card);
      return r;
    });
  });
  desk.muse.onApprovalClosed(({ id, decision }) => {
    const card = mchat().querySelector(`.ask-card[data-id="${CSS.escape(id)}"]`);
    if (!card || !card.querySelector('button')) return;
    closeCard(card, /^approved/.test(decision) ? '許可されました。' : decision === 'timedOut' ? '時間切れで取り消されました。' : '取り消されました。');
  });
  desk.muse.onQuestion(({ id, questions }) => {
    addRow(() => {
      const r = themRow('ask');
      const card = el('div', 'ask-card'); card.dataset.qid = id;
      const picks = new Map();
      const frees = new Map();
      for (const q of questions) {
        const box = el('div', 'q');
        if (q.header) box.append(el('div', 'what', q.header));
        box.append(el('div', null, q.question));
        const opts = el('div', 'row wrap');
        picks.set(q.id, new Set());
        for (const o of q.options) {
          const b = el('button', 'btn opt', o.label); b.type = 'button'; b.setAttribute('aria-pressed', 'false');
          if (o.description) b.title = o.description;
          b.onclick = () => {
            const set = picks.get(q.id);
            if (q.mode === 'multiple') { if (set.has(o.label)) set.delete(o.label); else set.add(o.label); } else {
              set.clear(); set.add(o.label);
              for (const x of opts.querySelectorAll('.opt')) x.setAttribute('aria-pressed', 'false');
            }
            b.setAttribute('aria-pressed', String(set.has(o.label)));
          };
          opts.append(b);
        }
        box.append(opts);
        const free = el('input', 'free'); free.type = 'text'; free.placeholder = 'ほかの答え（自由に入力）';
        frees.set(q.id, free);
        box.append(free);
        card.append(box);
      }
      const go = el('button', 'btn primary', '答える'); go.type = 'button';
      go.onclick = async () => {
        const answers = questions.map((q) => {
          const set = [...picks.get(q.id)];
          const ft = frees.get(q.id).value.trim();
          const a = { questionId: q.id };
          if (!set.length) { if (ft) a.freeText = ft; } else {
            if (q.mode === 'multiple') a.selectedLabels = set; else a.selectedLabel = set[0];
            if (ft) a.note = ft;
          }
          return a;
        });
        go.disabled = true;
        const res = await desk.muse.answerQuestion(id, answers);
        if (res.ok) closeCard(card, '答えました。');
        else { go.disabled = false; card.append(el('div', 'err', res.message)); }
      };
      const foot = el('div', 'row'); foot.append(go);
      card.append(foot);
      r.main.append(card);
      return r;
    });
  });
  desk.muse.onQuestionClosed(({ id }) => {
    const card = mchat().querySelector(`.ask-card[data-qid="${CSS.escape(id)}"]`);
    if (card && card.querySelector('button')) closeCard(card, '取り消されました。');
  });
  desk.muse.onDone(({ ok, cancelled, message }) => {
    if (ok) return;
    if (cancelled) museNotice(message); else museErr(message);
  });
  desk.muse.onIdle(() => {
    setMuseBusy(false);
    for (const r of mchat().querySelectorAll('.line[data-live="1"]')) r.dataset.live = '0';
    updateTyping();
    if (museView === 'chat') $('#muse-ask').focus();
  });
  desk.muse.onHost(({ version, sdk, mismatch }) => {
    museConnected = true; museVer = version || '';
    if (museBusy) museChatState('返事を書いています…'); else museIdleState();
    if (mismatch && !museNoted) {
      museNoted = true;
      museNotice(`Muse Code（${version}）と、このアプリの部品（${sdk}）の版が違うため、表示が崩れることがあります。`);
    }
  });
  desk.muse.onEnded(({ message }) => {
    museConnected = false; museVer = '';
    setMuseBusy(false); updateTyping();
    museNotice(message);
  });
  desk.muse.onProblem(({ message }) => museErr(message));
  function autosizeMuse() { const t = $('#muse-ask'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 200) + 'px'; }

  // 会話と端末の切り替え（どちらを見ていたかは、この Mac だけで覚えておく）
  let museView = 'chat';
  try { if (localStorage.getItem('museView') === 'term') museView = 'term'; } catch { /* 覚えられないときは会話 */ }
  function setMuseView(v) {
    museView = v;
    try { localStorage.setItem('museView', v); } catch { /* 覚えられなくても切り替えはする */ }
    $('#muse-view-chat').setAttribute('aria-pressed', String(v === 'chat'));
    $('#muse-view-term').setAttribute('aria-pressed', String(v === 'term'));
    $('#muse-chatview').hidden = v !== 'chat';
    $('#muse-termview').hidden = v !== 'term';
    for (const n of document.querySelectorAll('#p-muse .term-only')) n.hidden = v !== 'term';
    for (const n of document.querySelectorAll('#p-muse .chat-only')) n.hidden = v !== 'chat';
    if (v === 'term' && terms.muse) setTimeout(() => { terms.muse.refit(); terms.muse.t.focus(); }, 0);
    if (v === 'chat') setTimeout(() => $('#muse-ask').focus(), 0);
  }
  $('#muse-view-chat').onclick = () => setMuseView('chat');
  $('#muse-view-term').onclick = () => setMuseView('term');
  $('#muse-send').onclick = sendMuse;
  $('#muse-halt').onclick = () => desk.muse.stop();
  async function museReset() {
    await desk.muse.newChat();
    if (museTyping) { museTyping.remove(); museTyping = null; }
    mchat().replaceChildren($('#muse-empty'));
    $('#muse-empty').hidden = false;
    museRows.clear(); museEchoes.length = 0;
    hist.muse.current = ''; setConvTitle('muse', ''); setReadonly('muse', false);
    setMuseBusy(false);
    $('#muse-ask').focus();
  }
  $('#muse-new').onclick = museReset;
  $('#muse-ask').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendMuse(); } });
  $('#muse-ask').addEventListener('input', autosizeMuse);

  // ---------- 会話の一覧（Claude と Muse Code で共通） ----------
  const hist = {
    claude: { current: '', readonly: false },
    muse: { current: '', readonly: false },
  };
  function whenLabel(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return `今日 ${hm(d)}`;
    const y = new Date(today); y.setDate(today.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return `昨日 ${hm(d)}`;
    return `${d.getFullYear() === today.getFullYear() ? '' : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()}（${DOW[d.getDay()]}）${hm(d)}`;
  }
  function setConvTitle(kind, title) { $(`#${kind}-title`).textContent = title || '新しい会話'; }
  function setReadonly(kind, on) {
    hist[kind].readonly = on;
    const box = kind === 'claude' ? $('#ask') : $('#muse-ask');
    box.disabled = on;
    box.closest('.composer').classList.toggle('readonly', on);
    if (kind === 'claude') $('#send').disabled = on || busy; else $('#muse-send').disabled = on || museBusy;
  }
  function histOpen(kind) {
    $(`#${kind}-hist`).hidden = false;
    $(`#${kind}-hist-btn`).setAttribute('aria-expanded', 'true');
    renderHistList(kind);
  }
  function histClose(kind) {
    $(`#${kind}-hist`).hidden = true;
    $(`#${kind}-hist-btn`).setAttribute('aria-expanded', 'false');
  }
  const EXT_LABEL = { 'claude-code': 'Claude Code', muse: 'Muse Code（端末など）' };
  const histSeq = { claude: 0, muse: 0 };
  // しごと机の記録をすぐに出し、しごと机の外で話した会話（Claude Code・Muse Code の端末など）を読めたら足す
  async function renderHistList(kind) {
    const seq = ++histSeq[kind];
    const own = await desk.history.list(kind);
    drawHistList(kind, own, { loading: true });
    const ext = await desk.history.external(kind).catch(() => ({ ok: false, items: [] }));
    if (seq !== histSeq[kind] || $(`#${kind}-hist`).hidden) return;
    const all = [...own, ...(ext.items || [])].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    drawHistList(kind, all, { error: ext.ok ? '' : ext.message });
  }
  function drawHistList(kind, items, { loading = false, error = '' } = {}) {
    const ul = $(`#${kind}-hist-list`);
    ul.replaceChildren();
    if (loading) ul.append(el('li', 'note hist-loading', kind === 'claude' ? 'Claude Code（Codeタブ・ターミナル）の会話も読み込んでいます…' : 'Muse Code（端末など）の会話も読み込んでいます…'));
    if (error) ul.append(el('li', 'note', error));
    if (!items.length && !loading) { ul.append(el('li', 'note', 'まだ会話がありません。送ると、ここに残ります。')); return; }
    for (const m of items) {
      const li = el('li', `hist-item${m.id === hist[kind].current ? ' on' : ''}`);
      const open = el('button', 'hist-open'); open.type = 'button';
      const when = el('span', 'hist-when', whenLabel(m.updatedAt));
      if (kind === 'claude' && m.profileId) {
        // どのアカウントで話した会話か（線の色と、会社／個人の札）
        const k = kindOf(m.profileId); const pr = profileOf(m.profileId);
        li.dataset.acct = k;
        when.append(el('span', `hist-acct ${k}`, `${KIND_LABEL[k]}${pr ? `：${pr.name}` : ''}`));
      }
      if (m.source) when.append(el('span', 'hist-src', EXT_LABEL[m.source] || m.source));
      open.append(el('span', 'hist-title', m.title), when);
      open.title = m.root ? `${m.title}\n${m.root}` : m.title;
      open.onclick = () => openConversation(kind, m.id);
      if (m.source) { li.append(open); ul.append(li); continue; } // 外の会話は、名前の変更・削除をしない（元の記録はそのまま）
      const acts = el('div', 'hist-acts');
      const ren = el('button', 'btn small', '名前'); ren.type = 'button'; ren.title = '名前を変える';
      ren.onclick = () => startRename(kind, li, m);
      const del = el('button', 'btn small', '削除'); del.type = 'button';
      del.onclick = async () => {
        if (!del.classList.contains('confirm')) {
          del.classList.add('confirm'); del.textContent = '削除する';
          setTimeout(() => { if (del.isConnected) { del.classList.remove('confirm'); del.textContent = '削除'; } }, 4000);
          return;
        }
        await desk.history.remove(m.id);
        if (m.id === hist[kind].current) await (kind === 'claude' ? claudeReset() : museReset());
        renderHistList(kind);
      };
      acts.append(ren, del);
      li.append(open, acts);
      ul.append(li);
    }
  }
  function startRename(kind, li, m) {
    const input = el('input', 'hist-rename'); input.type = 'text'; input.value = m.title; input.maxLength = 80;
    input.setAttribute('aria-label', '会話の名前');
    li.replaceChildren(input);
    input.focus(); input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return; done = true;
      if (save && input.value.trim() && input.value.trim() !== m.title) {
        const r = await desk.history.rename(m.id, input.value);
        if (r.ok && m.id === hist[kind].current) setConvTitle(kind, r.title);
      }
      renderHistList(kind);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
  }
  async function openConversation(kind, id) {
    if (kind === 'claude' ? busy : museBusy) { histNote(kind, '返事の途中なので開けません。止めてから選んでください。'); return; }
    const r = await desk[kind].open(id);
    if (!r.ok) { histNote(kind, r.message); return; }
    if (kind === 'claude') claudeReplay(r.log); else museReplay(r.log);
    hist[kind].current = r.log.id;
    setConvTitle(kind, r.log.title);
    setReadonly(kind, !!r.readonly);
    if (r.note) {
      const n = el('div', 'hist-note', r.note);
      if (kind === 'claude') { chat().append(n); scrollChat(); } else { mchat().append(n); museScroll(); }
    }
    histClose(kind);
    if (!r.readonly) (kind === 'claude' ? $('#ask') : $('#muse-ask')).focus();
  }
  function histNote(kind, text) {
    const ul = $(`#${kind}-hist-list`);
    ul.prepend(el('li', 'err', text));
  }
  // Claude の記録を、吹き出しに並べ直す
  function claudeReplay(log) {
    chat().replaceChildren($('#chat-empty'));
    $('#chat-empty').hidden = true;
    bot = null; botText = '';
    for (const e of log.entries) {
      if (e.role === 'user') chat().append(el('div', 'msg user', e.text || ''));
      else if (e.role === 'assistant') {
        const b = el('div', 'msg bot');
        if (e.tools && e.tools.length) { const t = el('div', 'tools'); for (const n of e.tools) t.append(el('span', 'tool-chip', toolLabel(n))); b.append(t); }
        const body = el('div'); renderMd(body, e.text || ''); b.append(body);
        if (e.error) b.append(el('div', 'err', e.error));
        chat().append(b);
      }
    }
    scrollChat();
  }
  // Muse Code の記録を、LINE風の吹き出しに並べ直す
  function museReplay(log) {
    if (museTyping) { museTyping.remove(); museTyping = null; }
    mchat().replaceChildren($('#muse-empty'));
    museRows.clear(); museEchoes.length = 0;
    museStart(log.createdAt);
    for (const e of log.entries) renderMuseItem(e, true);
    museScroll();
  }
  desk.claude.onHistory(({ id, title }) => { hist.claude.current = id; setConvTitle('claude', title); });
  desk.muse.onHistory(({ id, title }) => { hist.muse.current = id; setConvTitle('muse', title); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    for (const k of ['claude', 'muse']) if (!$(`#${k}-hist`).hidden) histClose(k);
  });
  for (const kind of ['claude', 'muse']) {
    $(`#${kind}-hist-btn`).onclick = () => ($(`#${kind}-hist`).hidden ? histOpen(kind) : histClose(kind));
    $(`#${kind}-hist-close`).onclick = () => histClose(kind);
  }

  // ---------- 使用状況 ----------
  const usageDone = { claude: false, muse: false };
  function resetLabel(ms) {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const sameDay = d.toDateString() === new Date().toDateString();
    const when = sameDay ? hm(d) : `${d.getMonth() + 1}/${d.getDate()}（${DOW[d.getDay()]}）${hm(d)}`;
    const m = Math.round((ms - Date.now()) / 60000);
    let left = '';
    if (m > 0) {
      if (m < 60) left = `あと${m}分`;
      else if (m < 1440) left = `あと${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`;
      else { const h = Math.floor((m % 1440) / 60); left = `あと${Math.floor(m / 1440)}日${h ? `${h}時間` : ''}`; }
    }
    return `${when}にリセット${left ? `（${left}）` : ''}`;
  }
  function stampLabel(ms) { const d = new Date(ms); return Number.isNaN(d.getTime()) ? '' : `${d.toDateString() === new Date().toDateString() ? '' : `${d.getMonth() + 1}/${d.getDate()} `}${hm(d)}`; }
  function usageRow(w) {
    const row = el('div', 'usage-row');
    const top = el('div', 'usage-top');
    top.append(el('span', 'usage-label', w.label), el('span', 'usage-pct', w.percent == null ? '—' : `${w.percent}%使用`));
    const pct = Math.max(0, Math.min(100, Number(w.percent) || 0));
    const meter = el('div', 'meter');
    meter.setAttribute('role', 'progressbar'); meter.setAttribute('aria-valuemin', '0'); meter.setAttribute('aria-valuemax', '100'); meter.setAttribute('aria-valuenow', String(pct));
    meter.setAttribute('aria-label', w.label);
    const fill = el('div', `fill${pct >= 80 ? ' high' : ''}`); fill.style.width = `${pct}%`;
    meter.append(fill);
    row.append(top, meter);
    if (w.resetsAt) row.append(el('div', 'usage-reset', resetLabel(w.resetsAt)));
    return row;
  }
  function renderUsage(box, r) {
    box.replaceChildren();
    if (!r.ok) box.append(el('p', r.info ? 'note' : 'err', r.message));
    if (r.plan) box.append(el('p', 'note', `プラン：${r.plan}`));
    const rows = r.ok ? (r.rows || []) : (r.last ? [r.last] : []);
    if (r.ok && !rows.length) box.append(el('p', 'note', '利用枠の情報はありませんでした。'));
    for (const w of rows) box.append(usageRow(w));
    if (r.ok && r.extra) {
      const ex = r.extra;
      const money = ex.used != null && ex.limit != null ? `（${ex.used} / ${ex.limit}${ex.currency ? ` ${ex.currency}` : ''}）` : '';
      box.append(el('p', 'note', `追加の利用：${ex.percent == null ? '—' : `${ex.percent}%`}${money}`));
    }
    let stamp = '';
    if (r.ok && r.observedAt) stamp = `${stampLabel(r.observedAt)}時点の情報（最新にした時刻：${stampLabel(r.at)}）`;
    else if (r.ok) stamp = `${stampLabel(r.at)}に取得`;
    else if (r.last && r.last.at) stamp = `最後の返事のとき（${stampLabel(r.last.at)}）の情報です`;
    if (stamp) box.append(el('div', 'usage-stamp', stamp));
  }
  async function refreshUsage(kind) {
    const btn = $(`#usage-${kind}-btn`);
    const box = $(`#usage-${kind}`);
    btn.disabled = true; btn.textContent = '取得中…';
    box.replaceChildren(el('p', 'note', kind === 'claude' ? 'Claudeに問い合わせています（数秒〜十数秒）…' : 'Muse Codeに問い合わせています…'));
    let r;
    try { r = await desk[kind].usage(); } catch (e) { r = { ok: false, message: `使用状況を取れませんでした：${e.message}` }; }
    renderUsage(box, r);
    btn.disabled = false; btn.textContent = '最新にする';
    usageDone[kind] = true;
  }
  function usageWho() {
    const p = settings.profiles.find((x) => x.id === settings.activeProfile);
    $('#usage-claude-who').textContent = p ? `（${p.name}）` : '';
  }
  function openUsage() {
    $('#usage-pop').hidden = false;
    $('#usage-btn').setAttribute('aria-expanded', 'true');
    usageWho();
    for (const k of ['claude', 'muse']) if (!usageDone[k]) refreshUsage(k);
  }
  function closeUsage() { $('#usage-pop').hidden = true; $('#usage-btn').setAttribute('aria-expanded', 'false'); }
  $('#usage-btn').onclick = () => ($('#usage-pop').hidden ? openUsage() : closeUsage());
  $('#usage-claude-btn').onclick = () => refreshUsage('claude');
  $('#usage-muse-btn').onclick = () => refreshUsage('muse');
  document.addEventListener('mousedown', (e) => {
    if ($('#usage-pop').hidden) return;
    if (!e.target.closest('#usage-pop') && !e.target.closest('#usage-btn')) closeUsage();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#usage-pop').hidden) closeUsage(); });

  // ---------- しごと机そのもの（開き直して最新にする） ----------
  async function aboutText() {
    const i = await desk.app.info();
    const how = i.launcher ? 'デスクトップのアイコン（しごと机.app）から開いています' : 'ターミナル（npm start）から開いています';
    $('#app-about').textContent = `版 ${i.version}${i.commit ? `（${i.commit}）` : ''}・${how}・フォルダ ${i.root}`;
  }
  async function doRelaunch(out) {
    if (busy || museBusy) { out.textContent = '返事の途中です。止めてから開き直してください。'; out.classList.add('err'); return; }
    out.classList.remove('err');
    out.textContent = '開き直しています…';
    const r = await desk.app.relaunch();
    if (!r.ok) { out.textContent = r.message; out.classList.add('err'); }
  }
  desk.app.onChanged(({ commit, missing }) => {
    $('#update-bar').hidden = false;
    const go = $('#update-go');
    if (missing && missing.length) {
      $('#update-text').textContent = `部品が増えました（${missing.join('、')}）。ターミナルで npm install をしてから開き直してください。`;
      go.disabled = true;
    } else {
      $('#update-text').textContent = `しごと机が更新されました${commit ? `（${commit}）` : ''}。開き直すと反映されます。`;
      go.disabled = false;
    }
  });
  desk.app.onProblem(({ message }) => { $('#update-bar').hidden = false; $('#update-text').textContent = message; $('#update-go').disabled = true; });
  desk.app.onSettings(() => openSettings());
  $('#update-go').onclick = () => doRelaunch($('#update-text'));
  $('#update-later').onclick = () => { $('#update-bar').hidden = true; };
  $('#app-relaunch').onclick = () => doRelaunch($('#res-app'));

  // ---------- タブ ----------
  function selectTab(which) {
    for (const k of ['claude', 'muse', 'login']) {
      $(`#tab-${k}`).setAttribute('aria-selected', String(k === which));
      $(`#p-${k}`).classList.toggle('on', k === which);
    }
    if (which === 'muse' && museView === 'chat') { setTimeout(() => $('#muse-ask').focus(), 0); return; }
    if (terms[which]) setTimeout(() => { terms[which].refit(); terms[which].t.focus(); }, 0);
  }
  $('#tab-claude').onclick = () => selectTab('claude');
  $('#tab-muse').onclick = () => selectTab('muse');
  $('#tab-login').onclick = () => selectTab('login');

  // ---------- 設定 ----------
  function renderProfileSelect() {
    const sel = $('#profile'); sel.replaceChildren();
    for (const p of settings.profiles) { const o = el('option', null, p.name); o.value = p.id; sel.append(o); }
    sel.value = settings.activeProfile;
  }
  $('#profile').onchange = async (e) => {
    settings = await desk.settings.save({ activeProfile: e.target.value });
    $('#account-who').textContent = '';
    // アカウントを替えたら、Claude 欄は新しい会話から。使用状況もそのアカウントで取り直す
    await claudeReset();
    usageDone.claude = false;
    if (!$('#usage-pop').hidden) { usageWho(); refreshUsage('claude'); }
    applyAccount();
    if ($('#drawer').classList.contains('open')) openSettings();
    // 前のアカウントで読んだ中身が混ざらないよう、Claude 経由の欄は空にしてから読み直す
    const p = profileOf(settings.activeProfile);
    const note = `「${p ? p.name : ''}」のClaude経由で読み込み中です…`;
    if (viaClaude('cal')) { state.events = null; $('#cal-body').replaceChildren(el('p', 'note', note)); $('#st-cal').replaceChildren(); }
    if (viaClaude('cw')) { state.cw = null; $('#cw-rooms').replaceChildren(el('p', 'note', note)); $('#cw-tasks').replaceChildren(); $('#st-cw').replaceChildren(); }
    { state.notion = null; // Notion の設定はアカウントごとなので、トークンで読む場合も読み直す
      $('#notion-body').replaceChildren(el('p', 'note', note)); $('#st-notion').replaceChildren(); }
    for (const sec of document.querySelectorAll('.rail .sec')) delete sec.dataset.acct;
    updateCounts();
    loadAll();
  };
  function renderProfiles() {
    const ul = $('#profiles'); ul.replaceChildren();
    for (const p of settings.profiles) {
      const li = el('li');
      const name = el('span', 'name', p.name);
      name.append(el('span', 'sub2', p.configDir ? `ログイン情報：${p.configDir}` : 'ログイン情報：ふだんのClaude Codeと共通'));
      const login = el('button', 'btn small', 'ログイン'); login.type = 'button'; login.onclick = () => openLogin(p);
      const pick = el('span', 'kind-pick'); pick.setAttribute('role', 'group'); pick.setAttribute('aria-label', `${p.name}の種類`);
      for (const k of ['work', 'personal']) {
        const b = el('button', k, KIND_LABEL[k]); b.type = 'button'; b.setAttribute('aria-pressed', String(kindOf(p.id) === k));
        b.onclick = async () => {
          settings = await desk.settings.save({ profiles: settings.profiles.map((x) => (x.id === p.id ? { ...x, kind: k } : x)) });
          renderProfiles(); applyAccount();
          for (const id of ['#st-cal', '#st-cw', '#st-notion']) { const c = $(id).querySelector('.acct-chip'); if (c) { const pid = settings.activeProfile; setChip(c, pid, (kk) => `${kk}のClaude経由`); $(id).closest('.sec').dataset.acct = kindOf(pid); } }
        };
        pick.append(b);
      }
      li.append(name, pick, login);
      if (p.id !== 'default') {
        const rm = el('button', 'btn small', '外す'); rm.type = 'button';
        rm.onclick = async () => { settings = await desk.settings.save({ profiles: settings.profiles.filter((x) => x.id !== p.id) }); renderProfiles(); renderProfileSelect(); };
        li.append(rm);
      }
      ul.append(li);
    }
  }
  $('#profile-add').onclick = async () => {
    const name = $('#profile-name').value.trim();
    if (!name) return;
    const id = `p${Date.now().toString(36)}`;
    const profiles = [...settings.profiles, { id, name, configDir: `~/.claude-shigoto-${id}`, kind: 'personal' }];
    settings = await desk.settings.save({ profiles });
    $('#profile-name').value = '';
    renderProfiles(); renderProfileSelect();
  };

  function renderSecrets() {
    for (const n of ['icalUrl', 'chatworkToken', 'notionToken']) {
      const set = settings.secretsSet[n];
      $(`#sec-${n}`).placeholder = set ? '設定済み（変えるときだけ入れて保存）' : ($(`#sec-${n}`).dataset.ph || '');
    }
  }
  for (const b of document.querySelectorAll('[data-secret]')) {
    const name = b.dataset.secret;
    const input = $(`#sec-${name}`); input.dataset.ph = input.placeholder;
    b.onclick = async () => {
      const out = $(`#res-${name}`);
      const r = await desk.settings.setSecret(name, input.value);
      if (!r.ok) { out.textContent = r.message; out.className = 'result err'; return; }
      settings = r.value; input.value = '';
      out.textContent = settings.secretsSet[name] ? '保存しました。' : '消しました。'; out.className = 'result';
      renderSecrets(); loadAll();
    };
  }

  function renderSources() {
    const ul = $('#srcs'); ul.replaceChildren();
    if (!settings.notionSources.length) { ul.append(el('li', null, 'まだありません。')); return; }
    for (const s of settings.notionSources) {
      const li = el('li'); li.append(el('span', 'name', s.name || s.id));
      const rm = el('button', 'btn small', '外す'); rm.type = 'button';
      rm.onclick = async () => { settings = await desk.settings.save({ notionSources: settings.notionSources.filter((x) => x.id !== s.id) }); renderSources(); loadNotion(); };
      li.append(rm); ul.append(li);
    }
  }
  $('#src-add').onclick = async () => {
    const out = $('#res-src');
    const v = $('#src-input').value.trim(); if (!v) return;
    out.textContent = viaClaude('notion') ? 'Claude経由で確認しています（1分ほどかかることがあります）…' : '確認しています…'; out.className = 'result';
    const r = await desk.notion.describeSource(v);
    if (!r.ok) { out.textContent = r.message; out.className = 'result err'; return; }
    if (!settings.notionSources.some((s) => s.id === r.value.id)) settings = await desk.settings.save({ notionSources: [...settings.notionSources, r.value] });
    $('#src-input').value = ''; out.textContent = `「${r.value.name}」を追加しました。`;
    renderSources(); loadNotion();
  };
  $('#notion-find').onclick = async () => {
    const out = $('#res-notion-user');
    const email = $('#notion-email').value.trim(); if (!email) return;
    out.textContent = viaClaude('notion') ? 'Claude経由で探しています（1分ほどかかることがあります）…' : '探しています…'; out.className = 'result';
    const r = await desk.notion.findUser(email);
    if (!r.ok) { out.textContent = r.message; out.className = 'result err'; return; }
    settings = await desk.settings.save({ notionUserId: r.value.id, notionUserName: r.value.name });
    $('#notion-user').value = r.value.id;
    out.textContent = `担当者を「${r.value.name || email}」にしました。`;
    loadNotion();
  };
  $('#notion-user').onchange = async (e) => { settings = await desk.settings.save({ notionUserId: e.target.value.trim(), notionUserName: '' }); loadNotion(); };
  $('#np-save').onclick = async () => {
    settings = await desk.settings.save({ notionProps: { assignee: $('#np-assignee').value, status: $('#np-status').value, done: $('#np-done').value, due: $('#np-due').value } });
    loadNotion();
  };
  $('#claude-dir').onchange = async (e) => { settings = await desk.settings.save({ claudeDir: e.target.value }); };
  $('#muse-save').onclick = async () => {
    settings = await desk.settings.save({ museDir: $('#muse-dir').value, museCmd: $('#muse-cmd').value });
    $('#muse-where').textContent = settings.museDir;
    $('#res-muse').textContent = '保存しました。次に起動するときから使います。';
  };

  function openSettings() {
    $('#claude-dir').value = settings.claudeDir;
    $('#notion-user').value = settings.notionUserId;
    $('#np-assignee').value = settings.notionProps.assignee;
    $('#np-status').value = settings.notionProps.status;
    $('#np-done').value = settings.notionProps.done;
    $('#np-due').value = settings.notionProps.due;
    $('#muse-dir').value = settings.museDir;
    $('#muse-cmd').value = settings.museCmd;
    renderProfiles(); renderSecrets(); renderSources(); aboutText();
    $('#drawer').classList.add('open'); $('#drawer-bg').classList.add('open'); $('#drawer').setAttribute('aria-hidden', 'false');
  }
  function closeSettings() { $('#drawer').classList.remove('open'); $('#drawer-bg').classList.remove('open'); $('#drawer').setAttribute('aria-hidden', 'true'); }
  $('#open-settings').onclick = openSettings;
  $('#close-settings').onclick = closeSettings;
  $('#drawer-bg').onclick = closeSettings;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#drawer').classList.contains('open')) closeSettings(); });

  // ---------- その他の操作 ----------
  $('#send').onclick = sendAsk;
  $('#stop').onclick = () => desk.claude.stop();
  async function claudeReset() {
    await desk.claude.newChat();
    chat().replaceChildren($('#chat-empty')); $('#chat-empty').hidden = false; bot = null; botText = '';
    hist.claude.current = ''; setConvTitle('claude', ''); setReadonly('claude', false);
  }
  $('#new-chat').onclick = claudeReset;
  $('#ask').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendAsk(); } });
  $('#ask').addEventListener('input', autosize);
  $('#share-ctx').onchange = async (e) => { settings = await desk.settings.save({ shareCtx: e.target.checked }); };
  $('#reload').onclick = () => loadAll({ force: true });

  // ---------- 起動 ----------
  (async () => {
    settings = await desk.settings.get();
    $('#share-ctx').checked = !!settings.shareCtx;
    $('#muse-where').textContent = settings.museDir;
    setMuseView(museView);
    applyAccount();
    renderProfileSelect();
    tick(); setInterval(tick, 30000);
    const firstNote = 'Claude経由で読み込み中です（1〜2分かかることがあります）…';
    if (viaClaude('cal')) $('#cal-body').replaceChildren(el('p', 'note', firstNote));
    if (viaClaude('cw')) { $('#cw-rooms').replaceChildren(el('p', 'note', firstNote)); $('#cw-tasks').replaceChildren(); }
    if (viaClaude('notion') && settings.notionSources.length) $('#notion-body').replaceChildren(el('p', 'note', firstNote));
    loadAll();
    // 自動更新：トークンで直接読む欄は 予定5分・Chatwork 2分・Notion 10分、Claude経由の欄は30分ごと
    // （Claude経由で一時的に読めなかったときは5分後。画面が隠れているときは止める）
    const EVERY = { cal: 5, cw: 2, notion: 10 };
    const LOAD = { cal: loadCalendar, cw: loadChatwork, notion: loadNotion };
    const period = (k) => (viaClaude(k) ? (retrySoon[k] ? 5 : 30) : EVERY[k]) * 60000;
    setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      for (const k of Object.keys(LOAD)) if (Date.now() - last[k] >= period(k)) LOAD[k]();
    }, 30000);
    // 画面に戻ったとき：トークンの欄は読み直す。Claude経由の欄は30分以内なら覚えている結果を使う
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadAll(); });
  })();
})();
