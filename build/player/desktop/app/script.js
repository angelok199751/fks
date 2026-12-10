/* ============================================================
   Свой концерт — браузерное караоке
   Читает .karaoke пакеты Vocal Splitter (ZIP: manifest.json +
   audio/vocals/instrumental + waveform.json + pitch.json + lyrics.json),
   хранит библиотеки в IndexedDB и сравнивает голос из микрофона
   с эталонной pitch-кривой.
   ============================================================ */

'use strict';

/* ============================================================
   0. УТИЛИТЫ
============================================================ */

const $ = (id) => document.getElementById(id);

function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
}

function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }
function freqToMidi(f) { return 69 + 12 * Math.log2(f / 440); }

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function freqToNote(f) {
    if (!f || !isFinite(f)) return '—';
    const m = freqToMidi(f);
    const idx = ((Math.round(m) % 12) + 12) % 12;
    const oct = Math.floor(Math.round(m) / 12) - 1;
    return `${NOTE_NAMES[idx]}${oct}`;
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

/* Кастомный дропдаун вместо нативного <select>: нативный выпадашка рисуется
   системой и игнорирует тёмную тему (в WebView2 опции белые на белом). */
let _ddOutsideBound = false;
function makeDropdown(host, { options, value, onChange, title }) {
    host.classList.add('audio-dd');
    if (title) host.title = title;
    host.innerHTML = '';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dd-btn';
    const list = document.createElement('div');
    list.className = 'dd-list';
    const render = (val) => {
        const cur = options.find((o) => o.value === val) || options[0];
        host.dataset.value = cur ? cur.value : '';
        btn.textContent = cur ? cur.label : '';
        list.innerHTML = '';
        for (const o of options) {
            const item = document.createElement('div');
            item.className = 'dd-item' + (o.value === cur?.value ? ' sel' : '');
            item.textContent = o.label;
            item.addEventListener('click', () => {
                list.classList.remove('open');
                if (o.value !== host.dataset.value) {
                    host.dataset.value = o.value;
                    render(o.value);
                    if (onChange) onChange(o.value);
                }
            });
            list.appendChild(item);
        }
    };
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        document.querySelectorAll('.dd-list.open').forEach((l) => { if (l !== list) l.classList.remove('open'); });
        list.classList.toggle('open');
    });
    if (!_ddOutsideBound) {
        _ddOutsideBound = true;
        document.addEventListener('click', () => {
            document.querySelectorAll('.dd-list.open').forEach((l) => l.classList.remove('open'));
        });
    }
    host.append(btn, list);
    render(value ?? options[0]?.value);
    return {
        get value() { return host.dataset.value; },
        setOptions(nextOptions, nextValue) {
            options = nextOptions;
            render(nextValue ?? options[0]?.value);
        },
    };
}

/* Автокорреляционный детектор высоты тона (YIN-подобный, упрощённый).
   Возвращает {freq, confidence, rms} или null. */
function detectPitch(buf, sampleRate) {
    const SIZE = buf.length;
    let rms = 0;
    for (let i = 0; i < SIZE; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / SIZE);
    if (rms < 0.01) return { freq: null, confidence: 0, rms };

    // обрежем тишину по краям
    let r1 = 0, r2 = SIZE - 1;
    const thres = 0.2;
    for (let i = 0; i < SIZE / 2; i++)     if (Math.abs(buf[i]) < thres) { r1 = i; break; }
    for (let i = 1; i < SIZE / 2; i++)     if (Math.abs(buf[SIZE - i]) < thres) { r2 = SIZE - i; break; }
    const sliced = buf.slice(r1, r2);
    const N = sliced.length;
    if (N < 64) return { freq: null, confidence: 0, rms };

    const c = new Float32Array(N);
    for (let lag = 0; lag < N; lag++) {
        let sum = 0;
        for (let i = 0; i < N - lag; i++) sum += sliced[i] * sliced[i + lag];
        c[lag] = sum;
    }

    let d = 0;
    while (d < N - 1 && c[d] > c[d + 1]) d++;
    let maxval = -1, maxpos = -1;
    for (let i = d; i < N; i++) {
        if (c[i] > maxval) { maxval = c[i]; maxpos = i; }
    }
    if (maxpos <= 0) return { freq: null, confidence: 0, rms };

    let T0 = maxpos;
    // параболическая интерполяция пика
    const x1 = c[T0 - 1] || c[T0], x2 = c[T0], x3 = c[T0 + 1] || c[T0];
    const a = (x1 + x3 - 2 * x2) / 2;
    const b = (x3 - x1) / 2;
    if (a) T0 = T0 - b / (2 * a);

    const freq = sampleRate / T0;
    const confidence = Math.min(1, Math.max(0, maxval / (c[0] || 1)));
    if (freq < 60 || freq > 1500) return { freq: null, confidence: 0, rms };
    return { freq, confidence, rms };
}

/* ============================================================
   1. ХРАНИЛИЩЕ (IndexedDB)
============================================================ */

const DB_NAME = 'svoj-koncert';
const DB_VERSION = 1;
let _dbPromise = null;

function openDB() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('libraries')) {
                db.createObjectStore('libraries', { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains('songs')) {
                const st = db.createObjectStore('songs', { keyPath: 'id' });
                st.createIndex('byLibrary', 'libraryId', { unique: false });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return _dbPromise;
}

/* Простые обёртки над IndexedDB */
async function idbGetAll(store) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const r = db.transaction(store, 'readonly').objectStore(store).getAll();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
    });
}

async function idbGet(store, key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const r = db.transaction(store, 'readonly').objectStore(store).get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
    });
}

async function idbPut(store, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const t = db.transaction(store, 'readwrite');
        t.objectStore(store).put(value);
        t.oncomplete = () => resolve(true);
        t.onerror = () => reject(t.error);
    });
}

async function idbDelete(store, key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const t = db.transaction(store, 'readwrite');
        t.objectStore(store).delete(key);
        t.oncomplete = () => resolve(true);
        t.onerror = () => reject(t.error);
    });
}

async function idbDeleteByIndex(store, indexName, key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const t = db.transaction(store, 'readwrite');
        const idx = t.objectStore(store).index(indexName);
        idx.openCursor(IDBKeyRange.only(key)).onsuccess = (e) => {
            const cur = e.target.result;
            if (cur) { cur.delete(); cur.continue(); }
        };
        t.oncomplete = () => resolve(true);
        t.onerror = () => reject(t.error);
    });
}

/* ---- состояние приложения ---- */

/* Blob-URL живут только в этой вкладке: маркер сессии отличает свежий data от
   вытянутого из IndexedDB после перезагрузки (там URL мёртвые — нужен репарс). */
const SESSION_ID = 's-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);

const state = {
    libraries: [],           // [{id, name}]
    activeLibraryId: null,
    songs: [],               // все песни всех библиотек (метаданные)
    searchQuery: '',
    currentSong: null,       //song record для плеера
    pack: null,              //распакованный .karaoke: {manifest, pitchData, lyrics, urls...}
};

const DEFAULT_LIBRARY_ID = 'lib-default';

/* Режим исполнения: 'score' — с оценкой попадания в ноты (по умолчанию),
   'fun' — без оценки: микрофон не включается, балл не считается. */
const MODE_KEY = 'karaokeMode';
let playMode = localStorage.getItem(MODE_KEY) === 'fun' ? 'fun' : 'score';

function applyMode() {
    const fun = playMode === 'fun';
    const btn = $('modeBtn');
    if (btn) {
        btn.classList.toggle('fun', fun);
        btn.textContent = fun ? '🎉 Без оценки' : '🎯 С оценкой';
        btn.title = fun
            ? 'Без оценки: просто поём, микрофон не нужен'
            : 'С оценкой: микрофон и итоговый балл';
    }
    $('screen-karaoke').classList.toggle('mode-fun', fun);
    $('resultPanel').classList.toggle('mode-fun', fun);
}

function setMode(mode) {
    playMode = mode === 'fun' ? 'fun' : 'score';
    localStorage.setItem(MODE_KEY, playMode);
    applyMode();
    if (!$('screen-karaoke').classList.contains('active')) return;
    resetPerfStats();
    resetFeedback();
    if (playMode === 'score') {
        micDenied = false;
        enableMic(true);
    } else {
        turnMicOff();
    }
}

async function loadLibraries() {
    state.libraries = await idbGetAll('libraries');
    if (!state.libraries.some((l) => l.id === DEFAULT_LIBRARY_ID)) {
        const def = { id: DEFAULT_LIBRARY_ID, name: 'Моя коллекция' };
        await idbPut('libraries', def);
        state.libraries.unshift(def);
    }
    state.activeLibraryId = localStorage.getItem('activeLibrary') || DEFAULT_LIBRARY_ID;
    if (!state.libraries.some((l) => l.id === state.activeLibraryId)) {
        state.activeLibraryId = state.libraries[0].id;
    }
}

async function loadSongs() {
    state.songs = await idbGetAll('songs');
}

function songDurationLabel(song) {
    return song.duration ? fmtTime(song.duration) : '—';
}

/* ============================================================
   2. ЧТЕНИЕ .KARAOKE (ZIP-пакет Vocal Splitter)
   manifest.json: {format:"karaoke-pack", version, title,
                   components:{original_file,vocals_file,instrumental_file,
                               waveform_file,pitch_file,lyrics_file}}
============================================================ */

async function parseKaraokeFile(file) {
    if (typeof JSZip === 'undefined') {
        throw new Error('Библиотека JSZip не загрузилась (нет интернета?) — .karaoke не открыть.');
    }
    const zip = await JSZip.loadAsync(file);

    const mf = zip.file('manifest.json');
    if (!mf) throw new Error('В архиве нет manifest.json — это не .karaoke пакет.');
    const manifest = JSON.parse(await mf.async('string'));
    if (manifest.format !== 'karaoke-pack') {
        throw new Error(`Неизвестный формат пакета: ${manifest.format || '(пусто)'}`);
    }

    const comp = manifest.components || {};

    async function readText(name) {
        const f = name && zip.file(name);
        return f ? await f.async('string') : null;
    }

    async function readBlobURL(name, extGuess) {
        const entry = name && zip.file(name);
        if (!entry) return null;
        const blob = await entry.async('blob');
        const type = guessMime(entry.name, blob.type);
        return { url: URL.createObjectURL(new Blob([blob], { type })), size: blob.size, name: entry.name };
    }

    function guessMime(fname, fallback) {
        const e = (fname || '').toLowerCase().split('.').pop();
        if (e === 'mp3') return 'audio/mpeg';
        if (e === 'ogg') return 'audio/ogg';
        if (e === 'flac') return 'audio/flac';
        if (e === 'm4a' || e === 'aac') return 'audio/mp4';
        if (e === 'wav') return 'audio/wav';
        return fallback || 'audio/wav';
    }

    // аудио: для караоке играет МИНУС (v2); в v1-пакетах минус/оригинал/вокал — что есть
    const instrumental = await readBlobURL(comp.instrumental_file);
    const original = await readBlobURL(comp.original_file);
    const vocals = await readBlobURL(comp.vocals_file);

    // pitch.json -> {duration, hop, points:[{t,f,c}]}
    let pitchData = null;
    const pitchRaw = await readText(comp.pitch_file);
    if (pitchRaw) {
        try {
            const pj = JSON.parse(pitchRaw);
            if (Array.isArray(pj.points)) {
                pitchData = {
                    duration: Number(pj.duration) || 0,
                    hop: Number(pj.hop) || 0.01,
                    points: pj.points,
                };
            }
        } catch (e) { console.warn('pitch.json повреждён', e); }
    }

    // lyrics.json -> {version, audio, duration, lyrics:[{id,text,start,end}]}
    let lyrics = [];
    const lyricsRaw = await readText(comp.lyrics_file);
    if (lyricsRaw) {
        try {
            const lj = JSON.parse(lyricsRaw);
            if (Array.isArray(lj.lyrics)) {
                lyrics = lj.lyrics
                    .filter((l) => l && typeof l.text === 'string' && l.text.trim() !== '')
                    .map((l) => ({
                        text: l.text,
                        start: (l.start === undefined || l.start === null) ? null : Number(l.start),
                        end: (l.end === undefined || l.end === null) ? null : Number(l.end),
                    }));
            } else if (Array.isArray(lj.lines)) {
                lyrics = lj.lines.map((l) => ({ text: l.text, start: l.start ?? null, end: l.end ?? null }));
            }
        } catch (e) { console.warn('lyrics.json повреждён', e); }
    }

    // waveform.json — длительность (запасной источник) + пики для прогресс-бара
    let duration = pitchData ? pitchData.duration : (Number(manifest.duration) || 0);
    let waveform = null;
    const waveRaw = await readText(comp.waveform_file);
    if (waveRaw) {
        try {
            const wj = JSON.parse(waveRaw);
            duration = duration || Number(wj.duration) || 0;
            if (Array.isArray(wj.peaks) && wj.peaks.length) {
                waveform = {
                    peaks: wj.peaks,                      // [[min, max], ...]
                    samplesPerPeak: Number(wj.samplesPerPeak) || 128,
                    duration: Number(wj.duration) || 0,
                };
            }
        } catch (e) { console.warn('waveform.json повреждён', e); }
    }

    const audio = instrumental || original || vocals;
    if (!audio) throw new Error('В пакете нет ни одного аудиофайла — играть нечего.');

    const sources = [
        instrumental && { key: 'instrumental', label: 'Минус', url: instrumental.url },
        original && { key: 'original', label: 'Оригинал', url: original.url },
        vocals && { key: 'vocals', label: 'Вокал', url: vocals.url },
    ].filter(Boolean);

    return {
        manifest,
        title: manifest.title || file.name.replace(/\.karaoke$/i, ''),
        artist: manifest.artist || manifest.author || '',
        session: SESSION_ID,
        vocals, original, instrumental,
        sources,
        playUrl: audio.url,
        playName: audio.name,
        audioSize: audio.size,
        pitchData,
        waveform,
        lyrics,
        duration: duration || 0,
    };
}

/* Убедиться, что аудио реально декодируется браузером (wav 32-bit float
   поддерживается почти везде, но проверим на всякий случай) и взять длительность. */
function probeAudio(url) {
    return new Promise((resolve) => {
        const a = new Audio();
        const to = setTimeout(() => { a.src = ''; resolve({ ok: true, duration: 0 }); }, 8000);
        a.onloadedmetadata = () => { clearTimeout(to); resolve({ ok: isFinite(a.duration) && a.duration > 0, duration: a.duration || 0 }); };
        a.onerror = () => { clearTimeout(to); resolve({ ok: false, duration: 0 }); };
        a.preload = 'metadata';
        a.src = url;
    });
}

/* ============================================================
   3. БИБЛИОТЕКА UI
============================================================ */

function renderLibraryTabs() {
    const box = $('libTabs');
    box.innerHTML = '';
    for (const lib of state.libraries) {
        const count = state.songs.filter((s) => s.libraryId === lib.id).length;
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'lib-tab' + (lib.id === state.activeLibraryId ? ' active' : '');
        tab.innerHTML = `<span class="tab-name">${escapeHtml(lib.name)}</span>` +
                        `<span class="tab-count">${count}</span>`;
        if (lib.id !== DEFAULT_LIBRARY_ID) {
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'tab-del';
            del.title = 'Удалить библиотеку';
            del.textContent = '✕';
            del.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                if (!confirm(`Удалить библиотеку «${lib.name}» и все её песни?`)) return;
                await idbDelete('libraries', lib.id);
                await idbDeleteByIndex('songs', 'byLibrary', lib.id);
                if (state.activeLibraryId === lib.id) state.activeLibraryId = DEFAULT_LIBRARY_ID;
                await refreshLibrary();
            });
            tab.appendChild(del);
        }
        tab.addEventListener('click', () => {
            state.activeLibraryId = lib.id;
            localStorage.setItem('activeLibrary', lib.id);
            renderLibrary();
        });
        box.appendChild(tab);
    }
}

function filteredSongs() {
    const q = state.searchQuery.trim().toLowerCase();
    let list = state.songs.filter((s) => s.libraryId === state.activeLibraryId);
    if (q) {
        list = list.filter((s) =>
            (s.title || '').toLowerCase().includes(q) ||
            (s.artist || '').toLowerCase().includes(q));
    }
    return list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

function pluralSongs(n) {
    const m = n % 10, h = n % 100;
    if (m === 1 && h !== 11) return `${n} песня`;
    if (m >= 2 && m <= 4 && (h < 12 || h > 14)) return `${n} песни`;
    return `${n} песен`;
}

function renderLibrary() {
    renderLibraryTabs();
    const grid = $('songGrid');
    grid.innerHTML = '';
    const list = filteredSongs();

    $('emptyState').style.display = list.length ? 'none' : 'block';
    $('libraryCount').textContent = pluralSongs(list.length);

    for (const song of list) {
        const card = document.createElement('div');
        card.className = 'song-card';

        const badges = [];
        badges.push(`<span class="badge dur">⏱ ${songDurationLabel(song)}</span>`);

        const best = song.bestScore != null
            ? `<div class="card-score">★ ${Math.round(song.bestScore)}%</div>` : '';

        card.innerHTML = `
            <div class="card-art">🎤</div>
            ${best}
            <div class="card-title">${escapeHtml(song.title)}</div>
            <div class="card-artist">${escapeHtml(song.artist || 'Неизвестный исполнитель')}</div>
            <div class="card-badges">${badges.join('')}</div>
            <button class="card-remove" title="Удалить песню">✕</button>
        `;

        card.addEventListener('click', () => openSong(song));
        card.querySelector('.card-remove').addEventListener('click', async (ev) => {
            ev.stopPropagation();
            if (!confirm(`Удалить «${song.title}» из библиотеки?`)) return;
            if (song.data) {
                [song.data.vocals, song.data.original, song.data.instrumental].forEach((a) => {
                    if (a && a.url) { try { URL.revokeObjectURL(a.url); } catch (e) {} }
                });
            }
            await idbDelete('songs', song.id);
            await refreshLibrary();
        });

        grid.appendChild(card);
    }
}

async function refreshLibrary() {
    await loadLibraries();
    await loadSongs();
    renderLibrary();
}

/* ============================================================
   4. МОДАЛКА ДОБАВЛЕНИЯ ПЕСНИ
============================================================ */

function openAddModal() {
    $('addModalOverlay').classList.add('show');
    $('modalStatus').textContent = '';
    $('modalStatus').className = 'modal-status';
    $('selectedFile').style.display = 'none';
    $('karaokeFile').value = '';
}

function closeAddModal() { $('addModalOverlay').classList.remove('show'); }

let pendingFile = null;

$('karaokeFile').addEventListener('change', () => {
    const f = $('karaokeFile').files[0];
    pendingFile = f || null;
    if (f) {
        $('selectedFile').textContent = `📄 ${f.name} · ${(f.size / 1024 / 1024).toFixed(1)} МБ`;
        $('selectedFile').style.display = 'block';
    } else {
        $('selectedFile').style.display = 'none';
    }
});

// drag&drop поверх зоны файла
const dropZone = document.querySelector('.file-drop');
dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag'));
dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag');
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) {
        pendingFile = f;
        $('selectedFile').textContent = `📄 ${f.name} · ${(f.size / 1024 / 1024).toFixed(1)} МБ`;
        $('selectedFile').style.display = 'block';
    }
});

$('addSongForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const status = $('modalStatus');
    if (!pendingFile) {
        status.textContent = 'Сначала выбери файл .karaoke';
        status.className = 'modal-status error';
        return;
    }
    status.className = 'modal-status';
    status.textContent = 'Читаю пакет…';
    let parsed = null;
    try {
        parsed = await parseKaraokeFile(pendingFile);
        status.textContent = 'Проверяю аудио…';
        const probe = await probeAudio(parsed.playUrl);
        if (!probe.ok) {
            // попробуем другой аудиоресурс из пакета
            const alts = (parsed.sources || []).filter((s) => s.url !== parsed.playUrl);
            let fixed = false;
            for (const alt of alts) {
                const p2 = await probeAudio(alt.url);
                if (p2.ok) {
                    parsed.playUrl = alt.url; parsed.playName = alt.url.split('/').pop();
                    fixed = true;
                    break;
                }
            }
            if (!fixed) throw new Error('Браузер не может декодировать аудио из пакета.');
        }
        if (probe.duration > 0) parsed.duration = probe.duration;

        const song = {
            id: 'song-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
            libraryId: state.activeLibraryId,
            title: parsed.title,
            artist: parsed.artist || '',
            addedAt: Date.now(),
            duration: parsed.duration,
            hasPitch: !!parsed.pitchData,
            hasLyrics: parsed.lyrics.length > 0,
            bestScore: null,
            data: parsed,          // Blob-URL живут в этой вкладке; при перезагрузке перепарсим
        };

        // Сохраняем сам файл (ArrayBuffer) чтобы пережить перезагрузку страницы
        try {
            song.fileBuffer = await pendingFile.arrayBuffer();
        } catch (err) {
            console.warn('Не удалось сохранить исходный файл:', err);
        }

        await idbPut('songs', song);
        state.songs.push(song);          // в памяти остаётся song.data с живыми blob-URL
        renderLibrary();
        status.textContent = `«${parsed.title}» добавлена ✓`;
        status.className = 'modal-status ok';
        pendingFile = null;
        setTimeout(closeAddModal, 700);
    } catch (err) {
        console.error(err);
        if (parsed) {                    // песню уже записали — освободим URL из отменённой попытки
            [parsed.vocals, parsed.original, parsed.instrumental].forEach((a) => {
                if (a && a.url) { try { URL.revokeObjectURL(a.url); } catch (e) {} }
            });
        }
        status.textContent = 'Ошибка: ' + (err.message || err);
        status.className = 'modal-status error';
    }
});

$('openAddModalBtn').addEventListener('click', openAddModal);
$('cancelAddBtn').addEventListener('click', closeAddModal);
$('addModalOverlay').addEventListener('click', (e) => { if (e.target === $('addModalOverlay')) closeAddModal(); });

$('addLibraryBtn').addEventListener('click', async () => {
    const name = prompt('Название новой библиотеки:', 'Новая библиотека');
    if (!name || !name.trim()) return;
    const lib = { id: 'lib-' + Date.now().toString(36), name: name.trim() };
    await idbPut('libraries', lib);
    state.activeLibraryId = lib.id;
    localStorage.setItem('activeLibrary', lib.id);
    await refreshLibrary();
});

$('searchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderLibrary();
});

/* ============================================================
   5. ОТКРЫТИЕ ПЕСНИ → КРАОКЕ-ПЛЕЕР
============================================================ */

async function getPackForSong(song) {
    // данные уже в памяти (добавлены/распарсены В ЭТОЙ сессии — blob-URL живые)
    if (song.data && song.data.playUrl && song.data.session === SESSION_ID) return song.data;
    // после перезагрузки страницы blob-URL мертвы — перепарсим сохранённый файл
    if (song.fileBuffer) {
        const blob = new Blob([song.fileBuffer], { type: 'application/zip' });
        const fakeFile = new File([blob], (song.title || 'song') + '.karaoke');
        const parsed = await parseKaraokeFile(fakeFile);
        if (!parsed.duration) {
            const probe = await probeAudio(parsed.playUrl);
            if (probe.duration > 0) parsed.duration = probe.duration;
        }
        song.data = parsed;
        return parsed;
    }
    throw new Error('Данные песни недоступны — удали и добавь файл заново.');
}

async function openSong(song) {
    let pack;
    try {
        pack = await getPackForSong(song);
    } catch (err) {
        alert('Не удалось открыть песню: ' + (err.message || err));
        return;
    }
    state.currentSong = song;
    state.pack = pack;

    $('kTitle').textContent = song.title;
    $('kArtist').textContent = song.artist || 'Караоке';
    $('kArtist').style.display = song.artist ? '' : 'none';

    // аудио: селектор источника, если в пакете их несколько (кастомный дропдаун)
    const srcHost = $('audioSrc');
    if (pack.sources && pack.sources.length > 1) {
        makeDropdown(srcHost, {
            options: pack.sources.map((s) => ({ value: s.url, label: s.label })),
            value: pack.playUrl,
            title: 'Что играет',
            onChange: (url) => {
                const t = audioEl.currentTime;
                const wasPlaying = isPlaying();
                audioEl.src = url;
                audioEl.currentTime = t;
                if (wasPlaying) audioEl.play().catch(() => {});
            },
        });
        srcHost.style.display = '';
    } else {
        srcHost.style.display = 'none';
    }

    // аудио
    stopPlayback();
    audioEl.src = pack.playUrl;
    audioEl.volume = $('volumeSlider').value / 100;
    waveBar.drawn = -1;                      // перерисовать waveform новой песни

    // подготовка линий
    prepareLines(pack);

    // показываем экран
    $('screen-library').classList.remove('active');
    $('screen-karaoke').classList.add('active');
    $('resultPanel').classList.remove('show');
    $('mainPanel').style.display = '';
    resetFeedback();
    applyMode();

    $('playPauseBtn').disabled = false;
    $('stopBtn').disabled = false;
    $('replayBtn').disabled = false;
    updateTimeUI();

    if (playMode === 'score') {
        // микрофон не надо включать вручную — просим доступ сразу
        enableMic(true);
    } else {
        turnMicOff();
    }
}

$('modeBtn').addEventListener('click', () => {
    setMode(playMode === 'score' ? 'fun' : 'score');
});

$('backBtn').addEventListener('click', () => {
    stopPlayback();
    turnMicOff();                 // не держим микрофон включённым в библиотеке
    $('screen-karaoke').classList.remove('active');
    $('screen-library').classList.add('active');
    refreshLibrary();
});

$('toLibraryBtn').addEventListener('click', () => $('backBtn').click());

/* ============================================================
   6. ПЛЕЕР: ЛИНИИ, ТАЙМИНГИ, ПРОКРУТКА ТЕКСТА
============================================================ */

const audioEl = new Audio();
audioEl.preload = 'auto';

let lines = [];          // [{text, start, end, cuts}]
let activeIdx = -1;
let singMoments = [];    // старты строк после долгого проигрыша — для отсчёта 3-2-1

function buildLineTimings(pack) {
    /* start/end из lyrics.json могут отсутствовать — достраиваем их по pitch-кривой
       (регионы voiced), как это делает karaoke/timing.py в десктопе. */
    const ls = pack.lyrics.map((l) => ({ ...l }));
    if (ls.length === 0) return ls;

    const haveTimes = ls.some((l) => l.start != null);
    if (haveTimes) {
        // починим дыры: start=None -> предыдущий end, end=None -> следующий start
        for (let i = 0; i < ls.length; i++) {
            if (ls[i].start == null) {
                ls[i].start = i > 0 && ls[i - 1].end != null ? ls[i - 1].end + 0.2 : i * 4.0;
            }
            if (ls[i].end == null) {
                const nxt = ls.find((o, j) => j > i && o.start != null);
                ls[i].end = nxt ? Math.max(ls[i].start + 0.5, nxt.start - 0.2) : ls[i].start + 4.0;
            }
        }
        return ls;
    }

    // нет таймингов совсем -> равномерная раскладка по длительности трека
    const dur = pack.duration || ls.length * 4;
    const step = dur / (ls.length + 1);
    ls.forEach((l, i) => { l.start = i * step + step * 0.15; l.end = (i + 1) * step; });
    return ls;
}

/* Пословные границы внутри строки: пропорционально длине слов (в символах).
   l.cuts[k]..l.cuts[k+1] — доля времени строки, когда поётся слово k. */
function buildWordCuts(l) {
    const raw = (l.text || '').trim().replace(/\s+/g, ' ');
    const words = raw ? raw.split(' ') : [];
    const weights = words.map((w) => Math.max(1, w.length) + 1);   // +1 на пробел
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let acc = 0;
    const cuts = [0];
    for (const w of weights) { acc += w; cuts.push(acc / total); }
    return { cuts, words };
}

/* Моменты «пора петь»: старт строки после долгого проигрыша (или самая первая строка).
   В эти точки за 3 секунды показываем отсчёт 3-2-1. */
const SING_GAP = 5.0;

function buildSingMoments(ls) {
    const ms = [];
    for (let i = 0; i < ls.length; i++) {
        const l = ls[i];
        if (l.start == null) continue;
        let prevEnd = -Infinity;
        for (let j = 0; j < i; j++) {
            const e = ls[j].end;
            if (e != null && e <= l.start && e > prevEnd) prevEnd = e;
        }
        if (prevEnd === -Infinity || l.start - prevEnd >= SING_GAP) ms.push(l.start);
    }
    return ms.sort((a, b) => a - b);
}

function prepareLines(pack) {
    lines = buildLineTimings(pack);
    for (const l of lines) {
        const { cuts } = buildWordCuts(l);
        l.cuts = cuts;
    }
    singMoments = buildSingMoments(lines);
    const hasLyrics = lines.length > 0;
    $('noLyricsHint').style.display = hasLyrics ? 'none' : 'block';
    $('currentLine').style.display = hasLyrics ? '' : 'none';
    $('previousLine').style.display = hasLyrics ? '' : 'none';
    $('nextLine').style.display = hasLyrics ? '' : 'none';
    activeIdx = -1;
    setLineText();
}

function setLineText() {
    const prev = activeIdx > 0 ? lines[activeIdx - 1].text : '';
    const cur = activeIdx >= 0 && activeIdx < lines.length ? lines[activeIdx] : null;
    const next = activeIdx + 1 < lines.length ? lines[activeIdx + 1].text : '';
    $('previousLine').textContent = prev;
    $('nextLine').textContent = next;
    const box = $('currentLine').querySelector('.words');
    box.innerHTML = '';
    if (!cur) return;
    const raw = (cur.text || '').trim().replace(/\s+/g, ' ');
    const words = raw ? raw.split(' ') : [];
    words.forEach((w, k) => {
        const s = document.createElement('span');
        s.className = 'w';
        s.textContent = w;
        box.appendChild(s);
        if (k < words.length - 1) box.appendChild(document.createTextNode(' '));
    });
    updateSweep(cur, box, -1);
}

/* Градиентный свип по буквам (как в классических караоке): голова свипа движется
   непрерывно через строку; пропетая часть — градиент красный→оранжевый→жёлтый
   по удалённости от головы, будущее — белое. Внутри слова, где сейчас голова,
   проявление плавное побуквенно через background-clip: text. */
const SWEEP_COLORS = { red: [224, 51, 44], orange: [240, 127, 30], yellow: [255, 198, 26] };

function sweepColor(d) {
    /* d — на сколько символов голова прошла за середину слова (может быть < 0). */
    const t = Math.max(0, Math.min(1, (d + 1) / 8));        // 0 = у головы, 1 = далеко позади
    const [yr, yg, yb] = SWEEP_COLORS.yellow;
    const [or_, og, ob] = SWEEP_COLORS.orange;
    const [rr, rg, rb] = SWEEP_COLORS.red;
    let r, g, b;
    if (t < 0.5) {
        const k = t / 0.5;
        r = yr + (or_ - yr) * k; g = yg + (og - yg) * k; b = yb + (ob - yb) * k;
    } else {
        const k = (t - 0.5) / 0.5;
        r = or_ + (rr - or_) * k; g = og + (rg - og) * k; b = ob + (rb - ob) * k;
    }
    return `rgb(${r | 0}, ${g | 0}, ${b | 0})`;
}

function updateSweep(line, box, p) {
    const ws = box.children;                       // spans .w
    if (!line || !line.cuts) return;
    const raw = (line.text || '').trim().replace(/\s+/g, ' ');
    const words = raw ? raw.split(' ') : [];
    // символные координаты ВКЛЮЧАЯ пробелы-разделители: иначе голова (p * total)
    // никогда не доходит до конца последнего слова и оно не окрашивается.
    const lens = words.map((w) => Math.max(1, w.length));
    const totalChars = lens.reduce((a, b) => a + b, 0) + Math.max(0, words.length - 1);
    const head = p >= 1 ? totalChars : Math.max(0, Math.min(1, p)) * totalChars;
    let cum = 0;
    for (let k = 0; k < ws.length; k++) {
        const el = ws[k];
        const wStart = cum, wEnd = cum + lens[k], mid = (wStart + wEnd) / 2;
        cum = wEnd + 1;                                        // +1 символ на пробел
        const d = head - mid;
        if (head >= wStart && head < wEnd && p < 1) {
            // слово под головой — плавное побуквенное проявление
            const x = Math.round(((head - wStart) / Math.max(1, lens[k])) * 100);
            const c0 = sweepColor(d - lens[k] / 2);
            el.classList.add('swipe');
            el.style.background =
                `linear-gradient(90deg, ${c0} 0%, rgb(255,198,26) ${x}%, ` +
                `rgb(255,198,26) ${x}%, #fff ${Math.min(x + 8, 100)}%)`;
            el.style.webkitBackgroundClip = 'text';
            el.style.backgroundClip = 'text';
            el.style.color = 'transparent';
        } else {
            el.classList.remove('swipe');
            el.style.background = '';
            el.style.webkitBackgroundClip = '';
            el.style.backgroundClip = '';
            el.style.color = head >= wEnd ? sweepColor(d) : '#fff';
        }
    }
}

function findActiveLine(t) {
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (t >= l.start && t <= l.end) return i;
    }
    // если между строками — активна ближайшая прошедшая
    let best = -1;
    for (let i = 0; i < lines.length; i++) if (lines[i].start <= t) best = i;
    // строка "прогрета", если прошли не больше 1.2с после её конца
    if (best >= 0 && t > lines[best].end + 1.2) return -1;
    return best;
}

function updateLyrics(t) {
    if (!lines.length) return;
    const idx = findActiveLine(t);
    if (idx !== activeIdx) {
        activeIdx = idx;
        setLineText();
    }
    if (idx >= 0) {
        const l = lines[idx];
        const span = Math.max(0.3, l.end - l.start);
        const p = Math.min(1, Math.max(0, (t - l.start) / span));
        updateSweep(l, $('currentLine').querySelector('.words'), p);
    }
}

/* ---- transport ---- */

let rafId = null;

function isPlaying() { return !audioEl.paused && !audioEl.ended; }

/* Отсчёт перед входом вокала: музыка играет, за 3 секунды до строки, с которой
   начинается пение после долгого проигрыша (или самой первой), показываем 3-2-1. */
function updateSingCountdown(t) {
    const cd = $('countdown');
    let next = null;
    for (const m of singMoments) {
        if (m > t) { next = m; break; }
    }
    const show = isPlaying() && next != null && (next - t) <= 3.2;
    if (!show) {
        if (cd.classList.contains('show')) { cd.classList.remove('show'); cd._n = null; }
        return;
    }
    const n = Math.min(3, Math.max(1, Math.ceil(next - t)));
    if (cd._n !== n) { cd._n = n; cd.textContent = n; }
    cd.classList.add('show');
}

function ensureMicForPlayback() {
    if (playMode === 'fun') return;
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    if (!micOn) enableMic(!micDenied);
}

$('playPauseBtn').addEventListener('click', () => {
    if (isPlaying()) { audioEl.pause(); updatePlayBtn(); return; }
    /* Музыка стартует сразу; отсчёт 3-2-1 сам появится перед первым входом вокала. */
    ensureMicForPlayback();
    audioEl.play().catch((e) => {
        $('micStatus').textContent = 'Ошибка воспроизведения: ' + e.message;
        updatePlayBtn();
    });
});

function stopPlayback() {
    audioEl.pause();
    audioEl.currentTime = 0;
    $('countdown').classList.remove('show');
    updatePlayBtn();
    updateTimeUI();
}

$('stopBtn').addEventListener('click', () => { stopPlayback(); resetFeedback(); });
$('replayBtn').addEventListener('click', () => {
    audioEl.currentTime = 0;
    resetFeedback();
    ensureMicForPlayback();
    audioEl.play().catch((e) => {
        $('micStatus').textContent = 'Ошибка воспроизведения: ' + e.message;
        updatePlayBtn();
    });
});

function updatePlayBtn() {
    $('playPauseBtn').textContent = isPlaying() ? '⏸ Пауза' : '▶ Играть';
}

audioEl.addEventListener('ended', () => {
    updatePlayBtn();
    finishPerformance();
});

$('volumeSlider').addEventListener('input', (e) => { audioEl.volume = e.target.value / 100; });

audioEl.addEventListener('pause', () => { $('countdown').classList.remove('show'); updatePlayBtn(); });
audioEl.addEventListener('play', updatePlayBtn);

/* progress bar seek */
$('progressBar').addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const p = (e.clientX - rect.left) / rect.width;
    if (isFinite(audioEl.duration) && audioEl.duration > 0) {
        audioEl.currentTime = p * audioEl.duration;
        resetFeedback();
    }
});

function currentTime() {
    // учитываем смещение AudioContext vs audio элемента через разницу wall-clock
    return audioEl.currentTime;
}

function updateTimeUI() {
    const dur = isFinite(audioEl.duration) ? audioEl.duration : (state.pack ? state.pack.duration : 0);
    $('time').textContent = `${fmtTime(audioEl.currentTime)} / ${fmtTime(dur)}`;
    $('progress').style.width = dur > 0 ? `${(audioEl.currentTime / dur) * 100}%` : '0%';
    drawWaveBar();
}

/* Waveform в прогресс-баре: пики из waveform.json (раньше файл не использовался) */
const waveBar = {
    canvas: null, drawn: -1,   // drawn: ширина, при которой уже нарисованы пики
};

function drawWaveBar() {
    const c = waveBar.canvas || (waveBar.canvas = $('waveBarCanvas'));
    if (!c) return;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
        waveBar.drawn = -1;
    }
    const wf = state.pack && state.pack.waveform;
    if (!wf || !wf.peaks) {
        if (waveBar.drawn !== 0) {
            const g = c.getContext('2d');
            g.setTransform(dpr, 0, 0, dpr, 0, 0);
            g.clearRect(0, 0, w, h);
            waveBar.drawn = 0;
        }
        return;
    }
    if (waveBar.drawn === w) return;
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const peaks = wf.peaks, n = peaks.length;
    const mid = h / 2, amp = h / 2 - 1;
    g.strokeStyle = 'rgba(139, 148, 168, 0.55)';
    g.lineWidth = 1;
    g.beginPath();
    for (let px = 0; px < w; px++) {
        const i0 = Math.floor(px / w * n), i1 = Math.max(i0 + 1, Math.floor((px + 1) / w * n));
        let mn = 1, mx = -1;
        for (let i = i0; i < i1 && i < n; i++) {
            if (peaks[i][0] < mn) mn = peaks[i][0];
            if (peaks[i][1] > mx) mx = peaks[i][1];
        }
        if (mn > mx) continue;
        g.moveTo(px + 0.5, mid - mx * amp);
        g.lineTo(px + 0.5, mid - mn * amp);
    }
    g.stroke();
    waveBar.drawn = w;
}

/* ============================================================
   7. МИКРОФОН + PITCH LIVE
============================================================ */

let micOn = false;
let micDenied = false;
let micStarting = false;
let audioCtx = null;
let analyser = null;
let micStream = null;
let micBuffer = null;
let live = { freq: null, confidence: 0, rms: 0 };

/* Микрофон включается сам при открытии песни: пользователю не нужно искать
   кнопку. Браузер один раз спросит разрешение — это нормально. micDenied
   запоминает отказ, чтобы не показывать запрос повторно без явного нажатия. */
async function enableMic(auto = false) {
    if (micOn) {
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        return true;
    }
    if (micStarting) return false;
    if (auto && micDenied) return false;

    micStarting = true;
    $('micStatus').textContent = 'Включаю микрофон…';
    try {
        micStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
    } catch (err) {
        console.warn('Микрофон недоступен:', err);
        micDenied = true;
        micStarting = false;
        micStream = null;
        $('micBtn').classList.remove('on');
        $('micBtn').textContent = '🎙 Микрофон';
        $('micStatus').textContent = 'Микрофон выключен — разреши доступ в браузере и нажми «Микрофон».';
        return false;
    }

    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const src = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    src.connect(analyser);
    micBuffer = new Float32Array(analyser.fftSize);

    micOn = true;
    micStarting = false;
    micDenied = false;
    $('micBtn').classList.add('on');
    $('micBtn').textContent = '🎙 Микрофон: ВКЛ';
    $('micStatus').textContent = 'Микрофон включён — можно петь.';
    return true;
}

function turnMicOff() {
    micOn = false;
    if (micStream) micStream.getTracks().forEach((t) => t.stop());
    if (audioCtx) audioCtx.close().catch(() => {});
    micStream = null; audioCtx = null; analyser = null;
    live = { freq: null, confidence: 0, rms: 0 };
    $('micBtn').classList.remove('on');
    $('micBtn').textContent = '🎙 Микрофон';
    $('micStatus').textContent = 'Микрофон выключен — нажми «Микрофон», чтобы включить.';
}

function toggleMic() {
    if (micOn) { turnMicOff(); return; }
    micDenied = false;
    enableMic();
}

$('micBtn').addEventListener('click', toggleMic);

/* Эталонная частота в момент времени t (по pitch.json, шаг hop) */
function expectedAt(t) {
    const pd = state.pack && state.pack.pitchData;
    if (!pd || !pd.points.length) return null;
    const hop = pd.hop || 0.01;
    const i = Math.round(t / hop);
    if (i < 0 || i >= pd.points.length) return null;
    // возьмём медиану окна ±2 точки для устойчивости
    const lo = Math.max(0, i - 2), hi = Math.min(pd.points.length - 1, i + 2);
    const fs = [];
    for (let k = lo; k <= hi; k++) {
        const f = pd.points[k] && pd.points[k].f;
        if (f != null && f > 0) fs.push(f);
    }
    if (!fs.length) return null;
    fs.sort((a, b) => a - b);
    return fs[Math.floor(fs.length / 2)];
}

function centsDiff(actual, expected) {
    return 1200 * Math.log2(actual / expected);
}

/* Оценка текущего кадра: сравнение live-питча с эталоном */
let perfStats = null;   // {total, hit, near, miss, voicedFrames, centsSum}

function resetPerfStats() {
    perfStats = { total: 0, hit: 0, near: 0, miss: 0, voicedFrames: 0, centsAbsSum: 0 };
}

function scoreFrame(cents) {
    const a = Math.abs(cents);
    if (a <= 50) return 'hit';
    if (a <= 120) return 'near';
    return 'miss';
}

function evaluateFrame(t) {
    if (playMode === 'fun') return;   // без оценки: не анализируем и не считаем баллы
    const exp = expectedAt(t);
    const marker = $('indicatorMarker');
    const fb = $('feedbackText');
    const glow = $('stageGlow');

    if (!micOn) {
        fb.textContent = isPlaying() ? '🎙 Нажми «Микрофон», чтобы слышать себя' : '';
        fb.className = 'feedback-text wait';
        marker.style.left = '50%';
        glow.className = 'stage-glow';
        return;
    }

    if (exp == null) {
        // сейчас нет эталонной ноты (проигрыш/пауза)
        fb.textContent = live.freq ? '♪ Поёшь — ждём следующую ноту…' : 'Ждём следующую фразу…';
        fb.className = 'feedback-text wait';
        marker.style.left = '50%';
        glow.className = 'stage-glow';
        return;
    }

    const singing = live.freq != null && live.confidence > 0.35 && live.rms > 0.02;
    if (!singing) {
        fb.textContent = 'Пой ноту ' + freqToNote(exp);
        fb.className = 'feedback-text wait';
        marker.style.left = '50%';
        glow.className = 'stage-glow';
        return;
    }

    const cents = centsDiff(live.freq, exp);
    const kind = scoreFrame(cents);

    if (perfStats && isPlaying()) {
        perfStats.voicedFrames++;
        perfStats.centsAbsSum += Math.abs(cents);
        perfStats[kind]++;
        perfStats.total++;
    }

    const pos = 50 + Math.max(-48, Math.min(48, cents / 2));
    marker.style.left = pos + '%';

    if (kind === 'hit') {
        fb.textContent = '✨ Точно в ноту!';
        fb.className = 'feedback-text good';
        marker.style.background = '#3ddc97';
        glow.className = 'stage-glow hot good';
    } else if (kind === 'near') {
        fb.textContent = cents < 0 ? 'Чуть ниже — подтянись' : 'Чуть выше — опустись';
        fb.className = 'feedback-text close';
        marker.style.background = '#ffb54d';
        glow.className = 'stage-glow hot';
    } else {
        fb.textContent = cents < 0 ? '⬇ Слишком низко' : '⬆ Слишком высоко';
        fb.className = 'feedback-text off';
        marker.style.background = '#ff5f56';
        glow.className = 'stage-glow hot off-key';
    }
}

/* Главный цикл рендера/анализа */
function frameLoop() {
    rafId = requestAnimationFrame(frameLoop);

    // питч с микрофона (~каждый кадр, буфер 2048 ≈ 46 мс @44.1k)
    if (micOn && analyser) {
        analyser.getFloatTimeDomainData(micBuffer);
        const res = detectPitch(micBuffer, audioCtx.sampleRate);
        live = res;
    }

    const t = currentTime();
    if (isPlaying()) {
        updateLyrics(t);
        updateTimeUI();
    }
    updateSingCountdown(t);
    evaluateFrame(t);
}

function resetFeedback() {
    resetPerfStats();
    $('feedbackText').textContent = '';
    $('feedbackText').className = 'feedback-text';
    $('indicatorMarker').style.left = '50%';
    $('stageGlow').className = 'stage-glow';
}

$('againBtn').addEventListener('click', () => {
    $('resultPanel').classList.remove('show');
    $('mainPanel').style.display = '';
    audioEl.currentTime = 0;
    resetFeedback();
    ensureMicForPlayback();
    audioEl.play().catch((e) => {
        $('micStatus').textContent = 'Ошибка воспроизведения: ' + e.message;
        updatePlayBtn();
    });
});

/* ============================================================
   8. ПОДСЧЁТ РЕЗУЛЬТАТА
============================================================ */

function finishPerformance() {
    updatePlayBtn();
    if (playMode === 'fun') {
        showFunResult();
        return;
    }
    if (!perfStats || perfStats.total === 0) {
        // не было вокальных кадров — покажем подсказку
        showResult(0, { noSinging: true });
        return;
    }
    const s = perfStats;
    // взвешенный score: точные = 1.0, рядом = 0.55, мимо = 0
    const raw = (s.hit + s.near * 0.55) / s.total;
    let score = Math.round(raw * 100);
    // небольшой бонус за покрытие эталона: сколько секунд трека вообще спето
    const dur = (isFinite(audioEl.duration) && audioEl.duration > 0) ? audioEl.duration : (state.pack ? state.pack.duration : 0);
    const expDur = (state.pack && state.pack.pitchData) ? state.pack.pitchData.duration : 0;
    const refDur = expDur > 0 ? expDur : dur;
    const coveredSec = s.voicedFrames / 60; // ~60 кадров/с анализ
    const coverage = refDur > 0 ? Math.min(1, coveredSec / (refDur * 0.5)) : 1;
    score = Math.round(score * (0.7 + 0.3 * coverage));
    score = Math.max(0, Math.min(100, score));
    showResult(score, s);
}

function showFunResult() {
    turnMicOff();                 // в этом режиме микрофон и не включался
    $('mainPanel').style.display = 'none';
    $('resultPanel').classList.add('show', 'mode-fun');
    $('score').textContent = 'Спето!';
    $('resultMessage').textContent = 'Спасибо за песню!';
    $('resultDetails').textContent = 'Без оценок — просто спели в удовольствие.';
}

function showResult(score, stats) {
    turnMicOff();                 // песня закончилась — отпускаем микрофон
    $('mainPanel').style.display = 'none';
    $('resultPanel').classList.remove('mode-fun');
    $('resultPanel').classList.add('show');
    $('score').textContent = score + '%';

    let msg;
    if (stats.noSinging) {
        msg = 'Я тебя не услышал 🎧 — включи микрофон и спой ещё разок.';
    } else if (score >= 90) msg = 'Звёздная дорожка! Почти студийно.';
    else if (score >= 75) msg = 'Отлично! Публика подпевает.';
    else if (score >= 55) msg = 'Хорошо! Было немного мимо, но зал доволен.';
    else if (score >= 35) msg = 'Неплохо для репетиции — попробуй ещё раз.';
    else msg = 'Эх… то ли микрофон далеко, то ли ноты ускользают.';
    $('resultMessage').textContent = msg;

    if (stats.noSinging) {
        $('resultDetails').textContent =
            'Проверь, что микрофон включён и ты поёшь во время строк.';
    } else {
        $('resultDetails').innerHTML =
            `Точно: <b>${stats.hit}</b> · почти: <b>${stats.near}</b> · мимо: <b>${stats.miss}</b>`;
    }

    // обновим лучший результат в библиотеке
    const song = state.currentSong;
    if (song && !stats.noSinging) {
        if (song.bestScore == null || score > song.bestScore) {
            song.bestScore = score;
            idbPut('songs', song).catch(() => {});
        }
    }
}

/* ============================================================
   9. СТАРТ
============================================================ */

async function boot() {
    applyMode();
    try {
        await refreshLibrary();
    } catch (err) {
        console.error('IndexedDB недоступна:', err);
        $('libraryCount').textContent = 'хранилище недоступно';
    }
    rafId = requestAnimationFrame(frameLoop);
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        if ($('addModalOverlay').classList.contains('show')) closeAddModal();
        else if ($('screen-karaoke').classList.contains('active')) $('backBtn').click();
    }
});

boot();
