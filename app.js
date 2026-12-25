/* ============================================================
   쏘님 비서실 · SSONIM AI OFFICE — app.js
   - 실시간 연동 모드: firebase-config.js(databaseURL) 설정 시 Firebase RTDB
   - 미리보기 모드: 설정이 비어 있으면 localStorage로 동일하게 동작
   ============================================================ */
(function () {
  'use strict';

  /* ---------------------------------------------------------
     1. 상수 · 기본 데이터
     --------------------------------------------------------- */
  // 2026-12-25 제미나이 제외 → 6명 체제(겨울 캐릭터 512×512 JPG) — 현황판 카드 · 채팅 말풍선 · 체험단 카드 · 화자/필터 칩에 함께 쓴다
  const AGENTS = [
    { id: 'pickle', name: '피클', img: 'assets/characters/pickle-winter.jpg', tone: 'mint',
      role: '팀장 · 카톡1 위시 삭제 · 개인 비서' },
    { id: 'ruby', name: '루비', img: 'assets/characters/ruby-winter.jpg', tone: 'coral',
      role: 'SNS 제작 담당 · 카톡2 위시 삭제' },
    { id: 'sapphire', name: '사파이어', img: 'assets/characters/sapphire-winter.jpg', tone: 'lavender',
      role: 'SNS 제작 담당' },
    { id: 'muse1', name: '뮤즈1', img: 'assets/characters/muse1-winter.jpg', tone: 'peach',
      role: '카톡1 체험단 신청 · 리뷰 플레이스 신청' },
    { id: 'muse2', name: '뮤즈2', img: 'assets/characters/muse2-winter.jpg', tone: 'sky',
      role: '카톡2 체험단 신청 · 블로그 관리' },
    { id: 'claude', name: '클로드', img: 'assets/characters/claude-winter.jpg', tone: 'rose',
      role: '정기 확인·협업' }
  ];
  const AGENT_MAP = {};
  AGENTS.forEach(function (a) { AGENT_MAP[a.id] = a; });

  // 2026-12-25 제미나이 제외: 현황판·화자 선택 칩(AGENTS)에서는 빠졌지만
  // 이미 Firebase office/messages에 쌓인 과거 기록이 깨지지 않도록 화자 표시용으로만 남긴다.
  const RETIRED_AGENTS = {
    gemini: { id: 'gemini', name: '제미나이', img: 'assets/characters/gemini-winter.jpg', tone: 'lemon',
      role: '정기 확인·협업' }
  };

  function findAgentByName(name) {
    for (let i = 0; i < AGENTS.length; i++) if (AGENTS[i].name === name) return AGENTS[i];
    const retiredIds = Object.keys(RETIRED_AGENTS);
    for (let i = 0; i < retiredIds.length; i++) {
      if (RETIRED_AGENTS[retiredIds[i]].name === name) return RETIRED_AGENTS[retiredIds[i]];
    }
    return null;
  }

  const OWNER = { id: 'owner', name: '대표(쏘님)', role: '대표 · 쏘님', tone: 'owner' };
  const SPEAKERS = [OWNER].concat(AGENTS);

  // 근무 상태는 '매일 아침 6시(한국 시간) 기준'으로 자동 판정한다 (클릭해서 바꾸지 않음)
  const AUTO_STATUS = {
    working: { label: '일하는 중' },
    break: { label: '휴식 중' }
  };
  const CYCLE_HOUR = 6;                        // Asia/Seoul 기준 아침 6시
  const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;

  // 오피스방 기록은 📝 블로그 / 📸 인스타 로 나눠서 보여준다.
  // Firebase에는 channel: "blog" | "insta" | "etc" 로 저장하고, 세부 채널은 channelDetail(예: 네이버 블로그)에 둔다.
  const SNS_CHANNEL_GROUPS = [
    { id: 'blog', emoji: '📝', label: '블로그', cls: 'ch-blog', chipCls: 'chip-blog',
      details: ['네이버 블로그', '티스토리 블로그', '블로그'] },
    { id: 'insta', emoji: '📸', label: '인스타', cls: 'ch-insta', chipCls: 'chip-insta',
      details: ['인스타 릴스', '인스타 카드뉴스', '인스타 피드'] },
    { id: 'etc', emoji: '📦', label: '기타', cls: 'ch-etc', chipCls: 'chip-etc',
      details: ['유튜브 쇼츠', '기타'] }
  ];
  // @edpapa0804는 @ 핸들일 때만 인스타로 본다 — blog.naver.com/edpapa0804 같은 블로그 주소 오분류 방지
  const SNS_INSTA_RE = /인스타|인스타그램|릴스|reels?|카드뉴스|ssososose|@edpapa0804|instagram/i;
  const SNS_BLOG_RE = /블로그|blog|네이버|naver|티스토리|tistory/i;
  const SNS_STATUS = ['제작 예정', '제작 중', 'QA 진행', '발행 완료', '업로드 완료'];

  const CAMP_OWNERS = ['피클', '루비', '뮤즈1', '뮤즈2'];
  const CAMP_OWNER_ID = { '피클': 'pickle', '루비': 'ruby', '뮤즈1': 'muse1', '뮤즈2': 'muse2', '제미나이': 'gemini', '클로드': 'claude' };
  const CAMP_CHANNEL = { '피클': '카톡1', '루비': '카톡2', '뮤즈1': '카톡1', '뮤즈2': '카톡2' };
  const CAMP_FILTERS = ['전체'].concat(CAMP_OWNERS);
  const COUNT_WINDOW_MS = 24 * 60 * 60 * 1000;   // 보고·발표 시점부터 1일(24시간)만 카운팅

  const QUICK_PHRASES = ['오늘 할 일 완료!', '체험단 신청 완료 🎁', '인수인계 확인 ✨'];

  const LS_KEY = 'ssonim-office-preview-v1';
  const LS_CFG_KEY = 'ssonim-firebase-config';
  const FB_APP_NAME = 'ssonim';

  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  /* ---------------------------------------------------------
     2. 상태
     --------------------------------------------------------- */
  const state = {
    mode: 'preview',          // 'preview' | 'live'
    databaseURL: '',
    messages: [],
    sns: [],
    campaigns: [],
    agents: {},               // 단체채팅방 메시지로 자동 계산 (working | break)
    cycleStart: 0,            // 가장 최근에 지난 아침 6시 (한국 시간)
    activeTab: 'chat',
    campaignFilter: '전체',
    snsFilter: 'all',         // 'all' | 'blog' | 'insta' | 'etc'
    speaker: 'owner',
    priceEditId: null,        // 가격 입력 중인 당첨 레코드 id
    priceEditValue: ''
  };

  let db = null;
  let toastTimer = null;
  let apiTexts = {};
  const messageTsCache = {};

  /* ---------------------------------------------------------
     3. 유틸
     --------------------------------------------------------- */
  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function toLocalDateStr(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseDateStr(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || ''));
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
  }

  function normalizeTs(v) {
    let n = Number(v);
    if (!isFinite(n) || n <= 0) return Date.now();
    if (n < 1e12) n = n * 1000; // 초 단위로 들어온 경우 보정
    return n;
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    let h = d.getHours();
    const mm = pad2(d.getMinutes());
    const ap = h < 12 ? '오전' : '오후';
    h = h % 12;
    if (h === 0) h = 12;
    return ap + ' ' + h + ':' + mm;
  }

  function dayKeyOf(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
  }

  function fmtDayDivider(ts) {
    const d = new Date(ts);
    const now = new Date();
    const base = (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
    if (toLocalDateStr(d) === toLocalDateStr(now)) return '오늘 · ' + base;
    const y = d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '년 ' : '';
    return y + base + ' (' + WEEKDAYS[d.getDay()] + ')';
  }

  function fmtRecordDate(dateStr) {
    const d = parseDateStr(dateStr);
    if (!d) return String(dateStr || '');
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + '(' + WEEKDAYS[d.getDay()] + ')';
  }

  /* --- 근무 사이클(매일 아침 6시 · 한국 시간) --- */
  function kstParts(ms) {
    // UTC 필드를 그대로 읽으면 한국 시간이 된다
    const d = new Date(Number(ms) + KST_OFFSET_MS);
    return {
      y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(),
      h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(),
      w: d.getUTCDay()
    };
  }

  // 가장 최근에 지난 '아침 6시'(한국 시간) 시각
  function cycleStartAt(nowMs) {
    const now = Number(nowMs) || Date.now();
    const p = kstParts(now);
    let start = Date.UTC(p.y, p.m, p.d, CYCLE_HOUR, 0, 0) - KST_OFFSET_MS;
    if (start > now) start -= DAY_MS;
    return start;
  }

  function fmtCycleLabel(ms) {
    const p = kstParts(ms);
    return (p.m + 1) + '/' + p.d + ' ' + pad2(p.h) + ':' + pad2(p.mi);
  }

  /* --- 체험단 레코드 유틸 (위시 삭제 / 체험단 보고 / 당첨) --- */
  function toCount(v) {
    const n = Number(v);
    return isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  // 당첨 가격(원). 비었거나 0 이하면 0(미입력)으로 본다.
  function toPrice(v) {
    if (v === null || v === undefined || typeof v === 'boolean') return 0;
    const digits = String(v).replace(/[^0-9]/g, '');
    const n = parseInt(digits, 10);
    return isFinite(n) && n > 0 ? n : 0;
  }

  function fmtWon(v) {
    const n = toPrice(v);
    try { return n.toLocaleString('ko-KR') + '원'; } catch (e) { return n + '원'; }
  }

  function ownerFromAny(v) {
    const raw = String(v || '').trim();
    if (!raw) return '';
    const lower = raw.toLowerCase();
    const byId = { pickle: '피클', ruby: '루비', sapphire: '사파이어', muse1: '뮤즈1', muse2: '뮤즈2', gemini: '제미나이', claude: '클로드' };
    if (byId[lower]) return byId[lower];
    for (let i = 0; i < CAMP_OWNERS.length; i++) {
      if (CAMP_OWNERS[i] === raw) return raw;
    }
    return raw;
  }

  function kindOf(raw) {
    const kind = String((raw && raw.kind) || '');
    if (kind === 'wish' || kind === 'campaign') return kind;
    const type = String((raw && raw.type) || '');
    if (type.indexOf('위시') !== -1) return 'wish';
    return 'campaign';
  }

  function hasCounts(r) {
    if (!r) return false;
    if (r.kind === 'wish') return (r.deletedCount + r.remainingCount) > 0;
    return (r.appliedCount + r.pendingCount + r.failedCount) > 0;
  }

  function normalizeCampaignRecord(raw) {
    const r = Object.assign({}, raw || {});
    const kind = kindOf(r);
    const owner = ownerFromAny(r.owner);
    const ts = normalizeTs(r.ts);

    let until = Number(r.countedUntil);
    if (!isFinite(until) || until <= 0) until = 0;
    else if (until < 1e12) until = until * 1000;

    let winTitle = String(r.winTitle || r.win || '').trim();
    const countsHere = toCount(r.deletedCount) + toCount(r.remainingCount) + toCount(r.appliedCount) + toCount(r.pendingCount) + toCount(r.failedCount);
    const status = String(r.status || '');
    if (!winTitle && kind === 'campaign' && countsHere === 0 && (status.indexOf('선정') !== -1 || status.indexOf('당첨') !== -1)) {
      winTitle = String(r.title || '').trim();   // 예전 구조의 '선정' 기록 호환
    }

    return {
      id: String(r.id || ''),
      owner: owner,
      ownerId: String(r.ownerId || CAMP_OWNER_ID[owner] || ''),
      kind: kind,
      type: String(r.type || ((CAMP_CHANNEL[owner] || '카톡') + (kind === 'wish' ? ' 위시 삭제' : ' 체험단'))),
      title: String(r.title || '').trim(),
      note: String(r.note || '').trim(),
      date: String(r.date || toLocalDateStr(new Date(ts))),
      ts: ts,
      countedUntil: until || (ts + COUNT_WINDOW_MS),
      deletedCount: toCount(r.deletedCount),
      remainingCount: toCount(r.remainingCount),
      appliedCount: toCount(r.appliedCount),
      pendingCount: toCount(r.pendingCount),
      failedCount: toCount(r.failedCount),
      winTitle: winTitle,
      deadline: String(r.deadline || '').trim(),
      price: toPrice(r.price),
      completed: r.completed === true,
      completedAt: r.completedAt ? normalizeTs(r.completedAt) : 0,
      reportId: String(r.reportId || ''),
      example: r.example === true
    };
  }

  // 외부 AI가 보내는 저장용 페이로드 (화면 내부 계산값은 저장하지 않음)
  function campaignPayload(r) {
    const out = {
      kind: r.kind,
      owner: r.owner,
      ownerId: r.ownerId,
      type: r.type,
      title: r.title || '',
      note: r.note || '',
      date: r.date,
      ts: r.ts,
      example: !!r.example
    };
    if (r.kind === 'wish') {
      out.deletedCount = toCount(r.deletedCount);
      out.remainingCount = toCount(r.remainingCount);
    } else {
      out.appliedCount = toCount(r.appliedCount);
      out.pendingCount = toCount(r.pendingCount);
      out.failedCount = toCount(r.failedCount);
    }
    if (r.winTitle) {
      out.winTitle = r.winTitle;
      if (r.deadline) out.deadline = String(r.deadline).trim();
      if (toPrice(r.price)) out.price = toPrice(r.price);
      out.completed = !!r.completed;
      if (r.completedAt) out.completedAt = r.completedAt;
    }
    if (r.reportId) out.reportId = r.reportId;
    if (r.legacyCountedUntil) out.countedUntil = r.legacyCountedUntil;
    return out;
  }

  function countEndsAt(r) { return Number(r.countedUntil) || (Number(r.ts) + COUNT_WINDOW_MS); }

  function isCounting(r, now) {
    return hasCounts(r) && (now || Date.now()) < countEndsAt(r);
  }

  function hoursLeftText(r, now) {
    const left = countEndsAt(r) - (now || Date.now());
    if (left <= 0) return '1일 경과';
    const hours = Math.ceil(left / (60 * 60 * 1000));
    if (hours >= 1) return hours + '시간 남음';
    return Math.max(1, Math.ceil(left / (60 * 1000))) + '분 남음';
  }

  /* --- 당첨 마감일 · D-day ---------------------------------------------
     마감일은 deadline 필드("2027-01-02", "1/2")를 우선 쓰고, 없으면
     note·title 문구에서 "리뷰 1/2까지", "~12/20", "12/25 마감" 같은
     표현을 읽어낸다. "발표 12/16"처럼 발표일만 있는 날짜는 마감일로 보지 않는다. */
  function seoulTodayParts() {
    let y, m, d;
    try {
      const p = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(new Date()).split('-');
      y = Number(p[0]); m = Number(p[1]); d = Number(p[2]);
    } catch (e) {
      const now = new Date();
      y = now.getFullYear(); m = now.getMonth() + 1; d = now.getDate();
    }
    return { y: y, m: m, d: d };
  }

  function dayIndex(y, m, d) { return Math.floor(Date.UTC(y, m - 1, d) / 86400000); }

  function isRealDate(y, m, d) {
    if (!(y > 1900 && y < 2200) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  // 연도가 없는 M/D는 서울 기준 오늘에서 가장 가까운 쪽(지난 6개월 ~ 앞으로)으로 맞춘다.
  function guessYear(m, d) {
    const t = seoulTodayParts();
    let y = t.y;
    if (dayIndex(y, m, d) - dayIndex(t.y, t.m, t.d) < -180) y = t.y + 1;
    else if (dayIndex(y, m, d) - dayIndex(t.y, t.m, t.d) > 300) y = t.y - 1;
    return y;
  }

  // 문자열 하나("2027-01-02", "1/2", "12월 25일", "2027.1.2까지") → { y, m, d }
  function parseDeadlineText(raw) {
    const text = String(raw || '').trim();
    if (!text) return null;
    let mm = text.match(/(\d{4})\s*[.\-\/년]\s*(\d{1,2})\s*[.\-\/월]\s*(\d{1,2})/);
    if (mm) {
      const y = Number(mm[1]), m = Number(mm[2]), d = Number(mm[3]);
      if (isRealDate(y, m, d)) return { y: y, m: m, d: d };
    }
    mm = text.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
    if (mm) {
      const m = Number(mm[1]), d = Number(mm[2]);
      const y = guessYear(m, d);
      if (isRealDate(y, m, d)) return { y: y, m: m, d: d };
    }
    mm = text.match(/(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*일?/);
    if (mm) {
      const m = Number(mm[1]), d = Number(mm[2]);
      const y = guessYear(m, d);
      if (isRealDate(y, m, d)) return { y: y, m: m, d: d };
    }
    return null;
  }

  const WIN_DATE_RE = /(\d{4})\s*[.\-\/년]\s*(\d{1,2})\s*[.\-\/월]\s*(\d{1,2})|(\d{1,2})\s*월\s*(\d{1,2})\s*일|(\d{1,2})\s*[\/.]\s*(\d{1,2})\s*일?/g;
  const WIN_DUE_WORDS = /리뷰|작성|업로드|마감|까지|기한|제출|방문|인증|후기|게시|~|∼/;
  const WIN_ANNOUNCE_WORDS = /발표|선정|당첨|신청|채팅방|보고|오후|오전|접수|모집/;

  function textDatesOf(text) {
    const out = [];
    WIN_DATE_RE.lastIndex = 0;
    let m;
    while ((m = WIN_DATE_RE.exec(text)) !== null) {
      let y, mo, da;
      if (m[1]) { y = Number(m[1]); mo = Number(m[2]); da = Number(m[3]); }
      else if (m[4]) { mo = Number(m[4]); da = Number(m[5]); y = guessYear(mo, da); }
      else { mo = Number(m[6]); da = Number(m[7]); y = guessYear(mo, da); }
      if (isRealDate(y, mo, da)) out.push({ y: y, m: mo, d: da, at: m.index });
    }
    return out;
  }

  function extractWinDeadline(rec) {
    if (!rec) return null;
    const text = [rec.note, rec.winTitle, rec.title]
      .map(function (s) { return String(s || '').trim(); })
      .filter(Boolean).join(' · ');
    if (!text) return null;

    // 문장 조각(·, 쉼표, 줄바꿈 등) 단위로 나눠 "발표 12/16"과 "리뷰 1/2까지"를 구분한다.
    const chunks = text.split(/[·|,;→]+|\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
    const dueCands = [];
    const plainCands = [];
    let all = [];

    chunks.forEach(function (chunk, order) {
      const dates = textDatesOf(chunk);
      if (!dates.length) return;
      const isDue = WIN_DUE_WORDS.test(chunk);
      const isAnnounce = WIN_ANNOUNCE_WORDS.test(chunk);
      if (isDue) dueCands.push(dates[dates.length - 1]);   // "발표 12/16 리뷰 1/2까지"면 뒤 날짜
      else if (!isAnnounce) plainCands.push({ date: dates[dates.length - 1], order: order });
      dates.forEach(function (dt) { all.push({ date: dt, order: order }); });
    });

    if (dueCands.length) {
      // 마감일이 여럿이면 가장 급한(가장 이른) 날짜를 대표로 보여 준다.
      return dueCands.reduce(function (a, b) { return dayIndex(a.y, a.m, a.d) <= dayIndex(b.y, b.m, b.d) ? a : b; });
    }
    // 마감 문구가 없을 때: 날짜가 둘 이상이고 앞이 발표일이면 두 번째 날짜를 마감일로 본다.
    if (all.length >= 2) {
      const last = all[all.length - 1];
      const lastChunk = chunks[last.order] || '';
      if (!WIN_ANNOUNCE_WORDS.test(lastChunk)) return last.date;
    }
    if (all.length === 1 && plainCands.length === 1 && plainCands[0].order === all[0].order) {
      // "12/20"처럼 날짜만 덩그러니 있는 경우는 마감일로 단정하지 않는다.
      return null;
    }
    return null;
  }

  // 레코드의 마감일 — deadline 필드가 있으면 그것을, 없으면 문구에서 읽는다.
  function winDeadlineOf(rec) {
    if (!rec) return null;
    return parseDeadlineText(rec.deadline) || extractWinDeadline(rec);
  }

  // 마감 배지에 쓸 문구와 색조 (오늘 날짜는 서울 기준)
  function winDday(rec) {
    const dl = winDeadlineOf(rec);
    if (!dl) return { diff: null, label: '📅 마감일 미정', tone: 'none', ymd: '' };
    const t = seoulTodayParts();
    const diff = dayIndex(dl.y, dl.m, dl.d) - dayIndex(t.y, t.m, t.d);
    const md = dl.m + '/' + dl.d;
    const wk = WEEKDAYS[new Date(Date.UTC(dl.y, dl.m - 1, dl.d)).getUTCDay()];
    let label, tone;
    if (diff < 0) {
      label = '⚠️ 마감 D+' + Math.abs(diff) + ' (' + md + ')';
      tone = 'over';
    } else if (diff === 0) {
      label = '🚨 오늘 마감 (' + md + ')';
      tone = 'today';
    } else if (diff <= 3) {
      label = '🔥 D-' + diff + ' · ' + md + '(' + wk + ')까지';
      tone = 'soon';
    } else {
      label = '⏰ ' + md + '(' + wk + ')까지 (D-' + diff + ')';
      tone = 'later';
    }
    return { diff: diff, label: label, tone: tone, ymd: dl.y + '-' + pad2(dl.m) + '-' + pad2(dl.d) };
  }

  function winDeadlineBadge(rec) {
    const info = winDday(rec);
    const badge = el('span', 'win-deadline tone-' + info.tone, info.label);
    badge.title = info.diff === null
      ? '마감일이 아직 기록되지 않았어요'
      : '마감일 ' + info.ymd + (info.diff < 0 ? ' · 이미 지났어요' : info.diff === 0 ? ' · 오늘까지예요' : ' · ' + info.diff + '일 남았어요');
    return badge;
  }

  // 미완료 당첨: 마감일 가까운 순(지난·오늘 포함) → 마감일 미정은 맨 아래, 같은 날이면 최신 ts 순
  function sortOpenWins(list) {
    return list.slice().sort(function (a, b) {
      const ka = winDday(a).diff;
      const kb = winDday(b).diff;
      const va = ka === null ? Number.MAX_SAFE_INTEGER : ka;
      const vb = kb === null ? Number.MAX_SAFE_INTEGER : kb;
      if (va !== vb) return va - vb;
      return (Number(b.ts) || 0) - (Number(a.ts) || 0);
    });
  }

  function snapToArray(val) {
    if (!val) return [];
    if (Array.isArray(val)) return val.filter(function (x) { return x && typeof x === 'object'; });
    if (typeof val !== 'object') return [];
    return Object.keys(val).map(function (k) {
      const item = val[k];
      if (item && typeof item === 'object') return Object.assign({ id: k }, item);
      return { id: k, value: item };
    });
  }

  /* --- 블로그 / 인스타 채널 판별 · 업로드 완료 상태 --- */
  function snsGroupMeta(id) {
    for (let i = 0; i < SNS_CHANNEL_GROUPS.length; i++) {
      if (SNS_CHANNEL_GROUPS[i].id === id) return SNS_CHANNEL_GROUPS[i];
    }
    return SNS_CHANNEL_GROUPS[2];
  }

  // channel이 'blog'/'insta'/'etc'면 그대로 쓰고,
  // 예전 기록처럼 한국어 채널명(또는 제목·메모)만 있으면 문구로 블로그/인스타를 판별한다.
  function snsGroupOf(rec) {
    const r = rec || {};
    const raw = String(r.channel || '').trim();
    const low = raw.toLowerCase();
    if (low === 'blog' || low === 'insta' || low === 'etc') return low;

    const chBag = raw + ' ' + String(r.channelDetail || '');
    if (SNS_INSTA_RE.test(chBag)) return 'insta';
    if (SNS_BLOG_RE.test(chBag)) return 'blog';

    const bag = String(r.title || '') + ' ' + String(r.note || '') + ' ' + String(r.status || '');
    if (SNS_INSTA_RE.test(bag)) return 'insta';
    if (SNS_BLOG_RE.test(bag)) return 'blog';
    return 'etc';
  }

  function snsDetailOf(rec) {
    const r = rec || {};
    const meta = snsGroupMeta(snsGroupOf(r));
    let detail = String(r.channelDetail || '').trim();
    if (!detail) {
      const raw = String(r.channel || '').trim();
      if (raw && raw.toLowerCase() !== meta.id) detail = raw;
    }
    return (detail && detail !== meta.label) ? detail : '';
  }

  function isSnsUploaded(rec) {
    if (!rec) return false;
    if (rec.uploaded === true || rec.uploaded === 'true' || rec.uploaded === 1) return true;
    if (rec.uploaded === false || rec.uploaded === 'false' || rec.uploaded === 0) return false;
    return Number(rec.uploadedAt) > 0;
  }

  function snsCounts() {
    const out = { all: state.sns.length, blog: 0, insta: 0, etc: 0, uploaded: 0 };
    state.sns.forEach(function (r) {
      const g = snsGroupOf(r);
      out[g] = (out[g] || 0) + 1;
      if (isSnsUploaded(r)) out.uploaded += 1;
    });
    return out;
  }

  function snsUploadedAtText(rec) {
    const ts = Number(rec && rec.uploadedAt) || 0;
    if (!ts) return '';
    const ms = normalizeTs(ts);
    return fmtRecordDate(toLocalDateStr(new Date(ms))) + ' ' + fmtTime(ms);
  }

  function showToast(msg) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2400);
  }

  /* ---------------------------------------------------------
     4. 시드 데이터 (미리보기 / 빈 실시간 DB 최초 1회)
     --------------------------------------------------------- */
  function seedSns() {
    return [
      {
        id: 'seed-sns-1', seedId: '20261217-blog',
        date: '2026-12-17', channel: 'blog', channelDetail: '네이버 블로그',
        title: '2027년 연말정산 달라진 점 | 초등 학원비·카드공제·보육수당',
        status: '제작 예정', note: '주제 확정 · 제작 예정', ts: 1765860000000
      },
      {
        id: 'seed-sns-2', seedId: '20261216-reels',
        date: '2026-12-16', channel: 'insta', channelDetail: '인스타 릴스',
        title: '이번 주말 눈썰매장, 절반은 안 열어요',
        status: '업로드 완료', note: 'v2 QA 통과 · @ssososose 업로드 완료',
        uploaded: true, ts: 1765856400000
      },
      {
        id: 'seed-sns-3', seedId: '20261215-naver',
        date: '2026-12-15', channel: 'blog', channelDetail: '네이버 블로그',
        title: '서울광장 스케이트장 개장 | 1,000원 예약 꿀팁',
        status: '발행 완료', note: '발행 완료', ts: 1765852800000
      }
    ];
  }

  function seedCampaigns() {
    const H = 60 * 60 * 1000;
    const now = Date.now();
    const today = toLocalDateStr(new Date(now));
    return [
      {
        id: 'seed-camp-wish-pickle', seedId: 'pickle-wish', kind: 'wish',
        owner: '피클', ownerId: 'pickle', type: '카톡1 위시 삭제',
        deletedCount: 12, remainingCount: 3,
        title: '[카톡1 위시 삭제] 삭제 12건 · 잔여 3건',
        date: today, note: '피클이 카톡1 위시 삭제를 보고하면 이 형식으로 쌓여요.',
        example: true, ts: now - 2 * H
      },
      {
        id: 'seed-camp-wish-ruby', seedId: 'ruby-wish', kind: 'wish',
        owner: '루비', ownerId: 'ruby', type: '카톡2 위시 삭제',
        deletedCount: 8, remainingCount: 5,
        title: '[카톡2 위시 삭제] 삭제 8건 · 잔여 5건',
        date: today, note: '루비가 카톡2 위시 삭제를 보고하면 이 형식으로 쌓여요.',
        example: true, ts: now - 5 * H
      },
      {
        id: 'seed-camp-report-muse1', seedId: 'muse1-campaign', kind: 'campaign',
        owner: '뮤즈1', ownerId: 'muse1', type: '카톡1 체험단',
        appliedCount: 5, pendingCount: 3, failedCount: 2,
        title: '[카톡1 체험단] 신청 5건 · 발표대기 3건 · 미당첨 2건',
        date: today, note: '뮤즈1이 카톡1 체험단 결과를 보고하면 이 형식으로 쌓여요.',
        example: true, ts: now - 3 * H
      },
      {
        id: 'seed-camp-win-muse1', seedId: 'muse1-win', kind: 'campaign',
        owner: '뮤즈1', ownerId: 'muse1', type: '카톡1 체험단',
        winTitle: '동네 베이커리 브런치 세트 2인',
        title: '🏆 동네 베이커리 브런치 세트 2인', completed: false,
        deadline: toLocalDateStr(new Date(now + 2 * 24 * H)),
        date: today, note: '리뷰 마감이 이틀 남은 예시예요.', reportId: 'seed-camp-report-muse1',
        example: true, ts: now - 3 * H
      },
      {
        id: 'seed-camp-report-muse2', seedId: 'muse2-campaign', kind: 'campaign',
        owner: '뮤즈2', ownerId: 'muse2', type: '카톡2 체험단',
        appliedCount: 4, pendingCount: 1, failedCount: 1,
        title: '[카톡2 체험단] 신청 4건 · 발표대기 1건 · 미당첨 1건',
        date: toLocalDateStr(new Date(now - 26 * H)),
        note: '보고한 지 24시간이 지나면 이렇게 집계에서 빠지고 기록만 남아요.',
        example: true, ts: now - 26 * H
      },
      {
        id: 'seed-camp-win-muse2', seedId: 'muse2-win', kind: 'campaign',
        owner: '뮤즈2', ownerId: 'muse2', type: '카톡2 체험단',
        winTitle: '키즈 워터파크 2인권',
        title: '🏆 키즈 워터파크 2인권', completed: true, completedAt: now - 20 * H,
        deadline: toLocalDateStr(new Date(now - 3 * 24 * H)),
        date: toLocalDateStr(new Date(now - 30 * H)), note: '', reportId: 'seed-camp-report-muse2',
        example: true, ts: now - 30 * H
      }
    ];
  }

  function seedMessages() {
    const t = function (h, m) { return new Date(2026, 11, 16, h, m, 0).getTime(); };
    return [
      { id: 'seed-msg-1', speaker: 'ruby', name: '루비', role: AGENT_MAP.ruby.role,
        text: '인스타 릴스 「이번 주말 눈썰매장, 절반은 안 열어요」 v2 QA 통과했어요! @ssososose 업로드까지 완료 ✅', ts: t(14, 20) },
      { id: 'seed-msg-2', speaker: 'sapphire', name: '사파이어', role: AGENT_MAP.sapphire.role,
        text: '네이버 블로그 「서울광장 스케이트장 개장 | 1,000원 예약 꿀팁」 발행본 최종 확인했어요 🛼', ts: t(14, 22) },
      { id: 'seed-msg-3', speaker: 'pickle', name: '피클', role: AGENT_MAP.pickle.role,
        text: '내일(12/17 목) 블로그 주제 확정! 「2027년 연말정산 달라진 점 | 초등 학원비·카드공제·보육수당」 제작 들어갑니다 📝', ts: t(14, 25) },
      { id: 'seed-msg-4', speaker: 'muse1', name: '뮤즈1', role: AGENT_MAP.muse1.role,
        text: '카톡1 체험단 신청 건 확인했어요. 선정되면 바로 공유할게요 🎁', ts: t(14, 31) },
      { id: 'seed-msg-5', speaker: 'muse2', name: '뮤즈2', role: AGENT_MAP.muse2.role,
        text: '카톡2 체험단 리뷰 작성 중이에요. 블로그 관리도 이어서 할게요 💙', ts: t(14, 33) },
      { id: 'seed-msg-6', speaker: 'owner', name: OWNER.name, role: OWNER.role,
        text: '다들 오늘도 고생 많았어요! 내일 연말정산 블로그 기대할게요 ✨', ts: t(14, 40) }
    ];
  }

  /* ---------------------------------------------------------
     5. 미리보기 모드 (localStorage)
     --------------------------------------------------------- */
  function previewSave() {
    if (state.mode !== 'preview') return;
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({
        messages: state.messages,
        sns: state.sns,
        campaigns: state.campaigns
      }));
    } catch (e) { /* 저장 공간을 못 쓰는 환경이면 메모리 상태만 유지 */ }
  }

  function loadPreviewState() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { saved = null; }

    if (saved && typeof saved === 'object') {
      state.messages = Array.isArray(saved.messages) ? saved.messages : seedMessages();
      state.sns = Array.isArray(saved.sns) ? saved.sns : seedSns();
      state.campaigns = Array.isArray(saved.campaigns)
        ? saved.campaigns.map(normalizeCampaignRecord)
        : seedCampaigns().map(normalizeCampaignRecord);
    } else {
      state.messages = seedMessages();
      state.sns = seedSns();
      state.campaigns = seedCampaigns().map(normalizeCampaignRecord);
      previewSave();
    }
    refreshAgentStatuses();
  }

  async function enterPreviewMode() {
    if (db) {
      try { await firebase.app(FB_APP_NAME).delete(); } catch (e) { /* 이미 삭제됨 */ }
      db = null;
    }
    state.mode = 'preview';
    state.databaseURL = '';
    loadPreviewState();
    renderAll();
  }

  /* ---------------------------------------------------------
     6. 실시간 연동 모드 (Firebase Realtime Database)
     --------------------------------------------------------- */
  function isValidConfig(cfg) {
    return !!(cfg && typeof cfg === 'object' && typeof cfg.databaseURL === 'string' && /^https?:\/\//i.test(cfg.databaseURL.trim()));
  }

  function registerConfiguredFirebase() {
    const fromFile = window.SSONIM_FIREBASE_CONFIG;
    if (isValidConfig(fromFile)) return normalizeCfg(fromFile);
    try {
      const saved = JSON.parse(localStorage.getItem(LS_CFG_KEY) || 'null');
      if (isValidConfig(saved)) return normalizeCfg(saved);
    } catch (e) { /* ignore */ }
    return null;
  }

  function normalizeCfg(cfg) {
    const out = Object.assign({}, cfg);
    out.databaseURL = String(out.databaseURL || '').trim().replace(/\/+$/, '');
    return out;
  }

  // ts가 없는 메시지(다른 AI가 ts 없이 보낸 경우)도 순서를 지키며 시각을 정해 둔다
  function normalizeMessages(rawList) {
    const items = (rawList || []).map(function (m) {
      const id = m.id || uid('m');
      let ts = 0;
      if (Number(m.ts) > 0) ts = normalizeTs(m.ts);
      else if (messageTsCache[id]) ts = messageTsCache[id];
      return {
        id: id,
        speaker: m.speaker || '',
        name: m.name || '',
        role: m.role || '',
        text: String(m.text !== undefined ? m.text : (m.message || '')).trim(),
        ts: ts
      };
    });

    // ts가 없으면 가까운 옆 메시지 시각으로 보정 (없을 때만 현재 시각)
    for (let i = 0; i < items.length; i++) {
      if (items[i].ts) continue;
      let near = 0;
      for (let j = i + 1; j < items.length && !near; j++) near = items[j].ts || 0;
      for (let j = i - 1; j >= 0 && !near; j--) near = items[j].ts || 0;
      items[i].ts = near || Date.now();
      messageTsCache[items[i].id] = items[i].ts;
    }

    return items.filter(function (m) { return m.text; });
  }

  /* --- 자동 근무 상태: cycleStart(아침 6시) 이후 보고가 있으면 '휴식 중' --- */
  function reportedSince(startMs) {
    const seen = {};
    state.messages.forEach(function (m) {
      if (!AGENT_MAP[m.speaker]) return;              // 대표(owner)·외부 화자는 제외
      if (Number(m.ts) >= startMs) seen[m.speaker] = true;
    });
    return seen;
  }

  function lastReportAt(agentId, startMs) {
    let last = 0;
    state.messages.forEach(function (m) {
      if (m.speaker !== agentId) return;
      const ts = Number(m.ts) || 0;
      if (ts >= startMs && ts > last) last = ts;
    });
    return last;
  }

  function computeStatuses(nowMs) {
    const start = cycleStartAt(nowMs);
    const seen = reportedSince(start);
    const out = {};
    AGENTS.forEach(function (a) { out[a.id] = seen[a.id] ? 'break' : 'working'; });
    return out;
  }

  function refreshAgentStatuses(nowMs) {
    state.cycleStart = cycleStartAt(nowMs);
    state.agents = computeStatuses(nowMs);
    renderAgents();
    renderStats();
    renderHeader();
  }

  function bindLiveListeners() {
    db.ref('office/messages').on('value', function (snap) {
      state.messages = normalizeMessages(snapToArray(snap.val()).filter(function (m) { return m && m.example !== true; }));
      renderMessages();
      refreshAgentStatuses();
      renderTabsCounts();
    });

    // 예시(example: true) 샘플 레코드는 화면에 보여 주지 않는다. (빈 DB에 샘플을 다시 써 넣지도 않음)
    db.ref('office/sns').on('value', function (snap) {
      state.sns = snapToArray(snap.val())
        .filter(function (r) { return r && r.example !== true; })
        .map(function (r) {
          return Object.assign({}, r, { ts: normalizeTs(r.ts) });
        });
      renderSns(); renderStats(); renderTabsCounts();
    });

    db.ref('office/campaigns').on('value', function (snap) {
      state.campaigns = snapToArray(snap.val())
        .filter(function (r) { return r && r.example !== true; })
        .map(normalizeCampaignRecord);
      renderCampaigns(); renderStats(); renderTabsCounts();
    });

    // 근무 상태는 더 이상 저장값을 읽지 않는다 (매일 아침 6시 기준 자동 계산)
    db.ref('office/agents').on('value', function () {
      refreshAgentStatuses();
    });
  }

  async function startLive(cfg) {
    if (!window.firebase || typeof firebase.initializeApp !== 'function') {
      throw new Error('Firebase SDK를 불러오지 못했어요. 인터넷 연결을 확인한 뒤 새로고침해 주세요.');
    }
    if (!isValidConfig(cfg)) throw new Error('databaseURL이 있는 Firebase 웹 설정이 필요해요.');

    if (firebase.apps.some(function (a) { return a.name === FB_APP_NAME; })) {
      try { await firebase.app(FB_APP_NAME).delete(); } catch (e) { /* ignore */ }
    }

    const app = firebase.initializeApp(cfg, FB_APP_NAME);
    const database = firebase.database(app);

    // 읽기 권한·주소 확인 (한 번 읽어서 성공해야 실시간 모드로 전환)
    try {
      await database.ref('office/meta').once('value');
    } catch (err) {
      try { await app.delete(); } catch (e2) { /* ignore */ }
      throw err;
    }

    db = database;
    state.mode = 'live';
    state.databaseURL = cfg.databaseURL;
    state.agents = {};
    state.messages = [];
    state.sns = [];
    state.campaigns = [];
    bindLiveListeners();
    renderAll();
    return true;
  }

  /* ---------------------------------------------------------
     7. 데이터 쓰기
     --------------------------------------------------------- */
  function addMessage(text) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    const sp = state.speaker === 'owner' ? OWNER : (AGENT_MAP[state.speaker] || OWNER);
    const payload = { speaker: sp.id, name: sp.name, role: sp.role, text: clean, ts: Date.now() };

    if (state.mode === 'live' && db) {
      db.ref('office/messages').push(payload).catch(function (err) {
        showToast('메시지를 저장하지 못했어요: ' + friendlyError(err));
      });
    } else {
      state.messages.push(Object.assign({ id: uid('m') }, payload));
      previewSave();
      renderMessages();
      renderStats();
      renderTabsCounts();
    }
    return true;
  }

  function addSns(rec) {
    const group = snsGroupOf(rec);
    const uploaded = isSnsUploaded(rec);
    const payload = Object.assign({}, rec, {
      channel: group,
      uploaded: uploaded,
      ts: Date.now()
    });
    if (!payload.channelDetail) {
      const raw = String(rec.channel || '').trim();
      if (raw && raw.toLowerCase() !== group) payload.channelDetail = raw;
    }
    if (!uploaded) delete payload.uploadedAt;

    if (state.mode === 'live' && db) {
      db.ref('office/sns').push(payload).catch(function (err) {
        showToast('SNS 기록을 저장하지 못했어요: ' + friendlyError(err));
      });
    } else {
      state.sns.push(Object.assign({ id: uid('sns') }, payload));
      previewSave();
      renderSns();
      renderStats();
      renderTabsCounts();
    }
    showToast('SNS 기록을 추가했어요 ✨');
  }

  // 대표님 '업로드 완료' 표시 → Firebase office/sns/{id} 에 uploaded · uploadedAt 저장 (다른 기기·미니앱과 실시간 공유)
  function setSnsUploaded(id, uploaded) {
    const rec = state.sns.find(function (r) { return r.id === id; });
    if (!rec) return;
    const when = uploaded ? Date.now() : 0;
    const before = { uploaded: rec.uploaded, uploadedAt: rec.uploadedAt };

    rec.uploaded = !!uploaded;
    rec.uploadedAt = when;
    renderSns();
    renderStats();
    renderTabsCounts();

    if (state.mode === 'live' && db) {
      db.ref('office/sns/' + id).update({ uploaded: !!uploaded, uploadedAt: when })
        .then(function () {
          showToast(uploaded ? '업로드 완료로 표시했어요 ✅ 모든 기기에 반영돼요' : '업로드 완료를 취소했어요');
        })
        .catch(function (err) {
          rec.uploaded = before.uploaded;
          rec.uploadedAt = before.uploadedAt;
          renderSns();
          renderStats();
          renderTabsCounts();
          showToast('업로드 상태를 저장하지 못했어요: ' + friendlyError(err));
        });
    } else {
      previewSave();
      showToast(uploaded ? '업로드 완료로 표시했어요 ✅' : '업로드 완료를 취소했어요');
    }
  }

  // 보고 1건 + 당첨 N건을 각각 레코드로 저장 (당첨은 campaigns/{id}/completed 로 완료 관리)
  function addCampaignReports(list) {
    const recs = (list || []).map(function (r) {
      return normalizeCampaignRecord(Object.assign({}, r, { example: false, ts: r.ts || Date.now() }));
    });
    if (!recs.length) return;

    if (state.mode === 'live' && db) {
      const countRec = recs.filter(function (r) { return !r.winTitle; })[0];
      let countId = '';
      if (countRec) {
        const ref = db.ref('office/campaigns').push(campaignPayload(countRec));
        countId = ref.key || '';
      }
      recs.filter(function (r) { return !!r.winTitle; }).forEach(function (r) {
        const payload = campaignPayload(r);
        if (countId) payload.reportId = countId;
        db.ref('office/campaigns').push(payload).catch(function (err) {
          showToast('당첨 내용을 저장하지 못했어요: ' + friendlyError(err));
        });
      });
    } else {
      let countId = '';
      recs.forEach(function (r) {
        if (!r.winTitle && !countId) countId = uid('camp');
        const rec = Object.assign({}, r, { id: r.winTitle ? uid('win') : (countId || uid('camp')) });
        if (r.winTitle && countId) rec.reportId = countId;
        state.campaigns.push(rec);
      });
      previewSave();
      renderCampaigns();
      renderStats();
      renderTabsCounts();
    }

    const wins = recs.filter(function (r) { return !!r.winTitle; }).length;
    showToast(wins ? '체험단 보고와 당첨 ' + wins + '건을 등록했어요 🎁' : '체험단 보고를 등록했어요 🎁');
  }

  // 당첨 '완료' 토글 → Firebase office/campaigns/{id}/completed 즉시 저장
  function setWinCompleted(id, completed) {
    const rec = state.campaigns.find(function (c) { return c.id === id; });
    if (!rec) return;
    const when = completed ? Date.now() : 0;

    rec.completed = !!completed;
    rec.completedAt = when;
    renderCampaigns();
    renderStats();
    renderTabsCounts();

    if (state.mode === 'live' && db) {
      db.ref('office/campaigns/' + id).update({ completed: !!completed, completedAt: when })
        .then(function () {
          showToast(completed ? '완료로 표시했어요 ✅ 모든 기기에 동기화됐어요' : '완료를 취소했어요');
        })
        .catch(function (err) {
          showToast('완료 상태를 저장하지 못했어요: ' + friendlyError(err));
        });
    } else {
      previewSave();
      showToast(completed ? '완료로 표시했어요 ✅' : '완료를 취소했어요');
    }
  }

  // 당첨 '가격 입력/수정' → Firebase office/campaigns/{id} 의 price 숫자 저장 (0이면 필드 삭제)
  function setWinPrice(id, price) {
    const rec = state.campaigns.find(function (c) { return c.id === id; });
    if (!rec) return;
    const next = toPrice(price);
    const before = rec.price;

    state.priceEditId = null;
    state.priceEditValue = '';
    rec.price = next;
    renderCampaigns();
    renderStats();
    renderTabsCounts();

    if (state.mode === 'live' && db) {
      const patch = { price: next ? next : null };
      db.ref('office/campaigns/' + id).update(patch)
        .then(function () {
          showToast(next ? '가격을 ' + fmtWon(next) + '으로 저장했어요 💰' : '가격을 비워 두었어요');
        })
        .catch(function (err) {
          rec.price = before;
          renderCampaigns();
          renderStats();
          renderTabsCounts();
          showToast('가격을 저장하지 못했어요: ' + friendlyError(err));
        });
    } else {
      previewSave();
      showToast(next ? '가격을 ' + fmtWon(next) + '으로 저장했어요 💰' : '가격을 비워 두었어요');
    }
  }

  /* ---------------------------------------------------------
     8. 렌더링
     --------------------------------------------------------- */
  function renderAll(nowMs) {
    state.cycleStart = cycleStartAt(nowMs);
    state.agents = computeStatuses(nowMs);
    renderHeader();
    renderAgents();
    renderStats();
    renderTabsCounts();
    renderMessages();
    renderSns();
    renderCampaigns();
    renderSpeakerChips();
    renderCycleChip();
    switchTab(state.activeTab);
  }

  function workingCount() {
    return AGENTS.filter(function (a) { return state.agents[a.id] !== 'break'; }).length;
  }

  function restingCount() { return AGENTS.length - workingCount(); }

  function renderHeader() {
    $('workBadgeText').textContent = '일하는 중 ' + workingCount() + '명 · 대표 쏘님 + AI 비서실';
    const dot = document.querySelector('#workBadge .dot');
    if (dot) {
      dot.classList.toggle('dot-working', workingCount() > 0);
      dot.classList.toggle('dot-rest', workingCount() === 0);
    }
    const pill = $('modePill');
    if (state.mode === 'live') {
      pill.textContent = '실시간 연결됨';
      pill.classList.add('live');
    } else {
      pill.textContent = '미리보기 모드';
      pill.classList.remove('live');
    }
    const btn = $('firebaseBtn');
    btn.classList.toggle('connected', state.mode === 'live');
    const note = $('footerNote');
    if (note) {
      note.textContent = state.mode === 'live'
        ? 'Firebase Realtime Database에 실시간으로 연결돼 있어요. 모든 기기에서 같은 대화와 기록을 함께 봐요.'
        : '미리보기 데이터는 이 브라우저(localStorage)에만 저장돼요. Firebase를 연결하면 모든 기기에서 실시간으로 함께 봐요.';
    }
  }

  function renderStats() {
    $('statWorking').textContent = workingCount() + '/' + AGENTS.length;
    const counts = snsCounts();
    $('statSns').textContent = String(counts.all);
    $('statSns').title = '📝 블로그 ' + counts.blog + '건 · 📸 인스타 ' + counts.insta + '건 · ✅ 업로드 완료 ' + counts.uploaded + '건';
    const openWinCount = openWins().length;
    $('statCampaign').textContent = String(openWinCount);
    $('statCampaign').title = '미완료 당첨 ' + openWinCount + '건 · 대표님이 완료 처리하기 전까지 남아요';
    $('statMessages').textContent = String(state.messages.length);
  }

  function renderTabsCounts() {
    $('tabCountSns').textContent = String(state.sns.length);
    $('tabCountCamp').textContent = String(openWins().length);
  }

  function renderCycleChip() {
    const chip = $('cycleChip');
    if (!chip) return;
    const start = state.cycleStart || cycleStartAt();
    chip.textContent = '🌅 ' + fmtCycleLabel(start) + ' 기준';
    chip.title = '한국 시간 기준 가장 최근에 지난 아침 6시예요. 이 시각 이후 보고를 올린 AI는 자동으로 ‘휴식 중’이 돼요. (' +
      fmtCycleLabel(start + DAY_MS) + '에 다시 전환)';
    const hint = $('agentHint');
    if (hint) {
      hint.textContent = restingCount() === AGENTS.length
        ? '매일 아침 6시 기준 · 오늘은 ' + AGENTS.length + '명 모두 보고를 마쳤어요 🌙 내일 아침 6시에 다시 ‘일하는 중’으로 바뀌어요'
        : '매일 아침 6시 기준 · 보고를 올리면 자동으로 휴식 중으로 바뀌어요';
    }
  }

  function renderAgents() {
    const wrap = $('agentCards');
    wrap.textContent = '';
    const start = state.cycleStart || cycleStartAt();
    AGENTS.forEach(function (agent) {
      const statusKey = state.agents[agent.id] === 'break' ? 'break' : 'working';
      const label = AUTO_STATUS[statusKey].label;
      const lastAt = lastReportAt(agent.id, start);

      const card = el('div', 'agent-card tone-' + agent.tone + ' is-' + statusKey);

      const avWrap = el('div', 'agent-avatar-wrap');
      const img = el('img', 'agent-avatar');
      img.src = agent.img;
      img.alt = agent.name + ' 캐릭터';
      img.width = 78; img.height = 78;
      img.loading = 'lazy';
      avWrap.appendChild(img);
      if (statusKey === 'break') avWrap.appendChild(el('span', 'rest-mark', '💤'));

      card.appendChild(avWrap);
      card.appendChild(el('div', 'agent-name', agent.name));
      card.appendChild(el('div', 'agent-role', agent.role));

      // 상태 배지는 보여주기만 해요 (클릭 전환 없음 · 아침 6시 기준 자동 판정)
      const badge = el('span', 'status-badge status-' + statusKey);
      badge.title = statusKey === 'break'
        ? '아침 6시 이후 ' + fmtTime(lastAt) + '에 보고를 올려서 휴식 중이에요'
        : '아직 오늘 보고 전이라 일하는 중이에요';
      badge.setAttribute('aria-label', agent.name + ' 상태: ' + label + ' (매일 아침 6시 기준 자동)');
      badge.appendChild(el('span', 'dot'));
      badge.appendChild(document.createTextNode(label));
      card.appendChild(badge);

      card.appendChild(el('div', 'agent-report', lastAt ? '오늘 ' + fmtTime(lastAt) + ' 보고 ✓' : '아직 보고 전'));

      wrap.appendChild(card);
    });
  }

  function resolveSpeaker(m) {
    if (m.speaker === 'owner') return OWNER;
    if (m.speaker && AGENT_MAP[m.speaker]) return AGENT_MAP[m.speaker];
    if (m.speaker && RETIRED_AGENTS[m.speaker]) return RETIRED_AGENTS[m.speaker];   // 과거 제미나이 기록 표시용
    const name = String(m.name || '').trim();
    if (name) {
      for (let i = 0; i < AGENTS.length; i++) {
        if (AGENTS[i].name === name || AGENTS[i].id === name.toLowerCase()) return AGENTS[i];
      }
      const retiredIds = Object.keys(RETIRED_AGENTS);
      for (let i = 0; i < retiredIds.length; i++) {
        const ra = RETIRED_AGENTS[retiredIds[i]];
        if (ra.name === name || ra.id === name.toLowerCase()) return ra;
      }
      if (/대표|쏘님|owner/i.test(name)) return OWNER;
    }
    return null;
  }

  function buildDateDivider(ts) {
    const div = el('div', 'date-divider', fmtDayDivider(ts));
    return div;
  }

  function buildMessageEl(m, ts) {
    const sp = resolveSpeaker(m);
    const isOwner = sp === OWNER;
    const name = (sp && sp.name) || String(m.name || '외부 AI');
    const role = String(m.role || (sp && sp.role) || '');

    const row = el('div', 'msg' + (isOwner ? ' owner' : ''));

    const av = el('div', 'msg-avatar');
    if (sp && sp.img) {
      const img = el('img');
      img.src = sp.img;
      img.alt = sp.name;
      img.loading = 'lazy';
      av.appendChild(img);
    } else if (isOwner) {
      av.classList.add('owner-avatar');
      av.textContent = '쏘';
    } else {
      av.classList.add('generic-avatar');
      av.textContent = name.slice(0, 1);
    }

    const body = el('div', 'msg-body');
    const meta = el('div', 'msg-meta');
    meta.appendChild(el('span', 'msg-name', name));
    if (role) meta.appendChild(el('span', 'msg-role', role));

    const bubble = el('div', 'msg-bubble', m.text);
    const time = el('div', 'msg-time', fmtTime(ts));

    body.appendChild(meta);
    body.appendChild(bubble);
    body.appendChild(time);
    row.appendChild(av);
    row.appendChild(body);
    return row;
  }

  function renderMessages() {
    const list = $('chatMessages');
    if (!list) return;
    list.textContent = '';

    const msgs = state.messages.slice().sort(function (a, b) {
      return (Number(a.ts) || 0) - (Number(b.ts) || 0);
    });

    if (!msgs.length) {
      const empty = el('div', 'chat-empty');
      empty.appendChild(el('strong', '', '아직 단체채팅방이 조용하네요 🤫'));
      empty.appendChild(document.createTextNode('아래에서 화자를 고르고 첫 메시지를 남겨 보세요.'));
      list.appendChild(empty);
      return;
    }

    let lastDay = null;
    msgs.forEach(function (m) {
      const ts = normalizeTs(m.ts);
      const key = dayKeyOf(ts);
      if (key !== lastDay) {
        list.appendChild(buildDateDivider(ts));
        lastDay = key;
      }
      list.appendChild(buildMessageEl(m, ts));
    });

    if (state.activeTab === 'chat') {
      requestAnimationFrame(function () { list.scrollTop = list.scrollHeight; });
    }
  }

  function snsStatusClass(status) {
    const s = String(status || '');
    if (s.indexOf('발행') !== -1 || s.indexOf('업로드') !== -1) return 'badge-done';
    if (s.indexOf('QA') !== -1 || s.indexOf('제작 중') !== -1) return 'badge-progress';
    return 'badge-planned';
  }

  /* --- 상단 채널 필터 칩: 전체 / 📝 블로그 / 📸 인스타 (/ 📦 기타) --- */
  function renderSnsFilters(counts) {
    const row = $('snsFilters');
    if (!row) return;
    row.textContent = '';

    const opts = [{ id: 'all', label: '전체', n: counts.all, cls: '' }];
    SNS_CHANNEL_GROUPS.forEach(function (g) {
      if (g.id === 'etc' && !counts.etc) return;
      opts.push({ id: g.id, label: g.emoji + ' ' + g.label, n: counts[g.id] || 0, cls: g.chipCls });
    });
    if (state.snsFilter !== 'all' && !opts.some(function (o) { return o.id === state.snsFilter; })) {
      state.snsFilter = 'all';
    }

    opts.forEach(function (o) {
      const chip = el('button', 'chip' + (o.cls ? ' ' + o.cls : '') + (state.snsFilter === o.id ? ' active' : ''), o.label + ' ' + o.n);
      chip.type = 'button';
      chip.dataset.filter = o.id;
      chip.setAttribute('role', 'tab');
      chip.setAttribute('aria-selected', state.snsFilter === o.id ? 'true' : 'false');
      chip.addEventListener('click', function () {
        if (state.snsFilter === o.id) return;
        state.snsFilter = o.id;
        renderSns();
      });
      row.appendChild(chip);
    });
  }

  function snsUploadButton(rec, done) {
    const btn = el('button', 'sns-upload-btn' + (done ? ' is-done' : ''), done ? '완료 취소' : '✅ 업로드 완료');
    btn.type = 'button';
    btn.dataset.snsId = rec.id;
    btn.setAttribute('aria-pressed', done ? 'true' : 'false');
    btn.setAttribute('aria-label', '"' + (rec.title || '기록') + '" 업로드 ' + (done ? '완료 취소' : '완료 표시'));
    btn.addEventListener('click', function () { setSnsUploaded(rec.id, !done); });
    return btn;
  }

  function buildSnsCard(rec) {
    const meta = snsGroupMeta(snsGroupOf(rec));
    const done = isSnsUploaded(rec);
    const card = el('article', 'record-card' + (done ? ' is-uploaded' : ''));

    const d = parseDateStr(rec.date);
    const dateBox = el('div', 'record-date');
    if (d) {
      dateBox.appendChild(el('span', 'rd-day', pad2(d.getMonth() + 1) + '.' + pad2(d.getDate()) + ' (' + WEEKDAYS[d.getDay()] + ')'));
      dateBox.appendChild(el('span', 'rd-week', d.getFullYear() + '년'));
    } else {
      dateBox.appendChild(el('span', 'rd-day', String(rec.date || '-')));
    }
    dateBox.title = fmtRecordDate(rec.date);

    const main = el('div', 'record-main');
    const tags = el('div', 'record-tags');
    tags.appendChild(el('span', 'ch-badge ' + meta.cls, meta.emoji + ' ' + meta.label));
    const detail = snsDetailOf(rec);
    if (detail) tags.appendChild(el('span', 'ch-detail', detail));
    tags.appendChild(el('span', 'badge ' + snsStatusClass(rec.status), rec.status || '제작 예정'));
    if (done) {
      const when = snsUploadedAtText(rec);
      const up = el('span', 'badge badge-uploaded', '✅ 업로드 완료');
      if (when) up.title = when + ' 업로드 완료';
      tags.appendChild(up);
    }

    main.appendChild(tags);
    main.appendChild(el('h4', 'record-title', rec.title || '(제목 없음)'));
    if (rec.note) main.appendChild(el('p', 'record-note', rec.note));
    if (done) {
      const when = snsUploadedAtText(rec);
      if (when) main.appendChild(el('p', 'record-uploaded-at', when + ' · 업로드 완료 표시'));
    }

    const action = el('div', 'record-action');
    action.appendChild(snsUploadButton(rec, done));

    card.appendChild(dateBox);
    card.appendChild(main);
    card.appendChild(action);
    return card;
  }

  function renderSns() {
    const list = $('snsList');
    if (!list) return;
    const counts = snsCounts();
    renderSnsFilters(counts);
    list.textContent = '';

    const chip = $('snsCountChip');
    if (chip) chip.textContent = '총 ' + counts.all + '건 · 미완료 ' + (counts.all - counts.uploaded) + '건';

    const items = state.sns.filter(function (rec) {
      return state.snsFilter === 'all' || snsGroupOf(rec) === state.snsFilter;
    }).sort(function (a, b) {
      const ua = isSnsUploaded(a) ? 1 : 0;
      const ub = isSnsUploaded(b) ? 1 : 0;
      if (ua !== ub) return ua - ub;            // 미완료 먼저, 업로드 완료한 기록은 아래로
      const dd = String(b.date || '').localeCompare(String(a.date || ''));
      if (dd !== 0) return dd;
      return (Number(b.ts) || 0) - (Number(a.ts) || 0);
    });

    if (!items.length) {
      list.appendChild(el('div', 'empty-state', state.sns.length
        ? '이 채널에 해당하는 기록이 아직 없어요. 위의 “전체”를 누르면 모두 볼 수 있어요.'
        : '아직 기록된 블로그·인스타 작업이 없어요. 아래 “새 기록 추가”에서 첫 기록을 남겨 보세요.'));
      return;
    }

    items.forEach(function (rec) { list.appendChild(buildSnsCard(rec)); });
  }

  function campaignTitle(r) {
    if (r.winTitle) {
      const base = String(r.title || r.winTitle).replace(/^🏆\s*/, '').trim();
      return '🏆 ' + (base || r.winTitle);
    }
    if (r.title) return r.title;
    const ch = CAMP_CHANNEL[r.owner] || '카톡';
    if (r.kind === 'wish') return '[' + ch + ' 위시 삭제] 삭제 ' + r.deletedCount + '건 · 잔여 ' + r.remainingCount + '건';
    return '[' + ch + ' 체험단] 신청 ' + r.appliedCount + '건 · 발표대기 ' + r.pendingCount + '건 · 미당첨 ' + r.failedCount + '건';
  }

  /* --- 체험단 사이트(채널) 배지 — type별로 색을 고정해 알록달록 --- */
  const SITE_TONES = ['site-1', 'site-2', 'site-3', 'site-4', 'site-5', 'site-6', 'site-7', 'site-8'];
  const SITE_TONE_FIX = {
    '스타일씨': 'site-1',
    '택배의여왕': 'site-2',
    '리뷰플레이스': 'site-3',
    '카톡1 체험단': 'site-4',
    '카톡2 체험단': 'site-5',
    '카톡1 위시 삭제': 'site-6',
    '카톡2 위시 삭제': 'site-7'
  };

  function siteTone(type) {
    const key = String(type || '').trim();
    if (SITE_TONE_FIX[key]) return SITE_TONE_FIX[key];
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 9973;
    return SITE_TONES[h % SITE_TONES.length];
  }

  function siteBadgeEl(type) {
    const label = String(type || '').trim();
    if (!label) return null;
    const badge = el('span', 'site-badge ' + siteTone(label));
    badge.appendChild(el('span', 'site-spark', '✦'));
    badge.appendChild(document.createTextNode(label));
    badge.title = '체험단 사이트 · ' + label;
    return badge;
  }

  function ownerAvatarEl(name, extraClass) {
    const owner = findAgentByName(name);
    const av = el('div', 'camp-avatar' + (owner ? ' tone-' + owner.tone : '') + (extraClass ? ' ' + extraClass : ''));
    if (owner) {
      const img = el('img');
      img.src = owner.img;
      img.alt = owner.name;
      img.loading = 'lazy';
      av.appendChild(img);
    } else {
      av.classList.add('camp-avatar-generic');
      av.textContent = String(name || '?').slice(0, 1);
    }
    return av;
  }

  // 담당자 × 종류(위시/체험단) 안에서 채널(type)별로 가장 최근 보고만 살리고,
  // 24시간 이내 보고들의 숫자를 합쳐 보여줌 (한 사람이 여러 채널을 보고해도 다 반영)
  function activeReports(now, owner, kind) {
    const byType = {};
    state.campaigns.forEach(function (c) {
      if (c.owner !== owner || c.kind !== kind || !isCounting(c, now)) return;
      const key = c.type || '-';
      if (!byType[key] || (byType[key].ts || 0) < (c.ts || 0)) byType[key] = c;
    });
    return Object.keys(byType).map(function (k) { return byType[k]; });
  }

  function activeTotals(now, owner, kind) {
    const list = activeReports(now, owner, kind);
    if (!list.length) return null;
    const t = {
      count: list.length, channels: [], until: Number.MAX_SAFE_INTEGER,
      deleted: 0, remaining: 0, applied: 0, pending: 0, failed: 0, example: false
    };
    list.forEach(function (r) {
      t.channels.push(r.type || '');
      t.deleted += r.deletedCount;
      t.remaining += r.remainingCount;
      t.applied += r.appliedCount;
      t.pending += r.pendingCount;
      t.failed += r.failedCount;
      t.until = Math.min(t.until, countEndsAt(r));
      if (r.example) t.example = true;
    });
    return t;
  }

  function campaignRows(now) {
    return CAMP_OWNERS.map(function (name) {
      return {
        name: name,
        channel: CAMP_CHANNEL[name] || '',
        wish: activeTotals(now, name, 'wish'),
        camp: activeTotals(now, name, 'campaign')
      };
    });
  }

  function openWins() {
    return state.campaigns.filter(function (c) { return !!c.winTitle && !c.completed; });
  }

  function doneWins() {
    return state.campaigns.filter(function (c) { return !!c.winTitle && c.completed; });
  }

  // 체험단 탭 안의 '활성' 칩 전용: 미완료 당첨 + 24시간 이내 집계 중인 보고가 있는 담당자 수
  // (상단 통계 카드 '체험단 당첨'과 체험단 탭 배지에는 쓰지 않는다 — 둘 다 openWins().length)
  function campaignActiveCount(now) {
    const t = now || Date.now();
    let activeOwners = 0;
    CAMP_OWNERS.forEach(function (name) {
      if (activeTotals(t, name, 'wish') || activeTotals(t, name, 'campaign')) activeOwners++;
    });
    return activeOwners + openWins().length;
  }

  function metricEl(label, value) {
    const box = el('span', 'metric');
    box.appendChild(document.createTextNode(label + ' '));
    box.appendChild(el('b', '', String(value)));
    return box;
  }

  function winButton(rec, done, extraClass) {
    const btn = el('button', 'win-btn' + (done ? ' ghost' : '') + (extraClass ? ' ' + extraClass : ''), done ? '완료 취소' : '완료 처리');
    btn.type = 'button';
    btn.dataset.winId = rec.id;
    btn.dataset.done = done ? '1' : '0';
    btn.setAttribute('aria-label', '"' + (rec.winTitle || '당첨') + '" ' + (done ? '완료 취소' : '완료 처리'));
    btn.addEventListener('click', function () { setWinCompleted(rec.id, !done); });
    return btn;
  }

  function priceButton(rec, extraClass) {
    const has = toPrice(rec.price) > 0;
    const btn = el('button', 'price-btn' + (has ? ' has-price' : '') + (extraClass ? ' ' + extraClass : ''), has ? '가격 수정' : '+ 가격 입력');
    btn.type = 'button';
    btn.dataset.priceId = rec.id;
    btn.setAttribute('aria-expanded', state.priceEditId === rec.id ? 'true' : 'false');
    btn.setAttribute('aria-label', '"' + (rec.winTitle || '당첨') + '" ' + (has ? '가격 수정' : '가격 입력'));
    btn.addEventListener('click', function () {
      if (state.priceEditId === rec.id) {
        state.priceEditId = null;
        state.priceEditValue = '';
      } else {
        state.priceEditId = rec.id;
        state.priceEditValue = has ? String(toPrice(rec.price)) : '';
      }
      renderCampaigns();
    });
    return btn;
  }

  function buildPriceEditor(rec) {
    const form = el('form', 'win-price-editor');
    form.dataset.priceForm = rec.id;
    const input = el('input', 'price-input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.maxLength = 12;
    input.placeholder = '가격(원) 예: 12900';
    input.setAttribute('aria-label', (rec.winTitle || '당첨') + ' 가격(원)');
    input.value = state.priceEditValue || '';
    input.addEventListener('input', function () { state.priceEditValue = input.value; });

    const save = el('button', 'price-save-btn', '저장');
    save.type = 'submit';
    const cancel = el('button', 'price-cancel-btn', '취소');
    cancel.type = 'button';
    cancel.addEventListener('click', function () {
      state.priceEditId = null;
      state.priceEditValue = '';
      renderCampaigns();
    });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      setWinPrice(rec.id, toPrice(input.value));
    });
    form.appendChild(input);
    form.appendChild(save);
    form.appendChild(cancel);
    return form;
  }

  function buildWinItem(rec, done) {
    const editing = state.priceEditId === rec.id;
    const item = el('div', 'win-item' + (done ? ' is-done' : '') + (editing ? ' is-editing' : ''));
    item.dataset.winId = rec.id;
    item.appendChild(ownerAvatarEl(rec.owner, 'win-avatar'));

    const info = el('div', 'win-info');
    const top = el('div', 'win-top');
    top.appendChild(winDeadlineBadge(rec));
    const site = siteBadgeEl(rec.type);
    if (site) top.appendChild(site);
    top.appendChild(el('strong', 'win-title', rec.winTitle));
    info.appendChild(top);
    const meta = el('div', 'win-meta');
    meta.appendChild(el('span', '', rec.owner + ' · ' + fmtRecordDate(rec.date)));
    if (done && rec.completedAt) meta.appendChild(el('span', 'win-done-at', fmtTime(rec.completedAt) + ' 완료'));
    if (rec.example) meta.appendChild(el('span', 'badge badge-example', '예시'));
    if (toPrice(rec.price)) meta.appendChild(el('span', 'win-price', '💰 ' + fmtWon(rec.price)));
    info.appendChild(meta);

    item.appendChild(info);
    const actions = el('div', 'win-actions-col');
    actions.appendChild(priceButton(rec));
    actions.appendChild(winButton(rec, done));
    item.appendChild(actions);
    if (editing) item.appendChild(buildPriceEditor(rec));
    return item;
  }

  function buildWishSummary(rows, now) {
    const card = el('section', 'sum-card sum-wish');
    const head = el('div', 'sum-head');
    head.appendChild(el('h3', '', '🧾 위시 삭제'));
    head.appendChild(el('span', 'sum-chip', '24시간 집계'));
    card.appendChild(head);

    const table = el('div', 'sum-table');
    const headRow = el('div', 'sum-row sum-row-head');
    headRow.appendChild(el('span', 'sum-owner', '담당'));
    headRow.appendChild(el('span', 'sum-num', '삭제'));
    headRow.appendChild(el('span', 'sum-num', '잔여'));
    headRow.appendChild(el('span', 'sum-state', '집계'));
    table.appendChild(headRow);

    let deleted = 0;
    let remaining = 0;
    let hasExample = false;

    rows.forEach(function (row) {
      const r = row.wish;
      const line = el('div', 'sum-row' + (r ? '' : ' is-empty'));
      const ownerCell = el('span', 'sum-owner');
      ownerCell.appendChild(el('b', '', row.name));
      ownerCell.appendChild(el('em', '', row.channel));
      if (r && r.count > 1) ownerCell.appendChild(el('em', 'sum-multi', r.count + '채널'));
      line.appendChild(ownerCell);

      if (r) {
        deleted += r.deleted;
        remaining += r.remaining;
        if (r.example) hasExample = true;
        line.title = r.channels.join(' · ');
        line.appendChild(el('span', 'sum-num strong', String(r.deleted)));
        line.appendChild(el('span', 'sum-num strong', String(r.remaining)));
        line.appendChild(el('span', 'sum-state on', hoursLeftText({ countedUntil: r.until }, now)));
      } else {
        line.appendChild(el('span', 'sum-num', '–'));
        line.appendChild(el('span', 'sum-num', '–'));
        line.appendChild(el('span', 'sum-state off', '집계 없음'));
      }
      table.appendChild(line);
    });
    card.appendChild(table);

    const total = el('div', 'sum-total');
    total.appendChild(document.createTextNode('합계 삭제 '));
    total.appendChild(el('strong', '', String(deleted)));
    total.appendChild(document.createTextNode('건 · 잔여 '));
    total.appendChild(el('strong', '', String(remaining)));
    total.appendChild(document.createTextNode('건'));
    if (hasExample) total.appendChild(el('span', 'sum-flag', '예시 포함'));
    card.appendChild(total);
    return card;
  }

  function buildCampaignSummary(rows, now) {
    const card = el('section', 'sum-card sum-camp');

    let applied = 0;
    let pending = 0;
    let failed = 0;
    let hasExample = false;
    rows.forEach(function (row) {
      if (!row.camp) return;
      applied += row.camp.applied;
      pending += row.camp.pending;
      failed += row.camp.failed;
      if (row.camp.example) hasExample = true;
    });

    const head = el('div', 'sum-head');
    head.appendChild(el('h3', '', '🎯 체험단 신청'));
    const chips = el('div', 'sum-chips');
    if (hasExample) chips.appendChild(el('span', 'sum-flag', '예시 포함'));
    chips.appendChild(el('span', 'sum-chip', '24시간 집계'));
    head.appendChild(chips);
    card.appendChild(head);

    const winsOpen = openWins();
    const metrics = el('div', 'sum-metrics');
    [['신청', applied, ''], ['발표대기', pending, ''], ['미당첨', failed, ''], ['당첨', winsOpen.length, 'win']].forEach(function (m) {
      const box = el('div', 'sum-metric' + (m[2] ? ' ' + m[2] : ''));
      box.appendChild(el('strong', '', String(m[1])));
      box.appendChild(el('span', '', m[0]));
      metrics.appendChild(box);
    });
    card.appendChild(metrics);

    const table = el('div', 'sum-table');
    const headRow = el('div', 'sum-row sum-row-head camp-row');
    headRow.appendChild(el('span', 'sum-owner', '담당'));
    headRow.appendChild(el('span', 'sum-num', '신청'));
    headRow.appendChild(el('span', 'sum-num', '대기'));
    headRow.appendChild(el('span', 'sum-num', '미당첨'));
    headRow.appendChild(el('span', 'sum-state', '집계'));
    table.appendChild(headRow);

    rows.forEach(function (row) {
      const r = row.camp;
      const line = el('div', 'sum-row camp-row' + (r ? '' : ' is-empty'));
      const ownerCell = el('span', 'sum-owner');
      ownerCell.appendChild(el('b', '', row.name));
      ownerCell.appendChild(el('em', '', row.channel));
      if (r && r.count > 1) ownerCell.appendChild(el('em', 'sum-multi', r.count + '채널'));
      line.appendChild(ownerCell);
      if (r) {
        line.title = r.channels.join(' · ');
        line.appendChild(el('span', 'sum-num strong', String(r.applied)));
        line.appendChild(el('span', 'sum-num strong', String(r.pending)));
        line.appendChild(el('span', 'sum-num strong', String(r.failed)));
        line.appendChild(el('span', 'sum-state on', hoursLeftText({ countedUntil: r.until }, now)));
      } else {
        line.appendChild(el('span', 'sum-num', '–'));
        line.appendChild(el('span', 'sum-num', '–'));
        line.appendChild(el('span', 'sum-num', '–'));
        line.appendChild(el('span', 'sum-state off', '집계 없음'));
      }
      table.appendChild(line);
    });
    card.appendChild(table);

    // 지금까지 받은 혜택 — 예시(example)를 뺀 실제 당첨 항목의 가격 합계
    const realWins = state.campaigns.filter(function (c) { return !!c.winTitle && !c.example; });
    let benefitTotal = 0;
    let benefitPriced = 0;
    realWins.forEach(function (c) {
      const p = toPrice(c.price);
      if (p > 0) { benefitTotal += p; benefitPriced += 1; }
    });
    const benefitMissing = realWins.length - benefitPriced;
    const benefit = el('div', 'benefit-box');
    const bMain = el('div', 'benefit-main');
    bMain.appendChild(el('span', 'benefit-label', '🎁 지금까지 받은 혜택'));
    bMain.appendChild(el('strong', 'benefit-total', fmtWon(benefitTotal)));
    benefit.appendChild(bMain);
    const bSubText = !realWins.length
      ? '실제 당첨 0건'
      : '실제 당첨 ' + realWins.length + '건' + (benefitMissing ? ' · 가격 미입력 ' + benefitMissing + '건' : ' · 가격 모두 입력됨');
    benefit.appendChild(el('span', 'benefit-sub' + (benefitMissing ? ' has-missing' : ''), bSubText));
    card.appendChild(benefit);

    // 당첨 내용 — 완료를 누를 때까지 남는 목록
    const winBlock = el('div', 'win-block');
    const winHead = el('div', 'win-head');
    winHead.appendChild(el('h4', '', '🏆 당첨 내용'));
    winHead.appendChild(el('span', 'win-count', '미완료 ' + winsOpen.length + '건 · 마감 임박순'));
    winBlock.appendChild(winHead);

    if (!winsOpen.length) {
      winBlock.appendChild(el('p', 'win-empty', '아직 완료하지 않은 당첨이 없어요. 당첨이 올라오면 ‘완료’를 누를 때까지 이곳에 남아 있어요.'));
    } else {
      sortOpenWins(winsOpen).forEach(function (w) { winBlock.appendChild(buildWinItem(w, false)); });
    }

    const done = doneWins().sort(function (a, b) { return (b.completedAt || b.ts) - (a.completedAt || a.ts); });
    if (done.length) {
      const details = document.createElement('details');
      details.className = 'win-done-wrap';
      const summary = document.createElement('summary');
      summary.textContent = '완료된 당첨 ' + done.length + '건 보기';
      details.appendChild(summary);
      done.forEach(function (w) { details.appendChild(buildWinItem(w, true)); });
      winBlock.appendChild(details);
    }
    card.appendChild(winBlock);

    return card;
  }

  function renderCampaignSummary(now) {
    const wrap = $('campSummary');
    if (!wrap) return;
    wrap.textContent = '';
    const rows = campaignRows(now);
    wrap.appendChild(buildWishSummary(rows, now));
    wrap.appendChild(buildCampaignSummary(rows, now));
  }

  function renderCampaignFilters() {
    const wrap = $('campaignFilters');
    if (!wrap) return;
    wrap.textContent = '';
    CAMP_FILTERS.forEach(function (name) {
      const count = name === '전체'
        ? state.campaigns.length
        : state.campaigns.filter(function (c) { return c.owner === name; }).length;
      const agent = findAgentByName(name);
      const btn = el('button', 'chip' + (agent ? ' chip-owner' : '') + (state.campaignFilter === name ? ' active' : ''));
      btn.type = 'button';
      btn.setAttribute('aria-pressed', state.campaignFilter === name ? 'true' : 'false');
      if (agent) btn.appendChild(chipAvatarImg(agent));
      btn.appendChild(document.createTextNode(name + ' ' + count));
      btn.addEventListener('click', function () {
        state.campaignFilter = name;
        renderCampaignFilters();
        renderCampaigns();
      });
      wrap.appendChild(btn);
    });
  }

  function buildCampaignCard(c, now) {
    const card = el('article', 'campaign-card' + (c.winTitle && c.completed ? ' is-done' : ''));
    card.dataset.recId = c.id;
    card.appendChild(ownerAvatarEl(c.owner));

    const main = el('div', 'camp-main');
    const tags = el('div', 'record-tags');
    tags.appendChild(el('span', 'camp-owner', c.owner || '담당 미정'));
    if (!c.winTitle) tags.appendChild(el('span', 'tag tag-channel', c.type || (c.kind === 'wish' ? '위시 삭제' : '체험단')));
    if (c.winTitle) {
      tags.appendChild(el('span', 'badge badge-win', '🏆 당첨'));
      tags.appendChild(winDeadlineBadge(c));
      if (toPrice(c.price)) tags.appendChild(el('span', 'badge badge-price', '💰 ' + fmtWon(c.price)));
      if (c.completed) tags.appendChild(el('span', 'badge badge-done', '완료됨'));
    } else if (hasCounts(c)) {
      tags.appendChild(el('span', 'badge ' + (isCounting(c, now) ? 'badge-counting' : 'badge-expired'),
        isCounting(c, now) ? '⏳ ' + hoursLeftText(c, now) : '1일 경과'));
    }
    if (c.date) tags.appendChild(el('span', 'camp-date', fmtRecordDate(c.date)));
    if (c.example) tags.appendChild(el('span', 'badge badge-example', '예시'));
    main.appendChild(tags);

    if (c.winTitle) {
      const top = el('div', 'win-top');
      const site = siteBadgeEl(c.type);
      if (site) top.appendChild(site);
      top.appendChild(el('h4', 'record-title', campaignTitle(c)));
      main.appendChild(top);
    } else {
      main.appendChild(el('h4', 'record-title', campaignTitle(c)));
    }

    if (!c.winTitle && hasCounts(c)) {
      const metrics = el('div', 'camp-metrics');
      if (c.kind === 'wish') {
        metrics.appendChild(metricEl('삭제', c.deletedCount));
        metrics.appendChild(metricEl('잔여', c.remainingCount));
      } else {
        metrics.appendChild(metricEl('신청', c.appliedCount));
        metrics.appendChild(metricEl('발표대기', c.pendingCount));
        metrics.appendChild(metricEl('미당첨', c.failedCount));
      }
      main.appendChild(metrics);
    }

    if (c.note) main.appendChild(el('p', 'record-note', c.note));

    if (c.winTitle) {
      const actions = el('div', 'win-actions');
      actions.appendChild(winButton(c, c.completed));
      main.appendChild(actions);
    }

    card.appendChild(main);
    return card;
  }

  function renderCampaigns() {
    const now = Date.now();
    if (state.priceEditId && !state.campaigns.some(function (c) { return c.id === state.priceEditId; })) {
      state.priceEditId = null;
      state.priceEditValue = '';
    }
    renderCampaignSummary(now);
    renderCampaignFilters();

    const list = $('campaignList');
    if (!list) return;
    list.textContent = '';
    const campChip = $('campCountChip');
    campChip.textContent = '기록 ' + state.campaigns.length + '건 · 활성 ' + campaignActiveCount(now) + '건';
    campChip.title = '활성 = 미완료 당첨 ' + openWins().length + '건 + 24시간 이내 집계 중인 보고 담당자';

    const items = state.campaigns.filter(function (c) {
      return state.campaignFilter === '전체' || c.owner === state.campaignFilter;
    }).sort(function (a, b) {
      return (Number(b.ts) || 0) - (Number(a.ts) || 0);
    });

    if (!items.length) {
      list.appendChild(el('div', 'empty-state',
        state.campaignFilter === '전체'
          ? '아직 기록된 체험단 · 위시 삭제 보고가 없어요.\n아래 “새 위시 삭제 · 체험단 보고 추가”에서 첫 보고를 남겨 보세요.'
          : '‘' + state.campaignFilter + '’ 담당의 기록이 아직 없어요.'));
      return;
    }

    items.forEach(function (c) { list.appendChild(buildCampaignCard(c, now)); });
  }

  /* ---------------------------------------------------------
     9. 화자 칩 · 빠른 문구 · 탭
     --------------------------------------------------------- */
  function speakerLabel(id) {
    if (id === 'owner') return '대표(쏘님)';
    return AGENT_MAP[id] ? AGENT_MAP[id].name : '대표(쏘님)';
  }

  // 칩(화자 선택 · 담당자 필터) 안에 들어가는 작은 원형 캐릭터 아바타
  function chipAvatarImg(agent) {
    const img = el('img', 'chip-avatar');
    img.src = agent.img;
    img.alt = '';
    img.width = 20;
    img.height = 20;
    return img;
  }

  function renderSpeakerChips() {
    const wrap = $('speakerChips');
    if (!wrap) return;
    wrap.textContent = '';
    SPEAKERS.forEach(function (sp) {
      const isActive = state.speaker === sp.id;
      const btn = el('button', 'chip speaker-chip' + (sp.img ? ' chip-owner' : '') + (isActive ? ' active' : ''));
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
      if (sp.img) btn.appendChild(chipAvatarImg(sp));
      btn.appendChild(document.createTextNode(sp.name));
      btn.addEventListener('click', function () {
        state.speaker = sp.id;
        renderSpeakerChips();
        const input = $('chatInput');
        if (input) {
          input.placeholder = sp.name + ' 이름으로 협업 메모를 남겨 보세요';
          input.focus();
        }
      });
      wrap.appendChild(btn);
    });
    const input = $('chatInput');
    if (input) input.placeholder = speakerLabel(state.speaker) + ' 이름으로 협업 메모를 남겨 보세요';
  }

  function renderQuickChips() {
    const wrap = $('quickChips');
    if (!wrap) return;
    wrap.textContent = '';
    QUICK_PHRASES.forEach(function (phrase) {
      const btn = el('button', 'chip quick-chip', phrase);
      btn.type = 'button';
      btn.addEventListener('click', function () {
        const input = $('chatInput');
        if (!input) return;
        const cur = input.value.trim();
        input.value = cur ? cur + ' ' + phrase : phrase;
        autoResize(input);
        input.focus();
      });
      wrap.appendChild(btn);
    });
  }

  function autoResize(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(textarea.scrollHeight, 140) + 'px';
  }

  function switchTab(tab) {
    if (['chat', 'office', 'campaign'].indexOf(tab) === -1) tab = 'chat';
    state.activeTab = tab;
    if (tab !== 'campaign' && state.priceEditId) {
      state.priceEditId = null;
      state.priceEditValue = '';
    }

    const panels = { chat: 'panel-chat', office: 'panel-office', campaign: 'panel-campaign' };
    Object.keys(panels).forEach(function (key) {
      const panel = $(panels[key]);
      const btn = $('tab-' + key);
      const on = key === tab;
      if (panel) panel.hidden = !on;
      if (btn) {
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
      }
    });
    const snsForm = $('snsFormPanel');
    const campForm = $('campaignFormPanel');
    if (snsForm) snsForm.hidden = tab !== 'office';
    if (campForm) campForm.hidden = tab !== 'campaign';

    if (tab === 'chat') {
      const list = $('chatMessages');
      if (list) requestAnimationFrame(function () { list.scrollTop = list.scrollHeight; });
    }
    try { history.replaceState(null, '', '#' + tab); } catch (e) { /* ignore */ }
  }

  /* ---------------------------------------------------------
     10. Firebase 모달
     --------------------------------------------------------- */
  function friendlyError(err) {
    const code = err && (err.code || err.name) ? String(err.code || err.name) : '';
    const msg = err && err.message ? String(err.message) : String(err || '알 수 없는 오류');
    if (code.indexOf('permission_denied') !== -1 || msg.indexOf('permission_denied') !== -1) {
      return '권한이 없어요 (permission_denied). Firebase Realtime Database 규칙에 아래 규칙 예시를 게시했는지 확인해 주세요.';
    }
    if (msg.indexOf('Failed to fetch') !== -1 || msg.toLowerCase().indexOf('network') !== -1) {
      return '네트워크 오류예요. databaseURL과 인터넷 연결을 확인해 주세요.';
    }
    if (code) return code + ' — ' + msg;
    return msg;
  }

  function parseConfigText(text) {
    let t = String(text || '').trim();
    if (!t) throw new Error('Firebase 웹 설정 객체를 붙여넣어 주세요.');
    const start = t.indexOf('{');
    const end = t.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
      throw new Error('{ ... } 형태의 Firebase 웹 설정(firebaseConfig)을 찾지 못했어요.');
    }
    const body = t.slice(start, end + 1);
    let obj = null;
    try {
      obj = JSON.parse(body);
    } catch (e) {
      // 콘솔에서 복사한 JS 객체(따옴표 없는 키, 작은따옴표, 주석, 마지막 쉼표) 보정
      let fixed = body
        .replace(/\/\/[^\n\r]*/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/'/g, '"')
        .replace(/([{,]\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*:/g, '$1"$2":')
        .replace(/,\s*}/g, '}');
      try { obj = JSON.parse(fixed); } catch (e2) {
        throw new Error('설정 객체를 해석하지 못했어요. Firebase 콘솔의 firebaseConfig 값을 그대로 붙여넣어 주세요.');
      }
    }
    if (!obj || typeof obj !== 'object') throw new Error('설정 객체를 해석하지 못했어요.');
    if (!obj.databaseURL) {
      throw new Error('databaseURL이 없어요. Firebase 콘솔 → Realtime Database를 먼저 만들고 databaseURL을 포함해 주세요.');
    }
    obj.databaseURL = String(obj.databaseURL).trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(obj.databaseURL)) {
      throw new Error('databaseURL 형식이 올바르지 않아요. (예: https://my-project-default-rtdb.firebaseio.com)');
    }
    return obj;
  }

  function apiBase() {
    if (state.mode === 'live' && state.databaseURL) return state.databaseURL;
    return '<DATABASE_URL>';
  }

  function buildApiBlocks() {
    const base = apiBase();
    const blocks = [
      {
        id: 'messages', title: '① 단체채팅방에 메시지 보내기 — POST',
        text: 'POST ' + base + '/office/messages.json\n' +
          'Content-Type: application/json\n\n' +
          '{\n' +
          '  "speaker": "pickle",\n' +
          '  "name": "피클",\n' +
          '  "role": "팀장 · 카톡1 위시 삭제 · 개인 비서",\n' +
          '  "text": "오늘 할 일 완료!",\n' +
          '  "ts": ' + Date.now() + '\n' +
          '}\n\n' +
          '※ speaker: pickle | ruby | sapphire | muse1 | muse2 | claude | owner  (name·role은 생략해도 화면에 자동 표시)\n' +
          '※ ts(밀리초)를 꼭 넣어 주세요. 근무 상태가 ts를 기준(매일 아침 6시 이후 보고 여부)으로 자동 판정돼요.'
      },
      {
        id: 'sns', title: '② 오피스방 기록(블로그·인스타) 추가 — POST',
        text: 'POST ' + base + '/office/sns.json\n' +
          'Content-Type: application/json\n\n' +
          '{\n' +
          '  "date": "2026-12-18",\n' +
          '  "channel": "blog",\n' +
          '  "channelDetail": "네이버 블로그",\n' +
          '  "title": "제목을 여기에",\n' +
          '  "status": "제작 예정",\n' +
          '  "note": "메모",\n' +
          '  "ts": ' + Date.now() + '\n' +
          '}\n\n' +
          '※ channel: blog(블로그) | insta(인스타) — 채널명이 없어도 제목·메모에 ‘릴스·인스타·@edpapa0804·@ssososose’가 있으면 insta로 판별해요.\n' +
          '※ channelDetail: 세부 채널(네이버 블로그 · 인스타 릴스 · 인스타 카드뉴스 …) — 없어도 돼요.\n' +
          '※ status: 제작 예정 | 제작 중 | QA 진행 | 발행 완료 | 업로드 완료\n' +
          '※ ‘업로드 완료’ 표시는 대표님이 화면에서 누르는 버튼이에요 → PATCH ' + base + '/office/sns/{id}.json {"uploaded": true, "uploadedAt": <밀리초>}'
      },
      {
        id: 'campaign-wish', title: '③ 위시 삭제 보고 — POST',
        text: 'POST ' + base + '/office/campaigns.json\n' +
          'Content-Type: application/json\n\n' +
          '{\n' +
          '  "kind": "wish",\n' +
          '  "owner": "루비",\n' +
          '  "ownerId": "ruby",\n' +
          '  "type": "카톡2 위시 삭제",\n' +
          '  "deletedCount": 12,\n' +
          '  "remainingCount": 3,\n' +
          '  "date": "2026-12-18",\n' +
          '  "note": "",\n' +
          '  "ts": ' + Date.now() + '\n' +
          '}\n\n' +
          '※ kind: wish | campaign / owner: 피클 | 루비 | 뮤즈1 | 뮤즈2 (ownerId는 pickle|ruby|muse1|muse2)\n' +
          '※ 위시 삭제는 deletedCount(삭제) · remainingCount(잔여)를 보내면 돼요.'
      },
      {
        id: 'campaign-report', title: '④ 체험단 신청 · 당첨 보고 — POST',
        text: 'POST ' + base + '/office/campaigns.json\n' +
          'Content-Type: application/json\n\n' +
          '{\n' +
          '  "kind": "campaign",\n' +
          '  "owner": "뮤즈1",\n' +
          '  "ownerId": "muse1",\n' +
          '  "type": "카톡1 체험단",\n' +
          '  "appliedCount": 5,\n' +
          '  "pendingCount": 3,\n' +
          '  "failedCount": 2,\n' +
          '  "winTitle": "OO카페 브런치 세트 2인",\n' +
          '  "price": 12900,\n' +
          '  "completed": false,\n' +
          '  "date": "2026-12-18",\n' +
          '  "ts": ' + Date.now() + '\n' +
          '}\n\n' +
          '※ 신청·발표대기·미당첨 갯수는 보고 시점(ts)부터 24시간만 집계돼요.\n' +
          '※ 집계 종료 시각을 직접 정하려면 "countedUntil": <밀리초>를 같이 보내면 돼요.\n' +
          '※ 당첨은 winTitle을 넣어 따로 한 건씩 보내면, 대표님이 ‘완료’를 누를 때까지 목록에 남아요.\n' +
          '※ 당첨 가격(원)은 "price": 12900 처럼 숫자로 같이 보내면 ‘지금까지 받은 혜택’ 합계에 들어가요. (가격 수정은 PATCH .../office/campaigns/{campaignId}.json {"price": 12900})'
      },
      {
        id: 'campaign-done', title: '⑤ 당첨 완료 처리 — PATCH',
        text: 'PATCH ' + base + '/office/campaigns/{campaignId}.json\n' +
          'Content-Type: application/json\n\n' +
          '{\n' +
          '  "completed": true\n' +
          '}\n\n' +
          '※ {campaignId}는 당첨 레코드의 키예요 (GET .../office/campaigns.json 에서 winTitle이 있는 항목).\n' +
          '※ completed: false 로 되돌리면 다시 ‘미완료 당첨’으로 올라와요.'
      },
      {
        id: 'agents', title: '⑥ AI 근무 상태는 자동이에요 (아침 6시 기준)',
        text: 'AI 근무 상태는 화면이 직접 바꾸지 않아요.\n' +
          '한국 시간 기준 가장 최근에 지난 아침 6시 이후에 office/messages 에 메시지(ts 포함)를 1건 이상 올린 AI는 ‘휴식 중’,\n' +
          '아직 올리지 않은 AI는 ‘일하는 중’으로 자동 표시돼요.\n\n' +
          '따로 저장할 값은 없고, 보고를 올릴 때 아래처럼 ts를 꼭 넣어 주면 돼요.\n\n' +
          'POST ' + base + '/office/messages.json\n' +
          'Content-Type: application/json\n\n' +
          '{\n' +
          '  "speaker": "muse1",\n' +
          '  "text": "[카톡1 체험단] 오늘 보고 완료",\n' +
          '  "ts": ' + Date.now() + '\n' +
          '}'
      },
      {
        id: 'read', title: '⑦ 전체 읽기 — GET',
        text: 'GET ' + base + '/office/messages.json\n' +
          'GET ' + base + '/office/sns.json\n' +
          'GET ' + base + '/office/campaigns.json\n' +
          'GET ' + base + '/office/agents.json\n' +
          'GET ' + base + '/office.json'
      }
    ];

    apiTexts = {};
    const wrap = $('apiBlocks');
    wrap.textContent = '';
    blocks.forEach(function (b) {
      apiTexts[b.id] = b.text;
      const block = el('div', 'code-block');
      const head = el('div', 'code-head');
      head.appendChild(el('span', '', b.title));
      const btn = el('button', 'copy-btn', '복사');
      btn.type = 'button';
      btn.dataset.copy = b.id;
      head.appendChild(btn);
      block.appendChild(head);
      block.appendChild(el('pre', '', b.text));
      wrap.appendChild(block);
    });

    $('codeRules').textContent =
      '{\n' +
      '  "rules": {\n' +
      '    "office": {\n' +
      '      ".read": true,\n' +
      '      ".write": true\n' +
      '    }\n' +
      '  }\n' +
      '}';
    apiTexts.rules = $('codeRules').textContent;
  }

  function setFbResult(text, kind) {
    const box = $('fbResult');
    if (!box) return;
    box.textContent = text || '';
    box.className = 'fb-result' + (kind ? ' ' + kind : '');
  }

  function updateFbModalUI() {
    const live = state.mode === 'live';
    const status = $('fbStatus');
    status.classList.toggle('live', live);
    $('fbStatusTitle').textContent = live
      ? '실시간 연결됨 · Firebase Realtime Database'
      : '미연결 · 미리보기 모드';
    $('fbStatusDesc').textContent = live
      ? '연결 주소: ' + state.databaseURL + ' — 모든 기기에서 같은 채팅과 기록을 실시간으로 공유해요.'
      : '이 브라우저의 localStorage에 저장하며 바로 체험할 수 있어요. 아래에 Firebase 웹 설정을 붙여넣으면 실시간 연동 모드로 전환돼요.';
  }

  function openFbModal() {
    updateFbModalUI();
    buildApiBlocks();

    // 저장된 설정이 있으면 textarea에 채워 두기
    try {
      const saved = state.mode === 'live'
        ? registerConfiguredFirebase()
        : JSON.parse(localStorage.getItem(LS_CFG_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        $('fbConfigInput').value = JSON.stringify(saved, null, 2);
      }
    } catch (e) { /* ignore */ }

    $('firebaseModal').hidden = false;
    document.body.style.overflow = 'hidden';
    try { $('fbClose').focus(); } catch (e) { /* ignore */ }
  }

  function closeFbModal() {
    $('firebaseModal').hidden = true;
    document.body.style.overflow = '';
  }

  async function onFbConnectClick() {
    const btn = $('fbConnectBtn');
    let cfg;
    try {
      cfg = parseConfigText($('fbConfigInput').value);
    } catch (e) {
      setFbResult('⚠️ ' + e.message, 'err');
      return;
    }
    btn.disabled = true;
    btn.textContent = '연결 테스트 중…';
    setFbResult('Firebase에 연결을 테스트하고 있어요…', 'info');
    try {
      await startLive(cfg);
      try { localStorage.setItem(LS_CFG_KEY, JSON.stringify(cfg)); } catch (e) { /* ignore */ }
      setFbResult('✅ 연결 성공! 실시간 연동 모드로 전환했어요. (이 브라우저에 설정이 저장돼요)', 'ok');
      updateFbModalUI();
      buildApiBlocks();
      renderAll();
      showToast('Firebase 실시간 연결 완료! 🎉');
    } catch (err) {
      console.warn('[Firebase 연결 실패]', err);
      setFbResult('❌ 연결하지 못했어요: ' + friendlyError(err), 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '연결 테스트 후 저장';
    }
  }

  async function onFbDisconnectClick() {
    try { localStorage.removeItem(LS_CFG_KEY); } catch (e) { /* ignore */ }
    if (db) {
      try { db.ref('office').off(); } catch (e) { /* ignore */ }
      db = null;
    }
    await enterPreviewMode();
    updateFbModalUI();
    buildApiBlocks();
    setFbResult('미리보기 모드로 돌아왔어요. (이 브라우저 저장소의 데이터를 보여줘요)', 'info');
    showToast('미리보기 모드로 전환했어요');
  }

  async function copyText(text, btn) {
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (e) { ok = false; }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (e) { ok = false; }
    }
    if (btn) {
      const old = btn.textContent;
      btn.textContent = ok ? '복사됨!' : '복사 실패';
      setTimeout(function () { btn.textContent = old; }, 1400);
    }
  }

  /* ---------------------------------------------------------
     11. 초기화 · 이벤트
     --------------------------------------------------------- */
  function fillSelect(select, options) {
    const node = $(select);
    if (!node) return;
    node.textContent = '';
    options.forEach(function (v) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      node.appendChild(opt);
    });
  }

  function fillOwnerSelect() {
    const node = $('campOwner');
    if (!node) return;
    node.textContent = '';
    const roles = { '피클': '카톡1 위시 삭제', '루비': '카톡2 위시 삭제', '뮤즈1': '카톡1 체험단', '뮤즈2': '카톡2 체험단' };
    CAMP_OWNERS.forEach(function (name) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name + ' · ' + (roles[name] || '');
      node.appendChild(opt);
    });
  }

  function switchCampKindUI(kind) {
    const k = kind === 'campaign' ? 'campaign' : 'wish';
    const form = $('campaignForm');
    if (form) form.dataset.kind = k;
    if ($('campKind') && $('campKind').value !== k) $('campKind').value = k;
  }

  function fillSnsChannel() {
    const sel = $('snsChannel');
    if (!sel || sel.options.length) return;
    sel.textContent = '';
    SNS_CHANNEL_GROUPS.forEach(function (g) {
      const group = document.createElement('optgroup');
      group.label = g.emoji + ' ' + g.label;
      g.details.forEach(function (label) {
        const opt = document.createElement('option');
        opt.value = label;
        opt.textContent = label;
        group.appendChild(opt);
      });
      sel.appendChild(group);
    });
  }

  function setupForms() {
    fillSnsChannel();
    fillSelect('snsStatus', SNS_STATUS);
    fillOwnerSelect();
    switchCampKindUI('wish');

    const today = toLocalDateStr(new Date());
    if ($('snsDate') && !$('snsDate').value) $('snsDate').value = today;
    if ($('campDate') && !$('campDate').value) $('campDate').value = today;
  }

  function readIntInput(id) {
    const node = $(id);
    if (!node) return 0;
    return toCount(String(node.value || '').replace(/[^0-9]/g, ''));
  }

  function bindEvents() {
    // 탭
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { switchTab(btn.dataset.tab); });
    });

    // 채팅 전송
    const form = $('chatForm');
    const input = $('chatInput');
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (addMessage(input.value)) {
        input.value = '';
        autoResize(input);
        input.focus();
      }
    });
    input.addEventListener('input', function () { autoResize(input); });
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { cancelable: true }));
      }
    });

    // SNS 기록 폼
    $('snsForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      const date = $('snsDate').value;
      const title = $('snsTitle').value.trim();
      if (!date || !title) { showToast('날짜와 제목을 입력해 주세요'); return; }
      const channelLabel = $('snsChannel').value;
      addSns({
        date: date,
        channel: snsGroupOf({ channel: channelLabel }),
        channelDetail: channelLabel,
        title: title,
        status: $('snsStatus').value,
        note: $('snsNote').value.trim()
      });
      $('snsTitle').value = '';
      $('snsNote').value = '';
    });

    // 체험단 · 위시 삭제 보고 폼
    if ($('campKind')) {
      $('campKind').addEventListener('change', function () { switchCampKindUI($('campKind').value); });
    }
    $('campaignForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      const kind = $('campKind').value === 'campaign' ? 'campaign' : 'wish';
      const owner = $('campOwner').value || CAMP_OWNERS[0];
      const channel = CAMP_CHANNEL[owner] || '카톡';
      const date = $('campDate').value || toLocalDateStr(new Date());
      const note = $('campNote').value.trim();
      const now = Date.now();

      const base = {
        owner: owner,
        ownerId: CAMP_OWNER_ID[owner] || '',
        kind: kind,
        type: channel + (kind === 'wish' ? ' 위시 삭제' : ' 체험단'),
        date: date,
        note: note,
        ts: now,
        example: false
      };

      const records = [];
      if (kind === 'wish') {
        const deleted = readIntInput('campDeleted');
        const remaining = readIntInput('campRemaining');
        if (!deleted && !remaining) { showToast('삭제 건수나 잔여 건수를 입력해 주세요'); return; }
        records.push(Object.assign({}, base, {
          deletedCount: deleted,
          remainingCount: remaining,
          title: '[' + channel + ' 위시 삭제] 삭제 ' + deleted + '건 · 잔여 ' + remaining + '건'
        }));
      } else {
        const applied = readIntInput('campApplied');
        const pending = readIntInput('campPending');
        const failed = readIntInput('campFailed');
        const wins = String($('campWin').value || '')
          .split(/[\n,]/).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 10);
        const deadline = $('campDeadline') ? $('campDeadline').value : '';
        const price = toPrice($('campPrice') ? $('campPrice').value : '');

        if (!applied && !pending && !failed && !wins.length) {
          showToast('신청 · 발표대기 · 미당첨 건수나 당첨 내용을 입력해 주세요');
          return;
        }
        if (applied || pending || failed) {
          records.push(Object.assign({}, base, {
            appliedCount: applied,
            pendingCount: pending,
            failedCount: failed,
            title: '[' + channel + ' 체험단] 신청 ' + applied + '건 · 발표대기 ' + pending + '건 · 미당첨 ' + failed + '건'
          }));
        }
        wins.forEach(function (winTitle) {
          const winRec = Object.assign({}, base, {
            winTitle: winTitle,
            completed: false,
            title: winTitle
          });
          if (deadline) winRec.deadline = deadline;
          if (price && wins.length === 1) winRec.price = price;
          records.push(winRec);
        });
      }

      addCampaignReports(records);
      ['campDeleted', 'campRemaining', 'campApplied', 'campPending', 'campFailed', 'campWin', 'campDeadline', 'campNote', 'campPrice'].forEach(function (id) {
        if ($(id)) $(id).value = '';
      });
    });

    // Firebase 모달
    $('firebaseBtn').addEventListener('click', openFbModal);
    $('fbClose').addEventListener('click', closeFbModal);
    $('firebaseModal').addEventListener('click', function (ev) {
      if (ev.target === $('firebaseModal')) closeFbModal();
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !$('firebaseModal').hidden) closeFbModal();
    });
    $('fbConnectBtn').addEventListener('click', onFbConnectClick);
    $('fbDisconnectBtn').addEventListener('click', onFbDisconnectClick);

    // 복사 버튼 (모달 내 위임)
    $('firebaseModal').addEventListener('click', function (ev) {
      const btn = ev.target.closest ? ev.target.closest('.copy-btn') : null;
      if (!btn) return;
      const key = btn.dataset.copy;
      const text = apiTexts[key];
      if (text) copyText(text, btn);
    });
  }

  function init() {
    setupForms();
    renderQuickChips();
    bindEvents();
    buildApiBlocks();

    const tabFromHash = (location.hash || '').replace('#', '');
    if (['chat', 'office', 'campaign'].indexOf(tabFromHash) !== -1) state.activeTab = tabFromHash;

    // 1일 카운팅 남은 시간이 자동으로 줄어들도록 주기적으로 다시 그리기
    // (아침 6시가 지나면 자동 상태도 함께 다시 계산한다)
    setInterval(function () {
      if (state.activeTab === 'campaign' && !state.priceEditId) renderCampaigns();
      renderStats();
      renderTabsCounts();
      const nextStart = cycleStartAt();
      if (nextStart !== state.cycleStart) refreshAgentStatuses();
      else renderCycleChip();
    }, 60000);

    const cfg = registerConfiguredFirebase();
    if (cfg) {
      setFbResult('저장된 Firebase 설정으로 실시간 연결을 준비하고 있어요…', 'info');
      startLive(cfg).then(function () {
        setFbResult('✅ 저장된 Firebase 설정으로 실시간 연결됐어요.', 'ok');
      }).catch(function (err) {
        console.warn('[Firebase 자동 연결 실패]', err);
        enterPreviewMode().then(function () {
          setFbResult('저장된 Firebase 설정으로 연결하지 못해 미리보기 모드로 전환했어요: ' + friendlyError(err), 'err');
        });
      });
    } else {
      enterPreviewMode();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
