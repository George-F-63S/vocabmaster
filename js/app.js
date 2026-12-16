/* ═══════════════════════════════════════════════════════════════
   VocabMaster Ultra V3 — app.js
   100% Offline • Pure Decks • Smart Mistakes • 4 Quiz Modes • Bento + Table
   ═══════════════════════════════════════════════════════════════ */

const STORAGE_KEY = "vocabmaster_v3_ultra_store";
const IS_DESKTOP_SHELL = Boolean(window.chrome && window.chrome.webview) || location.protocol === "file:";

// ────────────────────── INITIAL SEED DATA (CLEAN STATE) ──────────────────────
// Fresh slate: Users start with a clean workspace (no pre-loaded folders or words).

// ────────────────────── APPLICATION STATE ──────────────────────
let state = {
  activeUnitId: null, // unit key, "all", or "mistakes"
  units: {},
  mistakes: {},             // { [wordId]: { unitId, streak: 0, addedAt } }
  autoPlayAudio: true,
  explorerView: "cards",    // "cards" | "table"
  contextSentences: []      // [{ text, words, date }]
};

// Pocket Audio Loop runtime
let pocketLoopActive = false;
let pocketLoopTimer = null;
let contextTargetWords = [];

// Session runtime states
let currentMode = "flashcards";
let activeQuizType = "mcq";
let flashcardIndex = 0;
let isCardFlipped = false;

// Arena shared stats
let arenaScore = 0;
let arenaStreak = 0;

// Quiz session lists
let mcqList = [], mcqIndex = 0, mcqScore = 0, mcqTotal = 0, mcqAnswered = false;
let spellList = [], spellIndex = 0, spellScore = 0, spellTotal = 0, spellAnswered = false;
let transList = [], transIndex = 0, transScore = 0, transTotal = 0, transAnswered = false, transHintUsed = false;

// Speed Match runtime
let matchSelectedTile = null;
let matchRemainingPairs = 0;
let matchLocked = false;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// ════════════════════════════════════════════════════
//  1. STORAGE & PURE DECKS STATE
// ════════════════════════════════════════════════════

const _CP1252_REV = { 0x20AC:0x80,0x201A:0x82,0x0192:0x83,0x201E:0x84,0x2026:0x85,0x2020:0x86,0x2021:0x87,0x02C6:0x88,0x2030:0x89,0x0160:0x8A,0x2039:0x8B,0x0152:0x8C,0x017D:0x8E,0x2018:0x91,0x2019:0x92,0x201C:0x93,0x201D:0x94,0x2022:0x95,0x2013:0x96,0x2014:0x97,0x02DC:0x98,0x2122:0x99,0x0161:0x9A,0x203A:0x9B,0x0153:0x9C,0x017E:0x9E,0x0178:0x9F };
function fixMojibakeString(s) {
  if (typeof s !== "string" || !s) return s;
  let cur = s;
  for (let pass = 0; pass < 3; pass++) {
    if (!/[ØÙÃÂ]/.test(cur)) break;
    try {
      const bytes = new Uint8Array(cur.length);
      for (let i = 0; i < cur.length; i++) {
        const code = cur.charCodeAt(i);
        if (code < 256) bytes[i] = code;
        else if (_CP1252_REV[code] !== undefined) bytes[i] = _CP1252_REV[code];
        else throw new Error("non-cp1252");
      }
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (decoded === cur) break;
      cur = decoded;
    } catch (_) {
      break;
    }
  }
  return cur;
}

function repairStateEncoding() {
  let changed = false;
  Object.values(state.units || {}).forEach((u) => {
    if (u.name) {
      const nf = fixMojibakeString(u.name);
      if (nf !== u.name) { u.name = nf; changed = true; }
    }
    (u.words || []).forEach((w) => {
      ["word", "meaning", "example", "exampleAr", "type"].forEach((k) => {
        if (w[k]) {
          const wf = fixMojibakeString(w[k]);
          if (wf !== w[k]) { w[k] = wf; changed = true; }
        }
      });
    });
  });
  return changed;
}

function loadState() {
  const raw = localStorage.getItem(STORAGE_KEY);
  let loaded = false;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.units && Object.keys(parsed.units).length > 0) {
        state.units = parsed.units && typeof parsed.units === "object" ? parsed.units : {};
        state.mistakes = parsed.mistakes && typeof parsed.mistakes === "object" ? parsed.mistakes : {};
        state.autoPlayAudio = parsed.autoPlayAudio !== undefined ? parsed.autoPlayAudio : true;
        state.explorerView = parsed.explorerView === "table" ? "table" : "cards";
        state.contextSentences = Array.isArray(parsed.contextSentences) ? parsed.contextSentences : [];

        const keys = Object.keys(state.units);
        if (parsed.activeUnitId === "all" || parsed.activeUnitId === "mistakes" || state.units[parsed.activeUnitId]) {
          state.activeUnitId = parsed.activeUnitId;
        } else {
          state.activeUnitId = keys.length > 0 ? keys[0] : null;
        }
        loaded = true;
        if (repairStateEncoding()) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
          flushDiskStore();
        }
      }
    } catch (e) {
      console.error("Failed to parse V3 store:", e);
    }
  }

  if (!loaded) {
    seedInitialState();
    hydrateFromDiskStore();
  } else if (IS_DESKTOP_SHELL) {
    // Also check if disk store has a newer merged/updated revision
    fetch(`${UPDATER_BASE}/load-store`)
      .then((r) => (r.ok ? r.json() : null))
      .then((parsed) => {
        if (parsed && parsed._diskRev && parsed._diskRev > (state._diskRev || 0) && parsed.units) {
          state = parsed;
          const repaired = repairStateEncoding();
          localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
          if (repaired) flushDiskStore();
          renderUnitsToolbar();
          renderExplorer();
          renderFlashcard();
          updateHeaderStats();
        }
      })
      .catch(() => {});
  }
}

async function hydrateFromDiskStore() {
  if (!IS_DESKTOP_SHELL) return;
  try {
    const res = await fetch(`${UPDATER_BASE}/load-store`);
    if (res.ok) {
      const parsed = await res.json();
      if (parsed && parsed.units && typeof parsed.units === "object" && Object.keys(parsed.units).length > 0) {
        state.units = parsed.units;
        state.mistakes = parsed.mistakes && typeof parsed.mistakes === "object" ? parsed.mistakes : {};
        state.autoPlayAudio = parsed.autoPlayAudio !== undefined ? parsed.autoPlayAudio : true;
        state.explorerView = parsed.explorerView === "table" ? "table" : "cards";
        state.contextSentences = Array.isArray(parsed.contextSentences) ? parsed.contextSentences : [];
        const keys = Object.keys(state.units);
        state.activeUnitId = keys.length > 0 ? keys[0] : null;
        const repaired = repairStateEncoding();
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        if (repaired) flushDiskStore();
        renderUnitsToolbar();
        renderExplorer();
        renderFlashcard();
        updateHeaderStats();
        console.log("Successfully hydrated state from disk fallback (vocab_store.json)!");
      }
    }
  } catch (_) {}
}

function seedInitialState() {
  state = {
    activeUnitId: null,
    units: {},
    mistakes: {},
    autoPlayAudio: true,
    explorerView: "cards",
    contextSentences: []
  };
}

let _diskSaveTimer = null;
function flushDiskStore() {
  if (!IS_DESKTOP_SHELL) return;
  try {
    fetch(`${UPDATER_BASE}/save-store`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state)
    }).catch(() => {});
  } catch (_) {}
}

window.addEventListener("beforeunload", () => {
  if (_diskSaveTimer) {
    clearTimeout(_diskSaveTimer);
    _diskSaveTimer = null;
    flushDiskStore();
  }
});

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  updateHeaderStats();
  if (!IS_DESKTOP_SHELL) return;
  // Debounce persistent disk backup via local C# API so rapid actions stay instant
  clearTimeout(_diskSaveTimer);
  _diskSaveTimer = setTimeout(() => {
    _diskSaveTimer = null;
    flushDiskStore();
  }, 350);
}

// ────────────────────── QUERY HELPERS ──────────────────────

const collapsedUnits = new Set();

function getTopLevelUnits() {
  return Object.values(state.units).filter((u) => !u.parentId || !state.units[u.parentId]);
}

function getChildParts(parentId) {
  return Object.values(state.units).filter((u) => u.parentId === parentId);
}

function getParentUnitId(unitId) {
  const u = state.units[unitId];
  if (u && u.parentId && state.units[u.parentId]) return u.parentId;
  return unitId;
}

function getUnitTotalWordCount(unitId) {
  const u = state.units[unitId];
  if (!u) return 0;
  let total = Array.isArray(u.words) ? u.words.length : 0;
  getChildParts(unitId).forEach((p) => {
    total += Array.isArray(p.words) ? p.words.length : 0;
  });
  return total;
}

function getAllWordsWithUnit() {
  const all = [];
  Object.values(state.units).forEach((u) => {
    const parent = u.parentId && state.units[u.parentId] ? state.units[u.parentId] : null;
    const displayName = parent ? `${parent.name} › ${u.name}` : u.name;
    u.words.forEach((w) => {
      all.push({
        ...w,
        _unitName: displayName,
        _unitId: u.id,
        _isMistake: !!state.mistakes[w.id]
      });
    });
  });
  return all;
}

let studySlice = { unitId: null, mode: "all", size: 10, start: 1, end: null };

function getActiveWords() {
  const full = getActiveWordsUnfiltered();
  if (studySlice.unitId !== state.activeUnitId || studySlice.mode === "all" || full.length === 0) {
    return full;
  }
  const s = Math.max(0, (parseInt(studySlice.start, 10) || 1) - 1);
  const e = Math.min(full.length, parseInt(studySlice.end, 10) || full.length);
  if (s >= e) return full;
  return full.slice(s, e);
}

function applyStudySlice(mode, size, start, end) {
  const full = getActiveWordsUnfiltered();
  const total = full.length;
  studySlice.unitId = state.activeUnitId;
  studySlice.mode = mode;
  if (size) studySlice.size = size;
  if (mode === "all") {
    studySlice.start = 1;
    studySlice.end = total;
  } else {
    studySlice.start = Math.max(1, Math.min(total, start || 1));
    studySlice.end = Math.max(studySlice.start, Math.min(total, end || total));
  }
  flashcardIndex = 0;
  _quizSessionUnit = { mcq: null, translate: null, spelling: null, match: null };
  renderStudySliceBar();
  if (currentMode === "flashcards") renderFlashcard();
  else if (currentMode === "quiz") startActiveQuiz();
  else if (currentMode === "context") rollContextTargetWords();
}

let _slicePopoverOpen = false;
let _sliceOutsideBound = false;

function renderStudySliceBar() {
  const bar = $("#studySliceBar");
  if (!bar) return;
  const full = getActiveWordsUnfiltered();
  const total = full.length;
  if (currentMode === "manage" || total < 2) {
    _slicePopoverOpen = false;
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  if (studySlice.unitId !== state.activeUnitId) {
    studySlice = { unitId: state.activeUnitId, mode: "all", size: 10, start: 1, end: total };
    _slicePopoverOpen = false;
  }
  bar.classList.remove("hidden");
  const m = studySlice.mode;
  const sz = studySlice.size || 10;
  const isFiltered = m !== "all";
  const btnLabel = isFiltered ? `✂️ Slice: ${studySlice.start}–${studySlice.end} (${studySlice.end - studySlice.start + 1})` : `✂️ Slice: All (${total})`;

  let popHtml = `<div class="slice-mode-group">`;
  popHtml += `<button class="slice-pill ${m === "all" ? "active" : ""}" data-slice-mode="all">All (${total})</button>`;
  [5, 10, 15].forEach((n) => {
    if (total > n) {
      popHtml += `<button class="slice-pill ${m === "by" && sz === n ? "active" : ""}" data-slice-mode="by" data-slice-size="${n}">By ${n}</button>`;
    }
  });
  popHtml += `<button class="slice-pill ${m === "custom" ? "active" : ""}" data-slice-mode="custom">Custom</button></div>`;

  if (m === "by" || m === "custom") {
    if (m === "custom") {
      const curS = studySlice.start || 1;
      const curE = Math.min(total, studySlice.end || Math.min(sz, total));
      popHtml += `<div class="slice-custom-wrap" style="flex-wrap:wrap;gap:6px;">
        <span style="font-size:0.74rem;color:#94a3b8;">By</span>
        <input type="number" id="sliceCustomSizeInput" class="slice-num-input" min="1" max="${total}" value="${sz}" />
        <button type="button" id="btnSplitCustomSlice" class="slice-apply-btn">Split</button>
        <span style="color:rgba(148,163,184,0.3);margin:0 2px;">|</span>
        <span style="font-size:0.74rem;color:#94a3b8;">From</span>
        <input type="number" id="sliceFromInput" class="slice-num-input" min="1" max="${total}" value="${curS}" />
        <span style="font-size:0.74rem;color:#94a3b8;">To</span>
        <input type="number" id="sliceToInput" class="slice-num-input" min="1" max="${total}" value="${curE}" />
        <button type="button" id="btnApplyCustomSlice" class="slice-apply-btn">Apply</button>
      </div>`;
    }
    if (m === "by" || studySlice.customSubMode !== "range") {
      popHtml += `<div class="slice-chunks-group">`;
      for (let s = 1; s <= total; s += sz) {
        const e = Math.min(total, s + sz - 1);
        const isAct = studySlice.start === s && studySlice.end === e;
        popHtml += `<button class="slice-pill slice-chunk-pill ${isAct ? "active" : ""}" data-slice-start="${s}" data-slice-end="${e}">${s}–${e}</button>`;
      }
      popHtml += `</div>`;
    } else if (m === "custom" && studySlice.customSubMode === "range") {
      const ra = studySlice.rangeAnchor || { start: studySlice.start, end: studySlice.end };
      const rStart = Math.max(1, Math.min(total, ra.start));
      const rEnd = Math.max(rStart, Math.min(total, ra.end));
      const segs = [];
      if (rStart > 1) segs.push([1, rStart - 1]);
      segs.push([rStart, rEnd]);
      if (rEnd < total) segs.push([rEnd + 1, total]);
      popHtml += `<div class="slice-chunks-group">`;
      segs.forEach(([s, e]) => {
        const isAct = studySlice.start === s && studySlice.end === e;
        popHtml += `<button class="slice-pill slice-chunk-pill ${isAct ? "active" : ""}" data-slice-start="${s}" data-slice-end="${e}">${s}–${e}</button>`;
      });
      popHtml += `</div>`;
    }
  }

  bar.innerHTML = `
    <button type="button" id="btnSliceTrigger" class="slice-trigger-btn ${isFiltered ? "has-slice" : ""} ${_slicePopoverOpen ? "open" : ""}">
      <span>${btnLabel}</span>
      <span style="font-size:0.65rem;opacity:0.8;">▾</span>
    </button>
    <div id="slicePopover" class="slice-popover ${_slicePopoverOpen ? "" : "hidden"}">${popHtml}</div>
  `;

  if (!_sliceOutsideBound) {
    _sliceOutsideBound = true;
    document.addEventListener("click", (e) => {
      if (!_slicePopoverOpen) return;
      const b = $("#studySliceBar");
      if (b && !b.contains(e.target)) {
        _slicePopoverOpen = false;
        const pop = $("#slicePopover");
        if (pop) pop.classList.add("hidden");
        const t = $("#btnSliceTrigger");
        if (t) t.classList.remove("open");
      }
    });
  }

  const trig = $("#btnSliceTrigger");
  if (trig) {
    trig.addEventListener("click", (e) => {
      e.stopPropagation();
      _slicePopoverOpen = !_slicePopoverOpen;
      const pop = $("#slicePopover");
      if (pop) pop.classList.toggle("hidden", !_slicePopoverOpen);
      trig.classList.toggle("open", _slicePopoverOpen);
    });
  }

  bar.querySelectorAll("[data-slice-mode]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const mode = btn.dataset.sliceMode;
      const size = Number(btn.dataset.sliceSize) || 10;
      if (mode === "all") {
        _slicePopoverOpen = false;
        applyStudySlice("all", size, 1, total);
      } else if (mode === "by") {
        _slicePopoverOpen = true;
        applyStudySlice("by", size, 1, Math.min(total, size));
      } else if (mode === "custom") {
        _slicePopoverOpen = true;
        studySlice.customSubMode = "split";
        const customSz = (sz && sz !== 5 && sz !== 10 && sz !== 15) ? sz : 4;
        applyStudySlice("custom", customSz, 1, Math.min(total, customSz));
      }
    });
  });

  bar.querySelectorAll("[data-slice-start]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      _slicePopoverOpen = false;
      if (m !== "custom") studySlice.customSubMode = "split";
      applyStudySlice(m, sz, Number(btn.dataset.sliceStart), Number(btn.dataset.sliceEnd));
    });
  });

  const splitBtn = $("#btnSplitCustomSlice");
  const splitInput = $("#sliceCustomSizeInput");
  if (splitBtn && splitInput) {
    const doSplit = () => {
      const n = Math.max(1, Math.min(total, Number(splitInput.value) || 4));
      _slicePopoverOpen = true;
      studySlice.customSubMode = "split";
      applyStudySlice("custom", n, 1, Math.min(total, n));
    };
    splitBtn.addEventListener("click", (e) => { e.stopPropagation(); doSplit(); });
    splitInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doSplit(); } });
  }

  const applyBtn = $("#btnApplyCustomSlice");
  if (applyBtn) {
    applyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const s = Number($("#sliceFromInput").value) || 1;
      const eVal = Number($("#sliceToInput").value) || total;
      const a = Math.max(1, Math.min(s, eVal));
      const b = Math.min(total, Math.max(s, eVal));
      _slicePopoverOpen = true;
      studySlice.customSubMode = "range";
      studySlice.rangeAnchor = { start: a, end: b };
      applyStudySlice("custom", sz, a, b);
    });
  }
}

function getActiveWordsUnfiltered() {
  if (state.activeUnitId === "mistakes") {
    const list = [];
    Object.entries(state.mistakes).forEach(([wordId, meta]) => {
      for (const u of Object.values(state.units)) {
        const found = u.words.find((w) => w.id === wordId);
        if (found) {
          const parent = u.parentId && state.units[u.parentId] ? state.units[u.parentId] : null;
          list.push({
            ...found,
            _unitName: parent ? `${parent.name} › ${u.name}` : u.name,
            _unitId: u.id,
            _isMistake: true,
            _mistakeStreak: meta.streak || 0
          });
          break;
        }
      }
    });
    return list;
  }

  if (state.activeUnitId === "all") {
    return getAllWordsWithUnit();
  }

  const currentUnit = state.units[state.activeUnitId];
  if (!currentUnit || !Array.isArray(currentUnit.words)) return [];

  const isTopLevel = !currentUnit.parentId || !state.units[currentUnit.parentId];
  if (isTopLevel) {
    const combined = [];
    currentUnit.words.forEach((w) => {
      combined.push({
        ...w,
        _unitName: currentUnit.name,
        _unitId: currentUnit.id,
        _isMistake: !!state.mistakes[w.id]
      });
    });
    getChildParts(currentUnit.id).forEach((part) => {
      part.words.forEach((w) => {
        combined.push({
          ...w,
          _unitName: `${currentUnit.name} › ${part.name}`,
          _unitId: part.id,
          _isMistake: !!state.mistakes[w.id]
        });
      });
    });
    return combined;
  }

  const parent = state.units[currentUnit.parentId];
  const displayName = parent ? `${parent.name} › ${currentUnit.name}` : currentUnit.name;
  return currentUnit.words.map((w) => ({
    ...w,
    _unitName: displayName,
    _unitId: currentUnit.id,
    _isMistake: !!state.mistakes[w.id]
  }));
}

function getUnitDisplayPath(u) {
  if (!u) return "No Unit";
  if (u.parentId && state.units[u.parentId]) {
    return `${state.units[u.parentId].name} › ${u.name}`;
  }
  return u.name;
}

function getActiveUnitName() {
  if (state.activeUnitId === "mistakes") return "⚠️ Mistakes / Review";
  if (state.activeUnitId === "all") return "All Units";
  return getUnitDisplayPath(state.units[state.activeUnitId]);
}

function getFirstAvailableUnitId() {
  const keys = Object.keys(state.units);
  return keys.length > 0 ? keys[0] : null;
}

function getMistakesCount() {
  return Object.keys(state.mistakes).filter((id) => findWordRef(id) !== null).length;
}

function findWordRef(wordId) {
  for (const [uId, uObj] of Object.entries(state.units)) {
    const wordObj = uObj.words.find((w) => w.id === wordId);
    if (wordObj) return { wordObj, unitId: uId, unitName: uObj.name };
  }
  return null;
}

// ════════════════════════════════════════════════════
//  2. SMART MISTAKES SYSTEM (AUTO-CAPTURE & GRADUATION)
// ════════════════════════════════════════════════════

function recordMistake(wordId, unitId, silent = false) {
  const ref = findWordRef(wordId);
  if (!ref) return;

  const isNew = !state.mistakes[wordId];
  state.mistakes[wordId] = {
    unitId: unitId || ref.unitId,
    streak: 0,
    addedAt: isNew ? Date.now() : state.mistakes[wordId].addedAt
  };

  saveState();
  renderUnitsToolbar();

  if (!silent && isNew) {
    toast(`⚠️ Added "${ref.wordObj.word}" to Mistakes deck`, "warning");
  }
}

function recordSuccess(wordId, isEasyRating = false) {
  if (!wordId || !state.mistakes[wordId]) return;
  const ref = findWordRef(wordId);
  const wordLabel = ref ? ref.wordObj.word : "Word";

  if (isEasyRating) {
    delete state.mistakes[wordId];
    saveState();
    renderUnitsToolbar();
    toast(`🎉 Mastered! "${wordLabel}" graduated from Mistakes`, "success");
    return;
  }

  const entry = state.mistakes[wordId];
  entry.streak = (entry.streak || 0) + 1;

  if (entry.streak >= 2) {
    delete state.mistakes[wordId];
    saveState();
    renderUnitsToolbar();
    toast(`🎉 2x Correct! "${wordLabel}" graduated from Mistakes`, "success");
  } else {
    saveState();
    renderUnitsToolbar();
    toast(`👍 Good! "${wordLabel}" streak: ${entry.streak}/2 to graduate`, "info");
  }
}

function toggleManualMistake(wordId) {
  const ref = findWordRef(wordId);
  if (!ref) return;

  if (state.mistakes[wordId]) {
    delete state.mistakes[wordId];
    toast(`Removed "${ref.wordObj.word}" from Mistakes`, "info");
  } else {
    state.mistakes[wordId] = { unitId: ref.unitId, streak: 0, addedAt: Date.now() };
    toast(`⚠️ Marked "${ref.wordObj.word}" for Mistakes review`, "warning");
  }
  saveState();
  renderUnitsToolbar();
  renderExplorer();
  if (currentMode === "flashcards") renderFlashcard();
}

async function clearAllMistakes() {
  const count = getMistakesCount();
  if (count === 0) return toast("Mistakes deck is already empty!", "info");
  const ok = await showConfirmModal({
    title: "Confirm Delete",
    message: `Clear all ${count} words from the Mistakes deck?`,
    confirmLabel: "Delete"
  });
  if (!ok) return;

  const prevMistakes = JSON.parse(JSON.stringify(state.mistakes));
  state.mistakes = {};
  flashcardIndex = 0;
  saveState();
  renderUnitsToolbar();

  if (state.activeUnitId === "mistakes") {
    if (currentMode === "flashcards") renderFlashcard();
    else if (currentMode === "quiz") startActiveQuiz();
    else renderExplorer();
  } else {
    renderExplorer();
  }
  showUndoToast(`Cleared ${count} mistakes successfully`, () => {
    state.mistakes = prevMistakes;
    saveState();
    renderUnitsToolbar();
    renderExplorer();
    if (currentMode === "flashcards") renderFlashcard();
  });
}

// ════════════════════════════════════════════════════
//  3. HEADER STATS & UNITS TOOLBAR
// ════════════════════════════════════════════════════

function updateHeaderStats() {
  const activeWords = getActiveWords();
  const allWords = getAllWordsWithUnit();
  const mistakesCount = getMistakesCount();

  $("#statUnitCount").textContent = activeWords.length;
  $("#statTotalCount").textContent = allWords.length;
  $("#statMistakesCount").textContent = mistakesCount;

  const avg = activeWords.length
    ? Math.round(activeWords.reduce((s, w) => s + (w.mastery || 0), 0) / activeWords.length)
    : 0;
  $("#statMastery").textContent = `${avg}%`;

  const currentName = getActiveUnitName();
  const fcBadge = $("#flashcardUnitName");
  if (fcBadge) fcBadge.textContent = currentName;
  const badgeWrap = $("#activeUnitBadgeWrap");
  if (badgeWrap) badgeWrap.classList.toggle("mistakes-mode", state.activeUnitId === "mistakes");

  const quizBadge = $("#quizUnitName");
  if (quizBadge) quizBadge.textContent = currentName;
  const arenaLabel = $("#quizArenaDeckLabel");
  if (arenaLabel) arenaLabel.textContent = currentName;

  const isMistakes = state.activeUnitId === "mistakes";
  const tableTag = $("#tableDeckTag");
  if (tableTag) {
    tableTag.textContent = currentName;
    tableTag.classList.toggle("mistakes-mode", isMistakes);
  }
  const bulkTarget = $("#bulkTargetUnitName");
  if (bulkTarget) {
    if (isMistakes || state.activeUnitId === "all") {
      const fallbackUnitId = getFirstAvailableUnitId();
      bulkTarget.textContent = (fallbackUnitId && state.units[fallbackUnitId]) ? state.units[fallbackUnitId].name : "Select Unit";
    } else {
      bulkTarget.textContent = currentName;
    }
  }

  // Hide New Vocabulary Entry & Batch Import when in Mistakes!
  const manageAddGrid = $("#manageAddGrid") || document.querySelector(".manage-grid");
  const mistakesBanner = $("#mistakesHeaderBanner");
  if (manageAddGrid) {
    manageAddGrid.style.display = "";
  }
  if (mistakesBanner) {
    mistakesBanner.style.display = isMistakes ? "flex" : "none";
  }
}

function renderUnitsToolbar() {
  const container = $("#unitsTabList");
  container.innerHTML = "";

  // 1. Only Top-Level Units in Sidebar ("Your folders")
  getTopLevelUnits().forEach((unit) => {
    const parts = getChildParts(unit.id);
    const totalCount = getUnitTotalWordCount(unit.id);
    const isUnitActive = state.activeUnitId === unit.id;
    const isChildActive = parts.some((p) => p.id === state.activeUnitId);

    const group = document.createElement("div");
    group.className = `sidebar-unit-group ${isUnitActive ? "active" : ""} ${isChildActive ? "child-active" : ""}`;

    const btn = document.createElement("button");
    btn.className = `sidebar-item sidebar-unit-item ${isUnitActive ? "active" : isChildActive ? "child-active" : ""}`;
    btn.title = unit.name;
    btn.setAttribute("data-tooltip", `${unit.name} (${totalCount})`);
    const folderIconSvg = `
      <svg class="nav-svg-icon unit-folder-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
      </svg>
    `;
    btn.innerHTML = `
      <span class="nav-icon unit-folder-icon-wrap">${folderIconSvg}</span>
      <span class="nav-label">${escapeHTML(unit.name)}</span>
      <span class="sidebar-count-pill">${totalCount}</span>
    `;
    btn.addEventListener("click", () => {
      selectUnit(unit.id);
      closeMobileSidebar();
    });
    if (parts.length > 0) {
      const row = document.createElement("div");
      row.className = "sidebar-unit-row";

      const isExpanded = !collapsedUnits.has(unit.id);
      const chevron = document.createElement("button");
      chevron.className = `unit-chevron ${isExpanded ? "expanded" : ""}`;
      chevron.setAttribute("aria-label", "Toggle folder");
      chevron.innerHTML = `
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="9 18 15 12 9 6"></polyline>
        </svg>
      `;
      chevron.addEventListener("click", (e) => {
        e.stopPropagation();
        const outer = group.querySelector(".sidebar-unit-parts-outer");
        if (collapsedUnits.has(unit.id)) {
          collapsedUnits.delete(unit.id);
          chevron.classList.add("expanded");
          if (outer) outer.classList.remove("collapsed-parts");
        } else {
          collapsedUnits.add(unit.id);
          chevron.classList.remove("expanded");
          if (outer) outer.classList.add("collapsed-parts");
        }
      });

      row.appendChild(chevron);
      row.appendChild(btn);
      group.appendChild(row);

      const partsOuter = document.createElement("div");
      partsOuter.className = `sidebar-unit-parts-outer ${isExpanded ? "" : "collapsed-parts"}`;
      const partsInner = document.createElement("div");
      partsInner.className = "sidebar-unit-parts-inner";

      const partsWrap = document.createElement("div");
      const activePartIndex = parts.findIndex((p) => p.id === state.activeUnitId);
      partsWrap.className = `sidebar-unit-parts ${isChildActive ? "has-active-child" : ""}`;
      if (activePartIndex !== -1) {
        const reachPx = activePartIndex * 38 + 20;
        partsWrap.style.setProperty("--active-part-reach", `${reachPx}px`);
        partsWrap.dataset.activePartIndex = activePartIndex;
      }

      parts.forEach((part, index) => {
        const isPartActive = state.activeUnitId === part.id;
        const pBtn = document.createElement("button");
        pBtn.className = `sidebar-item sidebar-part-item ${isPartActive ? "active" : ""}`;
        pBtn.title = part.name;
        pBtn.dataset.partIndex = index;
        pBtn.innerHTML = `
          <span class="sidebar-part-dot"></span>
          <span class="nav-label">${escapeHTML(part.name)}</span>
          <span class="sidebar-count-pill">${part.words.length}</span>
        `;
        pBtn.addEventListener("click", () => {
          selectUnit(part.id);
          closeMobileSidebar();
        });
        partsWrap.appendChild(pBtn);
      });

      const addPartBtn = document.createElement("button");
      addPartBtn.className = "sidebar-add-part-btn";
      addPartBtn.innerHTML = `
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="5" x2="12" y2="19"></line>
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
        <span>Add Part</span>
      `;
      addPartBtn.addEventListener("click", () => createNewPart(unit.id));
      partsWrap.appendChild(addPartBtn);

      partsInner.appendChild(partsWrap);
      partsOuter.appendChild(partsInner);
      group.appendChild(partsOuter);
    } else {
      group.appendChild(btn);
    }

    container.appendChild(group);
  });

  // 2. Permanent Smart Mistakes & All Units sidebar buttons
  const mistakesCount = getMistakesCount();
  const totalAll = getAllWordsWithUnit().length;
  const sideMistakes = $("#side-mistakes");
  const sideAll = $("#side-all");
  if (sideMistakes) {
    sideMistakes.classList.toggle("active", state.activeUnitId === "mistakes");
    const mCountEl = $("#sideMistakesCount");
    if (mCountEl) mCountEl.textContent = mistakesCount;
  }
  if (sideAll) {
    sideAll.classList.toggle("active", state.activeUnitId === "all");
    const aCountEl = $("#sideAllCount");
    if (aCountEl) aCountEl.textContent = totalAll;
  }

  // 3. Header active deck title & indented sub-part tree
  const headerTitleEl = $("#headerActiveUnitTitle");
  const headerPartEl = $("#headerActivePartSub");
  const activeUnitObj = state.units[state.activeUnitId];
  if (activeUnitObj && activeUnitObj.parentId && state.units[activeUnitObj.parentId]) {
    if (headerTitleEl) headerTitleEl.textContent = state.units[activeUnitObj.parentId].name;
    if (headerPartEl) {
      headerPartEl.classList.remove("hidden");
      headerPartEl.innerHTML = `<span class="part-tree-branch">└─</span><span class="part-tree-name">${escapeHTML(activeUnitObj.name)}</span><span class="part-glow-dot"></span>`;
    }
  } else {
    if (headerTitleEl) headerTitleEl.textContent = getActiveUnitName();
    if (headerPartEl) {
      headerPartEl.classList.add("hidden");
      headerPartEl.innerHTML = "";
    }
  }

  // 4. Unit Parts Bar (below header when active unit or its parent has parts)
  const activeParentId =
    state.activeUnitId === "all" || state.activeUnitId === "mistakes"
      ? null
      : getParentUnitId(state.activeUnitId);
  renderUnitPartsBar(activeParentId);

  // Action buttons visibility
  const normalActions = $("#unitsActionsNormal");
  const mistakesActions = $("#unitsActionsMistakes");
  if (state.activeUnitId === "mistakes") {
    normalActions.classList.add("hidden");
    mistakesActions.classList.remove("hidden");
  } else {
    normalActions.classList.remove("hidden");
    mistakesActions.classList.add("hidden");
    const isAll = state.activeUnitId === "all";
    const hasActiveUnit = !!state.units[state.activeUnitId];
    const addPartHeaderBtn = $("#btnAddPartToUnit");
    if (addPartHeaderBtn) addPartHeaderBtn.style.display = isAll || !hasActiveUnit ? "none" : "inline-flex";
    if ($("#btnRenameActiveUnit")) $("#btnRenameActiveUnit").style.display = isAll || !hasActiveUnit ? "none" : "inline-flex";
    if ($("#btnClearActiveUnitWords")) $("#btnClearActiveUnitWords").style.display = isAll || !hasActiveUnit ? "none" : "inline-flex";
    if ($("#btnDeleteActiveUnit")) $("#btnDeleteActiveUnit").style.display = isAll || !hasActiveUnit ? "none" : "inline-flex";
    const isPart = !!(state.units[state.activeUnitId] && state.units[state.activeUnitId].parentId);
    const delSpan = $("#btnDeleteActiveUnit span");
    if (delSpan) delSpan.textContent = isPart ? "Delete Part" : "Delete Unit";
  }

  populateAddWordUnitSelect();
  populateBulkUnitSelect();
}

function renderUnitPartsBar(parentId) {
  const bar = $("#unitPartsBar");
  if (!bar) return;

  if (!parentId || state.activeUnitId === "all" || state.activeUnitId === "mistakes") {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }

  const parentUnit = state.units[parentId];
  const parts = getChildParts(parentId);
  if (!parentUnit || parts.length === 0) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }

  bar.classList.remove("hidden");
  bar.innerHTML = `<span class="parts-bar-label">${escapeHTML(parentUnit.name)}:</span>`;

  const allPartPill = document.createElement("button");
  allPartPill.className = `part-pill ${state.activeUnitId === parentUnit.id ? "active" : ""}`;
  allPartPill.innerHTML = `<span>All Parts</span><span class="part-pill-count">(${getUnitTotalWordCount(parentUnit.id)})</span>`;
  allPartPill.addEventListener("click", () => selectUnit(parentUnit.id));
  bar.appendChild(allPartPill);

  parts.forEach((part) => {
    const pill = document.createElement("button");
    pill.className = `part-pill ${state.activeUnitId === part.id ? "active" : ""}`;
    pill.innerHTML = `<span>${escapeHTML(part.name)}</span><span class="part-pill-count">(${part.words.length})</span>`;
    pill.addEventListener("click", () => selectUnit(part.id));
    bar.appendChild(pill);
  });

  const addBtn = document.createElement("button");
  addBtn.className = "part-pill add-part";
  addBtn.textContent = "+ Add Part";
  addBtn.addEventListener("click", () => createNewPart(parentUnit.id));
  bar.appendChild(addBtn);
}

function closeMobileSidebar() {
  const sidebar = $("#appSidebar");
  const backdrop = $("#sidebarBackdrop");
  if (sidebar) sidebar.classList.remove("mobile-open");
  if (backdrop) backdrop.classList.remove("open");
}

let activeExplorerFolder = null;

function selectUnit(unitId) {
  state.activeUnitId = unitId;
  activeExplorerFolder = null;
  flashcardIndex = 0;
  saveState();
  renderUnitsToolbar();
  renderStudySliceBar();
  renderFlashcard();
  if (currentMode === "quiz") startActiveQuiz();
  else if (currentMode === "manage") renderExplorer();
  toast(`📂 Switched to: ${getActiveUnitName()}`, unitId === "mistakes" ? "warning" : "info");
}

let unitModalCallback = null;

function openUnitDialog({ title, subtitle, defaultValue = "", placeholder = "", onConfirm }) {
  const backdrop = $("#unitModalBackdrop");
  const titleEl = $("#unitModalTitle");
  const subEl = $("#unitModalSub");
  const inputEl = $("#unitModalInput");
  if (!backdrop || !inputEl) return;

  titleEl.textContent = title;
  subEl.textContent = subtitle;
  inputEl.value = defaultValue;
  inputEl.placeholder = placeholder;
  unitModalCallback = onConfirm;

  backdrop.classList.remove("hidden");
  setTimeout(() => {
    inputEl.focus();
    inputEl.select();
  }, 40);
}

function closeUnitDialog() {
  const backdrop = $("#unitModalBackdrop");
  if (backdrop) backdrop.classList.add("hidden");
  unitModalCallback = null;
}

function createNewUnit() {
  openUnitDialog({
    title: "Create New Unit",
    subtitle: "Organize a new vocabulary deck / folder",
    placeholder: "e.g. Unit 1, Business Vocab...",
    onConfirm: (clean) => {
      const unitKey = "unit_" + Date.now().toString(36);
      state.units[unitKey] = { id: unitKey, name: clean, createdAt: Date.now(), words: [] };
      state.activeUnitId = unitKey;
      flashcardIndex = 0;
      saveState();
      renderUnitsToolbar();
      renderExplorer();
      renderFlashcard();
      toast(`✅ Created unit "${clean}"`, "success");
    }
  });
}

function renameActiveUnit() {
  if (state.activeUnitId === "all" || state.activeUnitId === "mistakes") {
    return toast("⚠️ Select a specific unit to rename", "error");
  }
  const unit = state.units[state.activeUnitId];
  if (!unit) return;

  openUnitDialog({
    title: "Rename Folder",
    subtitle: `Current name: ${unit.name}`,
    defaultValue: unit.name,
    placeholder: "Enter new name...",
    onConfirm: (clean) => {
      unit.name = clean;
      saveState();
      renderUnitsToolbar();
      renderExplorer();
      updateHeaderStats();
      toast(`✏️ Renamed to "${unit.name}"`, "success");
    }
  });
}

function createNewPart(parentId) {
  const targetParentId = getParentUnitId(parentId || state.activeUnitId);
  const parentUnit = state.units[targetParentId];
  if (!parentUnit) return toast("⚠️ Select a unit first to add a part inside it", "error");

  const nextNum = getChildParts(targetParentId).length + 1;
  openUnitDialog({
    title: `Add Part to ${parentUnit.name}`,
    subtitle: "Create a sub-deck inside this unit",
    defaultValue: `Part ${nextNum}`,
    placeholder: `e.g. Part ${nextNum}, Lesson 1-2`,
    onConfirm: (clean) => {
      const partKey = "part_" + Date.now().toString(36);
      state.units[partKey] = {
        id: partKey,
        name: clean,
        parentId: targetParentId,
        createdAt: Date.now(),
        words: []
      };
      collapsedUnits.delete(targetParentId);
      state.activeUnitId = partKey;
      flashcardIndex = 0;
      saveState();
      renderUnitsToolbar();
      renderExplorer();
      renderFlashcard();
      toast(`✅ Added "${clean}" inside "${parentUnit.name}"`, "success");
    }
  });
}

async function clearActiveUnitWords() {
  if (state.activeUnitId === "all" || state.activeUnitId === "mistakes") return;
  const unit = state.units[state.activeUnitId];
  if (!unit) return;
  const parts = !unit.parentId ? getChildParts(unit.id) : [];
  const totalCount = unit.words.length + parts.reduce((acc, p) => acc + p.words.length, 0);
  if (totalCount === 0) return toast("This unit is already empty!", "info");
  const parentUnit = unit.parentId && state.units[unit.parentId] ? state.units[unit.parentId] : null;
  const targetHtml = parentUnit
    ? `<div class="confirm-target-unit">${escapeHTML(parentUnit.name)}</div><div class="header-active-part"><span class="part-tree-branch">└─</span><span class="part-tree-name">${escapeHTML(unit.name)}</span><span class="part-glow-dot"></span></div>`
    : `<div class="confirm-target-unit">${escapeHTML(unit.name)}</div>`;

  const ok = await showConfirmModal({
    title: "Confirm Delete",
    message: `Clear all ${totalCount} words in:`,
    targetHtml,
    note: "The unit structure will remain.",
    confirmLabel: "Delete"
  });
  if (!ok) return;

  const prevUnits = JSON.parse(JSON.stringify(state.units));
  const prevMistakes = JSON.parse(JSON.stringify(state.mistakes));

  unit.words.forEach((w) => delete state.mistakes[w.id]);
  unit.words = [];
  parts.forEach((p) => {
    p.words.forEach((w) => delete state.mistakes[w.id]);
    p.words = [];
  });
  flashcardIndex = 0;
  saveState();
  renderUnitsToolbar();
  renderExplorer();
  renderFlashcard();
  showUndoToast(`Cleared ${totalCount} words from ${unit.name}`, () => {
    state.units = prevUnits;
    state.mistakes = prevMistakes;
    saveState();
    renderUnitsToolbar();
    renderExplorer();
    renderFlashcard();
  });
}

async function deleteActiveUnit() {
  if (state.activeUnitId === "all" || state.activeUnitId === "mistakes") return;
  const unit = state.units[state.activeUnitId];
  if (!unit) return;

  const prevUnits = JSON.parse(JSON.stringify(state.units));
  const prevMistakes = JSON.parse(JSON.stringify(state.mistakes));
  const prevActiveId = state.activeUnitId;
  const deletedName = unit.name;

  if (unit.parentId && state.units[unit.parentId]) {
    const parentId = unit.parentId;
    const parentUnit = state.units[parentId];
    const ok = await showConfirmModal({
      title: "Confirm Delete",
      message: `Delete this part (${unit.words.length} words)?`,
      targetHtml: `<div class="confirm-target-unit">${escapeHTML(parentUnit.name)}</div><div class="header-active-part"><span class="part-tree-branch">└─</span><span class="part-tree-name">${escapeHTML(unit.name)}</span><span class="part-glow-dot"></span></div>`,
      confirmLabel: "Delete"
    });
    if (!ok) return;
    unit.words.forEach((w) => delete state.mistakes[w.id]);
    delete state.units[state.activeUnitId];
    state.activeUnitId = parentId;
  } else {
    const parts = getChildParts(unit.id);
    const totalCount = getUnitTotalWordCount(unit.id);
    const extra = parts.length > 0 ? ` and its ${parts.length} parts` : "";
    const ok = await showConfirmModal({
      title: "Confirm Delete",
      message: `Permanently delete this unit${extra} (${totalCount} words)?`,
      targetHtml: `<div class="confirm-target-unit">${escapeHTML(unit.name)}</div>`,
      confirmLabel: "Delete"
    });
    if (!ok) return;

    unit.words.forEach((w) => delete state.mistakes[w.id]);
    parts.forEach((p) => {
      p.words.forEach((w) => delete state.mistakes[w.id]);
      delete state.units[p.id];
    });
    delete state.units[state.activeUnitId];
    state.activeUnitId = getFirstAvailableUnitId();
  }

  flashcardIndex = 0;
  saveState();
  renderUnitsToolbar();
  renderExplorer();
  renderFlashcard();
  showUndoToast(`Deleted ${deletedName} successfully`, () => {
    state.units = prevUnits;
    state.mistakes = prevMistakes;
    state.activeUnitId = prevActiveId;
    saveState();
    renderUnitsToolbar();
    renderExplorer();
    renderFlashcard();
  });
}

function populateAddWordUnitSelect() {
  const unitSel = $("#inputTargetUnit");
  const partSel = $("#inputTargetPart");
  const hiddenSel = $("#inputUnitSelect");
  
  // Fallback if older single select exists
  if (!unitSel || !partSel) {
    const sel = $("#inputUnitSelect");
    if (!sel) return;
    sel.innerHTML = "";
    getTopLevelUnits().forEach((u) => {
      const opt = document.createElement("option");
      opt.value = u.id;
      opt.textContent = `${u.name} (${u.words.length} words)`;
      sel.appendChild(opt);
      getChildParts(u.id).forEach((p) => {
        const pOpt = document.createElement("option");
        pOpt.value = p.id;
        pOpt.textContent = `  ↳ ${u.name} › ${p.name} (${p.words.length} words)`;
        sel.appendChild(pOpt);
      });
    });
    return;
  }

  const topUnits = getTopLevelUnits();
  if (topUnits.length === 0) {
    unitSel.innerHTML = "<option value=''>No Units</option>";
    partSel.innerHTML = "<option value=''>No Parts</option>";
    if (hiddenSel) hiddenSel.value = "";
    return;
  }

  // 1. Determine active Unit and Part defaults based on current state
  let defaultUnitId = topUnits[0].id;
  let defaultPartId = "";

  if (state.activeUnitId && state.activeUnitId !== "all" && state.activeUnitId !== "mistakes" && state.units[state.activeUnitId]) {
    const activeUnit = state.units[state.activeUnitId];
    if (activeUnit.parentId && state.units[activeUnit.parentId]) {
      defaultUnitId = activeUnit.parentId;
      defaultPartId = activeUnit.id;
    } else {
      defaultUnitId = activeUnit.id;
    }
  }

  // Preserve user's selection if they already selected another unit
  const currentSelectedUnit = unitSel.value;
  const targetUnitId = (currentSelectedUnit && state.units[currentSelectedUnit]) ? currentSelectedUnit : defaultUnitId;

  // 2. Populate Unit Dropdown
  unitSel.innerHTML = "";
  topUnits.forEach((u) => {
    const opt = document.createElement("option");
    opt.value = u.id;
    const totalWords = getUnitTotalWordCount(u.id);
    opt.textContent = `${u.name} (${totalWords} words)`;
    if (u.id === targetUnitId) opt.selected = true;
    unitSel.appendChild(opt);
  });

  // 3. Populate Parts Dropdown based on the selected Unit
  function updatePartsForUnit(selectedUnitId, preferredPartId) {
    partSel.innerHTML = "";
    const parentUnit = state.units[selectedUnitId];
    const childParts = getChildParts(selectedUnitId);

    if (childParts.length > 0) {
      childParts.forEach((p, idx) => {
        const pOpt = document.createElement("option");
        pOpt.value = p.id;
        pOpt.textContent = `${p.name} (${p.words.length} words)`;
        if (preferredPartId && p.id === preferredPartId) {
          pOpt.selected = true;
        } else if (!preferredPartId && idx === 0) {
          pOpt.selected = true;
        }
        partSel.appendChild(pOpt);
      });

      // Also allow targeting the parent main container if desired
      const mainOpt = document.createElement("option");
      mainOpt.value = selectedUnitId;
      mainOpt.textContent = `📁 ${parentUnit ? parentUnit.name : 'Main'} (Main Deck - ${parentUnit ? parentUnit.words.length : 0} words)`;
      if (preferredPartId === selectedUnitId) mainOpt.selected = true;
      partSel.appendChild(mainOpt);
    } else {
      // No parts exist yet for this unit
      const opt = document.createElement("option");
      opt.value = selectedUnitId;
      opt.textContent = `${parentUnit ? parentUnit.name : 'Main'} (${parentUnit ? parentUnit.words.length : 0} words)`;
      opt.selected = true;
      partSel.appendChild(opt);
    }

    // Sync effective target ID
    const effectiveId = partSel.value || selectedUnitId;
    if (hiddenSel) hiddenSel.value = effectiveId;
  }

  // Populate parts initially
  updatePartsForUnit(unitSel.value, defaultPartId);

  // Hook change events cleanly
  unitSel.onchange = () => {
    updatePartsForUnit(unitSel.value, null);
  };

  partSel.onchange = () => {
    if (hiddenSel) hiddenSel.value = partSel.value || unitSel.value;
  };
}

function populateBulkUnitSelect() {
  const unitSel = $("#selBulkUnit");
  const partSel = $("#selBulkPart");
  const targetBadge = $("#bulkTargetUnitName");
  if (!unitSel || !partSel) return;

  const topUnits = getTopLevelUnits();
  if (topUnits.length === 0) {
    unitSel.innerHTML = "<option value=''>No Units</option>";
    partSel.innerHTML = "<option value=''>No Parts</option>";
    if (targetBadge) targetBadge.textContent = "—";
    return;
  }

  let defaultUnitId = topUnits[0].id;
  let defaultPartId = "";

  if (state.activeUnitId && state.activeUnitId !== "all" && state.activeUnitId !== "mistakes" && state.units[state.activeUnitId]) {
    const activeUnit = state.units[state.activeUnitId];
    if (activeUnit.parentId && state.units[activeUnit.parentId]) {
      defaultUnitId = activeUnit.parentId;
      defaultPartId = activeUnit.id;
    } else {
      defaultUnitId = activeUnit.id;
    }
  }

  const currentSelectedUnit = unitSel.value;
  const targetUnitId = (currentSelectedUnit && state.units[currentSelectedUnit]) ? currentSelectedUnit : defaultUnitId;

  unitSel.innerHTML = "";
  topUnits.forEach((u) => {
    const opt = document.createElement("option");
    opt.value = u.id;
    const totalWords = getUnitTotalWordCount(u.id);
    opt.textContent = `${u.name} (${totalWords} words)`;
    if (u.id === targetUnitId) opt.selected = true;
    unitSel.appendChild(opt);
  });

  function updateBulkPartsForUnit(selectedUnitId, preferredPartId) {
    partSel.innerHTML = "";
    const parentUnit = state.units[selectedUnitId];
    const childParts = getChildParts(selectedUnitId);

    if (childParts.length > 0) {
      childParts.forEach((p, idx) => {
        const pOpt = document.createElement("option");
        pOpt.value = p.id;
        pOpt.textContent = `${p.name} (${p.words.length} words)`;
        if (preferredPartId && p.id === preferredPartId) {
          pOpt.selected = true;
        } else if (!preferredPartId && idx === 0) {
          pOpt.selected = true;
        }
        partSel.appendChild(pOpt);
      });

      const mainOpt = document.createElement("option");
      mainOpt.value = selectedUnitId;
      mainOpt.textContent = `📁 ${parentUnit ? parentUnit.name : 'Main'} (Main Deck)`;
      if (preferredPartId === selectedUnitId) mainOpt.selected = true;
      partSel.appendChild(mainOpt);
    } else {
      const opt = document.createElement("option");
      opt.value = selectedUnitId;
      opt.textContent = `${parentUnit ? parentUnit.name : 'Main'} (${parentUnit ? parentUnit.words.length : 0} words)`;
      opt.selected = true;
      partSel.appendChild(opt);
    }

    syncBulkTargetBadge();
  }

  function syncBulkTargetBadge() {
    if (!targetBadge) return;
    const effectiveId = partSel.value || unitSel.value;
    const unitObj = state.units[effectiveId];
    targetBadge.textContent = unitObj ? unitObj.name : "—";
  }

  updateBulkPartsForUnit(unitSel.value, defaultPartId);

  unitSel.onchange = () => {
    updateBulkPartsForUnit(unitSel.value, null);
  };

  partSel.onchange = () => {
    syncBulkTargetBadge();
  };
}

// ════════════════════════════════════════════════════
//  4. FLASHCARDS STUDIO (3D CARD + AUTO-VOICE + DECK QUEUE)
// ════════════════════════════════════════════════════

function updateAutoAudioUI() {
  const label = $("#autoAudioLabel");
  const btn = $("#btnAutoAudio");
  if (label) label.textContent = state.autoPlayAudio ? "ON" : "OFF";
  if (btn) btn.classList.toggle("voice-off", !state.autoPlayAudio);
}

function toggleAutoPlayAudio() {
  state.autoPlayAudio = !state.autoPlayAudio;
  saveState();
  updateAutoAudioUI();
  toast(`🔊 Auto-Voice is now ${state.autoPlayAudio ? "ON" : "OFF"}`, "info");
}

function shuffleFlashcards() {
  if (state.activeUnitId === "all" || state.activeUnitId === "mistakes") {
    return toast("⚠️ Select a specific unit to shuffle its order", "warning");
  }
  const unit = state.units[state.activeUnitId];
  if (!unit || unit.words.length < 2) return toast("Need at least 2 words to shuffle", "info");

  unit.words = shuffle(unit.words);
  flashcardIndex = 0;
  saveState();
  renderFlashcard();
  toast("🔀 Cards shuffled!", "info");
}

function renderFlashcard() {
  const words = getActiveWords();
  updateAutoAudioUI();
  if (typeof updateHeaderStats === "function") updateHeaderStats();

  isCardFlipped = false;
  const cardBody = $("#cardBody");
  if (cardBody) {
    cardBody.classList.remove("flipped");
    cardBody.style.transform = "";
  }
  $("#queueCountBadge").textContent = `${words.length} Words`;

  if (words.length === 0) {
    if (state.activeUnitId === "mistakes") {
      $("#cardWord").textContent = "No Mistakes! 🎉";
      $("#cardType").textContent = "ALL CLEAR";
      $("#cardMeaning").textContent = "لا توجد أخطاء حالياً — ممتاز!";
      $("#exampleEn").textContent = "You have cleared all mistakes in this review deck.";
      $("#exampleAr").textContent = "لقد أتقنت جميع الكلمات الخاطئة.";
    } else {
      $("#cardWord").textContent = "Empty Unit";
      $("#cardType").textContent = "INFO";
      $("#cardMeaning").textContent = "Add words or import JSON to start";
      $("#exampleEn").textContent = "No cards in this unit yet.";
      $("#exampleAr").textContent = "لا توجد بطاقات في هذه الوحدة.";
    }
    $("#cardWordSmall").textContent = "—";
    $("#cardMasteryBadge").textContent = "0% Mastery";
    $("#fcMistakeIndicator").classList.add("hidden");
    $("#progressFill").style.width = "0%";
    $("#progressText").textContent = "0 / 0 Mastered (0%)";
    $("#cardCounter").textContent = "Card 0 of 0";
    renderDeckQueue([]);
    return;
  }

  if (flashcardIndex < 0) flashcardIndex = words.length - 1;
  if (flashcardIndex >= words.length) flashcardIndex = 0;

  const current = words[flashcardIndex];

  $("#cardWord").textContent = current.word;
  $("#cardWordSmall").textContent = current.word;
  $("#cardType").textContent = (current.type || "word").toUpperCase();
  $("#cardMasteryBadge").textContent = `${current.mastery || 0}% Mastery`;
  $("#cardMeaning").textContent = current.meaning;
  $("#exampleEn").textContent = current.example ? `"${current.example}"` : `"Practice makes ${current.word} permanent."`;
  $("#exampleAr").textContent = current.exampleAr ? `"${current.exampleAr}"` : "";

  $("#fcMistakeIndicator").classList.toggle("hidden", !current._isMistake);

  const masteredCount = words.filter((w) => (w.mastery || 0) >= 80).length;
  const pct = Math.round((masteredCount / words.length) * 100);
  $("#progressFill").style.width = `${pct}%`;
  $("#progressText").textContent = `${masteredCount} / ${words.length} Mastered (${pct}%)`;
  $("#cardCounter").textContent = `Card ${flashcardIndex + 1} of ${words.length}`;

  renderDeckQueue(words);
}

let _lastQueueSignature = "";
let _queueDelegationBound = false;

function renderDeckQueue(words) {
  const container = $("#fcMiniQueue");
  if (!container) return;

  if (!_queueDelegationBound) {
    _queueDelegationBound = true;
    container.addEventListener("click", (e) => {
      const speakBtn = e.target.closest(".queue-speak-btn");
      const item = e.target.closest(".queue-item");
      if (!item) return;
      const idx = Number(item.dataset.idx);
      const activeWords = getActiveWords();
      const targetWord = activeWords[idx];
      if (!targetWord) return;
      if (speakBtn) {
        e.stopPropagation();
        playSpeech(targetWord.word);
        return;
      }
      flashcardIndex = idx;
      renderFlashcard();
      if (state.autoPlayAudio) playSpeech(targetWord.word);
    });
  }

  if (words.length === 0) {
    _lastQueueSignature = "";
    container.innerHTML = `<div style="text-align:center;color:var(--text-secondary);font-size:0.78rem;padding:40px 10px;">No words in this deck.</div>`;
    return;
  }

  const sig = `${state.activeUnitId}|${words.length}|${words.map((w) => `${w.id}:${w.mastery || 0}:${w._isMistake ? 1 : 0}`).join(",")}`;
  if (sig === _lastQueueSignature && container.children.length === words.length) {
    const prevActive = container.querySelector(".queue-item.active");
    if (prevActive) prevActive.classList.remove("active");
    const nextActive = container.children[flashcardIndex];
    if (nextActive) {
      nextActive.classList.add("active");
      nextActive.scrollIntoView({ block: "nearest", behavior: "auto" });
    }
    return;
  }

  _lastQueueSignature = sig;
  const html = words.map((w, idx) => {
    const m = w.mastery || 0;
    const dotClass = m >= 80 ? "high" : m >= 40 ? "mid" : "low";
    const isActive = idx === flashcardIndex;
    return `<div class="queue-item ${isActive ? "active" : ""}" data-idx="${idx}">
      <div class="queue-item-left">
        <span class="queue-dot ${dotClass}"></span>
        <div class="queue-text">
          <div class="queue-word">${escapeHTML(w.word)} ${w._isMistake ? "⚠️" : ""}</div>
          <div class="queue-meaning">${escapeHTML(w.meaning)}</div>
        </div>
      </div>
      <div class="queue-item-right">
        <span class="queue-pct">${m}%</span>
        <button class="queue-speak-btn" title="Speak">🔊</button>
      </div>
    </div>`;
  }).join("");

  container.innerHTML = html;
  const activeEl = container.children[flashcardIndex];
  if (activeEl) activeEl.scrollIntoView({ block: "nearest", behavior: "auto" });
}

function flipFlashcard() {
  const words = getActiveWords();
  if (words.length === 0) return;
  isCardFlipped = !isCardFlipped;
  const cardBody = $("#cardBody");
  if (cardBody) {
    cardBody.style.transition = "transform 0.6s cubic-bezier(0.22, 1, 0.36, 1)";
    cardBody.classList.toggle("flipped", isCardFlipped);
    cardBody.style.transform = isCardFlipped ? "rotateY(180deg)" : "rotateY(0deg)";
  }
  if (isCardFlipped && state.autoPlayAudio) {
    playSpeech(words[flashcardIndex].word);
  }
}

function navigateCard(delta) {
  const words = getActiveWords();
  if (words.length === 0) return;
  flashcardIndex = (flashcardIndex + delta + words.length) % words.length;
  renderFlashcard();
  if (state.autoPlayAudio) {
    const newWords = getActiveWords();
    if (newWords[flashcardIndex]) playSpeech(newWords[flashcardIndex].word);
  }
}

function rateFlashcard(rating) {
  const words = getActiveWords();
  if (words.length === 0) return;

  const current = words[flashcardIndex];
  const ref = findWordRef(current.id);
  if (ref) {
    if (rating === "hard") {
      ref.wordObj.mastery = Math.max(0, (ref.wordObj.mastery || 0) - 15);
      recordMistake(current.id, ref.unitId, false);
    } else if (rating === "good") {
      ref.wordObj.mastery = Math.min(100, (ref.wordObj.mastery || 0) + 15);
      toast(`🤔 Good! "${current.word}" +15% mastery`, "info");
    } else if (rating === "easy") {
      ref.wordObj.mastery = Math.min(100, (ref.wordObj.mastery || 0) + 30);
      if (state.mistakes[current.id]) {
        recordSuccess(current.id, true);
      } else {
        toast(`😎 Easy! "${current.word}" +30% mastery`, "success");
      }
    }
    saveState();
  }

  navigateCard(1);
}

function playSpeech(text, rate = 0.88) {
  if (!text || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = 'en-US';
  utter.rate = rate;

  const speakerStage = document.getElementById("speakerStage");
  if (speakerStage) {
    speakerStage.classList.add("is-speaking");
    utter.onend = () => speakerStage.classList.remove("is-speaking");
    utter.onerror = () => speakerStage.classList.remove("is-speaking");
  }

  window.speechSynthesis.speak(utter);
}

// ── Pocket Audio Loop (Hands-free Flashcards) ──
function stopPocketLoop() {
  pocketLoopActive = false;
  clearTimeout(pocketLoopTimer);
  const lbl = $("#pocketLoopLabel");
  const btn = $("#btnPocketLoop");
  if (lbl) lbl.textContent = "OFF";
  if (btn) btn.classList.remove("pocket-active");
}

function togglePocketLoop() {
  if (pocketLoopActive) {
    stopPocketLoop();
    toast("⏹ Pocket Loop stopped", "info");
    return;
  }
  const words = getActiveWords();
  if (words.length === 0) return toast("⚠️ Add words to this deck first!", "warning");

  pocketLoopActive = true;
  const lbl = $("#pocketLoopLabel");
  const btn = $("#btnPocketLoop");
  if (lbl) lbl.textContent = "ON";
  if (btn) btn.classList.add("pocket-active");
  toast("🎧 Pocket Loop started — hands-free audio review!", "success");
  runPocketLoopStep();
}

function runPocketLoopStep() {
  if (!pocketLoopActive) return;
  const words = getActiveWords();
  if (!words.length) return stopPocketLoop();

  isCardFlipped = false;
  const cb1 = $("#cardBody");
  if (cb1) {
    cb1.classList.remove("flipped");
    cb1.style.transform = "rotateY(0deg)";
  }
  const current = words[flashcardIndex];
  playSpeech(current.word, 0.9);

  pocketLoopTimer = setTimeout(() => {
    if (!pocketLoopActive) return;
    isCardFlipped = true;
    const cb2 = $("#cardBody");
    if (cb2) {
      cb2.classList.add("flipped");
      cb2.style.transform = "rotateY(180deg)";
    }
    if (current.example) playSpeech(current.example, 0.9);

    pocketLoopTimer = setTimeout(() => {
      if (!pocketLoopActive) return;
      flashcardIndex = (flashcardIndex + 1) % words.length;
      renderFlashcard();
      runPocketLoopStep();
    }, 3600);
  }, 2600);
}

// ── Active Context Builder (Signature Feature) ──
function rollContextTargetWords() {
  const pool = getActiveWords().length >= 3 ? getActiveWords() : getAllWordsWithUnit();
  const input = $("#contextSentenceInput");
  if (input) input.value = "";
  const backdrop = $("#contextHighlightBackdrop");
  if (backdrop) backdrop.innerHTML = "";

  if (pool.length < 3) {
    contextTargetWords = pool;
  } else {
    contextTargetWords = shuffle([...pool]).slice(0, 3);
  }
  renderContextBuilder();
}

function renderContextBuilder() {
  const chipsRow = $("#contextChipsRow");
  const statusLbl = $("#contextStatusLabel");
  const circle = $("#contextCountCircle");
  const input = $("#contextSentenceInput");
  if (!chipsRow) return;

  if (contextTargetWords.length === 0) {
    chipsRow.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--text-secondary);padding:24px;">Add at least 3 words to your deck to start the Context Builder!</div>`;
    if (statusLbl) statusLbl.textContent = "/ 3 Words Connected";
    if (circle) {
      circle.textContent = "0";
      circle.classList.remove("all-done");
    }
    renderSavedContextSentences();
    return;
  }

  const rawText = input ? input.value : "";
  const typed = rawText.toLowerCase();
  let matchedCount = 0;

  chipsRow.innerHTML = "";
  contextTargetWords.forEach((w, idx) => {
    const cleanWord = w.word.toLowerCase().trim();
    const stem = cleanWord.length > 4 ? cleanWord.slice(0, cleanWord.length - 1) : cleanWord;
    const isMatched = typed.includes(cleanWord) || (stem.length >= 4 && typed.includes(stem));
    if (isMatched) matchedCount++;

    const wrap = document.createElement("div");
    wrap.className = "context-card-wrapper";
    wrap.innerHTML = `
      <div class="context-card-status ${isMatched ? "completed" : "pending"}">
        Card ${idx + 1} (${isMatched ? "Completed" : "Pending"})
      </div>
      <div class="context-word-chip ${isMatched ? "matched" : ""}">
        <span class="cyber-notch top-notch"></span>
        <span class="cyber-notch bottom-notch"></span>
        ${isMatched ? '<span class="card-check-badge">✓</span>' : ""}
        <div class="context-chip-en">${escapeHTML(w.word)}</div>
        <div class="context-chip-ar">${escapeHTML(w.meaning)}</div>
      </div>
    `;
    chipsRow.appendChild(wrap);
  });

  if (circle) {
    circle.textContent = matchedCount;
    if (matchedCount === contextTargetWords.length && matchedCount > 0) {
      circle.classList.add("all-done");
    } else {
      circle.classList.remove("all-done");
    }
  }

  if (statusLbl) {
    statusLbl.textContent = `/ ${contextTargetWords.length} Words Connected`;
  }

  // Update live inline keyword highlighting in the editor backdrop!
  updateEditorHighlight(rawText);

  renderSavedContextSentences();
}

function updateEditorHighlight(rawText) {
  const backdrop = $("#contextHighlightBackdrop");
  if (!backdrop) return;
  if (!rawText || contextTargetWords.length === 0) {
    backdrop.innerHTML = "";
    return;
  }

  let safe = escapeHTML(rawText);
  contextTargetWords.forEach((w) => {
    const wordClean = w.word.trim();
    if (!wordClean) return;
    const stem = wordClean.length > 4 ? wordClean.slice(0, wordClean.length - 1) : wordClean;
    const patStr = `\\b(${escapeRegex(wordClean)}|${escapeRegex(stem)}[a-zA-Z]*)\\b`;
    try {
      const pattern = new RegExp(patStr, "gi");
      safe = safe.replace(pattern, '<mark class="ctx-match">$1</mark>');
    } catch (_) {}
  });

  if (safe.endsWith("\n")) safe += " ";
  backdrop.innerHTML = safe;
}

function escapeRegex(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function saveContextBuilderSentence() {
  const input = $("#contextSentenceInput");
  if (!input) return;
  const text = input.value.trim();
  if (text.length < 8) {
    return toast("⚠️ Write a complete English sentence first!", "warning");
  }
  if (contextTargetWords.length === 0) return;

  // Boost mastery for matched target words
  const lower = text.toLowerCase();
  let boosted = 0;
  contextTargetWords.forEach((w) => {
    const ref = findWordRef(w.id);
    if (ref && lower.includes(w.word.toLowerCase().slice(0, Math.max(3, w.word.length - 1)))) {
      ref.wordObj.mastery = Math.min(100, (ref.wordObj.mastery || 0) + 15);
      boosted++;
    }
  });

  state.contextSentences.unshift({
    text,
    words: contextTargetWords.map((w) => w.word),
    date: new Date().toLocaleDateString()
  });

  saveState();
  toast(`⚡ Connected! Boosted mastery for ${boosted} word(s) (+15% XP)!`, "success");
  rollContextTargetWords();
}

function renderSavedContextSentences() {
  const box = $("#savedSentencesBox");
  if (!box) return;
  if (!state.contextSentences || state.contextSentences.length === 0) {
    box.innerHTML = `<div style="font-size:0.8rem;color:var(--text-secondary);">No saved sentences yet. Write your first sentence above!</div>`;
    return;
  }

  box.innerHTML = `<div style="font-size:0.78rem;font-weight:800;color:var(--accent-cyan);text-transform:uppercase;letter-spacing:0.06em;">📝 Your Saved Context Sentences</div>` +
    state.contextSentences.slice(0, 8).map((s) => `
      <div class="saved-sentence-card">
        <div class="saved-sentence-text">"${escapeHTML(s.text)}"</div>
        <div class="saved-sentence-meta">Words: ${s.words.map(escapeHTML).join(" • ")} • ${escapeHTML(s.date || "")}</div>
      </div>
    `).join("");
}

// ════════════════════════════════════════════════════
//  5. PRACTICE ARENA (4 MODES: MCQ, TRANSLATE, SPELLING, SPEED MATCH)
// ════════════════════════════════════════════════════

function updateArenaHeader(progressText) {
  $("#arenaStreak").textContent = `🔥 ${arenaStreak} Streak`;
  $("#arenaScore").textContent = `✅ Score: ${arenaScore}`;
  $("#quizArenaProgress").textContent = progressText;
}

let _quizSessionUnit = { mcq: null, translate: null, spelling: null, match: null };

function hasActiveQuizSession(type) {
  if (_quizSessionUnit[type] !== state.activeUnitId) return false;
  if (type === "mcq") return mcqList.length > 0 && mcqIndex < mcqList.length;
  if (type === "translate") return transList.length > 0 && transIndex < transList.length;
  if (type === "spelling") return spellList.length > 0 && spellIndex < spellList.length;
  if (type === "match") return matchRemainingPairs > 0;
  return false;
}

function handleQuizAttempt(wordObj, isCorrect) {
  const ref = findWordRef(wordObj.id);
  if (isCorrect) {
    arenaScore += 10;
    arenaStreak++;
    if (ref) {
      ref.wordObj.mastery = Math.min(100, (ref.wordObj.mastery || 0) + 10);
      saveState();
    }
    recordSuccess(wordObj.id, false);
  } else {
    arenaStreak = 0;
    if (ref) {
      ref.wordObj.mastery = Math.max(0, (ref.wordObj.mastery || 0) - 10);
      saveState();
    }
    recordMistake(wordObj.id, wordObj._unitId, false);
  }
  updateArenaHeader($("#quizArenaProgress").textContent);
}

function startActiveQuiz() {
  _quizSessionUnit[activeQuizType] = state.activeUnitId;
  if (activeQuizType === "mcq") startMcqQuiz();
  else if (activeQuizType === "translate") startTranslateQuiz();
  else if (activeQuizType === "spelling") startSpellingQuiz();
  else if (activeQuizType === "match") startMatchGame();
}

// ── 5A. Multiple Choice (Cyber-Choice Studio) ──
function renderMcqProgress() {
  const track = $("#mcqDotTrack");
  const countLabel = $("#mcqIndexLabel");
  const streakCount = $("#mcqStreakCount");
  const accuracyVal = $("#mcqAccuracyVal");

  if (countLabel) {
    const currentQ = mcqList.length > 0 ? Math.min(mcqIndex + 1, mcqList.length) : 0;
    countLabel.textContent = `${currentQ} of ${mcqList.length}`;
  }

  if (streakCount) {
    streakCount.textContent = arenaStreak;
  }

  if (accuracyVal) {
    const acc = mcqTotal === 0 ? 100 : Math.round((mcqScore / mcqTotal) * 100);
    accuracyVal.textContent = `${acc}%`;
  }

  if (track && mcqList.length > 0) {
    const totalSegments = Math.min(Math.max(mcqList.length, 1), 8);
    const progressRatio = mcqIndex / mcqList.length;
    const activeSegmentIndex = Math.min(Math.floor(progressRatio * totalSegments), totalSegments - 1);

    let html = "";
    for (let i = 0; i < totalSegments; i++) {
      if (i < activeSegmentIndex) {
        html += `<span class="spelling-dot completed"></span>`;
      } else if (i === activeSegmentIndex) {
        html += `<span class="spelling-dot active"></span>`;
      } else {
        html += `<span class="spelling-dot"></span>`;
      }
    }
    track.innerHTML = html;
  }
}

function startMcqQuiz() {
  const words = getActiveWords();
  if (words.length < 2) {
    $("#mcqWordType").textContent = "INFO";
    $("#mcqQuestion").textContent = state.activeUnitId === "mistakes" && words.length === 0
      ? "🎉 No mistakes recorded! Great job!"
      : "Need at least 2 words in this deck to start MCQ!";
    $("#mcqOptions").innerHTML = "";
    $("#btnNextMcq").style.display = "none";
    $("#mcqScore").textContent = "0 / 0 Correct";
    renderMcqProgress();
    updateArenaHeader("Waiting for words");
    return;
  }
  mcqList = shuffle([...words]);
  mcqIndex = 0;
  mcqScore = 0;
  mcqTotal = 0;
  mcqAnswered = false;
  showMcqQuestion();
}

function showMcqQuestion() {
  if (mcqIndex >= mcqList.length) {
    $("#mcqWordType").textContent = "DONE";
    $("#mcqQuestion").textContent = `🎉 Round Complete! ${mcqScore} / ${mcqTotal} Correct`;
    $("#mcqOptions").innerHTML = "";
    $("#btnNextMcq").style.display = "none";
    renderMcqProgress();
    updateArenaHeader("Round finished");
    return;
  }

  mcqAnswered = false;
  $("#btnNextMcq").style.display = "none";
  const current = mcqList[mcqIndex];

  $("#mcqWordType").textContent = (current.type || "Word").toUpperCase();
  $("#mcqQuestion").textContent = current.meaning;
  renderMcqProgress();
  updateArenaHeader(`Question ${mcqIndex + 1} of ${mcqList.length}`);

  const pool = getActiveWords().length >= 4 ? getActiveWords() : getAllWordsWithUnit();
  const distractors = shuffle(pool.filter((w) => w.word.toLowerCase() !== current.word.toLowerCase()))
    .slice(0, 3)
    .map((w) => w.word);

  const options = shuffle([current.word, ...distractors]);
  const container = $("#mcqOptions");
  container.innerHTML = "";

  options.forEach((opt) => {
    const btn = document.createElement("button");
    btn.className = "mcq-opt";
    btn.textContent = opt;
    btn.addEventListener("click", () => handleMcqSelection(btn, opt, current));
    container.appendChild(btn);
  });

  $("#mcqScore").textContent = `${mcqScore} / ${mcqTotal} Correct`;
}

function handleMcqSelection(btn, chosen, current) {
  if (mcqAnswered) return;
  mcqAnswered = true;
  mcqTotal++;

  $$(".mcq-opt").forEach((b) => b.classList.add("disabled"));
  playSpeech(current.word);

  const isCorrect = chosen === current.word;
  if (isCorrect) {
    btn.classList.add("correct");
    mcqScore++;
  } else {
    btn.classList.add("wrong");
    $$(".mcq-opt").forEach((b) => {
      if (b.textContent === current.word) b.classList.add("correct");
    });
  }

  handleQuizAttempt(current, isCorrect);
  renderMcqProgress();
  $("#mcqScore").textContent = `${mcqScore} / ${mcqTotal} Correct`;
  $("#btnNextMcq").style.display = "inline-block";
}

// ── 5B. Translate (AR ➔ EN) (Cyber-Lexicon Studio) ──
function renderTranslateProgress() {
  const track = $("#translateDotTrack");
  const countLabel = $("#translateIndexLabel");
  const streakCount = $("#translateStreakCount");
  const accuracyVal = $("#translateAccuracyVal");

  if (countLabel) {
    const currentQ = transList.length > 0 ? Math.min(transIndex + 1, transList.length) : 0;
    countLabel.textContent = `${currentQ} of ${transList.length}`;
  }

  if (streakCount) {
    streakCount.textContent = arenaStreak;
  }

  if (accuracyVal) {
    const acc = transTotal === 0 ? 100 : Math.round((transScore / transTotal) * 100);
    accuracyVal.textContent = `${acc}%`;
  }

  if (track && transList.length > 0) {
    const totalSegments = Math.min(Math.max(transList.length, 1), 8);
    const progressRatio = transIndex / transList.length;
    const activeSegmentIndex = Math.min(Math.floor(progressRatio * totalSegments), totalSegments - 1);

    let html = "";
    for (let i = 0; i < totalSegments; i++) {
      let cls = "spelling-dot";
      if (i < activeSegmentIndex) cls += " completed";
      else if (i === activeSegmentIndex) cls += " active";
      html += `<span class="${cls}"></span>`;
    }
    track.innerHTML = html;
  }
}

function startTranslateQuiz() {
  const words = getActiveWords();
  const inputWrap = document.querySelector(".translate-input-wrap");
  const hintStage = document.querySelector(".translate-hint-stage");
  const hintTiles = $("#translateHintTiles");

  if (words.length === 0) {
    $("#translateType").textContent = "INFO";
    $("#translateQuestion").textContent = state.activeUnitId === "mistakes"
      ? "🎉 No mistakes recorded! Great job!"
      : "Add words to this deck first!";
    if (inputWrap) inputWrap.style.display = "none";
    if (hintStage) hintStage.style.display = "none";
    if (hintTiles) hintTiles.classList.add("hidden");
    $("#btnNextTranslate").style.display = "none";
    $("#translateFeedback").textContent = "";
    $("#translateExampleFeedback").textContent = "";
    $("#translateScore").textContent = "0 / 0 Correct";
    renderTranslateProgress();
    updateArenaHeader("Waiting for words");
    return;
  }

  if (inputWrap) inputWrap.style.display = "";
  if (hintStage) hintStage.style.display = "";

  transList = shuffle([...words]);
  transIndex = 0;
  transScore = 0;
  transTotal = 0;
  transAnswered = false;
  showTranslateQuestion();
}

function showTranslateQuestion() {
  const inputWrap = document.querySelector(".translate-input-wrap");
  const hintStage = document.querySelector(".translate-hint-stage");
  const hintTiles = $("#translateHintTiles");

  if (transIndex >= transList.length) {
    $("#translateType").textContent = "DONE";
    $("#translateQuestion").textContent = `🎉 Round Complete! ${transScore} / ${transTotal} Correct`;
    if (inputWrap) inputWrap.style.display = "none";
    if (hintStage) hintStage.style.display = "none";
    if (hintTiles) hintTiles.classList.add("hidden");
    $("#btnNextTranslate").style.display = "none";
    $("#translateFeedback").textContent = "";
    $("#translateExampleFeedback").textContent = "";
    renderTranslateProgress();
    updateArenaHeader("Round finished");
    return;
  }

  transAnswered = false;
  transHintUsed = false;

  if (inputWrap) inputWrap.style.display = "";
  if (hintStage) hintStage.style.display = "";
  if (hintTiles) {
    hintTiles.classList.add("hidden");
    hintTiles.innerHTML = "";
  }
  $("#translateInput").style.display = "";
  $("#btnCheckTranslate").style.display = "";
  $("#btnTranslateHint").style.display = "";
  $("#btnNextTranslate").style.display = "none";
  $("#translateHintDisplay").classList.add("hidden");
  $("#translateFeedback").textContent = "";
  $("#translateFeedback").className = "spelling-feedback";
  $("#translateExampleFeedback").textContent = "";

  const input = $("#translateInput");
  input.value = "";
  input.focus();

  const current = transList[transIndex];
  $("#translateType").textContent = (current.type || "Word").toUpperCase();
  $("#translateQuestion").textContent = current.meaning;
  $("#translateScore").textContent = `${transScore} / ${transTotal} Correct`;
  renderTranslateProgress();
  updateArenaHeader(`Question ${transIndex + 1} of ${transList.length}`);
}

function checkTranslateAnswer() {
  if (transAnswered || transIndex >= transList.length) return;
  transAnswered = true;
  transTotal++;

  const current = transList[transIndex];
  playSpeech(current.word);
  const userAns = $("#translateInput").value.trim().toLowerCase();
  const isCorrect = userAns === current.word.trim().toLowerCase();

  if (isCorrect) {
    transScore++;
    $("#translateFeedback").textContent = `✅ Spot on! (${current.word})`;
    $("#translateFeedback").className = "spelling-feedback correct";
  } else {
    $("#translateFeedback").textContent = `❌ Incorrect! Correct answer: ${current.word}`;
    $("#translateFeedback").className = "spelling-feedback wrong";
  }

  if (current.example) {
    $("#translateExampleFeedback").textContent = `"${current.example}"`;
  }

  handleQuizAttempt(current, isCorrect);
  $("#translateScore").textContent = `${transScore} / ${transTotal} Correct`;
  renderTranslateProgress();
  $("#btnNextTranslate").style.display = "inline-block";
}

function provideTranslateHint() {
  if (transAnswered || transIndex >= transList.length) return;
  const w = transList[transIndex].word.trim();
  const tilesWrap = $("#translateHintTiles");

  if (tilesWrap) {
    const firstTwo = w.slice(0, Math.min(2, w.length)).toLowerCase();
    let tilesHtml = "";
    for (let i = 0; i < w.length; i++) {
      if (i < Math.min(2, w.length)) {
        tilesHtml += `<span class="hint-tile revealed">${escapeHTML(firstTwo[i])}</span>`;
      } else {
        tilesHtml += `<span class="hint-tile">_</span>`;
      }
    }
    tilesHtml += `<span style="font-size:0.8rem;color:#fde68a;margin-left:6px;font-weight:700;">(${w.length} letters)</span>`;
    tilesWrap.innerHTML = tilesHtml;
    tilesWrap.classList.remove("hidden");
  }

  const el = $("#translateHintDisplay");
  if (el) {
    const hint = w.slice(0, Math.min(2, w.length)) + "_".repeat(Math.max(1, w.length - 2)) + ` (${w.length} letters)`;
    el.textContent = `Hint: ${hint}`;
  }

  if (!transHintUsed) {
    transHintUsed = true;
    $("#translateInput").value = w.charAt(0);
    $("#translateInput").focus();
  }
}

// ── 5C. Audio Spelling (Cyber-Acoustic 3D Studio) ──
function renderSpellingProgress() {
  const track = $("#spellingDotTrack");
  const countLabel = $("#spellingIndexLabel");
  const streakCount = $("#spellingStreakCount");
  const accuracyVal = $("#spellingAccuracyVal");

  if (countLabel) {
    const currentQ = spellList.length > 0 ? Math.min(spellIndex + 1, spellList.length) : 0;
    countLabel.textContent = `${currentQ} of ${spellList.length}`;
  }

  if (streakCount) {
    streakCount.textContent = arenaStreak;
  }

  if (accuracyVal) {
    const acc = spellTotal === 0 ? 100 : Math.round((spellScore / spellTotal) * 100);
    accuracyVal.textContent = `${acc}%`;
  }

  if (track && spellList.length > 0) {
    const totalSegments = Math.min(Math.max(spellList.length, 1), 8);
    const progressRatio = spellIndex / spellList.length;
    const activeSegmentIndex = Math.min(Math.floor(progressRatio * totalSegments), totalSegments - 1);

    let html = "";
    for (let i = 0; i < totalSegments; i++) {
      let cls = "spelling-dot";
      if (i < activeSegmentIndex) cls += " completed";
      else if (i === activeSegmentIndex) cls += " active";
      html += `<span class="${cls}"></span>`;
    }
    track.innerHTML = html;
  }
}

function startSpellingQuiz() {
  const words = getActiveWords();
  const inputWrap = document.querySelector(".spelling-input-wrap");
  const shortcuts = document.querySelector(".spelling-shortcut-hints");
  const stage = $("#speakerStage");

  if (words.length === 0) {
    $("#spellingHint").textContent = state.activeUnitId === "mistakes"
      ? "🎉 No mistakes recorded! Great job!"
      : "Add words to this deck first!";
    if (inputWrap) inputWrap.style.display = "none";
    if (shortcuts) shortcuts.style.display = "none";
    if (stage) stage.style.display = "none";
    $("#btnNextSpelling").style.display = "none";
    $("#spellingFeedback").textContent = "";
    $("#spellingScore").textContent = "0 / 0 Correct";
    renderSpellingProgress();
    updateArenaHeader("Waiting for words");
    return;
  }

  if (inputWrap) inputWrap.style.display = "";
  if (shortcuts) shortcuts.style.display = "";
  if (stage) stage.style.display = "";

  spellList = shuffle([...words]);
  spellIndex = 0;
  spellScore = 0;
  spellTotal = 0;
  spellAnswered = false;
  showSpellingQuestion();
}

function showSpellingQuestion() {
  const inputWrap = document.querySelector(".spelling-input-wrap");
  const shortcuts = document.querySelector(".spelling-shortcut-hints");
  const stage = $("#speakerStage");

  if (spellIndex >= spellList.length) {
    $("#spellingHint").textContent = `🎉 Spelling Test Complete! ${spellScore} / ${spellTotal} Correct`;
    if (inputWrap) inputWrap.style.display = "none";
    if (shortcuts) shortcuts.style.display = "none";
    if (stage) stage.style.display = "none";
    $("#btnNextSpelling").style.display = "none";
    $("#spellingFeedback").textContent = "";
    renderSpellingProgress();
    updateArenaHeader("Round finished");
    return;
  }

  spellAnswered = false;
  if (inputWrap) inputWrap.style.display = "";
  if (shortcuts) shortcuts.style.display = "";
  if (stage) stage.style.display = "";
  $("#btnNextSpelling").style.display = "none";
  $("#spellingFeedback").textContent = "";
  $("#spellingFeedback").className = "spelling-feedback";

  const input = $("#spellingInput");
  input.value = "";
  input.focus();

  const current = spellList[spellIndex];
  $("#spellingHint").textContent = current.meaning;
  $("#spellingScore").textContent = `${spellScore} / ${spellTotal} Correct`;
  renderSpellingProgress();
  updateArenaHeader(`Question ${spellIndex + 1} of ${spellList.length}`);

  playSpeech(current.word);
}

function checkSpellingAnswer() {
  if (spellAnswered || spellIndex >= spellList.length) return;
  spellAnswered = true;
  spellTotal++;

  const current = spellList[spellIndex];
  playSpeech(current.word);
  const userAns = $("#spellingInput").value.trim().toLowerCase();
  const isCorrect = userAns === current.word.trim().toLowerCase();

  if (isCorrect) {
    spellScore++;
    $("#spellingFeedback").textContent = `✅ Perfect spelling! (${current.word})`;
    $("#spellingFeedback").className = "spelling-feedback correct";
  } else {
    $("#spellingFeedback").textContent = `❌ Incorrect! Correct spelling: ${current.word}`;
    $("#spellingFeedback").className = "spelling-feedback wrong";
  }

  handleQuizAttempt(current, isCorrect);
  $("#spellingScore").textContent = `${spellScore} / ${spellTotal} Correct`;
  renderSpellingProgress();
  $("#btnNextSpelling").style.display = "inline-block";
}

// ── 5D. Speed Match Game (Cyber-Grid Studio) ──
function renderMatchProgress() {
  const pairsText = $("#matchPairsText");
  const streakCount = $("#matchStreakCount");
  const scoreVal = $("#matchScoreVal");

  if (pairsText) {
    pairsText.textContent = `${matchRemainingPairs} pairs left`;
  }
  if (streakCount) {
    streakCount.textContent = arenaStreak;
  }
  if (scoreVal) {
    scoreVal.textContent = arenaScore;
  }
}

function startMatchGame() {
  const words = getActiveWords();
  const grid = $("#matchGridBox");
  grid.innerHTML = "";
  matchSelectedTile = null;
  matchLocked = false;

  if (words.length === 0) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--text-secondary);padding:36px;">${
      state.activeUnitId === "mistakes" ? "🎉 No mistakes recorded! Great job!" : "Add words to play Speed Match!"
    }</div>`;
    matchRemainingPairs = 0;
    renderMatchProgress();
    updateArenaHeader("Waiting for words");
    return;
  }

  const subset = shuffle([...words]).slice(0, 6);
  matchRemainingPairs = subset.length;
  renderMatchProgress();
  updateArenaHeader(`${matchRemainingPairs} pairs left`);

  const tiles = [];
  subset.forEach((w) => {
    tiles.push({ id: w.id, unitId: w._unitId, text: w.word, lang: "en", wordObj: w });
    tiles.push({ id: w.id, unitId: w._unitId, text: w.meaning, lang: "ar", wordObj: w });
  });

  shuffle(tiles).forEach((t) => {
    const btn = document.createElement("button");
    btn.className = `match-tile ${t.lang === "ar" ? "ar-tile" : ""}`;
    btn.textContent = t.text;
    btn.addEventListener("click", () => handleMatchClick(btn, t));
    grid.appendChild(btn);
  });
}

function handleMatchClick(btn, tile) {
  if (btn.disabled || matchLocked) return;
  if (tile.lang === "en") playSpeech(tile.text);

  if (!matchSelectedTile) {
    matchSelectedTile = { btn, tile };
    btn.classList.add("selected");
    return;
  }

  if (matchSelectedTile.btn === btn) {
    btn.classList.remove("selected");
    matchSelectedTile = null;
    return;
  }

  const first = matchSelectedTile;
  matchSelectedTile = null;
  first.btn.classList.remove("selected");

  const isMatch = first.tile.id === tile.id && first.tile.lang !== tile.lang;

  if (isMatch) {
    btn.disabled = true;
    first.btn.disabled = true;
    btn.classList.add("matched");
    first.btn.classList.add("matched");
    handleQuizAttempt(tile.wordObj, true);
    matchRemainingPairs--;
    renderMatchProgress();
    updateArenaHeader(`${matchRemainingPairs} pairs left`);

    if (matchRemainingPairs === 0) {
      toast("🎉 Board Cleared! +Bonus!", "success");
      setTimeout(() => startMatchGame(), 950);
    }
  } else {
    matchLocked = true;
    btn.classList.add("wrong-flash");
    first.btn.classList.add("wrong-flash");

    const targetWordObj = tile.lang === "en" ? tile.wordObj : first.tile.wordObj;
    handleQuizAttempt(targetWordObj, false);
    renderMatchProgress();

    setTimeout(() => {
      btn.classList.remove("wrong-flash");
      first.btn.classList.remove("wrong-flash");
      matchLocked = false;
    }, 550);
  }
}

// ════════════════════════════════════════════════════
//  6. WORD MANAGER (ADD, BULK, IMPORT/EXPORT, BENTO + TABLE EXPLORER)
// ════════════════════════════════════════════════════

function addSingleWord(wordText, type, meaning, example, exampleAr, targetUnitId) {
  const unitId = targetUnitId || (state.activeUnitId === "all" || state.activeUnitId === "mistakes" ? getFirstAvailableUnitId() : state.activeUnitId);
  const unit = state.units[unitId];
  if (!unit) return toast("⚠️ Please create a unit / folder first (+ New Unit)!", "error");

  const newWord = {
    id: "w_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6),
    word: wordText.trim(),
    type: type || "Noun",
    meaning: meaning.trim(),
    example: example ? example.trim() : "",
    exampleAr: exampleAr ? exampleAr.trim() : "",
    mastery: 0
  };

  unit.words.push(newWord);
  saveState();
  renderUnitsToolbar();
  renderExplorer();
  renderFlashcard();
  toast(`✅ Added "${newWord.word}" to "${unit.name}"`, "success");
}

function deleteWord(wordId, unitId) {
  const unit = state.units[unitId];
  if (!unit) return;

  const idx = unit.words.findIndex((w) => w.id === wordId);
  if (idx === -1) return;
  const deletedWord = unit.words[idx];
  const prevMistake = state.mistakes[wordId] ? { ...state.mistakes[wordId] } : null;

  delete state.mistakes[wordId];
  unit.words.splice(idx, 1);
  saveState();
  renderUnitsToolbar();
  renderExplorer();
  renderFlashcard();

  showUndoToast(`Deleted "${deletedWord.word}" successfully`, () => {
    const targetUnit = state.units[unitId];
    if (!targetUnit) return;
    const insertIdx = Math.min(idx, targetUnit.words.length);
    targetUnit.words.splice(insertIdx, 0, deletedWord);
    if (prevMistake) state.mistakes[wordId] = prevMistake;
    saveState();
    renderUnitsToolbar();
    renderExplorer();
    renderFlashcard();
  });
}

function normalizeImportedWords(incoming) {
  return (Array.isArray(incoming) ? incoming : [])
    .map((w, idx) => {
      if (!w || typeof w !== "object") return null;
      const rawWord = w.word || w.Word || w.term || w.english;
      const rawMeaning = w.meaning || w.Meaning || w.arabic_meaning || w.meaning_ar || w.arabic || w.translation || w.ar;
      if (!rawWord || !rawMeaning) return null;
      const word = String(rawWord).trim();
      const meaning = String(rawMeaning).trim();
      if (!word || !meaning) return null;
      return {
        id: "w_" + Date.now().toString(36) + "_" + idx + "_" + Math.random().toString(36).slice(2, 5),
        word,
        type: String(w.type || w.Type || w.pos || "Noun").trim() || "Noun",
        meaning,
        example: String(w.example || w.Example || w.example_sentence || w.sentence || "").trim(),
        exampleAr: String(w.exampleAr || w.example_ar || w.ExampleAr || w.example_arabic || "").trim(),
        mastery: typeof w.mastery === "number" ? w.mastery : 0
      };
    })
    .filter(Boolean);
}

async function handleBulkAdd(text) {
  const trimmed = (text || "").trim();
  if (!trimmed) return toast("Paste words (word = meaning) or JSON array!", "error");

  // 1. Smart JSON Auto-Detection (JSON Array, { words: [...] }, { any_key: [...] }, or Full Backup { units: {...} })
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    let parsed = null;
    try {
      parsed = JSON.parse(trimmed);
    } catch (_) {
      // Try wrapping comma-separated objects in [ ... ] if outer brackets were omitted
      try {
        parsed = JSON.parse("[" + trimmed.replace(/,\s*$/, "") + "]");
      } catch (_) {}
    }

    if (parsed && typeof parsed === "object") {
      // Full backup JSON
      if (parsed.units && typeof parsed.units === "object" && Object.keys(parsed.units).length > 0) {
        state.units = parsed.units;
        if (parsed.mistakes && typeof parsed.mistakes === "object") state.mistakes = parsed.mistakes;
        const keys = Object.keys(state.units);
        state.activeUnitId = keys.length > 0 ? keys[0] : null;
        $("#bulkInput").value = "";
        saveState();
        renderUnitsToolbar();
        renderExplorer();
        renderFlashcard();
        populateAddWordUnitSelect();
        populateBulkUnitSelect();
        const totalWords = getAllWordsWithUnit().length;
        return toast(`✅ Restored ${keys.length} units & ${totalWords} words from JSON!`, "success");
      }

      const incoming = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed.words)
            ? parsed.words
            : (Object.values(parsed).find((v) => Array.isArray(v)) || []));
      const valid = normalizeImportedWords(incoming);

      if (valid.length > 0) {
        const selectedPart = $("#selBulkPart") && $("#selBulkPart").value;
        const selectedUnit = $("#selBulkUnit") && $("#selBulkUnit").value;
        let targetUnitId = selectedPart || selectedUnit || (state.activeUnitId === "all" || state.activeUnitId === "mistakes" ? getFirstAvailableUnitId() : state.activeUnitId);
        let unit = state.units[targetUnitId];

        if (!unit) {
          const uName = parsed.unitName || "Imported Unit";
          const uKey = "unit_" + Date.now().toString(36);
          state.units[uKey] = { id: uKey, name: uName, createdAt: Date.now(), words: [] };
          state.activeUnitId = uKey;
          unit = state.units[uKey];
        }

        unit.words.push(...valid);
        $("#bulkInput").value = "";
        saveState();
        renderUnitsToolbar();
        renderExplorer();
        renderFlashcard();
        populateAddWordUnitSelect();
        populateBulkUnitSelect();
        return toast(`📥 Added ${valid.length} JSON words to "${unit.name}"!`, "success");
      }
      return toast("❌ JSON valid syntax not found or missing word/meaning fields.", "error");
    }
  }

  // 2. Plain Text Format: word = meaning (or word - meaning, or plain English words when Gemini key is set)
  const selectedPart = $("#selBulkPart") && $("#selBulkPart").value;
  const selectedUnit = $("#selBulkUnit") && $("#selBulkUnit").value;
  const targetUnitId = selectedPart || selectedUnit || (state.activeUnitId === "all" || state.activeUnitId === "mistakes" ? getFirstAvailableUnitId() : state.activeUnitId);
  const unit = state.units[targetUnitId];
  if (!unit) return toast("⚠️ Please create a unit / folder first (+ New Unit)!", "error");

  const apiKey = typeof getGeminiApiKey === "function" ? getGeminiApiKey() : "";
  const parsedLines = [];
  trimmed.split("\n").forEach((rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    const delimiter = line.includes("=") ? "=" : line.includes(" - ") ? " - " : null;
    if (delimiter) {
      const parts = line.split(delimiter);
      const w = parts[0].trim();
      const m = parts.slice(1).join(delimiter).trim();
      if (w && (m || apiKey)) parsedLines.push({ word: w, meaning: m });
    } else if (apiKey && /[a-zA-Z]/.test(line)) {
      parsedLines.push({ word: line, meaning: "" });
    }
  });

  if (parsedLines.length === 0) {
    return toast("No lines matched: word = meaning or valid JSON array", "error");
  }

  let itemsToAdd = null;
  let usedAi = false;
  if (apiKey && typeof fetchBatchWordsFromGemini === "function") {
    const btnBulk = $("#btnBulkAdd");
    const prevHtml = btnBulk ? btnBulk.innerHTML : "";
    if (btnBulk) {
      btnBulk.disabled = true;
      btnBulk.classList.add("is-loading");
      btnBulk.innerHTML = `<svg class="vm-btn-spinner" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"></path></svg><span>Generating with AI (${parsedLines.length})...</span>`;
    }
    try {
      itemsToAdd = await fetchBatchWordsFromGemini(parsedLines, apiKey);
      usedAi = true;
    } catch (err) {
      if (err?.status === 400 || err?.status === 401 || err?.status === 403) {
        toast("❌ مفتاح Gemini غير صالح — راجعه من الإعدادات", "error");
      } else if (err?.status === 429 || err?.status === 503) {
        toast("⏳ سيرفر Gemini عليه ضغط دلوقتي، جرب تاني بعد لحظة", "error");
      } else {
        toast("⚠️ تعذر الاتصال بـ Gemini — تأكد من الإنترنت", "error");
      }
    } finally {
      if (btnBulk) {
        btnBulk.disabled = false;
        btnBulk.classList.remove("is-loading");
        btnBulk.innerHTML = prevHtml;
      }
    }
  }

  const fallbackRows = parsedLines.filter((x) => x.word && x.meaning).map((x) => ({
    word: x.word,
    type: "Noun",
    meaning: x.meaning,
    example: "",
    exampleAr: ""
  }));

  const finalRows = itemsToAdd && itemsToAdd.length > 0 ? itemsToAdd : fallbackRows;

  let count = 0;
  finalRows.forEach((row) => {
    if (!row.word || !row.meaning) return;
    unit.words.push({
      id: "w_" + Date.now().toString(36) + "_" + count + "_" + Math.random().toString(36).slice(2, 5),
      word: row.word,
      type: row.type || "Noun",
      meaning: row.meaning,
      example: row.example || "",
      exampleAr: row.exampleAr || "",
      mastery: 0
    });
    count++;
  });

  if (count > 0) {
    $("#bulkInput").value = "";
    saveState();
    renderUnitsToolbar();
    renderExplorer();
    renderFlashcard();
    populateAddWordUnitSelect();
    populateBulkUnitSelect();
    const wordWord = count >= 3 && count <= 10 ? "كلمات" : "كلمة";
    toast(
      usedAi
        ? `✨ تم إضافة وتجهيز ${count} ${wordWord} ← قسم "${unit.name}"`
        : `📥 Added ${count} words to "${unit.name}"`,
      "success"
    );
  } else if (!apiKey) {
    toast("No lines matched: word = meaning or valid JSON array", "error");
  }
}

function stripDangerousKeys(obj) {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(stripDangerousKeys);
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    clean[k] = stripDangerousKeys(v);
  }
  return clean;
}

function handleStrictJsonImport(file) {
  if (!file) return;
  const maxBytes = 5 * 1024 * 1024; // 5 MB max import size
  const nameLower = (file.name || "").toLowerCase();
  if (!nameLower.endsWith(".json") && !nameLower.endsWith(".txt")) {
    return toast("❌ Only .json or .txt files are allowed.", "error");
  }
  if (file.size > maxBytes) {
    return toast("❌ File is too large (max 5 MB).", "error");
  }
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const text = e.target.result;
      let parsed = null;
      try { parsed = stripDangerousKeys(JSON.parse(text)); } catch (e) {}

      // 1. Full Database Backup Restore (e.g. VocabMaster_V3_Backup_*.json)
      if (parsed && parsed.units && typeof parsed.units === "object" && !Array.isArray(parsed.units) && Object.keys(parsed.units).length > 0) {
        const sanitizedUnits = {};
        for (const [uKey, uVal] of Object.entries(parsed.units)) {
          if (!uVal || typeof uVal !== "object" || !Array.isArray(uVal.words)) continue;
          sanitizedUnits[String(uKey).slice(0, 64)] = {
            ...uVal,
            id: String(uVal.id || uKey).slice(0, 64),
            name: String(uVal.name || "Unit").slice(0, 120),
            words: normalizeImportedWords(uVal.words)
          };
        }
        if (Object.keys(sanitizedUnits).length === 0) throw new Error("No valid units found in backup");
        state.units = sanitizedUnits;
        if (parsed.mistakes && typeof parsed.mistakes === "object" && !Array.isArray(parsed.mistakes)) {
          state.mistakes = parsed.mistakes;
        }
        const keys = Object.keys(state.units);
        state.activeUnitId = keys.length > 0 ? keys[0] : null;
        saveState();
        renderUnitsToolbar();
        renderExplorer();
        renderFlashcard();
        const totalWords = getAllWordsWithUnit().length;
        return toast(`✅ Full Backup Restored! Loaded ${keys.length} units & ${totalWords} words!`, "success");
      }

      // 2. Single Unit or List Import
      let incoming = [];
      if (Array.isArray(parsed)) {
        incoming = parsed;
      } else if (parsed && Array.isArray(parsed.words)) {
        incoming = parsed.words;
      } else {
        // Fallback: Parse plain text lines (word = meaning or word - meaning)
        text.split("\n").forEach((line) => {
          let delimiter = line.includes("=") ? "=" : line.includes("-") ? "-" : line.includes(":") ? ":" : null;
          if (delimiter) {
            const parts = line.split(delimiter);
            const w = parts[0].trim();
            const m = parts.slice(1).join(delimiter).trim();
            if (w && m) {
              incoming.push({ word: w, meaning: m, type: "Noun" });
            }
          }
        });
      }

      const valid = normalizeImportedWords(incoming);

      if (valid.length === 0) throw new Error("No valid words found in file");

      // Auto-target or auto-create unit
      let targetUnit = state.units[state.activeUnitId];
      if (!targetUnit || state.activeUnitId === "all" || state.activeUnitId === "mistakes") {
        const firstId = getFirstAvailableUnitId();
        targetUnit = state.units[firstId];
      }
      if (!targetUnit) {
        const uName = (parsed && parsed.unitName) ? parsed.unitName : "Imported Unit";
        const uKey = "unit_" + Date.now().toString(36);
        state.units[uKey] = { id: uKey, name: uName, createdAt: Date.now(), words: [] };
        state.activeUnitId = uKey;
        targetUnit = state.units[uKey];
      }

      targetUnit.words.push(...valid);
      saveState();
      renderUnitsToolbar();
      renderExplorer();
      renderFlashcard();
      toast(`📂 Successfully imported ${valid.length} words into "${targetUnit.name}"!`, "success");
    } catch (err) {
      toast("❌ Import error: " + err.message, "error");
    }
  };
  reader.readAsText(file);
}

function exportActiveUnit() {
  if (state.activeUnitId === "all") return exportAllData();
  const words = getActiveWords();
  const name = getActiveUnitName().replace(/[^a-zA-Z0-9_-]+/g, "_");
  const payload = {
    unitName: getActiveUnitName(),
    exportedAt: new Date().toISOString(),
    totalWords: words.length,
    words: words.map(({ _unitName, _unitId, _isMistake, _mistakeStreak, ...clean }) => clean)
  };
  downloadJsonFile(payload, `VocabMaster_${name}.json`);
  toast(`📤 Exported "${getActiveUnitName()}"`, "success");
}

function exportAllData() {
  const payload = {
    app: "VocabMaster_Ultra_V3",
    version: "3.0",
    exportedAt: new Date().toISOString(),
    units: state.units,
    mistakes: state.mistakes
  };
  downloadJsonFile(payload, `VocabMaster_V3_Backup_${new Date().toISOString().slice(0, 10)}.json`);
  toast("💾 Exported full backup for all units!", "success");
}

function downloadJsonFile(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function resetAllData() {
  const ok = await showConfirmModal({
    title: "Confirm Delete",
    sub: "Final Confirmation: All local units and words will be wiped",
    message: "Delete all custom units and words and reset VocabMaster to a clean workspace?",
    confirmLabel: "Delete"
  });
  if (!ok) return;

  const prevSnapshot = JSON.parse(JSON.stringify(state));
  localStorage.removeItem(STORAGE_KEY);
  seedInitialState();
  saveState();
  renderUnitsToolbar();
  renderExplorer();
  renderFlashcard();

  showUndoToast("All data reset successfully", () => {
    state = prevSnapshot;
    saveState();
    renderUnitsToolbar();
    renderExplorer();
    renderFlashcard();
  });
}

function getSmartFiller(word, type) {
  const t = {
    Noun: { en: `The ${word.toLowerCase()} played a crucial role in our progress.`, ar: `لعب/لعبت ${word.toLowerCase()} دوراً حاسماً في تقدمنا.` },
    Verb: { en: `She was able to ${word.toLowerCase()} without hesitation.`, ar: `تمكنت من أن ${word.toLowerCase()} دون تردد.` },
    Adjective: { en: `This strategy produced a truly ${word.toLowerCase()} outcome.`, ar: `أنتجت هذه الاستراتيجية نتيجة ${word.toLowerCase()} حقاً.` },
    Adverb: { en: `The task was executed ${word.toLowerCase()} by the team.`, ar: `تم تنفيذ المهمة ${word.toLowerCase()} بواسطة الفريق.` },
    Phrase: { en: `It is always wise to ${word.toLowerCase()} in daily life.`, ar: `من الحكمة دائماً ${word.toLowerCase()} في الحياة اليومية.` },
    Other: { en: `Here is an example demonstrating "${word}".`, ar: `مثال يوضح استخدام "${word}".` }
  };
  return t[type] || t.Other;
}

// ────────────────────── DUAL WORD EXPLORER (BENTO CARDS + TABLE) ──────────────────────

function setExplorerView(view) {
  state.explorerView = view;
  saveState();
  $("#btnViewCards").classList.toggle("active", view === "cards");
  $("#btnViewTable").classList.toggle("active", view === "table");
  $("#wordCardsGrid").classList.toggle("hidden", view !== "cards");
  $("#wordlistScrollBox").classList.toggle("hidden", view !== "table");
  renderExplorer();
}

function getFilteredExplorerList() {
  const scope = $("#listScopeFilter").value;
  const masteryFilter = $("#filterMastery").value;
  const search = $("#searchInput").value.trim().toLowerCase();

  let list = [];
  if (scope === "mistakes" || (scope === "active" && state.activeUnitId === "mistakes")) {
    list = getAllWordsWithUnit().filter((w) => !!state.mistakes[w.id]);
  } else if (scope === "all" || (scope === "active" && state.activeUnitId === "all")) {
    list = getAllWordsWithUnit();
  } else if (activeExplorerFolder && activeExplorerFolder !== "__all__") {
    const targetId = activeExplorerFolder === "__main__" ? state.activeUnitId : activeExplorerFolder;
    const targetUnit = state.units[targetId];
    if (targetUnit && Array.isArray(targetUnit.words)) {
      const parent = targetUnit.parentId && state.units[targetUnit.parentId] ? state.units[targetUnit.parentId] : null;
      const displayName = parent ? `${parent.name} › ${targetUnit.name}` : targetUnit.name;
      list = targetUnit.words.map((w) => ({
        ...w,
        _unitName: displayName,
        _unitId: targetUnit.id,
        _isMistake: !!state.mistakes[w.id]
      }));
    }
  } else {
    list = getActiveWords();
  }

  if (masteryFilter === "low") list = list.filter((w) => (w.mastery || 0) < 40);
  else if (masteryFilter === "mid") list = list.filter((w) => (w.mastery || 0) >= 40 && (w.mastery || 0) < 80);
  else if (masteryFilter === "high") list = list.filter((w) => (w.mastery || 0) >= 80);

  if (search) {
    list = list.filter((w) =>
      w.word.toLowerCase().includes(search) ||
      w.meaning.toLowerCase().includes(search) ||
      (w.type || "").toLowerCase().includes(search)
    );
  }

  return list;
}

function renderExplorerFolders(unit) {
  const foldersGrid = $("#explorerFoldersGrid");
  const breadcrumb = $("#explorerBreadcrumb");
  const cardsGrid = $("#wordCardsGrid");
  const tableBox = $("#wordlistScrollBox");
  const emptyEl = $("#emptyMsg");

  breadcrumb.classList.add("hidden");
  cardsGrid.classList.add("hidden");
  tableBox.classList.add("hidden");
  emptyEl.style.display = "none";
  foldersGrid.classList.remove("hidden");
  foldersGrid.innerHTML = "";

  const parts = getChildParts(unit.id);
  const totalUnitWords = getUnitTotalWordCount(unit.id);
  $("#listCount").textContent = totalUnitWords;

  const calcAvgMastery = (words) => {
    if (!words || words.length === 0) return 0;
    return Math.round(words.reduce((sum, w) => sum + (w.mastery || 0), 0) / words.length);
  };

  // 1. Sub-folders (Parts inside the unit)
  parts.forEach((part) => {
    const avg = calcAvgMastery(part.words);
    const card = document.createElement("button");
    card.className = "explorer-folder-card";
    card.innerHTML = `
      <div class="folder-card-top">
        <svg class="folder-card-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
        </svg>
        <span class="folder-card-count">${part.words.length} words</span>
      </div>
      <div class="folder-card-title">${escapeHTML(part.name)}</div>
      <div class="folder-card-meta">Avg Mastery: ${avg}% • Click to open words</div>
    `;
    card.addEventListener("click", () => {
      activeExplorerFolder = part.id;
      renderExplorer();
    });
    foldersGrid.appendChild(card);
  });

  // 2. Main/Direct words folder (if unit has direct words OR no parts yet)
  if (unit.words.length > 0 || parts.length === 0) {
    const avg = calcAvgMastery(unit.words);
    const mainCard = document.createElement("button");
    mainCard.className = "explorer-folder-card";
    mainCard.innerHTML = `
      <div class="folder-card-top">
        <svg class="folder-card-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
        </svg>
        <span class="folder-card-count">${unit.words.length} words</span>
      </div>
      <div class="folder-card-title">${parts.length > 0 ? "Main Words" : escapeHTML(unit.name)}</div>
      <div class="folder-card-meta">Avg Mastery: ${avg}% • Click to open words</div>
    `;
    mainCard.addEventListener("click", () => {
      activeExplorerFolder = "__main__";
      renderExplorer();
    });
    foldersGrid.appendChild(mainCard);
  }

  // 3. Combined All Folder (when there are parts)
  if (parts.length > 0) {
    const allCard = document.createElement("button");
    allCard.className = "explorer-folder-card all-folder";
    allCard.innerHTML = `
      <div class="folder-card-top">
        <svg class="folder-card-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#a78bfa" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>
          <polyline points="2 12 12 17 22 12"></polyline>
          <polyline points="2 17 12 22 22 17"></polyline>
        </svg>
        <span class="folder-card-count">${totalUnitWords} words</span>
      </div>
      <div class="folder-card-title">All ${escapeHTML(unit.name)} Words</div>
      <div class="folder-card-meta">Combined view of all folders in this unit</div>
    `;
    allCard.addEventListener("click", () => {
      activeExplorerFolder = "__all__";
      renderExplorer();
    });
    foldersGrid.appendChild(allCard);
  }

  // 4. + New Folder Card
  const addCard = document.createElement("button");
  addCard.className = "explorer-folder-card add-folder";
  addCard.innerHTML = `
    <svg class="folder-card-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <line x1="12" y1="5" x2="12" y2="19"></line>
      <line x1="5" y1="12" x2="19" y2="12"></line>
    </svg>
    <div class="folder-card-title" style="color:#6ee7b7;">+ New Folder</div>
    <div class="folder-card-meta">Add a part/folder inside ${escapeHTML(unit.name)}</div>
  `;
  addCard.addEventListener("click", () => createNewPart(unit.id));
  foldersGrid.appendChild(addCard);
}

function renderExplorer() {
  const scope = $("#listScopeFilter").value;
  const search = $("#searchInput").value.trim();
  const activeUnit = state.units[state.activeUnitId];
  const isMainUnit =
    state.activeUnitId !== "all" &&
    state.activeUnitId !== "mistakes" &&
    activeUnit &&
    (!activeUnit.parentId || !state.units[activeUnit.parentId]);

  const foldersGrid = $("#explorerFoldersGrid");
  const breadcrumb = $("#explorerBreadcrumb");

  const hasChildParts = isMainUnit && getChildParts(activeUnit.id).length > 0;
  if (isMainUnit && hasChildParts && scope === "active" && !search && activeExplorerFolder === null) {
    renderExplorerFolders(activeUnit);
    return;
  }

  if (foldersGrid) foldersGrid.classList.add("hidden");

  const isChildPartActive = activeUnit && activeUnit.parentId && state.units[activeUnit.parentId];
  if (isMainUnit && scope === "active" && activeExplorerFolder !== null && !search) {
    breadcrumb.classList.remove("hidden");
    let folderLabel = "Main Words";
    if (activeExplorerFolder === "__all__") folderLabel = `All ${activeUnit.name} Words`;
    else if (activeExplorerFolder !== "__main__" && state.units[activeExplorerFolder]) {
      folderLabel = state.units[activeExplorerFolder].name;
    }
    breadcrumb.innerHTML = `
      <button class="btn-back-folders" id="btnBackToFolders">← Back to ${escapeHTML(activeUnit.name)} Folders</button>
      <span class="breadcrumb-folder-name">/ ${escapeHTML(folderLabel)}</span>
    `;
    const partsForMove = getChildParts(activeUnit.id);
    if (activeExplorerFolder === "__main__" && activeUnit.words.length > 0 && partsForMove.length > 0) {
      const moveBtn = document.createElement("button");
      moveBtn.className = "btn-back-folders";
      moveBtn.style.marginLeft = "auto";
      moveBtn.textContent = `📦 Move ${activeUnit.words.length} words to ${partsForMove[0].name}`;
      moveBtn.addEventListener("click", () => {
        const targetPart = partsForMove[0];
        const count = activeUnit.words.length;
        targetPart.words.push(...activeUnit.words.splice(0, count));
        activeExplorerFolder = targetPart.id;
        saveState();
        renderUnitsToolbar();
        renderExplorer();
        toast(`📦 Moved ${count} words into "${targetPart.name}"`, "success");
      });
      breadcrumb.appendChild(moveBtn);
    }
    $("#btnBackToFolders").addEventListener("click", () => {
      activeExplorerFolder = null;
      renderExplorer();
    });
  } else if (isChildPartActive && scope === "active" && !search) {
    const parentUnit = state.units[activeUnit.parentId];
    breadcrumb.classList.remove("hidden");
    breadcrumb.innerHTML = `
      <button class="btn-back-folders" id="btnBackToFolders">← Back to ${escapeHTML(parentUnit.name)}</button>
      <span class="breadcrumb-folder-name">/ ${escapeHTML(activeUnit.name)}</span>
    `;
    $("#btnBackToFolders").addEventListener("click", () => {
      selectUnit(parentUnit.id);
    });
  } else if (breadcrumb) {
    breadcrumb.classList.add("hidden");
  }

  $("#wordCardsGrid").classList.toggle("hidden", state.explorerView !== "cards");
  $("#wordlistScrollBox").classList.toggle("hidden", state.explorerView !== "table");

  const list = getFilteredExplorerList();
  $("#listCount").textContent = list.length;

  const emptyEl = $("#emptyMsg");
  if (list.length === 0) {
    emptyEl.style.display = "block";
    emptyEl.textContent = state.activeUnitId === "mistakes" || $("#listScopeFilter").value === "mistakes"
      ? "🎉 No mistakes recorded! Great job!"
      : "No words match your current filter.";
    $("#wordCardsGrid").innerHTML = "";
    $("#wordlistBody").innerHTML = "";
    return;
  }
  emptyEl.style.display = "none";

  if (state.explorerView === "cards") {
    renderBentoGrid(list);
  } else {
    renderWordTable(list);
  }
}

let _bentoDelegationBound = false;
function renderBentoGrid(list) {
  const grid = $("#wordCardsGrid");
  if (!_bentoDelegationBound) {
    _bentoDelegationBound = true;
    grid.addEventListener("click", (e) => {
      const card = e.target.closest(".bento-word-card");
      if (!card) return;
      const wordId = card.dataset.wordId;
      const unitId = card.dataset.unitId;
      if (e.target.closest(".btn-speak")) {
        playSpeech(card.dataset.wordText || "");
      } else if (e.target.closest(".btn-mistake-toggle")) {
        toggleManualMistake(wordId);
      } else if (e.target.closest(".btn-delete-word")) {
        deleteWord(wordId, unitId);
      }
    });
  }

  grid.innerHTML = list.map((w) => {
    const m = w.mastery || 0;
    const tier = m >= 80 ? "high" : m >= 40 ? "mid" : "low";
    const isMistake = !!state.mistakes[w.id];
    const safeWord = escapeHTML(w.word);
    return `<div class="bento-word-card ${isMistake ? "mistake-card" : ""}" data-word-id="${escapeHTML(w.id)}" data-unit-id="${escapeHTML(w._unitId)}" data-word-text="${safeWord}">
      <div>
        <div class="bento-card-top">
          <div class="bento-word-title-group">
            <button class="btn-speak" title="Pronounce">🔊</button>
            <div>
              <div class="bento-word-name">${safeWord}</div>
              <div class="bento-word-meta">${escapeHTML(w.type || "Word")} • ${escapeHTML(w._unitName)}</div>
            </div>
          </div>
          <span class="bento-mastery-badge ${tier}">${m}%</span>
        </div>

        <div class="bento-meaning-box">${escapeHTML(w.meaning)}</div>
        <p class="bento-example">"${escapeHTML(w.example || "No example provided.")}"</p>
      </div>

      <div class="bento-card-footer">
        <div class="bento-progress-track">
          <div class="bento-progress-fill ${tier}" style="width:${m}%"></div>
        </div>
        <div class="bento-footer-actions">
          <button class="btn-mistake-toggle ${isMistake ? "in-mistakes" : ""}">
            ${isMistake ? "⚠️ In Mistakes" : "⚑ Mark Hard"}
          </button>
          <button class="btn-delete-word" title="Delete Word">🗑️</button>
        </div>
      </div>
    </div>`;
  }).join("");
}

let _tableDelegationBound = false;
function renderWordTable(list) {
  const tbody = $("#wordlistBody");
  const canReorder = !$("#searchInput").value.trim() && $("#filterMastery").value === "all" && $("#listScopeFilter").value === "active";

  if (!_tableDelegationBound) {
    _tableDelegationBound = true;
    tbody.addEventListener("click", (e) => {
      const delBtn = e.target.closest(".btn-delete-word");
      if (!delBtn) return;
      const tr = delBtn.closest("tr");
      if (!tr) return;
      deleteWord(tr.dataset.wordId, tr.dataset.unitId);
    });

    let dragState = null;
    let _autoScrollRaf = null;
    const stopAutoScroll = () => {
      if (_autoScrollRaf) {
        cancelAnimationFrame(_autoScrollRaf);
        _autoScrollRaf = null;
      }
    };
    const clearDropMarks = () => {
      tbody.querySelectorAll("tr.drag-over-top, tr.drag-over-bottom, tr.row-dragging").forEach((r) => {
        r.classList.remove("drag-over-top", "drag-over-bottom", "row-dragging");
      });
    };

    const updateDropTargetAtPoint = (clientX, clientY) => {
      if (!dragState || !dragState.active) return;
      const el = document.elementFromPoint(clientX, clientY);
      const tr = el ? el.closest("#wordlistBody tr.table-draggable-row") : null;
      tbody.querySelectorAll("tr.drag-over-top, tr.drag-over-bottom").forEach((r) => {
        r.classList.remove("drag-over-top", "drag-over-bottom");
      });
      if (!tr || tr.dataset.unitId !== dragState.unitId || tr.dataset.wordId === dragState.wordId) {
        dragState.targetTr = null;
        return;
      }
      const rect = tr.getBoundingClientRect();
      const isTop = (clientY - rect.top) < rect.height / 2;
      tr.classList.add(isTop ? "drag-over-top" : "drag-over-bottom");
      dragState.targetTr = tr;
      dragState.isTop = isTop;
    };

    const getScrollContainer = () => {
      let p = tbody.parentElement;
      while (p && p !== document.body) {
        const oy = getComputedStyle(p).overflowY;
        if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
        p = p.parentElement;
      }
      return null;
    };

    const runAutoScroll = () => {
      if (!dragState || !dragState.active) { _autoScrollRaf = null; return; }
      const y = dragState.lastY;
      const vh = window.innerHeight;
      let moved = false;

      // 1. Scroll inner table container if cursor is near/beyond its top (thead) or bottom edge
      const sc = getScrollContainer();
      if (sc) {
        const sr = sc.getBoundingClientRect();
        const topZone = sr.top + 72;
        const botZone = sr.bottom - 56;
        let tDelta = 0;
        if (y < topZone && sc.scrollTop > 0) {
          tDelta = -Math.min(18, Math.max(4, Math.ceil(((topZone - y) / 72) * 14)));
        } else if (y > botZone && sc.scrollTop + sc.clientHeight < sc.scrollHeight) {
          tDelta = Math.min(18, Math.max(4, Math.ceil(((y - botZone) / 56) * 14)));
        }
        if (tDelta !== 0) {
          sc.scrollTop += tDelta;
          moved = true;
        }
      }

      // 2. Also scroll outer window if cursor is near viewport top/bottom
      const wEdge = 80;
      let wDelta = 0;
      if (y < wEdge) wDelta = -Math.ceil(((wEdge - y) / wEdge) * 14);
      else if (y > vh - wEdge) wDelta = Math.ceil(((y - (vh - wEdge)) / wEdge) * 14);
      if (wDelta !== 0) {
        window.scrollBy(0, wDelta);
        moved = true;
      }

      if (moved) {
        updateDropTargetAtPoint(dragState.lastX, dragState.lastY);
        _autoScrollRaf = requestAnimationFrame(runAutoScroll);
      } else {
        _autoScrollRaf = null;
      }
    };

    tbody.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest("button, a, input, select")) return;
      const tr = e.target.closest("tr.table-draggable-row");
      if (!tr) return;
      dragState = {
        wordId: tr.dataset.wordId,
        unitId: tr.dataset.unitId,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        active: false,
        sourceTr: tr,
        targetTr: null,
        isTop: true
      };
    });

    document.addEventListener("pointermove", (e) => {
      if (!dragState) return;
      dragState.lastX = e.clientX;
      dragState.lastY = e.clientY;
      if (!dragState.active) {
        if (Math.abs(e.clientY - dragState.startY) < 5) return;
        dragState.active = true;
        dragState.sourceTr.classList.add("row-dragging");
        document.body.classList.add("vm-reordering-table");
      }
      updateDropTargetAtPoint(e.clientX, e.clientY);
      if (!_autoScrollRaf) {
        const vh = window.innerHeight;
        const sc = getScrollContainer();
        const sr = sc ? sc.getBoundingClientRect() : null;
        const inTableEdge = sr && (e.clientY < sr.top + 72 || e.clientY > sr.bottom - 56);
        if (inTableEdge || e.clientY < 80 || e.clientY > vh - 80) {
          _autoScrollRaf = requestAnimationFrame(runAutoScroll);
        }
      }
    });

    const finishDrag = () => {
      if (!dragState) return;
      const ds = dragState;
      dragState = null;
      stopAutoScroll();
      document.body.classList.remove("vm-reordering-table");
      clearDropMarks();
      if (!ds.active || !ds.targetTr) return;

      const unit = state.units[ds.unitId];
      if (!unit || !Array.isArray(unit.words)) return;
      const fromIdx = unit.words.findIndex((w) => w.id === ds.wordId);
      const toIdx = unit.words.findIndex((w) => w.id === ds.targetTr.dataset.wordId);
      if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;

      const [moved] = unit.words.splice(fromIdx, 1);
      let insertIdx = unit.words.findIndex((w) => w.id === ds.targetTr.dataset.wordId);
      if (!ds.isTop) insertIdx += 1;
      unit.words.splice(insertIdx, 0, moved);

      saveState();
      renderExplorer();
      renderFlashcard();
      renderUnitsToolbar();
    };

    document.addEventListener("pointerup", finishDrag);
    document.addEventListener("pointercancel", finishDrag);
  }

  tbody.innerHTML = list.map((w, idx) => {
    const m = w.mastery || 0;
    const tier = m >= 80 ? "high" : m >= 40 ? "mid" : "low";
    const mc = m < 40 ? "mastery-low" : m < 80 ? "mastery-mid" : "mastery-high";
    const isMistake = !!state.mistakes[w.id];
    const rowCls = `${isMistake ? "mistake-row" : ""} ${canReorder ? "table-draggable-row" : ""}`.trim();
    const handleHtml = canReorder ? `<span class="row-drag-handle" title="Drag to reorder">⋮⋮</span>` : "";
    return `<tr class="${rowCls}" data-word-id="${escapeHTML(w.id)}" data-unit-id="${escapeHTML(w._unitId)}">
      <td class="num-cell">${handleHtml}${idx + 1}</td>
      <td class="word-cell">
        <span class="queue-dot ${tier}" style="display:inline-block; vertical-align:middle; margin-right:8px; width:9px; height:9px; border-radius:50%;"></span>
        ${escapeHTML(w.word)}
        ${isMistake ? '<span class="needs-practice-badge">⚠️ Needs Practice</span>' : ""}
      </td>
      <td class="type-cell">${escapeHTML(w.type || "Noun")}</td>
      <td dir="rtl" style="text-align:right;">${escapeHTML(w.meaning)}</td>
      <td class="unit-cell">${escapeHTML(w._unitName || "—")}</td>
      <td class="${mc}">
        <span class="mastery-bar"><span class="mastery-bar-fill" style="width:${m}%"></span></span>
        <span class="mastery-pct">${m}%</span>
      </td>
      <td>
        <button class="btn-delete-word" title="Delete Word">✕</button>
      </td>
    </tr>`;
  }).join("");
}

// ════════════════════════════════════════════════════
//  7. MODE NAVIGATION & EVENT BINDINGS
// ════════════════════════════════════════════════════

function switchAppMode(mode) {
  stopPocketLoop();
  currentMode = mode;
  $$(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  $$(".mobile-nav-btn[data-mobile-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mobileMode === mode));
  $$(".mode-panel").forEach((p) => p.classList.remove("active"));
  if (typeof renderStudySliceBar === "function") renderStudySliceBar();

  if (mode === "flashcards") {
    $("#flashcardsPanel").classList.add("active");
    renderFlashcard();
  } else if (mode === "quiz") {
    $("#quizPanel").classList.add("active");
    if (!hasActiveQuizSession(activeQuizType)) {
      startActiveQuiz();
    } else {
      updateArenaHeader($("#quizArenaProgress").textContent);
    }
  } else if (mode === "context") {
    $("#contextPanel").classList.add("active");
    if (contextTargetWords.length === 0) rollContextTargetWords();
    else renderContextBuilder();
  } else if (mode === "manage") {
    $("#managePanel").classList.add("active");
    const isMistakes = state.activeUnitId === "mistakes";
    const manageAddGrid = $("#manageAddGrid") || document.querySelector(".manage-grid");
    const mistakesBanner = $("#mistakesHeaderBanner");
    if (manageAddGrid) manageAddGrid.style.display = "";
    if (mistakesBanner) mistakesBanner.style.display = isMistakes ? "flex" : "none";
    populateAddWordUnitSelect();
  populateBulkUnitSelect();
    setExplorerView(state.explorerView);
  }
}

function bindAllEvents() {
  // Sidebar navigation
  $$(".nav-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      switchAppMode(btn.dataset.mode);
      closeMobileSidebar();
    })
  );

  // Sidebar special decks & controls
  const sideMistakes = $("#side-mistakes");
  const sideAll = $("#side-all");
  if (sideMistakes) {
    sideMistakes.addEventListener("click", () => {
      selectUnit("mistakes");
      closeMobileSidebar();
    });
  }
  if (sideAll) {
    sideAll.addEventListener("click", () => {
      selectUnit("all");
      closeMobileSidebar();
    });
  }

  const btnToggleSidebar = $("#btnToggleSidebar");
  if (btnToggleSidebar) {
    if (localStorage.getItem("vm_sidebar_collapsed") === "1") {
      $("#appSidebar").classList.add("collapsed");
    }
    btnToggleSidebar.addEventListener("click", () => {
      const isCollapsed = $("#appSidebar").classList.toggle("collapsed");
      localStorage.setItem("vm_sidebar_collapsed", isCollapsed ? "1" : "0");
    });
  }

  const btnMobileSidebar = $("#btnMobileSidebar");
  const sidebarBackdrop = $("#sidebarBackdrop");
  const appSidebarEl = $("#appSidebar");
  if (btnMobileSidebar) {
    btnMobileSidebar.addEventListener("click", () => {
      appSidebarEl.classList.toggle("mobile-open");
      if (sidebarBackdrop) sidebarBackdrop.classList.toggle("open");
    });
  }
  if (sidebarBackdrop) {
    sidebarBackdrop.addEventListener("click", closeMobileSidebar);
  }

  // Mobile Bottom Navigation Bar
  $$(".mobile-nav-btn[data-mobile-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchAppMode(btn.dataset.mobileMode);
      closeMobileSidebar();
      const hdr = $(".app-header");
      if (hdr) hdr.classList.remove("mobile-header-expanded");
    });
  });

  const btnMobileHeaderMore = $("#btnMobileHeaderMore");
  if (btnMobileHeaderMore) {
    btnMobileHeaderMore.addEventListener("click", () => {
      const hdr = $(".app-header");
      if (hdr) hdr.classList.toggle("mobile-header-expanded");
    });
  }
  const btnMobileBottomDecks = $("#btnMobileBottomDecks");
  if (btnMobileBottomDecks && appSidebarEl) {
    btnMobileBottomDecks.addEventListener("click", () => {
      appSidebarEl.classList.toggle("mobile-open");
      if (sidebarBackdrop) sidebarBackdrop.classList.toggle("open");
    });
  }

  // Swipe-left to close mobile drawer cleanly
  if (appSidebarEl) {
    let drawerTouchX = 0;
    let drawerTouchY = 0;
    appSidebarEl.addEventListener("touchstart", (e) => {
      if (e.touches && e.touches[0]) {
        drawerTouchX = e.touches[0].clientX;
        drawerTouchY = e.touches[0].clientY;
      }
    }, { passive: true });
    appSidebarEl.addEventListener("touchend", (e) => {
      if (!appSidebarEl.classList.contains("mobile-open") || !e.changedTouches || !e.changedTouches[0]) return;
      const dx = e.changedTouches[0].clientX - drawerTouchX;
      const dy = Math.abs(e.changedTouches[0].clientY - drawerTouchY);
      if (dx < -55 && dy < 60) closeMobileSidebar();
    }, { passive: true });
  }

  // Units toolbar
  $("#btnQuickAddUnit").addEventListener("click", () => {
    createNewUnit();
    closeMobileSidebar();
  });
  const btnAddPartToUnit = $("#btnAddPartToUnit");
  if (btnAddPartToUnit) {
    btnAddPartToUnit.addEventListener("click", () => createNewPart(state.activeUnitId));
  }
  $("#btnRenameActiveUnit").addEventListener("click", renameActiveUnit);
  $("#btnClearActiveUnitWords").addEventListener("click", clearActiveUnitWords);
  $("#btnDeleteActiveUnit").addEventListener("click", deleteActiveUnit);
  $("#btnClearAllMistakes").addEventListener("click", clearAllMistakes);

  // Flashcards studio - only flip if clicking the card surface, NOT buttons or audio controls
  $("#cardScene").addEventListener("click", (e) => {
    if (e.target.closest("button") || e.target.closest(".btn-speak") || e.target.closest(".card-action-plane") || e.target.closest(".card-face-actions")) {
      return;
    }
    flipFlashcard();
  });

  window.playSpeechFromCard = function (e, rate = 1.0, isExample = false) {
    if (e) {
      if (typeof e.stopPropagation === "function") e.stopPropagation();
      if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
    }
    const btn = e && e.currentTarget ? e.currentTarget : null;
    if (btn) {
      btn.style.transform = "scale(0.85)";
      btn.style.borderColor = "#00d4ff";
      btn.style.boxShadow = "0 0 16px rgba(0, 212, 255, 0.85)";
      setTimeout(() => {
        btn.style.transform = "";
        btn.style.borderColor = "";
        btn.style.boxShadow = "";
      }, 180);
    }
    const words = getActiveWords();
    if (!words || !words.length || !words[flashcardIndex]) return;
    const current = words[flashcardIndex];
    const text = isExample && current.example ? current.example : current.word;
    playSpeech(text, rate);
  };

  const setupCardAudioBtn = (id, rateFn, isExample = false) => {
    const el = $(id);
    if (!el) return;
    const play = (e) => {
      window.playSpeechFromCard(e, typeof rateFn === "function" ? rateFn() : 1.0, isExample);
    };
    el.addEventListener("click", play);
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    el.addEventListener("mousedown", (e) => e.stopPropagation());
  };

  setupCardAudioBtn("#btnSpeak", () => 1.0);
  setupCardAudioBtn("#btnSpeakSlow", () => 0.58);
  setupCardAudioBtn("#btnSpeakExample", () => 0.88, true);
  setupCardAudioBtn("#btnSpeakBack", () => 1.0);
  $("#btnAutoAudio").addEventListener("click", toggleAutoPlayAudio);
  $("#btnPocketLoop").addEventListener("click", togglePocketLoop);

  // Context Builder events
  const btnRollCtx = $("#btnRollContextWords");
  if (btnRollCtx) btnRollCtx.addEventListener("click", rollContextTargetWords);
  const inpCtx = $("#contextSentenceInput");
  const bdropCtx = $("#contextHighlightBackdrop");
  if (inpCtx) {
    inpCtx.addEventListener("input", renderContextBuilder);
    if (bdropCtx) {
      inpCtx.addEventListener("scroll", () => {
        bdropCtx.scrollTop = inpCtx.scrollTop;
      });
    }
  }
  const btnSaveCtx = $("#btnSaveContextSentence");
  if (btnSaveCtx) btnSaveCtx.addEventListener("click", saveContextBuilderSentence);

  // Custom Unit Modal events
  const btnConfirmUnit = $("#btnConfirmUnitModal");
  const btnCancelUnit = $("#btnCancelUnitModal");
  const btnCloseUnit = $("#btnCloseUnitModal");
  const inpUnitModal = $("#unitModalInput");
  if (btnConfirmUnit) {
    btnConfirmUnit.addEventListener("click", () => {
      const val = inpUnitModal ? inpUnitModal.value.trim() : "";
      if (!val) return toast("⚠️ Please enter a name", "warning");
      const cb = unitModalCallback;
      closeUnitDialog();
      if (cb) cb(val);
    });
  }
  if (btnCancelUnit) btnCancelUnit.addEventListener("click", closeUnitDialog);
  if (btnCloseUnit) btnCloseUnit.addEventListener("click", closeUnitDialog);
  if (inpUnitModal) {
    inpUnitModal.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        btnConfirmUnit.click();
      } else if (e.key === "Escape") {
        closeUnitDialog();
      }
    });
  }
  $("#btnShuffleCards").addEventListener("click", shuffleFlashcards);
  $("#btnPrev").addEventListener("click", () => navigateCard(-1));
  $("#btnNext").addEventListener("click", () => navigateCard(1));
  $$(".rate-btn").forEach((btn) => btn.addEventListener("click", () => rateFlashcard(btn.dataset.rating)));

  // Quiz mode switcher
  $$(".quiz-type-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$(".quiz-type-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeQuizType = btn.dataset.quiz;

      $("#mcqArea").classList.add("hidden");
      $("#translateArea").classList.add("hidden");
      $("#spellingArea").classList.add("hidden");
      $("#matchArea").classList.add("hidden");

      $(`#${activeQuizType}Area`).classList.remove("hidden");
      const arenaView = $("#arenaView");
      if (arenaView) {
        arenaView.classList.toggle("spelling-mode-active", activeQuizType === "spelling");
      }
      startActiveQuiz();
    });
  });

  // MCQ
  $("#btnNextMcq").addEventListener("click", () => { mcqIndex++; showMcqQuestion(); });
  $("#btnResetMcq").addEventListener("click", startMcqQuiz);

  // Translate
  $("#btnCheckTranslate").addEventListener("click", checkTranslateAnswer);
  $("#btnTranslateHint").addEventListener("click", provideTranslateHint);
  const btnTransListen = $("#btnTranslateListen");
  if (btnTransListen) {
    btnTransListen.addEventListener("click", () => {
      if (transList[transIndex]) playSpeech(transList[transIndex].word);
    });
  }
  $("#translateInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!transAnswered) checkTranslateAnswer();
      else { transIndex++; showTranslateQuestion(); }
    }
  });
  $("#btnNextTranslate").addEventListener("click", () => { transIndex++; showTranslateQuestion(); });
  $("#btnResetTranslate").addEventListener("click", startTranslateQuiz);

  // Spelling (Cyber-Acoustic 3D Studio)
  $("#btnSpellListen").addEventListener("click", () => {
    if (spellList[spellIndex]) playSpeech(spellList[spellIndex].word);
  });
  const btnNorm = $("#btnListenNormal");
  if (btnNorm) btnNorm.addEventListener("click", () => {
    if (spellList[spellIndex]) playSpeech(spellList[spellIndex].word, 0.9);
  });
  const btnSlow = $("#btnListenSlow");
  if (btnSlow) btnSlow.addEventListener("click", () => {
    if (spellList[spellIndex]) playSpeech(spellList[spellIndex].word, 0.6);
  });
  const spkStage = $("#speakerStage");
  if (spkStage) {
    spkStage.addEventListener("click", (e) => {
      if (e.target.closest("#btnSpellListen")) return;
      if (spellList[spellIndex]) playSpeech(spellList[spellIndex].word, 0.9);
    });
  }
  $("#btnCheckSpelling").addEventListener("click", checkSpellingAnswer);
  $("#spellingInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!spellAnswered) checkSpellingAnswer();
      else { spellIndex++; showSpellingQuestion(); }
    } else if (e.code === "Space" && e.ctrlKey) {
      e.preventDefault();
      if (spellList[spellIndex]) playSpeech(spellList[spellIndex].word, 0.9);
    }
  });
  $("#btnNextSpelling").addEventListener("click", () => { spellIndex++; showSpellingQuestion(); });
  $("#btnResetSpelling").addEventListener("click", startSpellingQuiz);

  // Match
  $("#btnNewMatchBoard").addEventListener("click", startMatchGame);

  // Word Manager
  $$(".pos-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      $$(".pos-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      const inputTypeEl = $("#inputType");
      if (inputTypeEl) inputTypeEl.value = pill.dataset.pos;
    });
  });

  const btnGear = $("#btnDataSettingsGear");
  const popover = $("#dataSettingsPopover");
  if (btnGear && popover) {
    const closeSettingsPopover = () => {
      btnGear.classList.remove("active");
      btnGear.setAttribute("aria-expanded", "false");
      popover.classList.remove("open");
    };

    btnGear.addEventListener("click", (e) => {
      e.stopPropagation();
      const isOpen = popover.classList.toggle("open");
      btnGear.classList.toggle("active", isOpen);
      btnGear.setAttribute("aria-expanded", String(isOpen));
    });

    document.addEventListener("click", (e) => {
      if (!popover.contains(e.target) && e.target !== btnGear && !btnGear.contains(e.target)) {
        closeSettingsPopover();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeSettingsPopover();
    });

    const fileInp = $("#fileImportCurrentUnit");
    if (fileInp) fileInp.addEventListener("change", () => closeSettingsPopover());
    const expUnitBtn = $("#btnExportActiveUnit");
    if (expUnitBtn) expUnitBtn.addEventListener("click", () => closeSettingsPopover());
    const expAllBtn = $("#btnExportAllData");
    if (expAllBtn) expAllBtn.addEventListener("click", () => closeSettingsPopover());
    const resetBtn = $("#btnResetAllApp");
    if (resetBtn) resetBtn.addEventListener("click", () => closeSettingsPopover());
  }

  $("#addWordForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const w = $("#inputWord").value;
    const t = $("#inputType").value;
    const m = $("#inputMeaning").value;
    const ex = $("#inputExample").value;
    const ea = $("#inputExampleAr").value;
    const uid = ($("#inputTargetPart") && $("#inputTargetPart").value) || ($("#inputTargetUnit") && $("#inputTargetUnit").value) || ($("#inputUnitSelect") ? $("#inputUnitSelect").value : getFirstAvailableUnitId());
    if (!w || !m) return toast("Word and Meaning are required!", "error");
    addSingleWord(w, t, m, ex, ea, uid);
    e.target.reset();
    const inputTypeEl = $("#inputType");
    if (inputTypeEl) inputTypeEl.value = "Noun";
    $$(".pos-pill").forEach((p) => p.classList.toggle("active", p.dataset.pos === "Noun"));
    populateAddWordUnitSelect();
  populateBulkUnitSelect();
  });

  const btnAiWordFill = $("#btnAiWordFill");
  if (btnAiWordFill) {
    btnAiWordFill.addEventListener("click", () => handleAiWordAutoFill({ onlyExamplesIfOffline: false }));
  }

  $("#btnAutoFill").addEventListener("click", () => {
    handleAiWordAutoFill({ onlyExamplesIfOffline: true });
  });

  $("#btnBulkAdd").addEventListener("click", () => handleBulkAdd($("#bulkInput").value));
  $("#fileImportCurrentUnit").addEventListener("change", (e) => {
    if (e.target.files[0]) handleStrictJsonImport(e.target.files[0]);
    e.target.value = "";
  });
  $("#btnExportActiveUnit").addEventListener("click", exportActiveUnit);
  const expAllBtn = $("#btnExportAllData");
  if (expAllBtn) expAllBtn.addEventListener("click", exportAllData);
  $("#btnResetAllApp").addEventListener("click", resetAllData);

  // Explorer filters & view toggle (Custom Obsidian Glass Popover Dropdowns)
  function initCustomSelect(selectEl, themeAttr) {
    if (!selectEl || selectEl.dataset.vmEnhanced) return null;
    selectEl.dataset.vmEnhanced = "1";
    selectEl.style.display = "none";

    const wrap = document.createElement("div");
    wrap.className = "vm-select-wrap";
    wrap.setAttribute(themeAttr, selectEl.value);

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "vm-select-trigger";
    const labelSpan = document.createElement("span");
    labelSpan.className = "vm-select-label";
    const chevron = document.createElement("span");
    chevron.className = "vm-select-chevron";
    chevron.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>`;
    trigger.appendChild(labelSpan);
    trigger.appendChild(chevron);

    const menu = document.createElement("div");
    menu.className = "vm-select-menu";

    const syncUI = () => {
      const val = selectEl.value;
      wrap.setAttribute(themeAttr, val);
      const selOpt = selectEl.options[selectEl.selectedIndex];
      labelSpan.textContent = selOpt ? selOpt.textContent : "";
      menu.querySelectorAll(".vm-select-option").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.value === val);
      });
    };

    Array.from(selectEl.options).forEach((opt) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "vm-select-option";
      item.dataset.value = opt.value;
      item.innerHTML = `<span class="vm-opt-text">${opt.textContent}</span><span class="vm-opt-check">✓</span>`;
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        if (selectEl.value !== opt.value) {
          selectEl.value = opt.value;
          selectEl.dispatchEvent(new Event("change", { bubbles: true }));
        }
        syncUI();
        wrap.classList.remove("open");
      });
      menu.appendChild(item);
    });

    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = !wrap.classList.contains("open");
      document.querySelectorAll(".vm-select-wrap.open").forEach((el) => el.classList.remove("open"));
      if (willOpen) wrap.classList.add("open");
    });

    wrap.appendChild(trigger);
    wrap.appendChild(menu);
    selectEl.parentNode.insertBefore(wrap, selectEl.nextSibling);
    syncUI();
    return syncUI;
  }

  if (!document.body.dataset.vmSelectOutside) {
    document.body.dataset.vmSelectOutside = "1";
    document.addEventListener("click", () => {
      document.querySelectorAll(".vm-select-wrap.open").forEach((el) => el.classList.remove("open"));
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.querySelectorAll(".vm-select-wrap.open").forEach((el) => el.classList.remove("open"));
      }
    });
  }

  const filterMasteryEl = $("#filterMastery");
  const syncMasteryUI = initCustomSelect(filterMasteryEl, "data-color");
  if (filterMasteryEl) {
    filterMasteryEl.addEventListener("change", () => {
      if (syncMasteryUI) syncMasteryUI();
      renderExplorer();
    });
  }
  const listScopeFilterEl = $("#listScopeFilter");
  const syncScopeUI = initCustomSelect(listScopeFilterEl, "data-scope");
  if (listScopeFilterEl) {
    listScopeFilterEl.addEventListener("change", () => {
      if (syncScopeUI) syncScopeUI();
      renderExplorer();
    });
  }
  let _searchDebounce = null;
  $("#searchInput").addEventListener("input", () => {
    clearTimeout(_searchDebounce);
    _searchDebounce = setTimeout(renderExplorer, 110);
  });
  $("#btnViewCards").addEventListener("click", () => setExplorerView("cards"));
  $("#btnViewTable").addEventListener("click", () => setExplorerView("table"));

  // Keyboard shortcuts (Seamless English & Arabic support via physical e.code & Arabic fallbacks)
  document.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName) || e.target.isContentEditable) return;

    const code = e.code;
    const key = e.key;

    // Audio Spelling Mode Shortcuts
    if (currentMode === "arena" && activeQuizType === "spelling") {
      // Replay normal audio: Space, KeyR, 'r', 'R', or 'ق'
      if (code === "Space" || key === " " || key === "Spacebar" || code === "KeyR" || key === "r" || key === "R" || key === "ق") {
        e.preventDefault();
        if (spellList[spellIndex]) playSpeech(spellList[spellIndex].word, 0.9);
        return;
      }
      // Slow audio: KeyS, 's', 'S', or 'س'
      if (code === "KeyS" || key === "s" || key === "S" || key === "س") {
        e.preventDefault();
        if (spellList[spellIndex]) playSpeech(spellList[spellIndex].word, 0.6);
        return;
      }
    }

    if (currentMode !== "flashcards") return;

    // Flip card (Space)
    if (code === "Space" || key === " " || key === "Spacebar") {
      e.preventDefault();
      flipFlashcard();
    }
    // Navigate cards (Arrows)
    else if (code === "ArrowRight" || key === "ArrowRight") {
      e.preventDefault();
      navigateCard(1);
    }
    else if (code === "ArrowLeft" || key === "ArrowLeft") {
      e.preventDefault();
      navigateCard(-1);
    }
    // Hard rating (1 / ١)
    else if (code === "Digit1" || code === "Numpad1" || key === "1" || key === "١") {
      e.preventDefault();
      rateFlashcard("hard");
    }
    // Good rating (2 / ٢)
    else if (code === "Digit2" || code === "Numpad2" || key === "2" || key === "٢") {
      e.preventDefault();
      rateFlashcard("good");
    }
    // Easy rating (3 / ٣)
    else if (code === "Digit3" || code === "Numpad3" || key === "3" || key === "٣") {
      e.preventDefault();
      rateFlashcard("easy");
    }
    // Replay normal voice 1.0x (KeyR or r / R or ق)
    else if (code === "KeyR" || key === "r" || key === "R" || key === "ق") {
      e.preventDefault();
      const w = getActiveWords();
      if (w[flashcardIndex]) playSpeech(w[flashcardIndex].word, 1.0);
    }
    // Play slow voice 0.6x (KeyS or s / S or س)
    else if (code === "KeyS" || key === "s" || key === "S" || key === "س") {
      e.preventDefault();
      const w = getActiveWords();
      if (w[flashcardIndex]) playSpeech(w[flashcardIndex].word, 0.6);
    }
  });
}

// ══════════════════════════════════════════════════════════════
//  8. UTILITIES, AUTO-UPDATER & BOOTSTRAP
// ══════════════════════════════════════════════════════════════

const GITHUB_REPO = "George-F-63S/vocabmaster";
const GITHUB_RAW_BASE = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/`;
const UPDATER_PORT = 49555;
const UPDATER_BASE = `http://127.0.0.1:${UPDATER_PORT}/api`;
let appCurrentVersion = "1.5.4";
let appCurrentBuild = 71;

function startUpdaterHeartbeat() {
  if (!IS_DESKTOP_SHELL) return;
  // Ping local C# launcher every 15 seconds to keep it informed the app is open
  setInterval(() => {
    fetch(`${UPDATER_BASE}/heartbeat`, { method: "POST" }).catch(() => {});
  }, 15000);
}

async function fetchCurrentVersion() {
  let fetched = false;
  if (IS_DESKTOP_SHELL) {
    try {
      const res = await fetch(`${UPDATER_BASE}/version`);
      if (res.ok) {
        const data = await res.json();
        if (data) {
          if (data.version) appCurrentVersion = data.version;
          if (data.build) appCurrentBuild = Number(data.build) || appCurrentBuild;
          fetched = true;
        }
      }
    } catch (_) {}
  }
  if (!fetched) {
    try {
      const resLocal = await fetch("./version.json?t=" + Date.now());
      if (resLocal.ok) {
        const data = await resLocal.json();
        if (data.version) appCurrentVersion = data.version;
        if (data.build) appCurrentBuild = Number(data.build) || appCurrentBuild;
      }
    } catch (_) {}
  }
  const pill = $("#sidebarVersionPill");
  if (pill) pill.textContent = `v${appCurrentVersion}`;
  const desc = $("#popoverVersionDesc");
  if (desc) desc.textContent = `Current version: v${appCurrentVersion}`;
}

let latestCachedUpdateData = null;

function setUpdateBadgeNotification(hasUpdate, updateData = null) {
  const btnSide = $("#btnSidebarCheckUpdate");
  const btnGear = $("#btnDataSettingsGear");
  const rowPop = $("#btnCheckUpdatePopover");
  const desc = $("#popoverVersionDesc");
  const verDot = document.querySelector("#sidebarVersionBadge .version-dot");

  // Remove any previous dynamic red dot
  const oldDot = $("#sidebarUpdateRedDot");
  if (oldDot) oldDot.remove();
  const oldGearDot = $("#gearUpdateRedDot");
  if (oldGearDot) oldGearDot.remove();

  if (hasUpdate) {
    latestCachedUpdateData = updateData;
    if (btnSide) {
      btnSide.classList.add("has-update");
      btnSide.style.position = "relative";
      btnSide.style.borderColor = "rgba(239, 68, 68, 0.6)";
      btnSide.style.color = "#f87171";
      btnSide.setAttribute("title", `🚀 تحديث جديد متوفر (${updateData?.latestVersion || ""})! اضغط لتثبيته`);

      // Real DOM dot with inline styles
      const dot = document.createElement("span");
      dot.id = "sidebarUpdateRedDot";
      dot.style.cssText = "position:absolute; top:-3px; right:-3px; width:10px; height:10px; background:#ef4444; border:2px solid #0f172a; border-radius:50%; box-shadow:0 0 10px #ef4444; pointer-events:none; z-index:99; animation: pulseUpdateRedDot 1.8s infinite ease-in-out;";
      btnSide.appendChild(dot);
    }
    if (verDot) {
      verDot.style.background = "#ef4444";
      verDot.style.boxShadow = "0 0 10px rgba(239, 68, 68, 0.9)";
    }
    if (btnGear) {
      btnGear.classList.add("has-update");
      btnGear.style.position = "relative";
      const gearDot = document.createElement("span");
      gearDot.id = "gearUpdateRedDot";
      gearDot.style.cssText = "position:absolute; top:1px; right:1px; width:9px; height:9px; background:#ef4444; border:2px solid #0f172a; border-radius:50%; box-shadow:0 0 10px #ef4444; pointer-events:none; z-index:99;";
      btnGear.appendChild(gearDot);
    }
    if (rowPop) rowPop.classList.add("has-update");
    if (desc && updateData?.latestVersion) {
      desc.innerHTML = `<span style="color:#f87171; font-weight:700;">🚀 New update ready: v${updateData.latestVersion}</span>`;
    }
  } else {
    latestCachedUpdateData = null;
    if (btnSide) {
      btnSide.classList.remove("has-update");
      btnSide.style.borderColor = "";
      btnSide.style.color = "";
      btnSide.setAttribute("title", "Check for updates");
    }
    if (verDot) {
      verDot.style.background = "#10b981";
      verDot.style.boxShadow = "0 0 8px rgba(16, 185, 129, 0.6)";
    }
    if (btnGear) {
      btnGear.classList.remove("has-update");
    }
    if (rowPop) rowPop.classList.remove("has-update");
    if (desc) {
      desc.textContent = `Current version: v${appCurrentVersion}`;
    }
  }
}

function isNewerSemver(remote, current) {
  try {
    const r = (remote || "").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
    const c = (current || "").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(r.length, c.length); i++) {
      const rv = r[i] || 0;
      const cv = c[i] || 0;
      if (rv > cv) return true;
      if (rv < cv) return false;
    }
  } catch (_) {}
  return false;
}

async function checkForUpdates(isManual = false) {
  if (!IS_DESKTOP_SHELL) {
    if (isManual) {
      if ("serviceWorker" in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) {
            await reg.update();
            if (reg.waiting) {
              reg.waiting.postMessage({ type: "SKIP_WAITING" });
              toast("🔄 Updating VocabMaster PWA...", "success");
              setTimeout(() => location.reload(), 500);
              return;
            }
          }
        } catch (_) {}
      }
      toast(`✨ VocabMaster PWA is up to date (v${appCurrentVersion})`, "success");
    }
    return;
  }

  if (isManual) {
    toast("🔍 جاري التحقق من وجود تحديثات على GitHub...", "info");
  }

  let updateData = null;

  // 1. First try checking through local C# launcher if active
  try {
    const res = await fetch(`${UPDATER_BASE}/check-update`);
    if (res.ok) {
      const data = await res.json();
      if (data && !data.error) {
        updateData = data;
      }
    }
  } catch (e) {
    // Local server not running or busy; fallback to direct GitHub check
  }

  // 2. Fallback: Query GitHub directly from browser
  if (!updateData || updateData.offline || updateData.error) {
    try {
      let remoteVer = "1.0.0";
      let remoteBuild = 1;
      let notes = "";
      let date = "";

      try {
        const remoteRes = await fetch(`${GITHUB_RAW_BASE}version.json?_nocache=${Date.now()}`, {
          cache: "no-store",
          headers: { "Pragma": "no-cache", "Cache-Control": "no-cache" }
        });
        if (remoteRes.ok) {
          const remote = await remoteRes.json();
          remoteVer = remote.version || "1.0.0";
          remoteBuild = Number(remote.build) || 1;
          notes = remote.notes || "";
          date = remote.date || "";
        } else {
          throw new Error("Raw fetch failed");
        }
      } catch (_) {
        const relRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest?_nocache=${Date.now()}`, {
          headers: { "Accept": "application/vnd.github.v3+json" }
        });
        if (relRes.ok) {
          const rel = await relRes.json();
          remoteVer = (rel.tag_name || "1.0.0").replace(/^v/i, "");
          notes = rel.body || "";
        } else {
          throw new Error("GitHub unreachable");
        }
      }

      // STRICT: Only update if remote is strictly NEWER! NEVER downgrade!
      const isNewer = isNewerSemver(remoteVer, appCurrentVersion);
      const isHigherBuild = remoteBuild > appCurrentBuild;
      const hasUpdate = (isHigherBuild || isNewer) && !isNewerSemver(appCurrentVersion, remoteVer);

      updateData = {
        hasUpdate: hasUpdate,
        currentVersion: appCurrentVersion,
        latestVersion: remoteVer,
        notes: notes,
        date: date
      };
    } catch (err) {
      if (isManual) {
        toast("⚠️ تعذر الاتصال بـ GitHub. تأكد من اتصال الإنترنت.", "error");
      }
      return;
    }
  }

  if (updateData.hasUpdate) {
    setUpdateBadgeNotification(true, updateData);
    if (isManual) {
      showUpdateModal(updateData);
    } else {
      setTimeout(() => {
        showUpdateModal(updateData);
      }, 1000);
    }
  } else {
    setUpdateBadgeNotification(false);
    if (isManual) {
      toast(`✨ أنت تستخدم أحدث إصدار بالفعل (v${updateData.currentVersion || appCurrentVersion})`, "success");
    }
  }
}

let isApplyingUpdate = false;
let progressPollTimer = null;

function setUpdateProgressUI(percent, statusText, detailsText) {
  const lblPercent = $("#lblUpdatePercent");
  const fill = $("#updateProgressFill");
  const lblStatus = $("#lblUpdateProgressStatus");
  const lblDetails = $("#lblUpdateFileDetails");

  const safePercent = Math.min(100, Math.max(0, Math.round(percent)));
  if (lblPercent) lblPercent.textContent = `${safePercent}%`;
  if (fill) fill.style.width = `${safePercent}%`;
  if (lblStatus && statusText) lblStatus.textContent = statusText;
  if (lblDetails && detailsText) lblDetails.textContent = detailsText;
}

function showUpdateModal(data) {
  const modal = $("#updateModalBackdrop");
  if (!modal) return;

  if (progressPollTimer) {
    clearInterval(progressPollTimer);
    progressPollTimer = null;
  }
  isApplyingUpdate = false;
  const lblCur = $("#lblCurrentVersion");
  const lblLat = $("#lblLatestVersion");
  const lblNotes = $("#lblUpdateNotes");
  const progressBox = $("#updateProgressBox");
  const footer = $("#updateDialogFooter");
  const btnClose = $("#btnCloseUpdateModal");
  const btnConfirm = $("#btnConfirmApplyUpdate");

  if (lblCur) lblCur.textContent = `v${data.currentVersion || appCurrentVersion}`;
  if (lblLat) lblLat.textContent = `v${data.latestVersion || "New"}`;
  if (lblNotes) lblNotes.textContent = data.notes || "تحسينات عامة وإصلاحات وتحديثات جديدة.";

  setUpdateProgressUI(0, "جاري بدء التحديث...", "جاري الاتصال بـ GitHub...");

  if (progressBox) {
    progressBox.classList.add("hidden");
    progressBox.style.display = "none";
  }
  if (footer) {
    footer.classList.remove("hidden");
    footer.style.display = "flex";
  }
  if (btnConfirm) {
    btnConfirm.disabled = false;
    btnConfirm.style.pointerEvents = "";
    btnConfirm.style.opacity = "";
  }
  if (btnClose) btnClose.style.display = "";

  modal.classList.remove("hidden");
}

function hideUpdateModal() {
  if (isApplyingUpdate) return;
  if (progressPollTimer) {
    clearInterval(progressPollTimer);
    progressPollTimer = null;
  }
  const modal = $("#updateModalBackdrop");
  if (modal) modal.classList.add("hidden");
}

async function applyUpdateNow() {
  if (isApplyingUpdate) return;
  isApplyingUpdate = true;

  const btnConfirm = $("#btnConfirmApplyUpdate");
  const progressBox = $("#updateProgressBox");
  const footer = $("#updateDialogFooter");
  const btnClose = $("#btnCloseUpdateModal");

  if (btnConfirm) {
    btnConfirm.disabled = true;
    btnConfirm.style.pointerEvents = "none";
    btnConfirm.style.opacity = "0.5";
  }
  if (footer) {
    footer.classList.add("hidden");
    footer.style.display = "none";
  }
  if (progressBox) {
    progressBox.classList.remove("hidden");
    progressBox.style.display = "flex";
  }
  if (btnClose) btnClose.style.display = "none";

  let simulatedPercent = 10;
  setUpdateProgressUI(simulatedPercent, "⏳ جاري بدء تنزيل ملفات التحديث...", "جاري الاتصال بـ GitHub...");

  // Start polling update progress (with smooth fallback)
  progressPollTimer = setInterval(async () => {
    let gotLiveProgress = false;
    try {
      const res = await fetch(`${UPDATER_BASE}/update-progress?t=${Date.now()}`);
      if (res.ok) {
        const prog = await res.json();
        if (prog && prog.isUpdating) {
          gotLiveProgress = true;
          const detail = prog.file ? `الملف: ${prog.file} (${prog.completed || 0}/${prog.total || 8})` : "جاري تنزيل الملفات...";
          setUpdateProgressUI(prog.percent || 15, prog.status || "جاري التنزيل...", detail);
        }
      }
    } catch (_) {}

    if (!gotLiveProgress) {
      if (simulatedPercent < 88) {
        simulatedPercent += Math.floor(Math.random() * 7) + 5;
        if (simulatedPercent > 88) simulatedPercent = 88;
        setUpdateProgressUI(
          simulatedPercent,
          "⏳ جاري تنزيل ملفات التحديث وتثبيتها...",
          `جاري تنزيل الملفات (${simulatedPercent}%)...`
        );
      }
    }
  }, 220);

  try {
    const res = await fetch(`${UPDATER_BASE}/apply-update`, { method: "POST" });
    if (!res.ok) throw new Error("تعذر الاتصال بمركز التحديثات في البرنامج");
    const data = await res.json();

    if (progressPollTimer) {
      clearInterval(progressPollTimer);
      progressPollTimer = null;
    }

    if (data.success) {
      if (data.restarting) {
        setUpdateProgressUI(
          100,
          "✅ تم اكتمال التحديث وتثبيت الملفات 100%!",
          "🚀 جاري إغلاق التطبيق وإعادة تشغيله تلقائياً بالنسخة الجديدة..."
        );
        toast("🚀 جاري إعادة تشغيل VocabMaster بالنسخة الجديدة...", "success");
      } else {
        setUpdateProgressUI(100, "✅ تم اكتمال التحديث وتثبيت الملفات 100%!", "جاري تحديث واجهة التطبيق...");
        toast("🚀 تم تثبيت التحديث بنجاح (100%)!", "success");
        setTimeout(() => {
          window.location.reload();
        }, 1200);
      }
    } else {
      throw new Error(data.error || "فشل تنزيل ملفات التحديث");
    }
  } catch (err) {
    if (progressPollTimer) {
      clearInterval(progressPollTimer);
      progressPollTimer = null;
    }
    isApplyingUpdate = false;
    if (btnConfirm) {
      btnConfirm.disabled = false;
      btnConfirm.style.pointerEvents = "";
      btnConfirm.style.opacity = "";
    }
    const statusLbl = $("#lblUpdateProgressStatus");
    if (statusLbl) {
      statusLbl.innerHTML = `
        <div style="font-size:0.88rem; line-height:1.6; margin-bottom:12px; color:#cbd5e1;">
          ⚠️ تعذر التحديث التلقائي: ${escapeHTML(err.message)}<br>
          يمكنك المحاولة مجدداً أو تحميل التحديث يدوياً من GitHub:
        </div>
        <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap; margin-top:8px;">
          <button type="button" id="btnRetryUpdate" style="padding:8px 16px; border-radius:10px; background:#38bdf8; color:#0f172a; font-weight:700; border:none; cursor:pointer;">
            🔄 إعادة المحاولة
          </button>
          <a href="https://github.com/${GITHUB_REPO}/releases" target="_blank" style="display:inline-block; padding:8px 16px; border-radius:10px; background:rgba(255,255,255,0.1); color:#fff; font-weight:600; text-decoration:none;">
            ⬇️ GitHub Releases
          </a>
        </div>
      `;
      const btnRetry = $("#btnRetryUpdate");
      if (btnRetry) btnRetry.addEventListener("click", applyUpdateNow);
    }
    toast(`⚠️ ${err.message}`, "error");
    if (footer) {
      footer.classList.remove("hidden");
      footer.style.display = "flex";
    }
    if (btnClose) btnClose.style.display = "";
  }
}

function initUpdaterEvents() {
  const btnSide = $("#btnSidebarCheckUpdate");
  const verBadge = $("#sidebarVersionBadge");

  const triggerUpdateModal = () => {
    if (latestCachedUpdateData && latestCachedUpdateData.hasUpdate) {
      showUpdateModal(latestCachedUpdateData);
    } else {
      checkForUpdates(true);
    }
  };

  if (btnSide) {
    btnSide.addEventListener("click", triggerUpdateModal);
  }

  if (verBadge) {
    verBadge.style.cursor = "pointer";
    verBadge.setAttribute("title", "اضغط للتحقق من التحديثات");
    verBadge.addEventListener("click", triggerUpdateModal);
  }

  const btnPop = $("#btnCheckUpdatePopover");
  if (btnPop) {
    btnPop.addEventListener("click", () => {
      const popover = $("#dataSettingsPopover");
      const btnGear = $("#btnDataSettingsGear");
      if (popover) popover.classList.remove("open");
      if (btnGear) {
        btnGear.classList.remove("active");
        btnGear.setAttribute("aria-expanded", "false");
      }
      if (latestCachedUpdateData && latestCachedUpdateData.hasUpdate) {
        showUpdateModal(latestCachedUpdateData);
      } else {
        checkForUpdates(true);
      }
    });
  }

  const btnConfirm = $("#btnConfirmApplyUpdate");
  if (btnConfirm) btnConfirm.addEventListener("click", applyUpdateNow);

  const btnDismiss = $("#btnDismissUpdate");
  if (btnDismiss) btnDismiss.addEventListener("click", hideUpdateModal);

  const btnClose = $("#btnCloseUpdateModal");
  if (btnClose) btnClose.addEventListener("click", hideUpdateModal);
}

function showGuideModal() {
  const modal = $("#guideModalBackdrop");
  if (modal) modal.classList.remove("hidden");
}

function hideGuideModal() {
  const modal = $("#guideModalBackdrop");
  if (modal) modal.classList.add("hidden");
}

function initGuideEvents() {
  const btnSide = $("#btnSidebarHowToUse");
  if (btnSide) btnSide.addEventListener("click", showGuideModal);

  const btnHeader = $("#btnHeaderHowToUse");
  if (btnHeader) btnHeader.addEventListener("click", showGuideModal);

  const btnPop = $("#btnHowToUsePopover");
  if (btnPop) {
    btnPop.addEventListener("click", () => {
      const popover = $("#dataSettingsPopover");
      const btnGear = $("#btnDataSettingsGear");
      if (popover) popover.classList.remove("open");
      if (btnGear) {
        btnGear.classList.remove("active");
        btnGear.setAttribute("aria-expanded", "false");
      }
      showGuideModal();
    });
  }

  const btnClose = $("#btnCloseGuideModal");
  if (btnClose) btnClose.addEventListener("click", hideGuideModal);

  const btnGotIt = $("#btnGotItGuide");
  if (btnGotIt) btnGotIt.addEventListener("click", hideGuideModal);

  const btnCopyPrompt = $("#btnCopyAiPrompt");
  if (btnCopyPrompt) {
    btnCopyPrompt.addEventListener("click", async () => {
      const promptEl = $("#guideAiPromptText");
      const text = promptEl ? promptEl.textContent.trim() : "";
      if (!text) return;
      let copied = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          copied = true;
        }
      } catch (_) {}
      if (!copied) {
        try {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          copied = document.execCommand("copy");
          document.body.removeChild(ta);
        } catch (_) {}
      }
      if (copied) {
        const label = btnCopyPrompt.querySelector("span");
        const prev = label ? label.textContent : "";
        btnCopyPrompt.classList.add("copied");
        if (label) label.textContent = "تم النسخ ✅";
        toast("✅ تم نسخ الصيغة! ابعتها لأي AI", "success");
        setTimeout(() => {
          btnCopyPrompt.classList.remove("copied");
          if (label && prev) label.textContent = prev;
        }, 2000);
      } else {
        toast("⚠️ حدد النص وانسخه يدوياً (Ctrl+C)", "error");
      }
    });
  }

  const backdrop = $("#guideModalBackdrop");
  if (backdrop) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) hideGuideModal();
    });
  }

  // Close guide modal on Escape (Esc) key
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" || e.key === "Esc" || e.code === "Escape") {
      const modal = $("#guideModalBackdrop");
      if (modal && !modal.classList.contains("hidden")) {
        hideGuideModal();
      }
      const keyModal = $("#geminiKeyModalBackdrop");
      if (keyModal && !keyModal.classList.contains("hidden")) {
        hideGeminiKeyModal();
      }
    }
  });
}

// ══════════════════ GEMINI BYOK AI AUTO-FILL ══════════════════
const GEMINI_KEY_STORAGE = "vocabmaster_gemini_api_key";

function getGeminiApiKey() {
  try {
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || "").trim();
  } catch (_) {
    return "";
  }
}

function setGeminiApiKey(key) {
  try {
    const clean = (key || "").trim();
    if (clean) {
      localStorage.setItem(GEMINI_KEY_STORAGE, clean);
    } else {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
    }
  } catch (_) {}
  updateGeminiKeyStatusUi();
}

function updateGeminiKeyStatusUi() {
  const desc = $("#geminiKeyStatusDesc");
  if (!desc) return;
  const hasKey = Boolean(getGeminiApiKey());
  desc.textContent = hasKey ? "Connected (saved on this device)" : "Personal key for AI Auto-Fill";
}

function showGeminiKeyModal() {
  const modal = $("#geminiKeyModalBackdrop");
  const input = $("#inputGeminiApiKey");
  if (input) {
    input.type = "password";
    input.value = getGeminiApiKey();
  }
  if (modal) modal.classList.remove("hidden");
  setTimeout(() => input && input.focus(), 40);
}

function hideGeminiKeyModal() {
  const modal = $("#geminiKeyModalBackdrop");
  if (modal) modal.classList.add("hidden");
}

function initGeminiKeyEvents() {
  updateGeminiKeyStatusUi();

  const btnPop = $("#btnGeminiKeyPopover");
  if (btnPop) {
    btnPop.addEventListener("click", () => {
      const popover = $("#dataSettingsPopover");
      const btnGear = $("#btnDataSettingsGear");
      if (popover) popover.classList.remove("open");
      if (btnGear) {
        btnGear.classList.remove("active");
        btnGear.setAttribute("aria-expanded", "false");
      }
      showGeminiKeyModal();
    });
  }

  const btnClose = $("#btnCloseGeminiKeyModal");
  if (btnClose) btnClose.addEventListener("click", hideGeminiKeyModal);

  const backdrop = $("#geminiKeyModalBackdrop");
  if (backdrop) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) hideGeminiKeyModal();
    });
  }

  const btnToggle = $("#btnToggleGeminiKeyVis");
  if (btnToggle) {
    btnToggle.addEventListener("click", () => {
      const input = $("#inputGeminiApiKey");
      if (!input) return;
      input.type = input.type === "password" ? "text" : "password";
    });
  }

  const btnSave = $("#btnSaveGeminiKey");
  if (btnSave) {
    btnSave.addEventListener("click", () => {
      const val = ($("#inputGeminiApiKey")?.value || "").trim();
      if (!val) return toast("⚠️ اكتب مفتاح Gemini الأول", "error");
      setGeminiApiKey(val);
      hideGeminiKeyModal();
      toast("✅ تم حفظ مفتاح Gemini على جهازك بأمان!", "success");
    });
  }

  const btnClear = $("#btnClearGeminiKey");
  if (btnClear) {
    btnClear.addEventListener("click", () => {
      setGeminiApiKey("");
      if ($("#inputGeminiApiKey")) $("#inputGeminiApiKey").value = "";
      hideGeminiKeyModal();
      toast("🗑️ تم مسح مفتاح Gemini من الجهاز", "info");
    });
  }

  const linkAiStudio = $("#linkAiStudio");
  if (linkAiStudio) {
    linkAiStudio.addEventListener("click", async (e) => {
      if (!IS_DESKTOP_SHELL) return;
      e.preventDefault();
      const url = "https://aistudio.google.com/";
      let copied = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(url);
          copied = true;
        }
      } catch (_) {}
      toast(
        copied
          ? "📋 تم نسخ رابط Google AI Studio! افتحه في كروم عشان تجيب المفتاح"
          : "افتح aistudio.google.com في كروم عشان تجيب المفتاح",
        "info"
      );
    });
  }
}

async function callGeminiStructuredJson(prompt, responseSchema, apiKey) {
  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: "application/json",
      responseSchema
    }
  };

  const fetchWithTimeout = async (url, options, timeoutMs = 12000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (err) {
      if (err && err.name === "AbortError") {
        const timeoutErr = new Error("انتهت مهلة الاتصال (Timeout)");
        timeoutErr.status = 408;
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  const tryModel = async (modelName) => {
    const cleanModel = modelName.replace(/^models\//, "");
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent`;
    const resp = await fetchWithTimeout(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify(body)
    }, 12000);
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      const msg = errData?.error?.message || `HTTP ${resp.status}`;
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    const data = await resp.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    if (!rawText) throw new Error("Empty response from Gemini");
    return JSON.parse(rawText);
  };

  const candidates = ["gemini-4-hydrogen", "gemini-3.5-flash", "gemini-4-argon", "gemini-3.5-flash-lite"];
  const retryableStatuses = new Set([404, 408, 429, 500, 502, 503, 504]);
  let lastErr = null;
  for (const m of candidates) {
    try {
      return await tryModel(m);
    } catch (err) {
      lastErr = err;
      if (retryableStatuses.has(err?.status)) continue;
      throw err;
    }
  }

  // Fallback: auto-discover an available generateContent model on this API key
  try {
    const listResp = await fetchWithTimeout("https://generativelanguage.googleapis.com/v1beta/models", {
      headers: { "x-goog-api-key": apiKey }
    }, 8000);
    if (listResp.ok) {
      const listData = await listResp.json();
      const usable = (listData.models || []).filter(
        (m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent")
      );
      const preferred =
        usable.find((m) => /hydrogen|flash/i.test(m.name) && !/tts|image|lite/i.test(m.name)) ||
        usable.find((m) => /flash/i.test(m.name) && !/tts|image/i.test(m.name)) ||
        usable[0];
      if (preferred && preferred.name) {
        return await tryModel(preferred.name);
      }
    }
  } catch (_) {}

  throw lastErr || new Error("Gemini request failed");
}

async function fetchWordInfoFromGemini(word, apiKey) {
  const prompt = `You are an accurate English-to-Arabic dictionary assistant for Arab learners.
For the English word or phrase "${word}":
1. Identify its primary Part of Speech from: "Noun", "Verb", "Adjective", "Adverb", "Phrase".
2. Provide a concise, accurate, natural Arabic meaning (just the meaning, no extra explanation).
3. Write one clear, natural everyday English example sentence using "${word}".
4. Provide an accurate, natural Arabic translation of that example sentence.`;

  const schema = {
    type: "OBJECT",
    properties: {
      type: { type: "STRING", enum: ["Noun", "Verb", "Adjective", "Adverb", "Phrase"] },
      meaning: { type: "STRING" },
      example: { type: "STRING" },
      exampleAr: { type: "STRING" }
    },
    required: ["type", "meaning", "example", "exampleAr"]
  };

  const parsed = await callGeminiStructuredJson(prompt, schema, apiKey);
  return {
    type: ["Noun", "Verb", "Adjective", "Adverb", "Phrase"].includes(parsed.type) ? parsed.type : "Noun",
    meaning: String(parsed.meaning || "").trim(),
    example: String(parsed.example || "").trim(),
    exampleAr: String(parsed.exampleAr || "").trim()
  };
}

async function fetchBatchWordsFromGemini(items, apiKey) {
  const allowedTypes = ["Noun", "Verb", "Adjective", "Adverb", "Phrase"];
  const chunkSize = 25;
  const results = [];

  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    const inputLines = chunk
      .map((item, idx) => `${idx + 1}. "${item.word}"${item.meaning ? ` (user Arabic meaning: "${item.meaning}")` : ""}`)
      .join("\n");

    const prompt = `You are an accurate English-to-Arabic dictionary assistant for Arab learners.
For each item below, return a JSON array in the exact same order:
${inputLines}

Rules for each item:
- "word": keep the exact English word/phrase.
- "type": pick the best fit from "Noun", "Verb", "Adjective", "Adverb", "Phrase".
- "meaning": if a user Arabic meaning is provided, keep its intended meaning (you may fix obvious Arabic spelling typos like مهرات -> مهارات); if empty, provide a concise, accurate Arabic meaning.
- "example": write one natural everyday English example sentence using the word/phrase.
- "exampleAr": provide an accurate, natural Arabic translation of that example sentence.`;

    const schema = {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          word: { type: "STRING" },
          type: { type: "STRING", enum: allowedTypes },
          meaning: { type: "STRING" },
          example: { type: "STRING" },
          exampleAr: { type: "STRING" }
        },
        required: ["word", "type", "meaning", "example", "exampleAr"]
      }
    };

    const chunkData = await callGeminiStructuredJson(prompt, schema, apiKey);
    if (!Array.isArray(chunkData)) throw new Error("Invalid batch response");

    chunk.forEach((orig, idx) => {
      const ai = chunkData[idx] || {};
      results.push({
        word: String(orig.word || ai.word || "").trim(),
        type: allowedTypes.includes(ai.type) ? ai.type : "Noun",
        meaning: String(ai.meaning || orig.meaning || "").trim(),
        example: String(ai.example || "").trim(),
        exampleAr: String(ai.exampleAr || "").trim()
      });
    });
  }

  return results;
}

async function handleAiWordAutoFill({ onlyExamplesIfOffline = false } = {}) {
  const w = ($("#inputWord")?.value || "").trim();
  if (!w) return toast("اكتب الكلمة الإنجليزي الأول!", "error");

  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    if (onlyExamplesIfOffline) {
      const t = $("#inputType")?.value || "Noun";
      const f = getSmartFiller(w, t);
      if (!$("#inputExample").value) $("#inputExample").value = f.en;
      if (!$("#inputExampleAr").value) $("#inputExampleAr").value = f.ar;
      return toast("✨ Example generated (ضيف مفتاح Gemini من الإعدادات للترجمة الذكية)", "info");
    }
    toast("🔑 ضيف مفتاح Gemini بتاعك مرة واحدة لتفعيل التعبئة التلقائية!", "info");
    showGeminiKeyModal();
    return;
  }

  const btns = [$("#btnAiWordFill"), $("#btnAutoFill")].filter(Boolean);
  btns.forEach((b) => {
    b.disabled = true;
    b.classList.add("is-loading");
  });

  try {
    const res = await fetchWordInfoFromGemini(w, apiKey);
    const inputTypeEl = $("#inputType");
    if (inputTypeEl) inputTypeEl.value = res.type;
    $$(".pos-pill").forEach((p) => p.classList.toggle("active", p.dataset.pos === res.type));
    if (res.meaning && $("#inputMeaning")) $("#inputMeaning").value = res.meaning;
    if (res.example && $("#inputExample")) $("#inputExample").value = res.example;
    if (res.exampleAr && $("#inputExampleAr")) $("#inputExampleAr").value = res.exampleAr;
    toast("✨ تم تعبئة النوع والمعنى والمثال بـ Gemini!", "success");
  } catch (err) {
    if (err?.status === 400 || err?.status === 401 || err?.status === 403) {
      toast("❌ مفتاح Gemini غير صالح أو منتهي — راجعه من الإعدادات", "error");
    } else if (err?.status === 429) {
      toast("⏳ تم تجاوز الحد المجاني مؤقتاً، جرب بعد شوية", "error");
    } else {
      toast("⚠️ تعذر الاتصال بـ Gemini — تأكد من الإنترنت", "error");
    }
  } finally {
    btns.forEach((b) => {
      b.disabled = false;
      b.classList.remove("is-loading");
    });
  }
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function escapeHTML(str) {
  if (!str) return "";
  const d = document.createElement("div");
  d.textContent = str;
  return d.innerHTML;
}

function toast(msg, type = "info") {
  const c = $("#toastContainer");
  if (!c) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.dir = "auto";
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

function showUndoToast(msg, onUndo, durationMs = 5500) {
  const c = $("#toastContainer");
  if (!c) return;

  // Replace any active undo toast to keep stack clean
  c.querySelectorAll(".toast.undo-toast").forEach((n) => n.remove());

  const el = document.createElement("div");
  el.className = "toast undo-toast";
  el.innerHTML = `
    <div class="undo-toast-row">
      <span class="undo-toast-msg">${escapeHTML(msg)}</span>
      <button type="button" class="toast-undo-btn">Undo ↩</button>
    </div>
    <div class="toast-progress-track">
      <div class="toast-progress-bar"></div>
    </div>
  `;

  c.appendChild(el);
  const bar = el.querySelector(".toast-progress-bar");
  const btn = el.querySelector(".toast-undo-btn");
  let finished = false;

  requestAnimationFrame(() => {
    if (bar) {
      bar.style.transition = `transform ${durationMs}ms linear`;
      bar.style.transform = "scaleX(0)";
    }
  });

  const dismiss = () => {
    if (finished) return;
    finished = true;
    el.classList.add("closing");
    setTimeout(() => el.remove(), 250);
  };

  const timerId = setTimeout(dismiss, durationMs);

  if (btn) {
    btn.addEventListener("click", () => {
      if (finished) return;
      finished = true;
      clearTimeout(timerId);
      el.remove();
      if (typeof onUndo === "function") onUndo();
      toast("↩️ Restored successfully!", "success");
    });
  }
}

function showConfirmModal({ title = "Confirm Delete", sub = "You can undo this action right after", message = "", targetHtml = "", note = "", confirmLabel = "Delete" } = {}) {
  const backdrop = $("#confirmModalBackdrop");
  const titleEl = $("#confirmModalTitle");
  const subEl = $("#confirmModalSub");
  const msgEl = $("#confirmModalMessage");
  const targetEl = $("#confirmModalTarget");
  const noteEl = $("#confirmModalNote");
  const btnAccept = $("#btnAcceptConfirmModal");
  const btnCancel = $("#btnCancelConfirmModal");
  const btnClose = $("#btnCloseConfirmModal");

  if (!backdrop || !btnAccept || !btnCancel) {
    return Promise.resolve(false);
  }

  if (titleEl) titleEl.textContent = title;
  if (subEl) subEl.textContent = sub;
  if (msgEl) msgEl.textContent = message;
  if (targetEl) {
    if (targetHtml) {
      targetEl.innerHTML = targetHtml;
      targetEl.classList.remove("hidden");
    } else {
      targetEl.innerHTML = "";
      targetEl.classList.add("hidden");
    }
  }
  if (noteEl) {
    if (note) {
      noteEl.textContent = note;
      noteEl.classList.remove("hidden");
    } else {
      noteEl.textContent = "";
      noteEl.classList.add("hidden");
    }
  }
  if (btnAccept) btnAccept.textContent = confirmLabel;

  backdrop.classList.remove("hidden");
  setTimeout(() => btnAccept.focus(), 20);

  return new Promise((resolve) => {
    let settled = false;

    const cleanup = (result) => {
      if (settled) return;
      settled = true;
      backdrop.classList.add("hidden");
      btnAccept.removeEventListener("click", onAccept);
      btnCancel.removeEventListener("click", onCancel);
      if (btnClose) btnClose.removeEventListener("click", onCancel);
      backdrop.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKeydown, true);
      resolve(result);
    };

    const onAccept = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onBackdrop = (e) => {
      if (e.target === backdrop) cleanup(false);
    };
    const onKeydown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cleanup(false);
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        if (document.activeElement === btnCancel || document.activeElement === btnClose) {
          cleanup(false);
        } else {
          cleanup(true);
        }
      }
    };

    btnAccept.addEventListener("click", onAccept);
    btnCancel.addEventListener("click", onCancel);
    if (btnClose) btnClose.addEventListener("click", onCancel);
    backdrop.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKeydown, true);
  });
}

// ══════════════════════════════════════════════════════════════
//  9. 3D TILT WITH GLARE & MAGNETIC HOVER MOTION
// ══════════════════════════════════════════════════════════════

function initCard3DTiltAndMagneticHover() {
  const cardScene = $("#cardScene");
  const cardBody = $("#cardBody");
  const glareFront = $("#cardGlareFront");
  const glareBack = $("#cardGlareBack");

  // Mobile Touch Swipe Left/Right on Flashcard to Navigate Cards
  if (cardScene) {
    let swipeStartX = 0;
    let swipeStartY = 0;
    let swipeActive = false;

    cardScene.addEventListener("touchstart", (e) => {
      if (e.touches && e.touches.length === 1) {
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
        swipeActive = true;
      } else {
        swipeActive = false;
      }
    }, { passive: true });

    cardScene.addEventListener("touchend", (e) => {
      if (!swipeActive || !e.changedTouches || !e.changedTouches[0]) return;
      swipeActive = false;
      const dx = e.changedTouches[0].clientX - swipeStartX;
      const dy = Math.abs(e.changedTouches[0].clientY - swipeStartY);
      if (Math.abs(dx) > 55 && dy < 48) {
        if (dx < 0) navigateCard(1);
        else navigateCard(-1);
      }
    }, { passive: true });
  }

  // Only enable cursor 3D hover tilt & magnetic pull on fine-pointer desktop devices
  if (!window.matchMedia || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    return;
  }

  if (cardScene && cardBody) {
    let targetTiltX = 0;
    let targetTiltY = 0;
    let currentTiltX = 0;
    let currentTiltY = 0;
    let currentScale = 1;
    let targetScale = 1;
    let isHovering = false;
    let tiltRafId = null;
    const maxTilt = 4.0; // Smooth, gentle tilt angle

    function animateTilt() {
      const ease = isHovering ? 0.22 : 0.14;
      currentTiltX += (targetTiltX - currentTiltX) * ease;
      currentTiltY += (targetTiltY - currentTiltY) * ease;
      currentScale += (targetScale - currentScale) * ease;

      if (!isHovering && Math.abs(currentTiltX) < 0.05 && Math.abs(currentTiltY) < 0.05 && Math.abs(currentScale - 1) < 0.005) {
        currentTiltX = 0;
        currentTiltY = 0;
        currentScale = 1;
        cardBody.style.transform = isCardFlipped ? "rotateY(180deg)" : "rotateY(0deg)";
        tiltRafId = null;
        return;
      }

      const sScale = currentScale.toFixed(3);

      // Flip Compatibility Math:
      // When back face is facing user (isCardFlipped = true), rotateY(180 - currentTiltY) preserves natural cursor tilt
      if (isCardFlipped) {
        cardBody.style.transform = `rotateX(${currentTiltX.toFixed(2)}deg) rotateY(${(180 - currentTiltY).toFixed(2)}deg) scale3d(${sScale}, ${sScale}, 1)`;
      } else {
        cardBody.style.transform = `rotateX(${currentTiltX.toFixed(2)}deg) rotateY(${currentTiltY.toFixed(2)}deg) scale3d(${sScale}, ${sScale}, 1)`;
      }

      tiltRafId = requestAnimationFrame(animateTilt);
    }

    // Edge activation curve ("تبقا من عند الاطراف"):
    // Inner 32% center zone stays completely flat and steady.
    // Progressively tilts as cursor approaches the edges/perimeter.
    function getEdgeResponse(normVal) {
      const abs = Math.abs(normVal);
      const sign = Math.sign(normVal);
      const deadzone = 0.32;
      if (abs <= deadzone) return 0;
      const t = (abs - deadzone) / (1 - deadzone);
      return sign * (t * t); // Smooth quadratic curve towards edges
    }

    cardScene.addEventListener("mousemove", (e) => {
      const rect = cardScene.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      const normX = (mouseX / rect.width) * 2 - 1; // -1 to +1
      const normY = (mouseY / rect.height) * 2 - 1; // -1 to +1

      // Edge-based activation
      const edgeX = getEdgeResponse(normX);
      const edgeY = getEdgeResponse(normY);

      targetTiltX = -edgeY * maxTilt;
      targetTiltY = edgeX * maxTilt;
      targetScale = 1;

      const glarePercentX = Math.max(0, Math.min(100, (mouseX / rect.width) * 100));
      const glarePercentY = Math.max(0, Math.min(100, (mouseY / rect.height) * 100));

      if (glareFront) {
        glareFront.style.setProperty("--glare-x", `${glarePercentX.toFixed(1)}%`);
        glareFront.style.setProperty("--glare-y", `${glarePercentY.toFixed(1)}%`);
      }
      if (glareBack) {
        glareBack.style.setProperty("--glare-x", `${(100 - glarePercentX).toFixed(1)}%`);
        glareBack.style.setProperty("--glare-y", `${glarePercentY.toFixed(1)}%`);
      }

      if (!isHovering) {
        isHovering = true;
        cardBody.style.transition = "none";
        if (!tiltRafId) tiltRafId = requestAnimationFrame(animateTilt);
      }
    });

    cardScene.addEventListener("mouseleave", () => {
      isHovering = false;
      targetTiltX = 0;
      targetTiltY = 0;
      targetScale = 1;
      cardBody.style.transition = "none";
      if (!tiltRafId) tiltRafId = requestAnimationFrame(animateTilt);
    });

    cardScene.addEventListener("mouseenter", () => {
      isHovering = true;
      cardBody.style.transition = "none";
      targetScale = 1;
      if (!tiltRafId) tiltRafId = requestAnimationFrame(animateTilt);
    });
  }

  // Subtle magnetic cursor pull for key interactive buttons outside the card
  const magneticSelectors = [
    "#btnHard",
    "#btnGood",
    "#btnEasy",
    "#btnPocketLoop",
    "#btnAutoAudio",
    "#btnPrev",
    "#btnNext",
    "#btnAddPartToUnit",
    "#btnRenameActiveUnit",
    "#btnClearActiveUnitWords",
    "#btnDeleteActiveUnit"
  ];

  magneticSelectors.forEach((sel) => {
    const btn = $(sel);
    if (!btn) return;

    btn.classList.add("magnetic-btn");
    let magRaf = null;
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let isHovered = false;
    const maxPull = 5; // max 5px pull

    function updateMag() {
      const damping = isHovered ? 0.25 : 0.2;
      curX += (targetX - curX) * damping;
      curY += (targetY - curY) * damping;

      if (!isHovered && Math.abs(curX) < 0.08 && Math.abs(curY) < 0.08) {
        curX = 0;
        curY = 0;
        btn.style.transform = "";
        magRaf = null;
        return;
      }

      btn.style.transform = `translate3d(${curX.toFixed(2)}px, ${curY.toFixed(2)}px, 0)`;
      magRaf = requestAnimationFrame(updateMag);
    }

    btn.addEventListener("mousemove", (e) => {
      const rect = btn.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;

      const relX = Math.max(-1, Math.min(1, (e.clientX - centerX) / (rect.width / 2)));
      const relY = Math.max(-1, Math.min(1, (e.clientY - centerY) / (rect.height / 2)));

      targetX = relX * maxPull;
      targetY = relY * maxPull;

      if (!isHovered) {
        isHovered = true;
        if (!magRaf) magRaf = requestAnimationFrame(updateMag);
      }
    });

    btn.addEventListener("mouseleave", () => {
      isHovered = false;
      targetX = 0;
      targetY = 0;
      if (!magRaf) magRaf = requestAnimationFrame(updateMag);
    });
  });
}

/* ══════════════════════════════════════════════════════════════════════
   INTERACTIVE CYBERPUNK NEON LAMP (FOCUS MODE / LIGHTS OUT)
   ══════════════════════════════════════════════════════════════════════ */
function initCyberLampFocusMode() {
  const lamp = document.getElementById("cyberLampFixture");
  if (!lamp) return;

  const STORAGE_KEY = "vocabmaster_lamp_state";

  // Persistent focus state ('on' | 'off')
  let currentState = localStorage.getItem(STORAGE_KEY) || "on";
  applyLampState(currentState, false);

  function applyLampState(state) {
    currentState = state;
    try {
      localStorage.setItem(STORAGE_KEY, state);
    } catch (e) {}

    if (state === "off") {
      document.body.classList.add("lights-out");
      lamp.classList.add("lamp-off");
      lamp.setAttribute("aria-label", "Lights are OFF (Focus Mode). Click or press Alt+L to turn ON.");
      lamp.setAttribute("title", "Turn Lights ON (Alt+L)");
    } else {
      document.body.classList.remove("lights-out");
      lamp.classList.remove("lamp-off");
      lamp.setAttribute("aria-label", "Lights are ON. Click or press Alt+L to enter Focus Mode.");
      lamp.setAttribute("title", "Lights Out / Focus Mode (Alt+L)");
    }
  }

  function toggleLamp() {
    lamp.classList.remove("pulling");
    lamp.classList.remove("spring-back");
    requestAnimationFrame(() => {
      lamp.classList.add("spring-back");
      const nextState = currentState === "on" ? "off" : "on";
      applyLampState(nextState);
    });

    setTimeout(() => {
      lamp.classList.remove("spring-back");
    }, 500);
  }

  // Unified Pointer Events for mouse + touch pull-cord physics (prevents mobile double-toggle)
  const hanger = document.getElementById("lampHanger");
  let isPulling = false;
  let activePointerId = null;
  let pullStartY = 0;

  lamp.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    isPulling = true;
    activePointerId = e.pointerId;
    pullStartY = e.clientY;
    lamp.classList.remove("spring-back");
    lamp.classList.add("pulling");
    try { lamp.setPointerCapture(e.pointerId); } catch (_) {}
  });

  lamp.addEventListener("pointermove", (e) => {
    if (!isPulling || e.pointerId !== activePointerId || !hanger) return;
    const dy = Math.max(0, Math.min(24, e.clientY - pullStartY));
    if (dy > 4) {
      hanger.style.transition = "none";
      hanger.style.transform = `translate3d(0, ${Math.max(14, dy)}px, 0)`;
    }
  });

  function finishLampPull(e) {
    if (!isPulling) return;
    if (e && activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
    isPulling = false;
    activePointerId = null;
    if (hanger) {
      hanger.style.transition = "";
      hanger.style.transform = "";
    }
    toggleLamp();
  }

  lamp.addEventListener("pointerup", finishLampPull);
  lamp.addEventListener("pointercancel", () => {
    isPulling = false;
    activePointerId = null;
    lamp.classList.remove("pulling");
    if (hanger) {
      hanger.style.transition = "";
      hanger.style.transform = "";
    }
  });

  // Keyboard accessibility on lamp element focus
  lamp.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      lamp.classList.add("pulling");
      setTimeout(() => {
        toggleLamp();
      }, 90);
    }
  });

  // Global focus shortcut: Alt+L (or Ctrl+L)
  document.addEventListener("keydown", (e) => {
    const isAltL = e.altKey && (e.code === "KeyL" || e.key === "l" || e.key === "L" || e.key === "م");
    const isCtrlL = e.ctrlKey && !e.shiftKey && (e.code === "KeyL" || e.key === "l" || e.key === "L" || e.key === "م");

    if (isAltL || isCtrlL) {
      e.preventDefault();
      lamp.classList.add("pulling");
      setTimeout(() => {
        toggleLamp();
      }, 90);
    }
  });
}

/* ══════════════════════════════════════════════════════════════════════
   PROGRESSIVE WEB APP (OFFLINE SERVICE WORKER & INSTALL PROMPT)
   ══════════════════════════════════════════════════════════════════════ */
function initPWA() {
  if (IS_DESKTOP_SHELL) return;

  // 1. Register Offline Service Worker
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("./sw.js", { scope: "./" })
      .then((reg) => {
        // Automatically check for service worker update periodically so all clients refresh
        setInterval(() => {
          try { reg.update(); } catch (_) {}
        }, 30000);

        reg.addEventListener("updatefound", () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener("statechange", () => {
            if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
              newWorker.postMessage({ type: "SKIP_WAITING" });
            }
          });
        });
      })
      .catch((err) => {
        console.warn("SW registration skipped:", err);
      });

    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (refreshing) return;
      refreshing = true;
      location.reload();
    });
  }

  // 2. Install Prompt ("Add to Home Screen") for Android/Chrome & iOS Safari
  const btnInstall = document.getElementById("btnPwaInstall");
  if (!btnInstall) return;

  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (isStandalone) {
    btnInstall.classList.add("hidden");
    return;
  }

  let deferredPrompt = null;

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    btnInstall.classList.remove("hidden");
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    btnInstall.classList.add("hidden");
    toast("📱 VocabMaster installed to Home Screen!", "success");
  });

  // Show gentle iOS Safari install helper if running on iOS Safari outside standalone mode
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  if (isIOS) {
    btnInstall.classList.remove("hidden");
  }

  btnInstall.addEventListener("click", async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      deferredPrompt = null;
      if (choice && choice.outcome === "accepted") {
        btnInstall.classList.add("hidden");
      }
      closeMobileSidebar();
    } else if (isIOS) {
      closeMobileSidebar();
      toast("📲 On iPhone/iPad: tap Share (⎋) then 'Add to Home Screen'", "info");
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".logo-avatar, .brand-logo-img").forEach((el) => {
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    el.addEventListener("dragstart", (e) => e.preventDefault());
  });
  loadState();
  bindAllEvents();
  initUpdaterEvents();
  initGuideEvents();
  initGeminiKeyEvents();
  initCard3DTiltAndMagneticHover();
  initCyberLampFocusMode();
  initPWA();
  startUpdaterHeartbeat();
  fetchCurrentVersion();
  renderUnitsToolbar();
  switchAppMode("flashcards");
  renderStudySliceBar();

  // Check for updates in background on startup (desktop only)
  if (IS_DESKTOP_SHELL) {
    setTimeout(() => {
      checkForUpdates(false);
    }, 800);
    setInterval(() => {
      checkForUpdates(false);
    }, 60000);
  }
});