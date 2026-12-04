// 🃏 ไพ่แห่งวันนี้ — one card a day, read by a randomly chosen พี่.
// The พี่ gives only the voice; every line of the reading comes from the card's meaning.
import { getSettings, getCardOfDay, saveCardOfDay, getCardOfDayHistory, getEntities, getNotebook } from '../src/storage.js';
import { callCardOfDayReading } from '../src/api.js';
import { COTD_SECTIONS } from '../src/prompts.js';

const ROMAN = ['0','I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII','XIII','XIV','XV','XVI','XVII','XVIII','XIX','XX','XXI'];
const EL_EMOJI = { 'ไฟ': '🔥', 'น้ำ': '🌊', 'อากาศ': '💨', 'ดิน': '🌿' };

function thaiDateStr() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
}

function randomEntity() {
  const list = getEntities();
  return list.length ? list[Math.floor(Math.random() * list.length)] : null;
}

function withReader(saved) {
  // Give today's card a reader if it has none (or the reader was deleted). The card itself never changes.
  const ent = saved.entityId && getEntities().find(e => e.id === saved.entityId);
  if (ent) return { saved, entity: ent };
  const pick = randomEntity();
  if (!pick) return { saved, entity: null };
  const next = { ...saved, entityId: pick.id, entityName: pick.name, entityIcon: pick.icon || '🌙', reading: null };
  saveCardOfDay(next);
  return { saved: next, entity: pick };
}

export async function renderCardOfDayPage(container, sub) {
  if (sub === 'history') return renderHistory(container);

  const settings = getSettings();
  const saved = getCardOfDay();
  if (saved?.date === thaiDateStr() && saved?.card) {
    const { saved: s, entity } = withReader(saved);
    renderCard(container, s, entity, settings);
    return;
  }
  renderFaceDown(container);
}

const EL_CLASS = { 'ไฟ': 'el-fire', 'น้ำ': 'el-water', 'อากาศ': 'el-air', 'ดิน': 'el-earth' };
const elClass = card => EL_CLASS[card?.element] || 'el-air';

function heroTop(withHistory) {
  return `<div class="h-hero-top">
    <a href="#/today" class="cd-pill">← วันนี้</a>
    ${withHistory && getCardOfDayHistory().length ? `<a href="#/card-of-day/history" class="cd-pill">📅 ย้อนดูไพ่</a>` : ''}
  </div>
  <div class="cd-label">ไพ่แห่งวันนี้</div>`;
}

function renderFaceDown(container) {
  container.innerHTML = `
    <div class="h-page cd">
      <div class="h-hero cd-hero">
        ${heroTop(true)}
        <div class="cd-card back"><div class="cd-card-in"><div class="cd-card-el">✦</div></div></div>
        <button class="cd-btn" id="cotd-draw-btn">🔮 เปิดไพ่วันนี้</button>
      </div>
      <div class="cd-body">
        <p class="cd-note">พี่คนหนึ่งจะมาอ่านไพ่ให้ · ไพ่ค้างไว้จนเที่ยงคืน (เวลาไทย)</p>
      </div>
    </div>`;

  container.querySelector('#cotd-draw-btn').addEventListener('click', async () => {
    const btn = container.querySelector('#cotd-draw-btn');
    btn.disabled = true;
    btn.textContent = '⏳ กำลังเปิดไพ่...';

    let card;
    try {
      const data = await fetch('data/cards.json').then(r => r.json());
      const pool = data.tarot || [];
      card = pool[Math.floor(Math.random() * pool.length)];
    } catch {
      btn.disabled = false;
      btn.textContent = '🔮 เปิดไพ่วันนี้';
      return;
    }

    const entity = randomEntity();
    const saved = {
      date: thaiDateStr(), card,
      entityId: entity?.id || null, entityName: entity?.name || '', entityIcon: entity?.icon || '🌙',
      reading: null
    };
    saveCardOfDay(saved);
    renderCard(container, saved, entity, getSettings());
  });
}

function numOf(card) {
  return card.suit === 'Major' && card.number !== undefined
    ? (ROMAN[card.number] || card.number)
    : (card.number ?? '');
}

function cardFace(card) {
  const n = numOf(card);
  return `<div class="cd-card"><div class="cd-card-in">
      <div class="cd-card-el">${EL_EMOJI[card.element] || '✨'}</div>
      ${n !== '' ? `<div class="cd-card-num">${n}</div>` : ''}
    </div></div>
    <div class="cd-name">${esc(card.name)}</div>
    ${card.nameTH ? `<div class="cd-name-th">${esc(card.nameTH)}</div>` : ''}`;
}

function readingHTML(reading, skip = []) {
  return COTD_SECTIONS.filter(([k]) => !skip.includes(k) && reading[k]).map(([k, em, label]) => `
    <div class="cd-sec${k === 'todo' ? ' todo' : ''}">
      <div class="cd-sec-h">${em} ${label}</div>
      <p>${escMsg(reading[k])}</p>
    </div>`).join('');
}

function readerHTML(saved) {
  return saved.entityName
    ? `<div class="cd-reader">${esc(saved.entityIcon || '🌙')} <b>${esc(saved.entityName)}</b> เป็นคนอ่านวันนี้</div>`
    : '';
}

const LOADING = `<div class="cd-wait"><i></i><span>พี่กำลังอ่านพลังงาน...</span></div>`;

function renderCard(container, saved, entity, settings) {
  const card = saved.card;
  container.innerHTML = `
    <div class="h-page cd ${elClass(card)}">
      <div class="h-hero cd-hero">
        ${heroTop(true)}
        ${cardFace(card)}
      </div>
      <div class="cd-body">
        <div class="cd-kw">${(card.keywords || []).map(k => `<span>${esc(k)}</span>`).join('')}</div>
        ${card.meaning ? `<div class="cd-meaning"><b>ความหมายในสำรับ</b> · ${esc(card.meaning)}</div>` : ''}
        ${readerHTML(saved)}
        <div class="cd-paper" id="cotd-msg-wrap">
          ${saved.reading
            ? readingHTML(saved.reading)
            : !entity
              ? `<p class="cd-note">ยังไม่มีพี่ในแอป — เพิ่มพี่ก่อน แล้วพี่จะมาอ่านไพ่ให้</p>`
              : settings.apiKey
                ? LOADING
                : `<p class="cd-note">ตั้ง API Key ใน Settings เพื่อรับคำทำนาย</p>`}
        </div>
      </div>
    </div>`;

  if (!saved.reading && entity && settings.apiKey) loadReading(container, saved, entity);
}

// One request per card + reader per day, even if the page is re-opened while it's loading
let pending = null; // { key, promise }

function loadReading(container, saved, entity) {
  const key = `${saved.date}|${saved.card.id}|${entity.id}`;
  if (pending?.key !== key) {
    const signs = getNotebook(entity.id).signs?.calling || [];
    const promise = callCardOfDayReading(entity, saved.card, signs).then(reading => {
      const cur = getCardOfDay();
      if (cur?.date === saved.date && cur?.card?.id === saved.card.id && cur?.entityId === entity.id) {
        saveCardOfDay({ ...cur, reading });
      }
      return reading;
    });
    pending = { key, promise };
    promise.catch(() => {}).finally(() => { if (pending?.key === key) pending = null; });
  }

  pending.promise
    .then(reading => {
      const wrap = container.querySelector('#cotd-msg-wrap');
      if (wrap) wrap.innerHTML = readingHTML(reading);
    })
    .catch(() => {
      const wrap = container.querySelector('#cotd-msg-wrap');
      if (!wrap) return;
      wrap.innerHTML = `<div class="cd-err">
        <p>พี่ยังอ่านไม่ออกตอนนี้</p>
        <button class="cd-retry" id="cotd-retry-btn">🔄 ลองอีกครั้ง</button>
      </div>`;
      wrap.querySelector('#cotd-retry-btn').addEventListener('click', () => {
        wrap.innerHTML = LOADING;
        loadReading(container, saved, entity);
      });
    });
}

// ── 📅 ย้อนดูไพ่ ────────────────────────────────────────────
function renderHistory(container) {
  const hist = getCardOfDayHistory();
  const byDate = Object.fromEntries(hist.map(h => [h.date, h]));
  const today = thaiDateStr();
  let [year, month] = today.split('-').map(Number); // month 1-12

  container.innerHTML = `
    <div class="h-page cd">
      <div class="h-ph cd-hist-top">
        <div><h1>📅 ย้อนดูไพ่</h1><p>ไพ่ประจำวันที่ผ่านมา และพี่ที่มาอ่านให้</p></div>
        <a href="#/card-of-day" class="cd-back">🃏 ไพ่วันนี้</a>
      </div>
      ${hist.length ? `
        <div class="cd-box">
          <div class="cd-cal-nav">
            <button class="cd-cal-btn" id="cotd-prev" aria-label="เดือนก่อน">◀</button>
            <b id="cotd-month"></b>
            <button class="cd-cal-btn" id="cotd-next" aria-label="เดือนถัดไป">▶</button>
          </div>
          <div class="cd-cal" id="cotd-cal"></div>
        </div>
        <div id="cotd-day"></div>
        <div id="cotd-stats"></div>`
      : `<div class="cd-empty">ยังไม่มีไพ่ย้อนหลัง — เปิดไพ่วันนี้ก่อนนะ</div>`}
    </div>`;
  if (!hist.length) return;

  const $ = s => container.querySelector(s);
  const monthKey = () => `${year}-${String(month).padStart(2, '0')}`;

  function showDay(date) {
    const h = byDate[date];
    container.querySelectorAll('.cd-day').forEach(el => el.classList.toggle('sel', el.dataset.date === date));
    if (!h) { $('#cotd-day').innerHTML = ''; return; }
    const d = new Date(date + 'T00:00:00').toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    $('#cotd-day').innerHTML = `
      <div class="cd-day-card ${elClass(h.card)}">
        <div class="cd-day-date">${d}</div>
        <div class="cd-day-name">${EL_EMOJI[h.card?.element] || '✨'} ${esc(h.card?.name || h.cardId)}${h.card?.nameTH ? ` · ${esc(h.card.nameTH)}` : ''}</div>
        ${readerHTML(h)}
        <div class="cd-paper">
          ${h.reading
            ? `${readingHTML({ overview: h.reading.overview })}
               <details class="cd-more"><summary>ดูทุกหัวข้อ</summary>${readingHTML(h.reading, ['overview'])}</details>`
            : `<p class="cd-note">วันนั้นยังไม่มีคำทำนาย</p>`}
        </div>
      </div>`;
  }

  function stats() {
    const inMonth = hist.filter(h => h.date.startsWith(monthKey()));
    if (!inMonth.length) { $('#cotd-stats').innerHTML = ''; return; }
    const els = {};
    inMonth.forEach(h => { const e = h.card?.element || '?'; els[e] = (els[e] || 0) + 1; });
    const cards = {};
    hist.forEach(h => { const k = h.cardId; cards[k] = cards[k] || { n: 0, card: h.card }; cards[k].n++; });
    const repeats = Object.values(cards).filter(c => c.n > 1).sort((a, b) => b.n - a.n).slice(0, 5);
    $('#cotd-stats').innerHTML = `
      <div class="cd-box">
        <h3>ธาตุของเดือนนี้ · ${inMonth.length} วัน</h3>
        ${Object.entries(els).sort((a, b) => b[1] - a[1]).map(([e, n]) => `
          <div class="cd-bar ${EL_CLASS[e] || 'el-air'}"><span>${EL_EMOJI[e] || '✨'} ${esc(e)}</span>
            <i style="width:${Math.round(n / inMonth.length * 100)}%"></i><b>${n}</b></div>`).join('')}
        ${repeats.length ? `
          <h3 style="margin-top:16px">ไพ่ที่ออกซ้ำ</h3>
          ${repeats.map(c => `<div class="cd-repeat">${EL_EMOJI[c.card?.element] || '✨'} ${esc(c.card?.nameTH || c.card?.name || '')} <b>×${c.n}</b></div>`).join('')}` : ''}
      </div>`;
  }

  function draw() {
    $('#cotd-month').textContent = new Date(year, month - 1, 1).toLocaleDateString('th-TH', { month: 'long', year: 'numeric' });
    const first = new Date(year, month - 1, 1).getDay();
    const days = new Date(year, month, 0).getDate();
    $('#cotd-cal').innerHTML =
      ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'].map(d => `<div class="cd-cal-head">${d}</div>`).join('') +
      Array.from({ length: first }, () => '<div></div>').join('') +
      Array.from({ length: days }, (_, i) => {
        const date = `${monthKey()}-${String(i + 1).padStart(2, '0')}`;
        const h = byDate[date];
        return `<div class="cd-day${h ? ' has ' + elClass(h.card) : ''}${date === today ? ' today' : ''}" data-date="${date}">
          <span>${i + 1}</span>${h ? `<em>${EL_EMOJI[h.card?.element] || '✨'}</em>` : ''}</div>`;
      }).join('');
    container.querySelectorAll('.cd-day.has').forEach(el => el.addEventListener('click', () => showDay(el.dataset.date)));
    stats();
    const latest = [...hist].reverse().find(h => h.date.startsWith(monthKey()));
    showDay(latest?.date || '');
  }

  $('#cotd-prev').addEventListener('click', () => { month--; if (month < 1) { month = 12; year--; } draw(); });
  $('#cotd-next').addEventListener('click', () => { month++; if (month > 12) { month = 1; year++; } draw(); });
  draw();
}

function esc(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escMsg(s) { return esc(s).replace(/\n/g, '<br>'); }
