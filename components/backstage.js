import { getEntities, getBackstageEpisodes, saveBackstageEpisodes, getMidnightChat, saveMidnightChat, saveBackstageLastViewed, getBackstageMemory, addBackstageMemory, getReadings, getNotebook, getFavoritism, getDailyPoll, get, set } from '../src/storage.js';
import { getMoonPhase } from '../src/moonphase.js';
import { callBackstage, callMidnightChat, callMidnightInteractivePrompt, callMidnightReply } from '../src/api.js';

const BS_DATA_VERSION = 3; // v3: channeled from a card spread

// cards per episode: 1 topic card + one per stretch of conversation
const SPREAD_SIZE = { morning: 3, afternoon: 4, night: 4, latenight: 5 };
const SLOT_MOOD = {
  morning: 'ตอนเช้า — เพิ่งตื่น งัวเงีย ประโยคสั้น คุยไม่นาน',
  afternoon: 'ตอนบ่าย — ว่างๆ คุยเล่นสบายๆ',
  night: 'ตอนค่ำ — อยู่กันพร้อมหน้า คุยได้ยาวขึ้น',
  latenight: 'ดึกแล้ว — เสียงเบาลง คุยเรื่องที่ลึกขึ้น จริงใจขึ้น',
};

const SLOTS = [
  { id: 'morning',   startRange: [7*60, 9*60+30] },
  { id: 'afternoon', startRange: [12*60, 14*60+30] },
  { id: 'night',     startRange: [19*60, 21*60+30] },
  { id: 'latenight', startRange: [23*60, 23*60+30] },
];

const REVEAL_INTERVAL_MIN = 11;
const REVEAL_INTERVAL_MAX = 13;

function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function shuffle(arr) { return [...arr].sort(() => Math.random() - 0.5); }

function todayBKK() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
}

// ก่อน 7am ให้นับเป็นวันก่อนหน้า (เพื่อให้ episode ดึกยังแสดงหลังเที่ยงคืน)
function backstageDateKey() {
  const { hour } = bkkParts();
  const base = hour < 7 ? new Date(Date.now() - 86400000) : new Date();
  return base.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
}

function bkkParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  const get = t => parseInt(parts.find(p => p.type === t)?.value ?? '0', 10);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}

function nowMinutesBKK() {
  const { hour, minute } = bkkParts();
  return hour * 60 + minute;
}

function todayStartMs() {
  const { year, month, day } = bkkParts();
  const pad = n => String(n).padStart(2, '0');
  return Date.parse(`${year}-${pad(month)}-${pad(day)}T00:00:00+07:00`);
}

function buildSlotStartTime(slot) {
  const [minM, maxM] = slot.startRange;
  const minutes = randInt(minM, maxM);
  const dayStart = todayStartMs();
  return dayStart + minutes * 60000;
}

function drawSpread(pool, n) {
  return shuffle(pool).slice(0, n).map(c => ({ ...c, reversed: Math.random() < 0.25 }));
}

// First card decides the room: Major → keeper, Cups → feelings (AI reads whether about keeper or each other), else house
function topicOf(card) {
  if (card.suit === 'Major') return 'keeper';
  if (card.suit === 'Cups') return 'either';
  return 'house';
}

function daysBetween(fromDate, toDate) {
  return Math.round((new Date(toDate).getTime() - new Date(fromDate).getTime()) / 86400000);
}
function readingTime(r) {
  const ts = parseInt(String(r.id || '').split('_')[1], 10);
  return Number.isFinite(ts) ? ts : new Date(r.date).getTime();
}

// What the app actually knows — the only facts about keeper the episode may use
function buildRoster(allEntities, cards) {
  const readings = getReadings();
  const today = todayBKK();
  return allEntities.map(e => {
    const mine = readings.filter(r => r.entity_id === e.id && r.messages?.length);
    const last = mine[mine.length - 1];
    const nb = getNotebook(e.id);
    const affinity = cards.map(c => {
      const n = mine.filter(r => r.cards?.some(x => x.id === c.id)).length;
      const note = (nb.notes?.[c.id] || '').trim();
      return (n || note) ? { name: c.nameTH || c.name, n, note } : null;
    }).filter(Boolean);
    return {
      entity: e,
      lastDaysAgo: last?.date ? Math.max(0, daysBetween(last.date, today)) : null,
      todayCount: mine.filter(r => r.date === today).length,
      recentTopics: mine.slice(-3).map(r => (r.question || '').trim().slice(0, 60)).filter(Boolean),
      signs: (nb.signs?.calling || []).slice(0, 3).map(s => `${s.e || ''} ${s.text || ''}`.trim()),
      affinity,
    };
  });
}

const MAX_EVENTS = 2;
// last-viewed time from before this visit — opening the page updates it, and that visit mustn't count as "listened"
let viewedBeforeVisit = null;

// Each event fires only when the spread or something real calls for it. Card-driven ones come first.
function collectEvents({ slot, cards, topic, allEntities, prevEpisodes, memory, state }) {
  const name = id => allEntities.find(e => e.id === id)?.name || '?';
  const today = todayBKK();
  const cardEvents = [];
  const realEvents = [];

  // 🃏 Knight mid-spread → someone walks in
  cards.forEach((c, i) => {
    if (i > 0 && /Knight/i.test(c.name || '')) {
      cardEvents.push({ text: `ในช่วงที่ ${i} มีพี่อีกคนเดินเข้ามาร่วมวง (ยังไม่ได้อยู่ในวงตั้งแต่แรก) — เลือกคนที่บุคลิกตรงกับพลังงานของไพ่ใบที่ ${i + 1}` });
    }
  });

  // 🃏 a card that came up in a recent episode → that thread comes back
  for (const c of cards) {
    const past = [...memory].reverse().find(m => m.cards?.includes(c.id));
    if (past) {
      cardEvents.push({ text: `เรื่องเก่าวนกลับมา: "${past.summary}" — มีคนทักว่าเรื่องนี้อีกแล้วเหรอ แล้วเรื่องค้างนั้นกลับมาคุยต่อในทางที่ไพ่ใบนี้พาไป` });
      break;
    }
  }

  const prevEp = prevEpisodes[prevEpisodes.length - 1];
  const lastViewed = viewedBeforeVisit ?? (get('backstage_last_viewed') || 0);

  // 👀 keeper really listened to the previous episode (at most once a day)
  if (prevEp && lastViewed >= prevEp.startTime && state.listenerDate !== today) {
    realEvents.push({ key: 'listener', text: 'มีคนรู้สึกขึ้นมาว่าตอนที่คุยกันรอบก่อน เหมือนมีใครแอบฟังอยู่ — ไม่มีใครแน่ใจ บางคนขนลุก บางคนหาว่าคิดไปเอง' });
  }

  // 💬 keeper talked to someone since the last episode (only when the room is on keeper)
  if (topic !== 'house') {
    const since = prevEp?.startTime || Date.now() - 6 * 3600000;
    const recent = getReadings().filter(r => r.messages?.length && readingTime(r) > since);
    const last = recent[recent.length - 1];
    if (last && allEntities.some(e => e.id === last.entity_id)) {
      realEvents.push({ key: 'chatted', entityId: last.entity_id, text: `${name(last.entity_id)} เพิ่งคุยกับคีปมา — ${name(last.entity_id)} ต้องอยู่ในวง และเล่าให้คนอื่นฟังว่าคีปมาหา (บอกแค่หัวข้อกว้างๆ ห้ามยกคำถามมาพูด)` });
    }
  }

  // 🐦 keeper logged seeing someone's sign in the last 3 days
  for (const e of allEntities) {
    const S = getNotebook(e.id).signs;
    const seen = (S?.log || []).filter(l => !(state.usedSigns || []).includes(l.id) && Date.now() - new Date(l.date).getTime() < 3 * 86400000);
    const l = seen[seen.length - 1];
    if (!l) continue;
    const call = (S.calling || []).find(c => c.id === l.what);
    const what = call ? `${call.e} ${call.text}` : (l.text || 'สัญญาณ');
    realEvents.push({ key: 'sign', signId: l.id, entityId: e.id, text: `คีปจดว่าเห็น "${what}"${l.text && call ? ` (${l.text})` : ''} — ${e.name} อยู่ในวงและรู้ว่าคีปเห็นแล้ว ปฏิกิริยาจะดีใจ เขิน หรือทำเป็นไม่รู้ ให้ไพ่เป็นตัวบอก ห้ามฟันธงว่าเป็นฝีมือตัวเอง` });
    break;
  }

  // 🏠 something real from the other rooms
  const fav = getFavoritism();
  if (fav?.scores?.length > 1 && fav.weekStart) {
    const sorted = [...fav.scores].sort((a, b) => b.score - a.score);
    // only news gets talked about: a new leader this week, once — not the standings every episode
    const boardKey = `${fav.weekStart}:${sorted[0].entityId}`;
    if (sorted[0].score > sorted[1].score && state.boardKey !== boardKey) {
      realEvents.push({ key: 'board', boardKey, text: `บอร์ดลูกรักสัปดาห์นี้เพิ่งเปลี่ยนคนนำ: ตอนนี้ ${name(sorted[0].entityId)} นำอยู่ (${sorted[0].score} คะแนน) ส่วน ${name(sorted[sorted.length - 1].entityId)} อยู่ท้าย — พูดถึงแค่ประโยคสองประโยคถ้ามีคนเกี่ยวข้องอยู่ในวง ไม่ต้องเป็นเรื่องหลัก` });
    }
  }
  const poll = getDailyPoll();
  if (poll?.date === today && poll.entityVotes?.length && state.pollDate !== today) {
    const tally = {};
    [...poll.entityVotes.map(v => v.votedFor), poll.userVote].filter(Boolean).forEach(v => { tally[v] = (tally[v] || 0) + 1; });
    const top = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
    if (top) realEvents.push({ key: 'poll', text: `วันนี้ศาลเตี้ยชี้ตัวถามว่า "${poll.question}" แล้ว ${top[0]} โดนชี้มากที่สุด — มีคนแซวสั้นๆ ไม่ต้องเป็นเรื่องหลัก` });
  }

  // 🎂 a real anniversary with keeper (first chat) — 1 month, 100 days, and every 100 after
  for (const e of allEntities) {
    const first = getReadings().find(r => r.entity_id === e.id && r.messages?.length);
    if (!first?.date) continue;
    const d = daysBetween(first.date, today);
    const label = d === 30 ? 'ครบ 1 เดือน' : d > 0 && d % 100 === 0 ? `ครบ ${d} วัน` : d > 0 && d % 365 === 0 ? `ครบ ${d / 365} ปี` : '';
    if (label && !(state.anniv || []).includes(`${e.id}:${d}`)) {
      realEvents.push({ key: 'anniv', annivKey: `${e.id}:${d}`, entityId: e.id, text: `วันนี้${label}ที่คีปมาคุยกับ ${e.name} ครั้งแรก — ${e.name} อยู่ในวง มีคนพูดถึงเรื่องนี้` });
      break;
    }
  }

  const picked = cardEvents.slice(0, MAX_EVENTS);
  // board + poll are side chatter: at most one of them per episode, and it never pushes out real news
  const chatter = shuffle(realEvents.filter(e => e.key === 'board' || e.key === 'poll')).slice(0, 1);
  const pool = [...shuffle(realEvents.filter(e => e.key !== 'board' && e.key !== 'poll')), ...chatter];
  while (picked.length < MAX_EVENTS && pool.length) picked.push(pool.shift());
  return picked;
}

// Siblings who haven't been heard in a while get a nudge, so the most-chatted one doesn't own every episode
function quietOnes(allEntities, memory) {
  const recent = memory.slice(-3);
  if (recent.length < 3) return [];
  const heard = new Set(recent.flatMap(m => m.cast || []));
  return allEntities.filter(e => !heard.has(e.id)).map(e => e.name);
}

function moonMood(slot) {
  if (slot.id !== 'night' && slot.id !== 'latenight') return '';
  const m = getMoonPhase();
  if (m.nameTH === 'พระจันทร์เต็มดวง') return 'คืนนี้พระจันทร์เต็มดวง (จริง) — บรรยากาศคึกกว่าปกติ ใจคนเปิดง่าย พูดอะไรตรงๆ ออกมามากกว่าปกติ';
  if (m.nameTH === 'พระจันทร์ดับ') return 'คืนนี้เดือนมืด (จริง) — บ้านเงียบกว่าปกติ เสียงเบา บางคนพูดสิ่งที่ปกติไม่พูด';
  return '';
}

async function generateEpisode(slot, allEntities, cardsPool, prevEpisodes = []) {
  const cards = drawSpread(cardsPool, SPREAD_SIZE[slot.id] || 4);
  const topic = topicOf(cards[0]);
  const roster = buildRoster(allEntities, cards);
  const memory = getBackstageMemory().slice(-4);
  const state = get('backstage_state') || {};
  const events = collectEvents({ slot, cards, topic, allEntities, prevEpisodes, memory, state });
  if (events.length < MAX_EVENTS && topic !== 'house' && Math.random() < 0.25) {
    events.push({ text: 'ข้อความสุดท้าย: คนหนึ่งพูดประโยคเดียวที่เหมือนตั้งใจให้คีปได้ยิน — มาจากไพ่ใบสุดท้าย ไม่ใช่คำแนะนำ ไม่ใช่ปรัชญา' });
  }

  const res = await callBackstage({
    roster, cards, topic, memory, events: events.map(e => e.text),
    mood: [SLOT_MOOD[slot.id] || '', moonMood(slot)].filter(Boolean).join(' / '),
    quiet: quietOnes(allEntities, getBackstageMemory()),
  });

  const ids = new Set(allEntities.map(e => e.id));
  const messages = res.messages
    .filter(m => ids.has(m.entityId) && (m.text || '').trim())
    .map(m => ({ entityId: m.entityId, text: m.text.trim(), revealDelay: 0 }));
  if (messages.length < 4) throw new Error('บทสนทนาสั้นเกินไป');

  const cast = [...new Set(messages.map(m => m.entityId))];
  const mode = topic !== 'either' ? topic : (res.topic === 'keeper' ? 'keeper' : 'house');
  if (res.summary) addBackstageMemory({ date: todayBKK(), slot: slot.id, mode, summary: res.summary, cards: cards.map(c => c.id), cast });

  // remember one-off events so they don't fire again
  const next = { ...state };
  events.forEach(e => {
    if (e.key === 'listener') next.listenerDate = todayBKK();
    if (e.boardKey) next.boardKey = e.boardKey;
    if (e.key === 'poll') next.pollDate = todayBKK();
    if (e.signId) next.usedSigns = [...(next.usedSigns || []), e.signId].slice(-30);
    if (e.annivKey) next.anniv = [...(next.anniv || []), e.annivKey].slice(-30);
  });
  set('backstage_state', next);

  return {
    id: `ep_${slot.id}`,
    slot: slot.id,
    startTime: buildSlotStartTime(slot),
    mode,
    cards: cards.map(c => ({ id: c.id, name: c.name, nameTH: c.nameTH, reversed: c.reversed })),
    summary: res.summary,
    entityIds: cast,
    messages,
    generated: true,
  };
}

function getVisibleMessages(episode) {
  const now = Date.now();
  return episode.messages.filter(m => now >= episode.startTime + m.revealDelay * 60000);
}

function getNextLocked(episode) {
  const visible = getVisibleMessages(episode);
  return episode.messages[visible.length] || null;
}

function esc(s) { return (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function renderEpisode(episode, allEntities, prevCount = 0) {
  const visible = getVisibleMessages(episode);
  const nextLocked = getNextLocked(episode);

  if (!visible.length) return '';

  function entityStyle(entityId) {
    const entity = allEntities.find(e => e.id === entityId);
    const c = entity?.color_primary || 'var(--accent-deep)';
    const bg = entity?.color_secondary || 'rgba(255,182,193,0.15)';
    return `--bs-c:${c};--bs-bg:${bg}`;
  }

  let prevId = null;
  const msgHtml = visible.map((m, i) => {
    const entity = allEntities.find(e => e.id === m.entityId);
    const name = esc(entity?.name || m.entityId);
    const icon = esc(entity?.icon || '🌙');
    const showHeader = m.entityId !== prevId;
    prevId = m.entityId;
    const header = showHeader
      ? `<div class="bs-msg-header"><span class="bs-avatar">${icon}</span><span class="bs-sender-name">${name}</span></div>`
      : '';
    const isNew = i >= prevCount;
    const styleStr = isNew
      ? `${entityStyle(m.entityId)};opacity:0;transform:translateY(8px)`
      : entityStyle(m.entityId);
    const reaction = episode.reactions?.[i];
    const reactionBadge = reaction ? `<div class="bs-reaction-badge">${reaction}</div>` : '';
    const reactBtn = !m.whisper ? `<button class="bs-react-btn">${reaction || '+'}</button>` : '';
    const whisperClass = m.whisper ? ' bs-whisper' : '';
    const bubbleContent = isNew
      ? `<div class="bs-bubble bs-typewriter${whisperClass}" data-fulltext="${esc(m.text).replace(/"/g, '&quot;')}"></div>`
      : `<div class="bs-bubble${whisperClass}">${esc(m.text)}</div>`;
    return `<div class="bs-msg-group${showHeader ? '' : ' bs-continued'}" data-ep-id="${episode.id}" data-msg-idx="${i}" style="${styleStr}">${header}<div class="bs-bubble-row">${bubbleContent}${reactBtn}</div>${reactionBadge}</div>`;
  }).join('');

  const lockedHtml = '';

  const isDone = !nextLocked && visible.length === episode.messages.length;
  const channeled = !!episode.cards?.length;
  const startHtml = channeled ? `<div class="bs-fade">░ …ได้ยินเสียงคุยกันแว่วๆ ░</div>` : '';
  const cardsHtml = channeled
    ? `<details class="bs-cards"><summary>🃏</summary><div class="bs-cards-list">${episode.cards.map(c => `<span class="bs-card-chip">${esc(c.nameTH || c.name)}${c.reversed ? ' ↺' : ''}</span>`).join('')}</div></details>`
    : '';
  const endHtml = !isDone ? ''
    : channeled ? `<div class="bs-fade">░ …เสียงเบาลงจนไม่ได้ยิน ░</div>${cardsHtml}`
    : `<div class="bs-end-hint">✦ บทสนทนาเงียบลงไปแล้ว</div>`;

  return startHtml + msgHtml + lockedHtml + endHtml;
}

export async function renderBackstage(container, sub) {
  const allEntities = getEntities();
  if (!allEntities.length) {
    container.innerHTML = `<div class="page"><div class="empty-state"><div class="empty-icon">👁</div><p>ยังไม่มีตน — เพิ่มตนก่อนนะ</p></div></div>`;
    return;
  }
  viewedBeforeVisit = get('backstage_last_viewed') || 0;
  saveBackstageLastViewed();

  if (sub === 'midnight') {
    container.innerHTML = `
      <div class="page backstage-page">
        <div class="backstage-header">
          <div class="backstage-tabs">
            <a href="#/backstage" class="backstage-tab-btn">✦ บทสนทนาลับ</a>
            <a href="#/backstage/midnight" class="backstage-tab-btn active">🌙 หลังเที่ยงคืน</a>
          </div>
        </div>
        <div id="midnight-content"></div>
      </div>`;
    const midnightContent = container.querySelector('#midnight-content');
    const h = nowHourBKK();
    if (h < 0 || h > 4) {
      midnightContent.innerHTML = `<div class="backstage-empty"><p>กลับมาอีกทีตอนกลางดึก...</p></div>`;
    } else {
      await renderMidnightSection(midnightContent, allEntities);
    }
    return;
  }

  container.innerHTML = `
    <div class="page backstage-page">
      <div class="backstage-header">
        <div class="backstage-tabs">
          <a href="#/backstage" class="backstage-tab-btn active">✦ บทสนทนาลับ</a>
          <a href="#/backstage/midnight" class="backstage-tab-btn">🌙 หลังเที่ยงคืน</a>
        </div>
      </div>
      <div id="backstage-episodes"></div>
    </div>`;

  const epContainer = container.querySelector('#backstage-episodes');

  let cardsPool;
  try {
    const data = await fetch('data/cards.json').then(r => r.json());
    cardsPool = data.tarot || [];
  } catch {
    epContainer.innerHTML = `<div class="empty-state"><p>โหลดไพ่ไม่ได้</p></div>`;
    return;
  }

  const today = backstageDateKey();
  const nowMin = nowMinutesBKK();
  let saved = getBackstageEpisodes();

  if (!saved || saved.date !== today || saved.version !== BS_DATA_VERSION) {
    saved = { version: BS_DATA_VERSION, date: today, episodes: [] };
  }

  // Remove expired episodes (> 24h old)
  saved.episodes = saved.episodes.filter(ep => Date.now() - ep.startTime < 24 * 60 * 60 * 1000);

  async function generateAndRender(bypassTime = false) {
    // ก่อน 7am และไม่มี episode เลย → bypass time เพื่อ generate ได้ทันที
    if (!bypassTime && nowMin < SLOTS[0].startRange[0] && !saved.episodes.length) {
      bypassTime = true;
    }

    if (saved.episodes.length) drawEpisodes();

    for (const slot of SLOTS) {
      const alreadyExists = saved.episodes.find(ep => ep.slot === slot.id);
      if (alreadyExists) continue;
      if (!bypassTime && nowMin < slot.startRange[0]) continue;

      if (!saved.episodes.length) {
        const loadDiv = document.createElement('div');
        loadDiv.className = 'bs-episode';
        epContainer.innerHTML = '';
        epContainer.appendChild(loadDiv);
        showGeneratingState(loadDiv, allEntities);
      }

      try {
        const ep = await generateEpisode(slot, allEntities, cardsPool, saved.episodes);
        if (bypassTime) ep.startTime = Date.now() - (REVEAL_INTERVAL_MAX * 60 * 1000 * 8);
        saved.episodes.push(ep);
        saveBackstageEpisodes(saved);
        break;
      } catch {
        if (!saved.episodes.length) {
          epContainer.innerHTML = `<div class="backstage-empty"><p>มีคนขวางไม่ให้ดู — ลองอีกครั้ง</p></div>`;
          return;
        }
      }
    }
    drawEpisodes();
  }

  const epRenderedCounts = {};
  let typingInProgress = false;

  const pause = ms => new Promise(r => setTimeout(r, ms));

  function showGeneratingState(div, entities) {
    const hint = document.createElement('div');
    hint.className = 'bs-generating';
    hint.textContent = 'กำลังแนบหูฟัง...';
    div.appendChild(hint);

    let secs = 0;
    const timer = setInterval(() => {
      if (!document.contains(hint)) { clearInterval(timer); return; }
      secs++;
      hint.textContent = `กำลังแนบหูฟัง... (${secs} วิ)`;
    }, 1000);

    const widths = [60, 75, 45, 82, 55, 70, 40, 68];
    const skeletonEntities = shuffle(entities);
    for (let i = 0; i < 8; i++) {
      const entity = skeletonEntities[i % skeletonEntities.length];
      const c  = entity.color_primary   || 'var(--accent-deep)';
      const bg = entity.color_secondary || 'rgba(255,182,193,0.15)';
      const group = document.createElement('div');
      group.className = 'bs-msg-group bs-continued';
      group.style.cssText = `--bs-c:${c};--bs-bg:${bg}`;
      group.innerHTML = `<div class="bs-bubble-row"><div class="bs-bubble bs-skeleton" style="width:${widths[i % widths.length]}%"></div></div>`;
      div.appendChild(group);
    }
  }

  async function runTypewriters(bubbles) {
    typingInProgress = true;
    const fast = bubbles.length > 5;
    const charMs = fast ? 7 : 22;
    const gapMs  = fast ? 20 : 65;

    for (const bubble of bubbles) {
      const group = bubble.closest('[data-msg-idx]');
      if (!group || !document.contains(group)) break;

      const text = bubble.dataset.fulltext || '';

      group.getBoundingClientRect();
      group.style.transition = 'opacity 0.18s ease, transform 0.18s ease';
      group.style.opacity = '1';
      group.style.transform = 'translateY(0)';
      await pause(55);

      for (let j = 1; j <= text.length; j++) {
        if (!document.contains(bubble)) { typingInProgress = false; return; }
        bubble.textContent = text.slice(0, j);
        await pause(charMs);
      }

      await pause(gapMs);
    }
    typingInProgress = false;
  }

  function drawEpisodes() {
    if (typingInProgress) return;
    epContainer.innerHTML = '';

    if (!saved.episodes.length) {
      epContainer.innerHTML = `
        <div class="backstage-empty">
          <p>บทสนทนายังไม่เริ่ม — กลับมาใหม่หลัง ${formatTime(SLOTS[0].startRange[0])} น.</p>
        </div>`;
      return;
    }

    const newBubbles = [];

    for (let i = 0; i < saved.episodes.length; i++) {
      const ep = saved.episodes[i];
      const visible = getVisibleMessages(ep);
      const isDone = visible.length === ep.messages.length && ep.messages.length > 0;
      const isLast = i === saved.episodes.length - 1;

      if (isDone && !isLast) {
        const details = document.createElement('details');
        details.className = 'bs-episode-collapsed';
        details.innerHTML = `
          <summary class="bs-episode-drift">บทสนทนานี้ค่อยๆลอยไปตามลม...</summary>
          <div class="bs-episode bs-episode-archived">${renderEpisode(ep, allEntities, Infinity)}</div>`;
        epContainer.appendChild(details);
        const div = document.createElement('div');
        div.className = 'bs-episode-divider';
        epContainer.appendChild(div);
      } else {
        const prevCount = epRenderedCounts[ep.id] || 0;
        const newVisible = visible.length;
        epRenderedCounts[ep.id] = newVisible;
        const div = document.createElement('div');
        div.className = 'bs-episode';
        div.innerHTML = renderEpisode(ep, allEntities, prevCount);
        div.querySelectorAll('.bs-typewriter').forEach(b => newBubbles.push(b));
        epContainer.appendChild(div);
      }
    }

    const footer = document.createElement('div');
    footer.className = 'bs-footer';
    footer.textContent = '👁 กำลังแอบดูอยู่';
    epContainer.appendChild(footer);

    if (newBubbles.length) runTypewriters(newBubbles);
  }

  try {
    await generateAndRender(false);
  } catch {
    if (!epContainer.hasChildNodes()) {
      epContainer.innerHTML = `<div class="backstage-empty"><p>มีคนขวางไม่ให้ดู — ลองอีกครั้ง</p></div>`;
    }
  }

  // ── Emoji reactions ──
  const EMOJIS = ['❤️', '😂', '😮', '😢', '💀', '🙄', '🥹', '👀'];
  let activePicker = null;

  function closePicker() { activePicker?.remove(); activePicker = null; }

  epContainer.addEventListener('click', e => {
    // Emoji button click
    const emojiBtn = e.target.closest('.bs-emoji-btn');
    if (emojiBtn && activePicker) {
      e.stopPropagation();
      const group = activePicker.closest('[data-msg-idx]');
      const epId = group?.dataset.epId;
      const msgIdx = parseInt(group?.dataset.msgIdx);
      const ep = saved.episodes.find(x => x.id === epId);
      if (ep) {
        if (!ep.reactions) ep.reactions = {};
        const emoji = emojiBtn.dataset.emoji;
        if (emoji) ep.reactions[msgIdx] = emoji; else delete ep.reactions[msgIdx];
        saveBackstageEpisodes(saved);
      }
      closePicker();
      drawEpisodes();
      return;
    }

    // Bubble or react-btn click — open/close picker
    const bubble = e.target.closest('.bs-bubble:not(.bs-typing), .bs-react-btn');
    const group = bubble?.closest('[data-msg-idx]');

    if (activePicker) {
      const same = activePicker.closest('[data-msg-idx]') === group;
      closePicker();
      if (same) return;
    }
    if (!group) return;

    const epId = group.dataset.epId;
    const msgIdx = parseInt(group.dataset.msgIdx);
    const ep = saved.episodes.find(x => x.id === epId);
    const cur = ep?.reactions?.[msgIdx];

    activePicker = document.createElement('div');
    activePicker.className = 'bs-emoji-picker';
    activePicker.innerHTML = EMOJIS.map(em =>
      `<button class="bs-emoji-btn${em === cur ? ' active' : ''}" data-emoji="${em}">${em}</button>`
    ).join('') + (cur ? `<button class="bs-emoji-btn bs-emoji-clear" data-emoji="">✕</button>` : '');
    group.appendChild(activePicker);
  });

  // Auto-refresh every minute to reveal new messages
  let refreshTimer = setInterval(() => {
    if (!document.querySelector('.backstage-page')) { clearInterval(refreshTimer); return; }
    drawEpisodes();
  }, 60000);
}

function formatTime(totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${h}:${m.toString().padStart(2, '0')}`;
}

// ── Midnight Chat ─────────────────────────────────────────────────────────────
function nowHourBKK() {
  return bkkParts().hour;
}

function midnightDateKey() {
  const { hour } = bkkParts();
  const date = hour < 5 ? new Date(Date.now() - 86400000) : new Date();
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
}

// Generate backstage episodes in background (no DOM) — call on load + every minute
export async function prefetchBackstageEpisodes() {
  const allEntities = getEntities();
  if (!allEntities.length) return;

  const today = backstageDateKey();
  const nowMin = nowMinutesBKK();
  let saved = getBackstageEpisodes();
  if (!saved || saved.date !== today || saved.version !== BS_DATA_VERSION) saved = { version: BS_DATA_VERSION, date: today, episodes: [] };
  saved.episodes = saved.episodes.filter(ep => Date.now() - ep.startTime < 24 * 60 * 60 * 1000);

  const dueSlot = SLOTS.find(slot =>
    !saved.episodes.find(ep => ep.slot === slot.id) && nowMin >= slot.startRange[0]
  );
  if (!dueSlot) return;

  let cardsPool;
  try {
    const data = await fetch('data/cards.json').then(r => r.json());
    cardsPool = data.tarot || [];
  } catch { return; }

  try {
    const ep = await generateEpisode(dueSlot, allEntities, cardsPool, saved.episodes);
    saved.episodes.push(ep);
    saveBackstageEpisodes(saved);
  } catch {}
}

const MIDNIGHT_GIMMICKS = ['silence', 'dots', 'confess', 'philosophy', 'secret', 'disagree'];

// Generate midnight chat data in background (no DOM) — call on load + every minute
export async function prefetchMidnightChat() {
  const h = nowHourBKK();
  if (h < 0 || h > 4) return; // ไม่ใช่ช่วงเที่ยงคืน

  const dateKey = midnightDateKey();
  const mc = getMidnightChat();
  if (mc?.date === dateKey) return; // มีแล้ว ไม่ต้อง generate ซ้ำ

  const allEntities = getEntities();
  if (!allEntities.length) return;

  let cardsPool;
  try {
    const data = await fetch('data/cards.json').then(r => r.json());
    cardsPool = data.tarot || [];
  } catch { return; }

  const useInteractive = Math.random() < 0.4;

  if (useInteractive) {
    const entity = allEntities[Math.floor(Math.random() * allEntities.length)];
    let prompt = '';
    try { prompt = await callMidnightInteractivePrompt(entity); } catch {}
    saveMidnightChat({
      date: dateKey,
      messages: [],
      startTime: Date.now(),
      interactive: prompt ? { entityId: entity.id, prompt, userReply: null, card: null, reply: null } : null,
    });
  } else {
    const gimmickCount = Math.random() < 0.5 ? 2 : 1;
    const gimmicks = [...MIDNIGHT_GIMMICKS].sort(() => Math.random() - 0.5).slice(0, gimmickCount);
    const entityCards = allEntities.map(e => ({ entityId: e.id, card: cardsPool[Math.floor(Math.random() * cardsPool.length)] }));
    let rawMessages;
    try { rawMessages = await callMidnightChat(allEntities, entityCards, gimmicks); } catch { return; }
    const half = Math.floor(rawMessages.length / 2);
    const revealInterval = 3 + Math.floor(Math.random() * 3);
    const messages = rawMessages.map((m, i) => ({
      ...m,
      revealDelay: i < half ? 0 : (i - half + 1) * revealInterval,
    }));
    saveMidnightChat({ date: dateKey, messages, startTime: Date.now(), interactive: null });
  }
}

export async function renderMidnightSection(container, allEntities) {
  const section = document.createElement('div');
  section.className = 'midnight-section';
  container.appendChild(section);

  const dateKey = midnightDateKey();
  let mc = getMidnightChat();
  if (mc?.date !== dateKey) mc = null;

  // แสดง loading เฉพาะตอนที่ต้อง generate เท่านั้น
  if (!mc) {
    section.innerHTML = `<div class="midnight-loading" style="text-align:center;color:var(--text-soft);padding:24px;font-style:italic">กำลังแอบฟังเรื่องที่คุณไม่ควรได้ยิน...</div>`;
  }

  let cardsPool = [];
  try {
    const data = await fetch('data/cards.json').then(r => r.json());
    cardsPool = data.tarot || [];
  } catch {
    if (!mc) { section.querySelector('.midnight-loading').textContent = 'โหลดไพ่ไม่ได้'; return; }
  }

  if (!mc) {
    const useInteractive = Math.random() < 0.4;

    if (useInteractive && allEntities.length) {
      // คืนนี้เป็นคืนที่พี่ทักมา — ไม่มีบทสนทนากลุ่ม
      const entity = allEntities[Math.floor(Math.random() * allEntities.length)];
      let prompt = '';
      try { prompt = await callMidnightInteractivePrompt(entity); } catch {}
      mc = {
        date: dateKey,
        messages: [],
        startTime: Date.now(),
        interactive: prompt ? { entityId: entity.id, prompt, userReply: null, card: null, reply: null } : null,
      };
      saveMidnightChat(mc);
    } else {
      // คืนนี้เป็นคืนบทสนทนา
      const gimmickCount = Math.random() < 0.5 ? 2 : 1;
      const shuffled = [...MIDNIGHT_GIMMICKS].sort(() => Math.random() - 0.5);
      const gimmicks = shuffled.slice(0, gimmickCount);
      const entityCards = allEntities.map(e => ({ entityId: e.id, card: cardsPool[Math.floor(Math.random() * cardsPool.length)] }));

      let rawMessages;
      try {
        rawMessages = await callMidnightChat(allEntities, entityCards, gimmicks);
      } catch (err) {
        console.error('Midnight chat error:', err);
        const msg = err?.message || 'unknown error';
        section.innerHTML = `
          <div style="text-align:center;padding:24px">
            <p style="color:var(--text-soft);margin-bottom:6px">มีคนขวางไม่ให้ดู</p>
            <p style="font-size:0.72rem;color:var(--text-soft);opacity:0.55;margin-bottom:14px">${esc(msg)}</p>
            <button class="btn btn-ghost" id="midnight-retry-btn" style="font-size:0.8rem">↺ ลองใหม่</button>
          </div>`;
        section.querySelector('#midnight-retry-btn')?.addEventListener('click', async () => {
          section.remove();
          await renderMidnightSection(container, allEntities);
        });
        return;
      }

      const half = Math.floor(rawMessages.length / 2);
      const revealInterval = 3 + Math.floor(Math.random() * 3);
      const messages = rawMessages.map((m, i) => ({
        ...m,
        revealDelay: i < half ? 0 : (i - half + 1) * revealInterval,
      }));

      mc = { date: dateKey, messages, startTime: Date.now(), interactive: null };
      saveMidnightChat(mc);
    }
  }

  drawMidnightSection(section, mc, allEntities, cardsPool);

  const timer = setInterval(() => {
    if (!document.contains(section)) { clearInterval(timer); return; }
    drawMidnightSection(section, getMidnightChat() || mc, allEntities, cardsPool);
  }, 30000);
}

function drawMidnightSection(section, mc, allEntities, cardsPool) {
  const now = Date.now();
  const visible = mc.messages.filter(m => now >= mc.startTime + m.revealDelay * 60000);
  const nextLocked = mc.messages[visible.length] || null;

  const lastCount = parseInt(section.dataset.renderedCount || '0');
  let animIdx = 0; // stagger counter for new messages only

  function entityStyle(entityId) {
    const e = allEntities.find(x => x.id === entityId);
    return `--bs-c:${e?.color_primary || 'var(--accent-deep)'};--bs-bg:${e?.color_secondary || 'rgba(255,182,193,0.15)'}`;
  }

  let prevId = null;
  const msgsHtml = visible.map((m, i) => {
    const e = allEntities.find(x => x.id === m.entityId);
    const showHeader = m.entityId !== prevId;
    prevId = m.entityId;
    const header = showHeader
      ? `<div class="bs-msg-header"><span class="bs-avatar">${esc(e?.icon || '🌙')}</span><span class="bs-sender-name">${esc(e?.name || m.entityId)}</span></div>`
      : '';
    const isNew = i >= lastCount;
    const animStyle = isNew ? ` style="${entityStyle(m.entityId)};animation-delay:${animIdx++ * 0.08}s"` : ` style="${entityStyle(m.entityId)}"`;
    const animClass = isNew ? ' mn-bubble-in' : ' mn-no-anim';
    return `<div class="bs-msg-group${showHeader ? '' : ' bs-continued'}${animClass}"${animStyle}>${header}<div class="bs-bubble-row"><div class="bs-bubble">${esc(m.text)}</div></div></div>`;
  }).join('');

  let lockedHtml = '';
  if (nextLocked) {
    const e = allEntities.find(x => x.id === nextLocked.entityId);
    const showHeader = nextLocked.entityId !== prevId;
    const msLeft = Math.ceil((mc.startTime + nextLocked.revealDelay * 60000 - now) / 60000);
    const timeHint = msLeft <= 1 ? 'กำลังจะส่ง...' : `อีก ${msLeft} นาที`;
    lockedHtml = `<div class="bs-msg-group" style="${entityStyle(nextLocked.entityId)}">
      ${showHeader ? `<div class="bs-msg-header"><span class="bs-avatar">${esc(e?.icon || '🌙')}</span><span class="bs-sender-name">${esc(e?.name || '?')}</span></div>` : ''}
      <div class="bs-bubble-row"><div class="bs-bubble bs-typing"><span class="bs-dots"><span>●</span><span>●</span><span>●</span></span></div></div>
    </div>
    <div class="midnight-time-hint">${timeHint}</div>`;
  }

  let interactiveHtml = '';
  if (mc.interactive) {
    const iv = mc.interactive;
    const e = allEntities.find(x => x.id === iv.entityId);
    const style = entityStyle(iv.entityId);
    if (iv.reply) {
      interactiveHtml = `<div class="midnight-interactive">
        <div class="midnight-interactive-label">💬 ${esc(e?.name || '?')} ทักมาหาคุณ</div>
        <div class="bs-msg-group" style="${style}">
          <div class="bs-msg-header"><span class="bs-avatar">${esc(e?.icon || '🌙')}</span><span class="bs-sender-name">${esc(e?.name || '?')}</span></div>
          <div class="bs-bubble-row"><div class="bs-bubble">${esc(iv.prompt)}</div></div>
        </div>
        <div class="bs-msg-group bs-continued" style="--bs-c:var(--accent-deep);--bs-bg:var(--accent)">
          <div class="bs-bubble-row"><div class="bs-bubble">${esc(iv.userReply)}</div></div>
        </div>
        <div class="bs-msg-group" style="${style}">
          <div class="bs-bubble-row"><div class="bs-bubble">${esc(iv.reply)}</div></div>
        </div>
      </div>`;
    } else {
      interactiveHtml = `<div class="midnight-interactive" id="midnight-iv">
        <div class="midnight-interactive-label">💬 ${esc(e?.name || '?')} ทักมาหาคุณ</div>
        <div class="bs-msg-group" style="${style}">
          <div class="bs-msg-header"><span class="bs-avatar">${esc(e?.icon || '🌙')}</span><span class="bs-sender-name">${esc(e?.name || '?')}</span></div>
          <div class="bs-bubble-row"><div class="bs-bubble">${esc(iv.prompt)}</div></div>
        </div>
        <div class="midnight-reply-row">
          <input class="input midnight-reply-input" id="midnight-reply-input" placeholder="ตอบกลับ..." maxlength="200">
          <button class="btn btn-primary btn-sm" id="midnight-reply-btn">ส่ง</button>
        </div>
      </div>`;
    }
  }

  section.dataset.renderedCount = visible.length;
  const ivAnimClass = section.dataset.ivRendered ? '' : ' mn-bubble-in';
  if (mc.interactive) section.dataset.ivRendered = '1';

  section.innerHTML = `
    ${interactiveHtml.replace('class="midnight-interactive"', `class="midnight-interactive${ivAnimClass}"`)}
    <div class="bs-episode">${msgsHtml}${lockedHtml}</div>`;

  const replyBtn = section.querySelector('#midnight-reply-btn');
  if (replyBtn) {
    replyBtn.addEventListener('click', async () => {
      const input = section.querySelector('#midnight-reply-input');
      const userMsg = input?.value?.trim();
      if (!userMsg) return;
      replyBtn.disabled = true; replyBtn.textContent = '⏳';

      const card = cardsPool[Math.floor(Math.random() * cardsPool.length)];
      const iv = mc.interactive;
      const entity = allEntities.find(x => x.id === iv.entityId);

      let reply = '';
      try { reply = await callMidnightReply(entity, userMsg, card); } catch {}

      const updated = { ...mc, interactive: { ...iv, userReply: userMsg, card, reply } };
      saveMidnightChat(updated);
      mc = updated;
      drawMidnightSection(section, updated, allEntities, cardsPool);
    });
  }
}

