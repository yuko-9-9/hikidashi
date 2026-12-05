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
    s.textContent = `${hm(new Date((r && r.at) || Date.now()))} 更新${r && r.via === 'claude' ? '（Claude経由）' : ''}`;
    s.title = '';
  }
  // 一時的に読めなかったときは、前回の内容を残したまま、そのことだけ示す
  function stampFail(id, r) {
    const s = $(id);
    if (s.textContent && !s.textContent.endsWith(FAILED)) s.textContent += FAILED;
    s.title = r.message || '';
  }
  // Claude経由は時間がかかるので、読んでいる間は「読み込み中」と出す
  async function fetchPane(k, stampId, call) {
    last[k] = Date.now();
    const s = $(stampId);
    const prev = s.textContent;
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
      if (s.textContent === LOADING) s.textContent = prev;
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

  // force：Claude経由の欄も、覚えている結果を使わずに取り直す（「読み込み直す」ボタン）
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
  function setBusy(b) { busy = b; $('#send').disabled = b; $('#stop').hidden = !b; }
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
    if (!q || busy) return;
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
  function termTheme() { return { background: cssVar('--term-bg'), foreground: cssVar('--term-fg'), cursor: cssVar('--term-cursor'), selectionBackground: 'rgba(141,187,145,.35)' }; }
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
    selectTab('muse');
    museState('起動中…', true);
    if (await startTerm('muse', { kind: 'muse' })) museState('動いています', true); else museState('停止中', false);
  };
  $('#muse-stop').onclick = () => desk.term.kill('muse');

  async function openLogin(profile) {
    if (terms.login && terms.login.running) { await desk.term.kill('login'); await new Promise((r) => setTimeout(r, 300)); }
    $('#tab-login').hidden = false;
    $('#login-hint').textContent = `「${profile.name}」でログインします。下の端末で /login と入力して、表示に従ってください。終わったら /exit で閉じます。`;
    closeSettings();
    selectTab('login');
    makeTerm('login').t.clear();
    startTerm('login', { kind: 'login', profileId: profile.id });
  }
  $('#login-close').onclick = async () => { await desk.term.kill('login'); $('#tab-login').hidden = true; selectTab('claude'); };

  // ---------- タブ ----------
  function selectTab(which) {
    for (const k of ['claude', 'muse', 'login']) {
      $(`#tab-${k}`).setAttribute('aria-selected', String(k === which));
      $(`#p-${k}`).classList.toggle('on', k === which);
    }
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
  };
  function renderProfiles() {
    const ul = $('#profiles'); ul.replaceChildren();
    for (const p of settings.profiles) {
      const li = el('li');
      const name = el('span', 'name', p.name);
      name.append(el('span', 'sub2', p.configDir ? `ログイン情報：${p.configDir}` : 'ログイン情報：ふだんのClaude Codeと共通'));
      const login = el('button', 'btn small', 'ログイン'); login.type = 'button'; login.onclick = () => openLogin(p);
      li.append(name, login);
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
    const profiles = [...settings.profiles, { id, name, configDir: `~/.claude-shigoto-${id}` }];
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
    renderProfiles(); renderSecrets(); renderSources();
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
  $('#new-chat').onclick = async () => {
    await desk.claude.newChat();
    chat().replaceChildren($('#chat-empty')); $('#chat-empty').hidden = false; bot = null; botText = '';
  };
  $('#ask').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendAsk(); } });
  $('#ask').addEventListener('input', autosize);
  $('#share-ctx').onchange = async (e) => { settings = await desk.settings.save({ shareCtx: e.target.checked }); };
  $('#reload').onclick = () => loadAll({ force: true });

  // ---------- 起動 ----------
  (async () => {
    settings = await desk.settings.get();
    $('#share-ctx').checked = !!settings.shareCtx;
    $('#muse-where').textContent = settings.museDir;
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
