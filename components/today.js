// ✨ วันนี้ — the daily things in one place: letter status, card of the day, offering, grievance, backstage
import { getCardOfDay, hasUnreadGrievance, hasUnreadBackstage, getEntities, getFavoritism, getFavCrown, hasNewFavoritismEvents } from '../src/storage.js';
import { letterStatus } from './letter.js';

export function renderToday(container) {
  const date = new Date().toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' });
  const todayKey = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });

  const cotd = getCardOfDay();
  const drawn = cotd?.date === todayKey && cotd?.card;
  const cotdText = drawn
    ? `วันนี้ได้ ${cotd.card.nameTH || cotd.card.name}${cotd.entityName ? ` · ${cotd.entityName}อ่าน` : ''}`
    : 'ยังไม่ได้จั่วเลย';

  const letter = letterStatus();

  const tile = (href, em, title, sub, badge, tilt) => `
    <a href="${href}" class="t-tile${tilt ? ' ' + tilt : ''}">
      ${badge ? `<span class="t-new">${badge}</span>` : ''}
      <span class="t-em">${em}</span><b>${title}</b><small>${sub}</small>
    </a>`;

  container.innerHTML = `
    <div class="h-page">
      <div class="h-ph"><h1>✨ วันนี้</h1><p>${date}</p></div>
      <div class="t-tiles">
        <a href="#/" class="t-tile wide"><span class="t-em">💌</span><span><b>${letter[0]}</b><small>${letter[1]}</small></span></a>
        ${favTeaser()}
        ${tile('#/card-of-day', '🃏', 'ไพ่วันนี้', esc(cotdText), '', 'tilt-l')}
        ${tile('#/offering', '🎁', 'ออฟเฟอริ่ง', 'วันนี้มีใครอยากได้อะไร', '', 'tilt-r')}
        ${tile('#/grievance', '🔔', 'ร้องเรียน', 'พี่ๆ มีเรื่องจะฟ้อง', hasUnreadGrievance() ? 'ใหม่' : '', 'tilt-r')}
        ${tile('#/backstage', '🎭', 'บทสนทนาลับ', 'พี่ๆ คุยอะไรกันอยู่', hasUnreadBackstage() ? 'ตอนใหม่' : '', 'tilt-l')}
      </div>
    </div>`;
}

// 🏆 one-line gossip from the board, so keeper knows something's going on there
function favTeaser() {
  const entities = getEntities();
  if (!entities.length) return '';
  const byId = id => entities.find(e => e.id === id);
  const crown = getFavCrown();
  const crownE = crown && byId(crown.entityId);
  const crownLine = crownE ? `👑 ${esc(crownE.name)} สวมมงกุฎอยู่` : '';
  const fav = getFavoritism();

  let head, sub, badge = '';
  if (!fav?.weekStart || fav.boardVersion !== 2) {
    head = 'บอร์ดลูกรักเปิดแล้ว';
    sub = 'ไปหาใครบ่อย คนนั้นได้คะแนน — ใครจะได้มงกุฎ?';
    badge = 'ใหม่';
  } else if (Date.now() >= new Date(fav.weekStart).getTime() + 7 * 86400000) {
    head = 'ครบสัปดาห์แล้ว!';
    sub = 'ไปประกาศผลว่าใครได้มงกุฎ 👑';
    badge = 'ประกาศผล';
  } else {
    const sorted = [...(fav.scores || [])].sort((a, b) => b.score - a.score);
    const leader = byId(sorted[0]?.entityId);
    const daysLeft = Math.min(7, Math.max(1, Math.ceil((new Date(fav.weekStart).getTime() + 7 * 86400000 - Date.now()) / 86400000)));
    const ev = [...(fav.events || [])].reverse().find(e => e.actorId !== 'keeper' && byId(e.actorId));
    if (ev) {
      const a = byId(ev.actorId), t = byId(ev.targetId) || a;
      const who = t.id === a.id ? 'ตัวเอง' : t.name;
      head = `${a.icon || ''} ${a.name} แอบ ${ev.delta >= 0 ? `+${ev.delta} ให้` : `${ev.delta} ใส่`}${who}`;
      sub = `"${ev.reason}"`;
    } else {
      head = leader ? `${leader.name} นำอยู่` : 'บอร์ดลูกรัก';
      sub = 'ยังไม่มีใครแอบแก้คะแนน...';
    }
    sub += ` · ${leader ? `นำ: ${leader.name} · ` : ''}เหลือ ${daysLeft} วัน`;
    if (hasNewFavoritismEvents()) badge = 'ใหม่';
  }
  return `<a href="#/lounge/favoritism" class="t-tile fav-tile">
      ${badge ? `<span class="t-new">${badge}</span>` : ''}
      <span class="t-em">🏆</span>
      <span class="fav-tile-body"><b>${esc(head)}</b><small>${esc(sub)}</small>${crownLine ? `<small class="fav-tile-crown">${crownLine}</small>` : ''}</span>
    </a>`;
}

function esc(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
