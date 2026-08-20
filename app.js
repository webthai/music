// =====================================================================
// Sound Crate — Client App
// =====================================================================

// ---- 1) แก้ค่านี้หลัง deploy Apps Script แล้ว วาง Web App URL ที่นี่ ----
// เมื่อกำหนดค่าตรงนี้แล้ว ผู้ใช้ทุกเครื่อง/เบราว์เซอร์จะไม่ต้องกรอก URL เอง
const DEFAULT_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbyYOEgbeFYJVJyXZRjBgMH6BRGV5A9GuGz1Iy9CCEN8j_2AC3sRxAabfcgKWLDkdA0TGQ/exec';

const LS_URL_KEY = 'sc_script_url';
const LS_AUTH_KEY = 'sc_auth';
const LS_BOOTSTRAP_KEY = 'sc_bootstrap_cache';

// ---- Global state ----
const state = {
  scriptUrl: '',
  auth: null,       // { userId, username, passwordHash, role }
  data: null,       // bootstrap payload: { profile, songs, playlists, admin? }
  view: 'library',  // 'library' | 'playlists' | 'playlist:<id>' | 'admin'
  queue: [],        // array of song objects currently loaded for playback
  queueIndex: -1,
  isPlaying: false,
  seeking: false,
};

// =====================================================================
// Utilities
// =====================================================================

async function sha256(text) {
  const enc = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function formatThai(isoLike) {
  if (!isoLike) return '-';
  try {
    const d = new Date(isoLike + '+07:00');
    return d.toLocaleString('th-TH', {
      timeZone: 'Asia/Bangkok',
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch (e) {
    return isoLike;
  }
}

function formatSeconds(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60)
    .toString()
    .padStart(2, '0');
  return `${m}:${s}`;
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function toast(message, type = 'info') {
  const stack = document.getElementById('toast-stack');
  const el = document.createElement('div');
  el.className = 'toast' + (type === 'error' ? ' error' : '');
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

// =====================================================================
// API client
// =====================================================================

function getScriptUrl() {
  return state.scriptUrl || DEFAULT_SCRIPT_URL || localStorage.getItem(LS_URL_KEY) || '';
}

async function api(action, payload = {}) {
  const url = getScriptUrl();
  if (!url) throw new Error('ยังไม่ได้ตั้งค่า Apps Script URL — กดปุ่ม "ตั้งค่า Apps Script URL" ด้านล่างฟอร์ม');

  const body = { action, payload };
  if (state.auth) {
    body.auth = { userId: state.auth.userId, passwordHash: state.auth.passwordHash };
  }

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
    });
  } catch (networkErr) {
    throw new Error('เชื่อมต่อ Apps Script ไม่ได้ ตรวจสอบ URL และการเชื่อมต่ออินเทอร์เน็ต');
  }

  let json;
  try {
    json = await res.json();
  } catch (e) {
    throw new Error('เซิร์ฟเวอร์ตอบกลับไม่ถูกต้อง (ตรวจสอบว่า deploy เป็น "Anyone" แล้ว)');
  }

  if (!json.ok) throw new Error(json.error || 'เกิดข้อผิดพลาดไม่ทราบสาเหตุ');
  return json.data;
}

// =====================================================================
// Boot sequence
// =====================================================================

async function boot() {
  state.scriptUrl = DEFAULT_SCRIPT_URL || localStorage.getItem(LS_URL_KEY) || '';
  document.getElementById('script-url-input').value = state.scriptUrl;

  const savedAuth = localStorage.getItem(LS_AUTH_KEY);
  if (savedAuth) {
    try {
      state.auth = JSON.parse(savedAuth);
    } catch (e) {
      localStorage.removeItem(LS_AUTH_KEY);
    }
  }

  document.getElementById('loading-shell').classList.add('hidden');

  if (state.auth && getScriptUrl()) {
    // วาดหน้าจอทันทีด้วยข้อมูลล่าสุดที่เคยบันทึกไว้ (ไม่ต้องรอ Apps Script ตอบก่อน)
    // แล้วค่อยขอข้อมูลสดในพื้นหลังมาแทนที่ — ทำให้เปิดแอปรู้สึกเร็วขึ้นมาก
    const cachedRaw = localStorage.getItem(LS_BOOTSTRAP_KEY);
    if (cachedRaw) {
      try {
        const cached = JSON.parse(cachedRaw);
        if (cached && cached.profile && cached.profile.id === state.auth.userId) {
          state.data = cached;
          showApp();
        }
      } catch (e) {
        localStorage.removeItem(LS_BOOTSTRAP_KEY);
      }
    }
    try {
      await loadBootstrap();
      showApp(); // เขียนทับด้วยข้อมูลสด (ถ้าเพิ่งวาดจาก cache ไปแล้ว จะแค่รีเฟรชเนื้อหา)
      return;
    } catch (err) {
      if (state.data) {
        // มีข้อมูล cache ให้ใช้งานต่อได้ แค่แจ้งเตือนว่าข้อมูลอาจไม่ล่าสุด
        toast('อัปเดตข้อมูลล่าสุดไม่ได้ กำลังแสดงข้อมูลที่บันทึกไว้ก่อนหน้า', 'error');
        return;
      }
      localStorage.removeItem(LS_AUTH_KEY);
      state.auth = null;
      toast(err.message, 'error');
    }
  }
  showAuth();
}

async function loadBootstrap() {
  const data = await api('bootstrap');
  state.data = data;
  persistCache();
}

function persistCache() {
  try {
    localStorage.setItem(LS_BOOTSTRAP_KEY, JSON.stringify(state.data));
  } catch (e) {
    /* localStorage เต็มหรือถูกปิด — ไม่ใช่ปัญหาร้ายแรง ข้ามไปได้ */
  }
}

function showAuth() {
  document.getElementById('auth-shell').classList.remove('hidden');
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('mobile-nav').classList.add('hidden');
  document.getElementById('player-bar').classList.add('hidden');
}

function showApp() {
  document.getElementById('auth-shell').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  document.getElementById('mobile-nav').classList.remove('hidden');
  document.getElementById('player-bar').classList.remove('hidden');
  renderSidebarUser();
  renderSidebarPlaylists();
  setView('library');
}

// =====================================================================
// Auth handlers
// =====================================================================

document.getElementById('auth-switch-btn').addEventListener('click', () => {
  const isLogin = !document.getElementById('login-form').classList.contains('hidden');
  document.getElementById('login-form').classList.toggle('hidden', isLogin);
  document.getElementById('register-form').classList.toggle('hidden', !isLogin);
  document.getElementById('auth-switch-text').textContent = isLogin ? 'มีบัญชีอยู่แล้ว?' : 'ยังไม่มีบัญชี?';
  document.getElementById('auth-switch-btn').textContent = isLogin ? 'เข้าสู่ระบบ' : 'สมัครสมาชิก';
  document.getElementById('auth-sub-text').textContent = isLogin
    ? 'สมัครสมาชิกใหม่ — คนแรกที่สมัครจะเป็นแอดมินอัตโนมัติ'
    : 'เข้าสู่ระบบเพื่อฟังและจัดเพลย์ลิสต์ของคุณ';
  document.getElementById('auth-error').classList.add('hidden');
});

document.getElementById('show-url-config').addEventListener('click', () => {
  document.getElementById('url-config').classList.toggle('hidden');
});

document.getElementById('save-url-btn').addEventListener('click', () => {
  const val = document.getElementById('script-url-input').value.trim();
  if (!val) { toast('กรุณากรอก URL', 'error'); return; }
  localStorage.setItem(LS_URL_KEY, val);
  state.scriptUrl = val;
  toast('บันทึก URL แล้ว');
});

function showAuthError(msg) {
  const box = document.getElementById('auth-error');
  box.textContent = msg;
  box.classList.remove('hidden');
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  document.getElementById('auth-error').classList.add('hidden');
  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  const submitBtn = e.target.querySelector('button[type=submit]');
  submitBtn.disabled = true;
  try {
    const passwordHash = await sha256(password);
    const user = await api('login', { username, passwordHash });
    state.auth = { userId: user.id, username: user.username, role: user.role, passwordHash };
    localStorage.setItem(LS_AUTH_KEY, JSON.stringify(state.auth));
    await loadBootstrap();
    showApp();
  } catch (err) {
    showAuthError(err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

document.getElementById('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  document.getElementById('auth-error').classList.add('hidden');
  const username = document.getElementById('register-username').value.trim();
  const password = document.getElementById('register-password').value;
  const password2 = document.getElementById('register-password2').value;
  if (password !== password2) { showAuthError('รหัสผ่านไม่ตรงกัน'); return; }
  const submitBtn = e.target.querySelector('button[type=submit]');
  submitBtn.disabled = true;
  try {
    const passwordHash = await sha256(password);
    const user = await api('register', { username, passwordHash });
    state.auth = { userId: user.id, username: user.username, role: user.role, passwordHash };
    localStorage.setItem(LS_AUTH_KEY, JSON.stringify(state.auth));
    await loadBootstrap();
    toast(user.role === 'admin' ? 'สมัครสำเร็จ — คุณเป็นแอดมินคนแรก 🎉' : 'สมัครสมาชิกสำเร็จ');
    showApp();
  } catch (err) {
    showAuthError(err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

// ---- Local state patch helpers ----
// อัปเดต state.data ทันทีจากผลลัพธ์ที่ API ส่งกลับมา แทนการขอข้อมูลทั้งชุดใหม่ (bootstrap)
// ทำให้ทุกการเพิ่ม/แก้ไข/ลบ ใช้แค่ 1 request แทนที่จะเป็น 2 ครั้ง — เร็วขึ้นเกือบเท่าตัว

function patchAddSong(song) {
  state.data.songs.unshift(song);
  persistCache();
}
function patchUpdateSong(song) {
  const i = state.data.songs.findIndex((s) => s.id === song.id);
  if (i !== -1) state.data.songs[i] = song;
  persistCache();
}
function patchDeleteSong(id) {
  state.data.songs = state.data.songs.filter((s) => s.id !== id);
  state.data.playlists.forEach((p) => { p.items = p.items.filter((it) => it.songId !== id); });
  if (state.data.admin) {
    state.data.admin.allPlaylists.forEach((p) => { p.items = p.items.filter((it) => it.songId !== id); });
  }
  persistCache();
}
function patchCreatePlaylist(playlist) {
  state.data.playlists.push({ ...playlist, items: playlist.items || [] });
  persistCache();
}
function patchRenamePlaylist(id, name) {
  const p = state.data.playlists.find((pl) => pl.id === id);
  if (p) p.name = name;
  persistCache();
}
function patchDeletePlaylist(id) {
  state.data.playlists = state.data.playlists.filter((p) => p.id !== id);
  if (state.data.admin) {
    state.data.admin.allPlaylists = state.data.admin.allPlaylists.filter((p) => p.id !== id);
  }
  persistCache();
}
function patchAddToPlaylist(playlistId, item) {
  const p = state.data.playlists.find((pl) => pl.id === playlistId);
  if (p) p.items.push(item);
  persistCache();
}
function patchRemoveFromPlaylist(itemId) {
  state.data.playlists.forEach((p) => { p.items = p.items.filter((it) => it.id !== itemId); });
  persistCache();
}
function patchMoveItem(playlistId, aId, aPos, bId, bPos) {
  const p = state.data.playlists.find((pl) => pl.id === playlistId);
  if (p) {
    const a = p.items.find((it) => it.id === aId);
    const b = p.items.find((it) => it.id === bId);
    if (a) a.position = aPos;
    if (b) b.position = bPos;
  }
  persistCache();
}
function patchSetUserRole(userId, role) {
  const u = state.data.admin.users.find((x) => x.id === userId);
  if (u) u.role = role;
  persistCache();
}
function patchDeleteUser(userId) {
  state.data.admin.users = state.data.admin.users.filter((u) => u.id !== userId);
  state.data.admin.allPlaylists = state.data.admin.allPlaylists.filter((p) => p.ownerId !== userId);
  persistCache();
}

function openGuideModal() {
  openModal('คู่มือ: หาลิงก์เพลงมาลงยังไง', `
    <p class="view-sub" style="margin-top:-8px;">แอปนี้เล่นจาก "ลิงก์ไฟล์เสียงตรงๆ" เท่านั้น — ไม่ใช่ลิงก์หน้าเว็บของ YouTube/Spotify</p>

    <h3 style="font-family:var(--font-display);font-size:15px;margin:16px 0 6px;">1. เช็คก่อนว่าลิงก์ใช้ได้ไหม</h3>
    <p style="font-size:13px;color:var(--dust);line-height:1.6;margin:0 0 12px;">
      เอาลิงก์ไปเปิดในแท็บใหม่ ถ้าเสียง<b style="color:var(--paper);">เล่นทันทีหรือดาวน์โหลดไฟล์</b>โดยไม่มีหน้าเว็บ/ปุ่ม play ของเว็บนั้นโผล่มา แปลว่าใช้ได้
      ถ้าเจอหน้าเว็บ ปุ่มเล่น หรือต้องล็อกอิน แปลว่าใช้ไม่ได้ ต้องหาลิงก์ไฟล์ตรงจากแหล่งอื่น
    </p>

    <h3 style="font-family:var(--font-display);font-size:15px;margin:16px 0 6px;">2. แหล่งที่แนะนำ</h3>
    <div class="modal-list" style="max-height:none;">
      <div class="modal-list-item" style="flex-direction:column;align-items:flex-start;gap:2px;">
        <strong>Internet Archive (archive.org)</strong>
        <span style="color:var(--dust);font-size:12px;">อัปโหลดไฟล์เสียงที่คุณมีสิทธิ์ใช้ได้ฟรี แล้วก๊อบลิงก์ไฟล์ตรงจากหน้ารายละเอียด — ใช้ง่ายและเสถียรที่สุด</span>
      </div>
      <div class="modal-list-item" style="flex-direction:column;align-items:flex-start;gap:2px;">
        <strong>Google Drive</strong>
        <span style="color:var(--dust);font-size:12px;">แชร์ไฟล์แบบ "ทุกคนที่มีลิงก์" แล้วแปลงเป็นลิงก์ดาวน์โหลดตรงก่อนนำมาใส่ (ลิงก์แชร์ปกติใช้เล่นตรงไม่ได้)</span>
      </div>
      <div class="modal-list-item" style="flex-direction:column;align-items:flex-start;gap:2px;">
        <strong>Dropbox</strong>
        <span style="color:var(--dust);font-size:12px;">แชร์ไฟล์แล้วเปลี่ยนท้ายลิงก์จาก <code>?dl=0</code> เป็น <code>?dl=1</code></span>
      </div>
      <div class="modal-list-item" style="flex-direction:column;align-items:flex-start;gap:2px;">
        <strong>เพลงลิขสิทธิ์เปิด (Creative Commons)</strong>
        <span style="color:var(--dust);font-size:12px;">เช่น Free Music Archive, ccMixter, YouTube Audio Library — มีไฟล์ให้ดาวน์โหลดถูกต้องตามกฎหมาย</span>
      </div>
    </div>

    <h3 style="font-family:var(--font-display);font-size:15px;margin:16px 0 6px;">3. ขั้นตอนลงเพลงในแอป</h3>
    <ol style="font-size:13px;color:var(--dust);line-height:1.8;margin:0 0 4px;padding-left:18px;">
      <li>ไปที่ <b style="color:var(--paper);">คลังเพลงรวม</b> → กด <b style="color:var(--paper);">➕ เพิ่มเพลง</b></li>
      <li>กรอกชื่อเพลง / ศิลปิน / วางลิงก์ไฟล์เสียงที่ได้จากขั้นตอนที่ 2</li>
      <li>กดเพิ่มเพลง แล้วกด ➕ ที่แถวเพลงเพื่อใส่เข้าเพลย์ลิสต์ของคุณ</li>
    </ol>

    <p style="font-size:12px;color:var(--dust);margin-top:14px;border-top:1px dashed var(--line);padding-top:12px;">
      ⚠️ ใช้เฉพาะไฟล์เสียงที่คุณมีสิทธิ์ใช้งาน/เผยแพร่ได้จริงเท่านั้น (เพลงที่แต่งเอง หรือไฟล์ที่อนุญาตให้ใช้ฟรี) เพื่อไม่ให้ผิดลิขสิทธิ์
    </p>

    <div class="modal-actions">
      <button class="btn btn-primary" onclick="closeModal()">เข้าใจแล้ว</button>
    </div>
  `);
}

function logout() {
  localStorage.removeItem(LS_AUTH_KEY);
  localStorage.removeItem(LS_BOOTSTRAP_KEY);
  state.auth = null;
  state.data = null;
  pauseAudio();
  showAuth();
}
document.getElementById('logout-btn').addEventListener('click', logout);
document.querySelector('[data-action="logout-mobile"]').addEventListener('click', logout);

// =====================================================================
// Sidebar / nav
// =====================================================================

function renderSidebarUser() {
  const { username, role } = state.auth;
  document.getElementById('user-username').textContent = username;
  document.getElementById('user-avatar').textContent = username[0].toUpperCase();
  document.getElementById('admin-badge').classList.toggle('hidden', role !== 'admin');
  document.getElementById('sidebar-admin-group').classList.toggle('hidden', role !== 'admin');
  document.getElementById('mobile-admin-btn').classList.toggle('hidden', role !== 'admin');
}

function renderSidebarPlaylists() {
  const container = document.getElementById('sidebar-playlists');
  container.innerHTML = state.data.playlists
    .map(
      (p) => `<button class="nav-item" data-view="playlist:${p.id}">📁 ${escapeHtml(p.name)}<span class="count">${p.items.length}</span></button>`
    )
    .join('');
}

document.querySelectorAll('.sidebar [data-view], .sidebar [data-action]').forEach(bindNavHandler);
document.querySelectorAll('#mobile-nav [data-view], #mobile-nav [data-action]').forEach(bindNavHandler);
document.getElementById('sidebar-playlists').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-view]');
  if (btn) setView(btn.dataset.view);
});

function bindNavHandler(el) {
  el.addEventListener('click', () => {
    if (el.dataset.action === 'new-playlist') { openCreatePlaylistModal(); return; }
    if (el.dataset.action === 'guide' || el.dataset.action === 'guide-mobile') { openGuideModal(); return; }
    if (el.dataset.action === 'logout-mobile') return; // handled by its own listener
    if (el.dataset.view === 'playlists') { setView('playlists'); return; }
    if (el.dataset.view) setView(el.dataset.view);
  });
}

function setView(view) {
  state.view = view;
  document.querySelectorAll('.nav-item[data-view]').forEach((el) => {
    el.classList.toggle('active', el.dataset.view === view || (view.startsWith('playlist:') && el.dataset.view === view));
  });
  document.querySelectorAll('#mobile-nav button[data-view]').forEach((el) => {
    const match = el.dataset.view === view || (view.startsWith('playlist:') && el.dataset.view === 'playlists') || (view === 'playlists' && el.dataset.view === 'playlists');
    el.classList.toggle('active', match);
  });

  if (view === 'library') renderLibraryView();
  else if (view === 'playlists') renderPlaylistsOverview();
  else if (view.startsWith('playlist:')) renderPlaylistDetail(view.split(':')[1]);
  else if (view === 'admin') renderAdminView();
}

// =====================================================================
// View: Library
// =====================================================================

function renderLibraryView(filter = '') {
  const main = document.getElementById('main-view');
  const songs = state.data.songs.filter((s) => {
    const q = filter.toLowerCase();
    return !q || s.title.toLowerCase().includes(q) || (s.artist || '').toLowerCase().includes(q);
  });

  main.innerHTML = `
    <div class="view-header">
      <h1 class="view-title">คลังเพลงรวม</h1>
      <button class="btn btn-primary btn-sm" id="add-song-btn">➕ เพิ่มเพลง</button>
    </div>
    <p class="view-sub">${state.data.songs.length} เพลงในคลังรวม · ทุกคนฟังได้ แก้ไข/ลบได้เฉพาะเพลงของตัวเอง</p>
    <div class="dial-rule"></div>
    <div class="toolbar">
      <input type="text" id="library-search" class="search-input" placeholder="ค้นหาเพลงหรือศิลปิน…" value="${escapeHtml(filter)}" />
    </div>
    ${renderTrackList(songs, 'library')}
  `;

  document.getElementById('add-song-btn').addEventListener('click', () => openAddSongModal());
  document.getElementById('library-search').addEventListener('input', (e) => renderLibraryView(e.target.value));
  bindTrackListEvents(songs, 'library');
}

function renderTrackList(songs, context) {
  if (songs.length === 0) {
    return `<div class="empty-state"><div class="big">ยังไม่มีเพลง</div>เพิ่มเพลงแรกของคุณด้วยลิงก์ไฟล์เสียง (mp3/ogg/wav ที่เข้าถึงได้แบบสาธารณะ)</div>`;
  }
  return `<div class="track-list">${songs
    .map((s, i) => {
      const isPlaying = state.queue[state.queueIndex]?.id === s.id && context === state.playingContext;
      const canEdit = s.addedBy === state.auth.userId || state.auth.role === 'admin';
      return `
      <div class="track-row ${isPlaying ? 'playing' : ''}" data-song-id="${s.id}">
        <div class="track-index">${isPlaying ? '♪' : i + 1}</div>
        <button class="track-play-btn" data-play="${s.id}" title="เล่น">${isPlaying && state.isPlaying ? '⏸' : '▶'}</button>
        <div class="track-info">
          <div class="track-title">${escapeHtml(s.title)}</div>
          <div class="track-meta">${escapeHtml(s.artist || 'ไม่ระบุศิลปิน')} · เพิ่มโดย ${escapeHtml(s.addedByUsername || '-')}</div>
        </div>
        <div class="track-actions">
          ${context === 'library' ? `<button class="icon-btn" data-add-to-playlist="${s.id}" title="เพิ่มเข้าเพลย์ลิสต์">➕</button>` : ''}
          ${canEdit && context === 'library' ? `<button class="icon-btn" data-edit-song="${s.id}" title="แก้ไข">✏️</button>` : ''}
          ${canEdit && context === 'library' ? `<button class="icon-btn" data-delete-song="${s.id}" title="ลบ">🗑</button>` : ''}
          ${context !== 'library' ? `<button class="icon-btn" data-move-up="${s.itemId}" title="เลื่อนขึ้น">⬆️</button>` : ''}
          ${context !== 'library' ? `<button class="icon-btn" data-move-down="${s.itemId}" title="เลื่อนลง">⬇️</button>` : ''}
          ${context !== 'library' ? `<button class="icon-btn" data-remove-item="${s.itemId}" title="นำออกจากเพลย์ลิสต์">✖️</button>` : ''}
        </div>
      </div>`;
    })
    .join('')}</div>`;
}

function bindTrackListEvents(songs, context) {
  document.querySelectorAll('[data-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.play;
      const idx = songs.findIndex((s) => s.id === id);
      if (state.queue[state.queueIndex]?.id === id && state.playingContext === context) {
        togglePlayPause();
      } else {
        playQueue(songs, idx, context);
      }
    });
  });
  document.querySelectorAll('[data-add-to-playlist]').forEach((btn) => {
    btn.addEventListener('click', () => openAddToPlaylistModal(btn.dataset.addToPlaylist));
  });
  document.querySelectorAll('[data-edit-song]').forEach((btn) => {
    btn.addEventListener('click', () => openEditSongModal(btn.dataset.editSong));
  });
  document.querySelectorAll('[data-delete-song]').forEach((btn) => {
    btn.addEventListener('click', () => confirmDeleteSong(btn.dataset.deleteSong));
  });
  document.querySelectorAll('[data-move-up]').forEach((btn) => {
    btn.addEventListener('click', () => movePlaylistItem(btn.dataset.moveUp, 'up'));
  });
  document.querySelectorAll('[data-move-down]').forEach((btn) => {
    btn.addEventListener('click', () => movePlaylistItem(btn.dataset.moveDown, 'down'));
  });
  document.querySelectorAll('[data-remove-item]').forEach((btn) => {
    btn.addEventListener('click', () => removeFromPlaylist(btn.dataset.removeItem));
  });
}

// =====================================================================
// View: Playlists overview
// =====================================================================

function renderPlaylistsOverview() {
  const main = document.getElementById('main-view');
  const playlists = state.data.playlists;
  main.innerHTML = `
    <div class="view-header">
      <h1 class="view-title">เพลย์ลิสต์ของฉัน</h1>
      <button class="btn btn-primary btn-sm" id="new-playlist-btn">➕ สร้างเพลย์ลิสต์</button>
    </div>
    <p class="view-sub">${playlists.length} เพลย์ลิสต์</p>
    <div class="dial-rule"></div>
    ${
      playlists.length === 0
        ? `<div class="empty-state"><div class="big">ยังไม่มีเพลย์ลิสต์</div>สร้างเพลย์ลิสต์แรกแล้วเพิ่มเพลงจากคลังรวม</div>`
        : `<div class="playlist-grid">${playlists
            .map(
              (p) => `
          <div class="playlist-card">
            <button class="playlist-card-btn" data-view="playlist:${p.id}">
              <div class="playlist-card-name">${escapeHtml(p.name)}</div>
              <div class="playlist-card-meta">${p.items.length} เพลง · ${formatThai(p.createdAt)}</div>
            </button>
          </div>`
            )
            .join('')}</div>`
    }
  `;
  document.getElementById('new-playlist-btn').addEventListener('click', openCreatePlaylistModal);
  main.querySelectorAll('[data-view]').forEach((el) => el.addEventListener('click', () => setView(el.dataset.view)));
}

// =====================================================================
// View: Playlist detail
// =====================================================================

function renderPlaylistDetail(playlistId) {
  const main = document.getElementById('main-view');
  const playlist = state.data.playlists.find((p) => p.id === playlistId);
  if (!playlist) {
    main.innerHTML = `<div class="empty-state"><div class="big">ไม่พบเพลย์ลิสต์นี้</div></div>`;
    return;
  }
  const songs = playlist.items
    .map((item) => {
      const song = state.data.songs.find((s) => s.id === item.songId);
      return song ? { ...song, itemId: item.id } : null;
    })
    .filter(Boolean);

  main.innerHTML = `
    <div class="playlist-detail-header">
      <h1 class="view-title">${escapeHtml(playlist.name)}</h1>
      <button class="icon-btn" id="rename-playlist-btn" title="เปลี่ยนชื่อ">✏️</button>
      <button class="icon-btn" id="delete-playlist-btn" title="ลบเพลย์ลิสต์">🗑</button>
    </div>
    <p class="view-sub">${songs.length} เพลง · สร้างเมื่อ ${formatThai(playlist.createdAt)}</p>
    <div class="dial-rule"></div>
    ${renderTrackList(songs, `playlist:${playlist.id}`)}
  `;

  document.getElementById('rename-playlist-btn').addEventListener('click', () => openRenamePlaylistModal(playlist));
  document.getElementById('delete-playlist-btn').addEventListener('click', () => confirmDeletePlaylist(playlist));
  bindTrackListEvents(songs, `playlist:${playlist.id}`);
}

// =====================================================================
// View: Admin
// =====================================================================

function renderAdminView() {
  const main = document.getElementById('main-view');
  if (state.auth.role !== 'admin' || !state.data.admin) {
    main.innerHTML = `<div class="empty-state"><div class="big">ไม่มีสิทธิ์เข้าถึง</div></div>`;
    return;
  }
  const { users, allPlaylists } = state.data.admin;

  main.innerHTML = `
    <div class="view-header"><h1 class="view-title">จัดการระบบ</h1></div>
    <p class="view-sub">${users.length} ผู้ใช้ · ${allPlaylists.length} เพลย์ลิสต์ทั้งหมด</p>
    <div class="dial-rule"></div>

    <h2 style="font-family:var(--font-display);font-size:16px;margin:18px 0 10px;">ผู้ใช้ทั้งหมด</h2>
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>ชื่อผู้ใช้</th><th>บทบาท</th><th>สมัครเมื่อ</th><th></th></tr></thead>
        <tbody>
          ${users
            .map(
              (u) => `
            <tr>
              <td>${escapeHtml(u.username)}${u.id === state.auth.userId ? ' (คุณ)' : ''}</td>
              <td>${u.role === 'admin' ? '👑 admin' : 'user'}</td>
              <td>${formatThai(u.createdAt)}</td>
              <td style="white-space:nowrap;">
                ${
                  u.id !== state.auth.userId
                    ? `<button class="btn btn-sm" data-toggle-role="${u.id}" data-role="${u.role === 'admin' ? 'user' : 'admin'}">${u.role === 'admin' ? 'ถอดสิทธิ์แอดมิน' : 'ตั้งเป็นแอดมิน'}</button>
                       <button class="btn btn-sm btn-danger" data-delete-user="${u.id}">ลบ</button>`
                    : '-'
                }
              </td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>

    <h2 style="font-family:var(--font-display);font-size:16px;margin:18px 0 10px;">เพลย์ลิสต์ทั้งหมด</h2>
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>ชื่อเพลย์ลิสต์</th><th>เจ้าของ</th><th>จำนวนเพลง</th><th>สร้างเมื่อ</th><th></th></tr></thead>
        <tbody>
          ${allPlaylists
            .map(
              (p) => `
            <tr>
              <td>${escapeHtml(p.name)}</td>
              <td>${escapeHtml(p.ownerUsername)}</td>
              <td>${p.items.length}</td>
              <td>${formatThai(p.createdAt)}</td>
              <td><button class="btn btn-sm btn-danger" data-admin-delete-playlist="${p.id}">ลบ</button></td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  main.querySelectorAll('[data-toggle-role]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const targetUserId = btn.dataset.toggleRole;
        const role = btn.dataset.role;
        await api('setUserRole', { targetUserId, role });
        toast('อัปเดตสิทธิ์แล้ว');
        patchSetUserRole(targetUserId, role);
        renderAdminView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
  main.querySelectorAll('[data-delete-user]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('ลบผู้ใช้นี้และเพลย์ลิสต์ทั้งหมดของเขา?')) return;
      try {
        const targetUserId = btn.dataset.deleteUser;
        await api('deleteUser', { targetUserId });
        toast('ลบผู้ใช้แล้ว');
        patchDeleteUser(targetUserId);
        renderAdminView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
  main.querySelectorAll('[data-admin-delete-playlist]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('ลบเพลย์ลิสต์นี้?')) return;
      try {
        const id = btn.dataset.adminDeletePlaylist;
        await api('deletePlaylist', { id });
        toast('ลบเพลย์ลิสต์แล้ว');
        patchDeletePlaylist(id);
        renderSidebarPlaylists();
        renderAdminView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

// =====================================================================
// Modals
// =====================================================================

function openModal(title, bodyHtml) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal-card">
        <h2 class="modal-title">${escapeHtml(title)}</h2>
        ${bodyHtml}
      </div>
    </div>`;
  document.getElementById('modal-overlay').addEventListener('click', (e) => {
    if (e.target.id === 'modal-overlay') closeModal();
  });
}
function closeModal() {
  document.getElementById('modal-root').innerHTML = '';
}

function openAddSongModal() {
  openModal('เพิ่มเพลงเข้าคลังรวม', `
    <div class="field"><label>ชื่อเพลง</label><input id="m-title" type="text" required /></div>
    <div class="field"><label>ศิลปิน (ไม่บังคับ)</label><input id="m-artist" type="text" /></div>
    <div class="field"><label>ลิงก์ไฟล์เสียง (http/https)</label><input id="m-url" type="text" placeholder="https://.../song.mp3" required /></div>
    <div class="modal-actions">
      <button class="btn" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="m-submit">เพิ่มเพลง</button>
    </div>
  `);
  document.getElementById('m-submit').addEventListener('click', async () => {
    const title = document.getElementById('m-title').value.trim();
    const artist = document.getElementById('m-artist').value.trim();
    const url = document.getElementById('m-url').value.trim();
    if (!title || !url) { toast('กรอกชื่อเพลงและลิงก์', 'error'); return; }
    try {
      const song = await api('addSong', { title, artist, url });
      toast('เพิ่มเพลงแล้ว');
      closeModal();
      patchAddSong(song);
      setView(state.view);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function openEditSongModal(songId) {
  const song = state.data.songs.find((s) => s.id === songId);
  if (!song) return;
  openModal('แก้ไขเพลง', `
    <div class="field"><label>ชื่อเพลง</label><input id="m-title" type="text" value="${escapeHtml(song.title)}" required /></div>
    <div class="field"><label>ศิลปิน</label><input id="m-artist" type="text" value="${escapeHtml(song.artist)}" /></div>
    <div class="field"><label>ลิงก์ไฟล์เสียง</label><input id="m-url" type="text" value="${escapeHtml(song.url)}" required /></div>
    <div class="modal-actions">
      <button class="btn" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="m-submit">บันทึก</button>
    </div>
  `);
  document.getElementById('m-submit').addEventListener('click', async () => {
    const title = document.getElementById('m-title').value.trim();
    const artist = document.getElementById('m-artist').value.trim();
    const url = document.getElementById('m-url').value.trim();
    try {
      const song = await api('updateSong', { id: songId, title, artist, url });
      toast('บันทึกแล้ว');
      closeModal();
      patchUpdateSong(song);
      setView(state.view);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

async function confirmDeleteSong(songId) {
  if (!confirm('ลบเพลงนี้ออกจากคลังรวม (และทุกเพลย์ลิสต์ที่มีเพลงนี้)?')) return;
  try {
    await api('deleteSong', { id: songId });
    toast('ลบเพลงแล้ว');
    patchDeleteSong(songId);
    renderSidebarPlaylists();
    setView(state.view);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openCreatePlaylistModal() {
  openModal('สร้างเพลย์ลิสต์ใหม่', `
    <div class="field"><label>ชื่อเพลย์ลิสต์</label><input id="m-name" type="text" required /></div>
    <div class="modal-actions">
      <button class="btn" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="m-submit">สร้าง</button>
    </div>
  `);
  document.getElementById('m-name').focus();
  document.getElementById('m-submit').addEventListener('click', async () => {
    const name = document.getElementById('m-name').value.trim();
    if (!name) { toast('กรอกชื่อเพลย์ลิสต์', 'error'); return; }
    try {
      const playlist = await api('createPlaylist', { name });
      toast('สร้างเพลย์ลิสต์แล้ว');
      closeModal();
      patchCreatePlaylist(playlist);
      renderSidebarPlaylists();
      setView(`playlist:${playlist.id}`);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function openRenamePlaylistModal(playlist) {
  openModal('เปลี่ยนชื่อเพลย์ลิสต์', `
    <div class="field"><label>ชื่อใหม่</label><input id="m-name" type="text" value="${escapeHtml(playlist.name)}" required /></div>
    <div class="modal-actions">
      <button class="btn" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="m-submit">บันทึก</button>
    </div>
  `);
  document.getElementById('m-submit').addEventListener('click', async () => {
    const name = document.getElementById('m-name').value.trim();
    if (!name) { toast('กรอกชื่อเพลย์ลิสต์', 'error'); return; }
    try {
      await api('renamePlaylist', { id: playlist.id, name });
      toast('บันทึกแล้ว');
      closeModal();
      patchRenamePlaylist(playlist.id, name);
      renderSidebarPlaylists();
      setView(`playlist:${playlist.id}`);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

async function confirmDeletePlaylist(playlist) {
  if (!confirm(`ลบเพลย์ลิสต์ "${playlist.name}"?`)) return;
  try {
    await api('deletePlaylist', { id: playlist.id });
    toast('ลบเพลย์ลิสต์แล้ว');
    patchDeletePlaylist(playlist.id);
    renderSidebarPlaylists();
    setView('playlists');
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openAddToPlaylistModal(songId) {
  const playlists = state.data.playlists;
  const listHtml = playlists.length
    ? `<div class="modal-list">${playlists
        .map(
          (p) => `<div class="modal-list-item"><span>${escapeHtml(p.name)}</span><button class="btn btn-sm" data-target-playlist="${p.id}">เพิ่ม</button></div>`
        )
        .join('')}</div>`
    : `<p class="view-sub">คุณยังไม่มีเพลย์ลิสต์</p>`;

  openModal('เพิ่มเข้าเพลย์ลิสต์', `
    ${listHtml}
    <div class="field"><label>หรือสร้างเพลย์ลิสต์ใหม่</label><input id="m-new-name" type="text" placeholder="ชื่อเพลย์ลิสต์ใหม่" /></div>
    <div class="modal-actions">
      <button class="btn" onclick="closeModal()">ปิด</button>
      <button class="btn btn-primary" id="m-create-add">สร้างและเพิ่ม</button>
    </div>
  `);

  document.querySelectorAll('[data-target-playlist]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const playlistId = btn.dataset.targetPlaylist;
      try {
        const item = await api('addToPlaylist', { playlistId, songId });
        toast('เพิ่มเข้าเพลย์ลิสต์แล้ว');
        closeModal();
        patchAddToPlaylist(playlistId, item);
        renderSidebarPlaylists();
        setView(state.view);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  document.getElementById('m-create-add').addEventListener('click', async () => {
    const name = document.getElementById('m-new-name').value.trim();
    if (!name) { toast('กรอกชื่อเพลย์ลิสต์ใหม่', 'error'); return; }
    try {
      const playlist = await api('createPlaylist', { name });
      patchCreatePlaylist(playlist);
      const item = await api('addToPlaylist', { playlistId: playlist.id, songId });
      patchAddToPlaylist(playlist.id, item);
      toast('สร้างเพลย์ลิสต์และเพิ่มเพลงแล้ว');
      closeModal();
      renderSidebarPlaylists();
      setView(state.view);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

async function movePlaylistItem(itemId, direction) {
  try {
    const result = await api('movePlaylistItem', { itemId, direction });
    if (result.moved) {
      patchMoveItem(result.playlistId, result.a.id, result.a.position, result.b.id, result.b.position);
    }
    setView(state.view);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function removeFromPlaylist(itemId) {
  try {
    await api('removeFromPlaylist', { itemId });
    toast('นำออกจากเพลย์ลิสต์แล้ว');
    patchRemoveFromPlaylist(itemId);
    renderSidebarPlaylists();
    setView(state.view);
  } catch (err) {
    toast(err.message, 'error');
  }
}

// =====================================================================
// Player
// =====================================================================

const audioEl = document.getElementById('audio-el');

function playQueue(songs, index, context) {
  state.queue = songs;
  state.queueIndex = index;
  state.playingContext = context;
  loadCurrentTrack(true);
}

function loadCurrentTrack(autoplay) {
  const song = state.queue[state.queueIndex];
  if (!song) return;
  audioEl.src = song.url;
  document.getElementById('player-title').textContent = song.title;
  document.getElementById('player-artist').textContent = song.artist || 'ไม่ระบุศิลปิน';
  if (autoplay) audioEl.play().catch(() => toast('เล่นไฟล์นี้ไม่ได้ ตรวจสอบลิงก์เพลง', 'error'));
  refreshCurrentView();
}

function togglePlayPause() {
  if (!state.queue[state.queueIndex]) return;
  if (audioEl.paused) audioEl.play().catch(() => toast('เล่นไฟล์นี้ไม่ได้', 'error'));
  else audioEl.pause();
}

function pauseAudio() {
  audioEl.pause();
  audioEl.removeAttribute('src');
  state.queue = [];
  state.queueIndex = -1;
  state.isPlaying = false;
}

function playNext() {
  if (state.queueIndex < 0) return;
  const next = (state.queueIndex + 1) % state.queue.length;
  state.queueIndex = next;
  loadCurrentTrack(true);
}
function playPrev() {
  if (state.queueIndex < 0) return;
  const prev = (state.queueIndex - 1 + state.queue.length) % state.queue.length;
  state.queueIndex = prev;
  loadCurrentTrack(true);
}

function refreshCurrentView() {
  // re-render current list view so the "playing" row highlight + play/pause icon stays in sync
  if (state.view === 'library') renderLibraryView(document.getElementById('library-search')?.value || '');
  else if (state.view.startsWith('playlist:')) renderPlaylistDetail(state.view.split(':')[1]);
}

audioEl.addEventListener('play', () => {
  state.isPlaying = true;
  document.getElementById('play-toggle-btn').textContent = '⏸';
  document.getElementById('player-now').classList.add('is-playing');
  refreshCurrentView();
});
audioEl.addEventListener('pause', () => {
  state.isPlaying = false;
  document.getElementById('play-toggle-btn').textContent = '▶';
  document.getElementById('player-now').classList.remove('is-playing');
  refreshCurrentView();
});
audioEl.addEventListener('ended', playNext);
audioEl.addEventListener('timeupdate', () => {
  if (state.seeking) return;
  const pct = audioEl.duration ? (audioEl.currentTime / audioEl.duration) * 1000 : 0;
  document.getElementById('seek-input').value = pct;
  document.getElementById('seek-fill').style.width = pct / 10 + '%';
  document.getElementById('seek-current').textContent = formatSeconds(audioEl.currentTime);
});
audioEl.addEventListener('loadedmetadata', () => {
  document.getElementById('seek-duration').textContent = formatSeconds(audioEl.duration);
});

document.getElementById('play-toggle-btn').addEventListener('click', togglePlayPause);
document.getElementById('next-btn').addEventListener('click', playNext);
document.getElementById('prev-btn').addEventListener('click', playPrev);

const seekInput = document.getElementById('seek-input');
seekInput.addEventListener('input', () => {
  state.seeking = true;
  document.getElementById('seek-fill').style.width = seekInput.value / 10 + '%';
});
seekInput.addEventListener('change', () => {
  if (audioEl.duration) audioEl.currentTime = (seekInput.value / 1000) * audioEl.duration;
  state.seeking = false;
});

document.getElementById('volume-input').addEventListener('input', (e) => {
  audioEl.volume = e.target.value / 100;
});
audioEl.volume = 0.8;

// =====================================================================
// Start
// =====================================================================

boot();
