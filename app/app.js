/* ============================================================
   RemFlash — vanilla JS. No frameworks, no dependencies.
   State lives in localStorage; UI is re-rendered per view.
   ============================================================ */

"use strict";

/* ---------- Helpers ---------- */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const esc = (s) => {
  const d = document.createElement("div");
  d.textContent = s;
  return d.innerHTML;
};

const escAttr = (s) => esc(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const DAY = 86400000;
const MIN = 60000;

const fmtDate = (iso) =>
  new Date(iso + "T12:00:00").toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/* Exams: subject + date, with pages and individual cards assigned to them */

const getExam = (id) => state.exams.find((e) => e.id === id);

function examCards(exam) {
  return state.cards.filter(
    (c) => exam.pageIds.includes(c.nodeId) || exam.cardIds.includes(c.id)
  );
}

function cardExams(card) {
  return state.exams.filter(
    (e) => e.pageIds.includes(card.nodeId) || e.cardIds.includes(card.id)
  );
}

function cardExamTs(card) {
  const ends = cardExams(card)
    .map((e) => new Date(e.date + "T23:59:59").getTime())
    .filter((t) => t > Date.now());
  return ends.length ? Math.min(...ends) : Infinity;
}

function examInfo(exam) {
  const end = new Date(exam.date + "T23:59:59").getTime();
  const cards = examCards(exam);
  const learned = cards.filter((c) => c.reps > 0).length;
  const fresh = cards.filter(isNew).length;
  const daysLeft = Math.max(0, Math.ceil((end - Date.now()) / DAY));
  return {
    end,
    daysLeft,
    learned,
    total: cards.length,
    fresh,
    needPerDay: daysLeft > 0 ? Math.ceil(fresh / daysLeft) : fresh,
    passed: end < Date.now(),
  };
}

function fmtInterval(ms) {
  if (ms < MIN) return "<1m";
  const m = ms / MIN;
  if (m < 60) return `${Math.round(m)}m`;
  const h = m / 60;
  if (h < 24) return `${Math.round(h)}h`;
  const d = h / 24;
  if (d < 31) return d < 10 ? `${d.toFixed(1)}d` : `${Math.round(d)}d`;
  return `${(d / 30.4).toFixed(1)}mo`;
}

/* ---------- State ---------- */

const STORAGE_KEY = "remflash.v1";

/* localStorage is blocked in some mobile contexts: opening index.html straight
   from a device folder (file manager hands Chrome a content:// URL) makes any
   storage access throw a SecurityError — which used to kill the whole app at
   startup.  Probe once; if it fails, run on an in-memory store and tell the
   user how to get persistence back. */
let storagePersistent = true;
const store = (() => {
  try {
    const probe = "__flashy_probe__";
    localStorage.setItem(probe, "1");
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    storagePersistent = false;
    const mem = new Map();
    return {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    };
  }
})();

/* phones/tablets: the sidebar is a drawer — close it after navigating */
function closeMobileNav() {
  document.body.classList.remove("nav-open");
}

let state = load();
let view = { name: "home", nodeId: null };
let session = null; // active review session
let viewHistory = []; // previous views, for the ← back buttons

function sameView(a, b) {
  return a.name === b.name && a.nodeId === b.nodeId && a.examId === b.examId;
}

function setView(v) {
  if (sameView(v, view)) return;
  viewHistory.push({ ...view });
  view = v;
}

function goBack() {
  const prev = viewHistory.pop();
  view = prev && !sameView(prev, view) ? prev : { name: "home", nodeId: null };
  render();
}

function backBtnHtml() {
  return `<button class="back-btn" id="btn-back" aria-label="Back">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"
         stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/>
    </svg>
  </button>`;
}

function bindBack(main) {
  const b = $("#btn-back", main);
  if (b) b.onclick = goBack;
}

function defaults() {
  return {
    theme: "dark",
    typeAnswer: false,
    answerCheck: "exact", /* "exact" | "smart" (offline fuzzy checker) */
    remBothWays: true,
    nodes: [],
    cards: [],
    archive: [], /* learning-data memory for deleted cards (see cardKey) */
    exams: [],
    streak: 0,
    lastStudyDay: null,
    pomo: pomoDefaults(),
    autoBackup: { enabled: false, seconds: 600 },
    log: [],
  };
}

function load() {
  try {
    const raw = store.getItem(STORAGE_KEY);
    const s = raw ? { ...defaults(), ...JSON.parse(raw) } : seed();
    migrate(s);
    return s;
  } catch {
    return seed();
  }
}

/* Older versions had flat decks; even older ones stored the exam date on each deck. */
function migrate(s) {
  s.exams = s.exams || [];
  s.log = Array.isArray(s.log) ? s.log : [];
  s.nodes = s.nodes || [];
  if (s.decks?.length) {
    for (const d of s.decks) {
      s.nodes.push({
        id: d.id,
        parentId: null,
        type: "page",
        name: d.name,
        createdAt: d.createdAt ?? Date.now(),
        ...(d.typeAnswer !== undefined ? { typeAnswer: d.typeAnswer } : {}),
      });
      if (d.examDate) {
        s.exams.push({
          id: uid(),
          subject: d.name,
          date: d.examDate,
          pageIds: [d.id],
          cardIds: [],
        });
        delete d.examDate;
      }
    }
  }
  s.pomo = { ...pomoDefaults(), ...(s.pomo || {}) };
  if (!s.pomo.history || typeof s.pomo.history !== "object") s.pomo.history = {};
  const ab = s.autoBackup || {};
  s.autoBackup = {
    enabled: !!ab.enabled,
    seconds: autoBackupClamp(ab.seconds ?? (ab.minutes ? ab.minutes * 60 : 600)),
  };
  delete s.decks;
  for (const c of s.cards) {
    if (c.deckId !== undefined) {
      c.nodeId = c.deckId;
      delete c.deckId;
    }
  }
  for (const e of s.exams) {
    if (e.deckIds !== undefined) {
      e.pageIds = e.deckIds;
      delete e.deckIds;
    }
    e.pageIds = e.pageIds || [];
    e.cardIds = e.cardIds || [];
  }
  /* give every sibling group a stable manual order (folders first, then pages) */
  const byParent = new Map();
  for (const n of s.nodes) {
    const key = n.parentId ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(n);
  }
  for (const group of byParent.values()) {
    if (group.every((n) => n.order !== undefined)) continue;
    group.sort((a, b) =>
      a.type === b.type
        ? a.name.localeCompare(b.name)
        : a.type === "folder"
          ? -1
          : 1
    );
    group.forEach((n, i) => {
      n.order = i;
    });
  }

  /* pages are wiki documents now: synthesize the document from existing cards once */
  const cardLine = (c) => {
    if (c.type === "cloze") return `- ${c.front}`;
    if (String(c.back).includes("\n")) {
      return `- ${c.front} >>\n${String(c.back).split("\n").map((l) => `  - ${l}`).join("\n")}`;
    }
    return `- ${c.front} >> ${c.back}`;
  };
  for (const n of s.nodes) {
    if (n.type !== "page" || typeof n.content === "string") continue;
    const cs = s.cards.filter((c) => c.nodeId === n.id);
    n.content = cs.length ? `${cs.map(cardLine).join("\n")}\n` : "";
  }
}

function save() {
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* quota exceeded or blocked storage — never take the app down */
  }
}

function seed() {
  const s = defaults();
  const page = { id: uid(), parentId: null, type: "page", name: "Welcome", createdAt: Date.now(), order: 1 };
  s.nodes.push(page);
  const folder = {
    id: uid(),
    parentId: null,
    type: "folder",
    name: "Example folder",
    createdAt: Date.now(),
    order: 0,
  };
  const demo = {
    id: uid(),
    parentId: folder.id,
    type: "page",
    name: "Example page",
    createdAt: Date.now(),
  };
  s.nodes.push(folder, demo);
  const mk = (nodeId, front, back) => ({
    id: uid(),
    nodeId,
    type: "basic",
    front,
    back,
    clozeIndex: 0,
    ease: 2.5,
    interval: 0,
    due: 0,
    reps: 0,
    lapses: 0,
  });
  s.cards.push(
    mk(
      page.id,
      "How do you create a card?",
      "Open a page and click “Add card”. Cloze cards wrap text in `backticks`."
    ),
    mk(
      page.id,
      "Want to type your answers?",
      "Enable ⌨ Type answers — globally in the sidebar, per page, or per card."
    ),
    mk(
      page.id,
      "RemFlash schedules reviews using {{spaced repetition}}.",
      "spaced repetition"
    ),
    mk(page.id, "Keyboard: flip the card", "Space or Enter"),
    mk(
      page.id,
      "Keyboard: grade your answer",
      "1 Again · 2 Hard · 3 Good · 4 Easy"
    ),
    mk(
      demo.id,
      "How is the library organized?",
      "Like a wiki — folders contain folders and pages, pages contain cards."
    ),
    mk(
      demo.id,
      "Studying a folder reviews…",
      "…all cards in every page inside it, at any depth."
    )
  );
  return s;
}

/* ---------- Theme ---------- */

function setTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  $$(".theme-switch button").forEach((b) =>
    b.classList.toggle("active", b.dataset.themeOpt === theme)
  );
  save();
}

/* ---------- Model ---------- */

const getNode = (id) => state.nodes.find((n) => n.id === id);

/* Children of a node (or the library root), in their manual order */
function childNodes(parentId) {
  return state.nodes
    .filter((n) => (n.parentId ?? null) === (parentId ?? null))
    .sort((a, b) => {
      if (a.order !== undefined && b.order !== undefined && a.order !== b.order)
        return a.order - b.order;
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

const nodeCards = (pageId) => state.cards.filter((c) => c.nodeId === pageId);

/* All pages below a folder, at any depth (excluding the folder itself) */
function descendantPages(nodeId) {
  const out = [];
  const walk = (id) => {
    for (const n of state.nodes.filter((x) => x.parentId === id)) {
      if (n.type === "page") out.push(n);
      else walk(n.id);
    }
  };
  walk(nodeId);
  return out;
}

/* Every card reachable from a node: its own cards (page) or all nested pages' cards (folder) */
function subtreeCards(nodeId) {
  const node = getNode(nodeId);
  if (!node) return [];
  return node.type === "page"
    ? nodeCards(nodeId)
    : descendantPages(nodeId).flatMap((p) => nodeCards(p.id));
}

const subtreeDue = (nodeId) =>
  subtreeCards(nodeId).filter((c) => isDue(c) || isNew(c)).length;

function nodePath(node) {
  const parts = [];
  let cur = node;
  while (cur) {
    parts.unshift(cur);
    cur = getNode(cur.parentId) ?? null;
  }
  return parts;
}

const pathLabel = (nodeId) => {
  const n = getNode(nodeId);
  return n ? nodePath(n).map((x) => x.name).join(" / ") : "";
};

const nodeHasExam = (nodeId) => {
  const node = getNode(nodeId);
  if (!node) return false;
  const pageIds = node.type === "page" ? [nodeId] : descendantPages(nodeId).map((p) => p.id);
  return state.exams.some((e) => pageIds.some((id) => e.pageIds.includes(id)));
};

function isDescendantId(ancestorId, id) {
  let cur = getNode(id);
  while (cur) {
    if (cur.parentId === ancestorId) return true;
    cur = getNode(cur.parentId);
  }
  return false;
}

/* Drag & drop: reparent a node into a folder (parentId) or to the top level (null) */
function moveNode(id, parentId) {
  const node = getNode(id);
  if (!node) return;
  const target = parentId ? getNode(parentId) : null;
  if (parentId && (!target || target.type !== "folder")) return;
  if (id === parentId || (parentId && isDescendantId(id, parentId))) {
    toast("A folder can't be moved into itself");
    return;
  }
  if ((node.parentId ?? null) === (parentId ?? null)) return;
  node.parentId = parentId || null;
  if (target) target.collapsed = false;
  const siblings = childNodes(parentId).filter((n) => n.id !== id);
  node.order = siblings.length ? Math.max(...siblings.map((n) => n.order ?? 0)) + 1 : 0;
  save();
  render();
}

/* Drag & drop: place a node directly above or below another node (same level) */
function moveNodeRelative(id, targetId, position) {
  const node = getNode(id);
  const target = getNode(targetId);
  if (!node || !target || id === targetId) return;
  if (isDescendantId(id, targetId)) {
    toast("A folder can't be moved into itself");
    return;
  }
  const parentId = target.parentId ?? null;
  node.parentId = parentId;
  const siblings = childNodes(parentId).filter((n) => n.id !== id);
  const idx = siblings.findIndex((n) => n.id === targetId);
  if (idx === -1) {
    save();
    render();
    return;
  }
  const prev = siblings[idx - 1];
  const next = siblings[idx + 1];
  node.order =
    position === "before"
      ? prev
        ? (prev.order + target.order) / 2
        : target.order - 1
      : next
        ? (target.order + next.order) / 2
        : target.order + 1;
  save();
  render();
}

/* Dropping on this element's own empty space moves the node to the top level */
function attachRootDrop(el, targetId = null) {
  if (el.dataset.rootDrop) return;
  el.dataset.rootDrop = "1";
  const onRootSpace = (t) => !(t && t.closest && t.closest(".tree-row"));
  el.addEventListener("dragover", (e) => {
    if (!onRootSpace(e.target)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    el.classList.add("drop-root");
  });
  el.addEventListener("dragleave", (e) => {
    if (onRootSpace(e.target)) el.classList.remove("drop-root");
  });
  el.addEventListener("drop", (e) => {
    if (!onRootSpace(e.target)) return;
    e.preventDefault();
    el.classList.remove("drop-root");
    moveNode(e.dataTransfer.getData("text/plain"), targetId);
  });
}

/* Type-answer resolution: card override > page override > global default */
function typeAnswerFor(card) {
  if (card.typeAnswer !== undefined) return card.typeAnswer;
  const page = getCardPage(card);
  if (page && page.typeAnswer !== undefined) return page.typeAnswer;
  return !!state.typeAnswer;
}

const isDue = (c) => c.reps > 0 && c.due <= Date.now();
const isNew = (c) => c.reps === 0;

function cardStatus(c) {
  if (isNew(c)) return { label: "New", cls: "new" };
  if (isDue(c)) return { label: "Due", cls: "due" };
  return { label: `in ${fmtInterval(c.due - Date.now())}`, cls: "later" };
}

/* SM-2 inspired scheduler. grade: 0 again, 1 hard, 2 good, 3 easy */
function schedule(card, grade) {
  let ease = card.ease ?? 2.5;
  let interval = card.interval ?? 0;

  if (grade === 0) {
    ease = Math.max(1.3, ease - 0.2);
    interval = 0;
  } else if (grade === 1) {
    ease = Math.max(1.3, ease - 0.15);
    interval = interval > 0 ? interval * 1.2 : 0.5;
  } else if (grade === 2) {
    interval = interval > 0 ? interval * ease : 1;
  } else {
    ease = Math.min(3, ease + 0.15);
    interval = interval > 0 ? interval * ease * 1.3 : 3;
  }

  return {
    ease,
    interval,
    due: grade === 0 ? Date.now() + MIN : Date.now() + interval * DAY,
  };
}

function updateStreak() {
  const today = new Date().toDateString();
  const yesterday = new Date(Date.now() - DAY).toDateString();
  if (state.lastStudyDay === today) return;
  state.streak = state.lastStudyDay === yesterday ? state.streak + 1 : 1;
  state.lastStudyDay = today;
}

/* ---------- Cloze ---------- */

/* Cloze deletions are marked with backticks (a character that almost never
   appears in normal writing): `the answer`. The old {{double braces}} syntax
   keeps working for decks created before the change. */
const CLOZE_RE = /\{\{(.+?)\}\}|`([^`]+)`/g;

function clozeParts(text) {
  return [...text.matchAll(CLOZE_RE)].map((m) => (m[1] ?? m[2]).trim());
}

function renderSide(text, revealIdx = -1) {
  let i = 0;
  const html = esc(text)
    .replace(CLOZE_RE, (_, a, b) => {
      const inner = a ?? b;
      const idx = i++;
      if (idx === revealIdx) {
        return `<span class="cloze">${esc(inner.trim())}</span>`;
      }
      return '<span class="cloze">[…]</span>';
    })
    .replace(/\n/g, "<br>");
  return sideMediaHtml(html);
}

/* ---------- Multiline answers ----------
   A card back may hold several answer items separated by newlines
   ("1. Paris\n2. Lyon", "\u2713 correct\nwrong", one per line). */

const ITEM_PREFIX_RE = /^\s*(?:\u2713\s*)?(?:\d+[.)]\s*|[-*\u2022]\s+)?/;

function backItems(card) {
  return String(card.back || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

function stripItemPrefix(s) {
  return s.replace(ITEM_PREFIX_RE, "").trim();
}

function backAnswerHtml(card) {
  const items = backItems(card);
  if (items.length < 2) return renderSide(card.back);
  const mc = items.some((s) => /^\u2713/.test(s));
  const numbered = items.every((s) => /^\d+[.)]\s/.test(s));
  const tag = mc || !numbered ? "ul" : "ol";
  const lis = items
    .map((s) => {
      const ok = /^\u2713/.test(s);
      const text = stripItemPrefix(s);
      return `<li${ok ? ' class="correct"' : ""}>${renderSide(text)}</li>`;
    })
    .join("");
  return `<${tag} class="answer-list${mc ? " mc" : ""}">${lis}</${tag}>`;
}

/* ---------- Router / render ---------- */

let renderedView = null;
let docSelHandler = null; /* selectionchange wiring of the current editor toolbar */

function render() {
  const viewChanged = !renderedView || !sameView(renderedView, view);
  /* a debounced editor save may still be pending - settle it BEFORE this
     render replaces the page view, so no keystroke is ever lost and the
     save never fires against a view that no longer exists */
  if (viewChanged && typeof window.__docFlush === "function") {
    try { window.__docFlush(); } catch {}
  }
  renderSidebar();
  const main = $("#main");
  if (view.name === "home") renderHome(main);
  else if (view.name === "library") renderLibrary(main);
  else if (view.name === "node") renderNode(main, view.nodeId);
  else if (view.name === "exam") renderExam(main, view.examId);
  else if (view.name === "exams") renderExams(main);
  else if (view.name === "stats") renderStats(main);
  else if (view.name === "review") renderReview(main);
  if (viewChanged) main.scrollTop = 0;
  Promise.resolve(hydrateMedia(main)).catch(() => {});
  pomoSync();
  renderedView = { ...view };
}

/* RemNote-like folder colors: a curated palette cycled per sibling group,
   seeded by the parent so different branches start at different shades */
const FOLDER_PALETTE = [
  "#e5484d",
  "#f76b15",
  "#ffb224",
  "#30a46c",
  "#12a594",
  "#0091ff",
  "#6e56cf",
  "#d6409f",
];

function hashStr(s) {
  let h = 0;
  const t = String(s ?? "");
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0;
  return h;
}

function folderColorFor(node) {
  const siblings = childNodes(node.parentId).filter((n) => n.type === "folder");
  const idx = Math.max(0, siblings.findIndex((n) => n.id === node.id));
  const base = hashStr(node.parentId ?? "root") % FOLDER_PALETTE.length;
  return FOLDER_PALETTE[(base + idx) % FOLDER_PALETTE.length];
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (v) =>
    Math.max(0, Math.min(255, Math.round(amt >= 0 ? v + (255 - v) * amt : v * (1 + amt))));
  const r = mix((n >> 16) & 255);
  const g = mix((n >> 8) & 255);
  const b = mix(n & 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

let folderGradSeq = 0;

const FOLDER_TAB = "M2.8 6.1a2.3 2.3 0 0 1 2.3-2.3h3.9c.62 0 1.21.25 1.65.68l1.32 1.32h6.83a2.3 2.3 0 0 1 2.3 2.3v10.5a2.3 2.3 0 0 1-2.3 2.3H5.1a2.3 2.3 0 0 1-2.3-2.3Z";
const FOLDER_FLAP = "M2.8 9.6a2.3 2.3 0 0 1 2.3-2.3h13.8a2.3 2.3 0 0 1 2.3 2.3v9a2.3 2.3 0 0 1-2.3 2.3H5.1a2.3 2.3 0 0 1-2.3-2.3Z";

/* 3D folder icon: rounded back panel with the tab peeking out behind a soft
   gradient front flap. Sized in em so it scales with its surroundings. */
function folderIconHtml(node, color) {
  const c = color || folderColorFor(node);
  const gid = `folder-grad-${++folderGradSeq}`;
  return `<svg class="folder-icon" viewBox="0 0 24 24" aria-hidden="true" style="color:${c}">
    <defs>
      <linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${shade(c, 0.22)}"/>
        <stop offset="0.5" stop-color="${c}"/>
        <stop offset="1" stop-color="${shade(c, -0.1)}"/>
      </linearGradient>
    </defs>
    <path fill="${shade(c, -0.28)}" d="${FOLDER_TAB}"/>
    <path fill="url(#${gid})" d="${FOLDER_FLAP}"/>
  </svg>`;
}

/* Flat folder glyph for buttons (no palette node context needed) */
function folderGlyphHtml(color = "#ffb224") {
  return `<svg class="folder-icon" viewBox="0 0 24 24" aria-hidden="true" style="color:${color}">
    <path fill="${shade(color, -0.28)}" d="${FOLDER_TAB}"/>
    <path fill="${shade(color, 0.1)}" d="${FOLDER_FLAP}"/>
  </svg>`;
}

/* Theme-aware page icon: light sheet with folded corner and text lines.
   Uses --page-sheet/--page-fold so it stays a bright paper sheet in dark mode. */
function pageIconHtml() {
  return `<svg class="page-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="var(--page-sheet)" stroke="var(--page-fold)" stroke-width="1.1"
        stroke-linejoin="round"
        d="M6.2 2.8h7.3l4.9 4.9v12.3a1.9 1.9 0 0 1-1.9 1.9H6.2a1.9 1.9 0 0 1-1.9-1.9V4.7a1.9 1.9 0 0 1 1.9-1.9Z"/>
    <path fill="var(--page-fold)" opacity="0.6" d="M13.5 2.8v3.9a1 1 0 0 0 1 1h3.9Z"/>
    <rect fill="var(--page-fold)" opacity="0.55" x="7" y="11" width="8" height="1.4" rx="0.7"/>
    <rect fill="var(--page-fold)" opacity="0.35" x="7" y="14.2" width="5.6" height="1.4" rx="0.7"/>
  </svg>`;
}

/* Stroke-style action icons. They share the 24-viewBox line style of the
   backup rail so the whole app reads as one family; Import mirrors the
   backup/export icon's arrow direction (restore points down, import up). */
function strokeIcon(paths) {
  return `<svg class="btn-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
const icoImport = () =>
  strokeIcon(`<path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
    <path d="M12 15V4" />
    <path d="m8 8 4-4 4 4" />`);
const icoCalendar = () =>
  strokeIcon(`<rect x="3.5" y="5" width="17" height="15.5" rx="2.2" />
    <path d="M8 3.2v3.6M16 3.2v3.6M3.5 10h17" />`);
const icoPlay = () =>
  strokeIcon(`<path d="M8.2 5.9v12.2c0 .8.9 1.3 1.6.9l9.6-6.1a1.05 1.05 0 0 0 0-1.8L9.8 5a1.05 1.05 0 0 0-1.6.9Z" />`);
const icoRedo = () =>
  strokeIcon(`<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" />`);
const icoLibrary = () =>
  strokeIcon(`<path d="M4.5 4.5h3v13h-3z" />
    <path d="M10 4.5h3v13h-3z" />
    <path d="m15.4 5.3 2.9-.8 3.4 12.7-2.9.8z" />
    <path d="M3.5 20.5h17" />`);
const icoStats = () =>
  strokeIcon(`<path d="M5.5 20v-7" /><path d="M12 20v-11.5" /><path d="M18.5 20V4.5" />`);

function setAllFolders(collapsed) {
  for (const n of state.nodes) if (n.type === "folder") n.collapsed = collapsed;
  save();
  render();
}

/* Shared tree renderer for the sidebar and the Library page */
function buildTree(container, opts = {}) {
  container.innerHTML = "";
  const addRows = (parentId, depth) => {
    for (const node of childNodes(parentId)) {
      const isFolder = node.type === "folder";
      if (opts.filter && !opts.filter.has(node.id)) continue;
      const n = subtreeDue(node.id);
      const row = document.createElement("button");
      row.className =
        "tree-row" + (view.nodeId === node.id && view.name !== "review" ? " active" : "");
      row.style.paddingLeft = `${0.65 + depth * 0.85}rem`;
      row.dataset.nodeId = node.id;
      row.dataset.folder = isFolder ? "1" : "0";
      row.innerHTML = `
        <span class="twist ${isFolder ? (node.collapsed ? "closed" : "open") : "leaf"}" ${
        isFolder ? 'data-twist="1" aria-label="Toggle folder"' : ""
      }>
          ${
            isFolder
              ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 6l6 6-6 6"/>
              </svg>`
              : ""
          }
        </span>
        <span class="name">${
          isFolder ? folderIconHtml(node) : pageIconHtml()
        } ${esc(node.name)}${
        nodeHasExam(node.id) ? ` ${icoCalendar()}` : ""
      }</span>
        <span class="badge ${n ? "" : "zero"}">${n}</span>`;
      row.onclick = (e) => {
        if (e.target.closest("[data-twist]")) {
          node.collapsed = !node.collapsed;
          save();
          render();
          return;
        }
        closeMobileNav();
        setView({ name: "node", nodeId: node.id });
        render();
      };
      if (opts.dnd) {
        row.draggable = true;
        row.addEventListener("dragstart", (e) => {
          e.dataTransfer.setData("text/plain", node.id);
          e.dataTransfer.effectAllowed = "move";
          row.classList.add("dragging");
        });
        row.addEventListener("dragend", () => {
          row.classList.remove("dragging");
          $$(".drop-target, .drop-above, .drop-below").forEach((el) =>
            el.classList.remove("drop-target", "drop-above", "drop-below")
          );
        });
        /* top/bottom edge (or a page row) reorders; a folder's middle nests inside */
        const dropZone = (e) => {
          const r = row.getBoundingClientRect();
          if (isFolder) {
            const third = r.height / 3;
            if (e.clientY < r.top + third) return "before";
            if (e.clientY > r.bottom - third) return "after";
            return "inside";
          }
          return e.clientY < r.top + r.height / 2 ? "before" : "after";
        };
        const clearDropHints = () =>
          row.classList.remove("drop-target", "drop-above", "drop-below");
        row.addEventListener("dragover", (e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const z = dropZone(e);
          row.classList.toggle("drop-target", z === "inside");
          row.classList.toggle("drop-above", z === "before");
          row.classList.toggle("drop-below", z === "after");
        });
        row.addEventListener("dragleave", clearDropHints);
        row.addEventListener("drop", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const z = dropZone(e);
          clearDropHints();
          const id = e.dataTransfer.getData("text/plain");
          if (z === "inside") moveNode(id, node.id);
          else moveNodeRelative(id, node.id, z);
        });
        /* touchscreens have no drag events — long-press a row, then drag it */
        const td = { timer: null, active: false, ghost: null, x: 0, y: 0, target: null, zone: null };
        const tdClearHints = () => {
          $$(".drop-target, .drop-above, .drop-below").forEach((el) =>
            el.classList.remove("drop-target", "drop-above", "drop-below")
          );
        };
        const tdCleanup = () => {
          if (td.ghost) { td.ghost.remove(); td.ghost = null; }
          row.classList.remove("dragging");
          tdClearHints();
        };
        row.addEventListener(
          "touchstart",
          (e) => {
            if (e.touches.length !== 1) return;
            const t = e.touches[0];
            td.x = t.clientX;
            td.y = t.clientY;
            td.target = null;
            td.zone = null;
            td.timer = setTimeout(() => {
              td.active = true;
              td.ghost = row.cloneNode(true);
              td.ghost.classList.add("touch-ghost");
              td.ghost.classList.remove("drop-target", "drop-above", "drop-below");
              document.body.appendChild(td.ghost);
              td.ghost.style.left = `${td.x}px`;
              td.ghost.style.top = `${td.y}px`;
              row.classList.add("dragging");
              if (typeof navigator.vibrate === "function") navigator.vibrate(10);
            }, 240);
          },
          { passive: true }
        );
        row.addEventListener(
          "touchmove",
          (e) => {
            const t = e.touches[0];
            if (!td.active) {
              /* moved before the long-press fired: it's a scroll, not a drag */
              if (Math.hypot(t.clientX - td.x, t.clientY - td.y) > 10) clearTimeout(td.timer);
              return;
            }
            e.preventDefault();
            td.ghost.style.left = `${t.clientX}px`;
            td.ghost.style.top = `${t.clientY}px`;
            const hit = document.elementFromPoint(t.clientX, t.clientY);
            const target = hit ? hit.closest(".tree-row:not(.touch-ghost)") : null;
            tdClearHints();
            td.target = null;
            td.zone = null;
            if (!target || target === row) return;
            const r = target.getBoundingClientRect();
            const tf = target.dataset.folder === "1";
            let z;
            if (tf) {
              const third = r.height / 3;
              z =
                t.clientY < r.top + third
                  ? "before"
                  : t.clientY > r.bottom - third
                    ? "after"
                    : "inside";
            } else {
              z = t.clientY < r.top + r.height / 2 ? "before" : "after";
            }
            target.classList.toggle("drop-target", z === "inside");
            target.classList.toggle("drop-above", z === "before");
            target.classList.toggle("drop-below", z === "after");
            td.target = target;
            td.zone = z;
          },
          { passive: false }
        );
        row.addEventListener("touchend", (e) => {
          clearTimeout(td.timer);
          if (!td.active) return; /* plain tap — let the click through */
          e.preventDefault();
          const { target, zone } = td;
          td.active = false;
          tdCleanup();
          if (!target || !zone) return;
          if (zone === "inside") moveNode(node.id, target.dataset.nodeId);
          else moveNodeRelative(node.id, target.dataset.nodeId, zone);
        });
        row.addEventListener("touchcancel", () => {
          clearTimeout(td.timer);
          td.active = false;
          tdCleanup();
        });
      }
      container.appendChild(row);
      if (isFolder && (!node.collapsed || opts.filter)) addRows(node.id, depth + 1);
    }
  };
  addRows(opts.rootId ?? null, 0);
}

/* Search helper shared by Home and Library: returns the set of node ids whose
   name matches the query plus all their ancestors (so matches stay visible in
   the tree), or null when the query is empty. */
function filterMatchSet(q) {
  const t = String(q || "").trim().toLowerCase();
  if (!t) return null;
  const byParent = new Map();
  for (const n of state.nodes) {
    const k = n.parentId ?? "";
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(n);
  }
  const keep = new Set();
  const walk = (id) => {
    let hit = false;
    for (const n of byParent.get(id ?? "") || []) {
      if (walk(n.id) || n.name.toLowerCase().includes(t)) {
        keep.add(n.id);
        hit = true;
      }
    }
    return hit;
  };
  walk(null);
  return keep;
}

/* search boxes remember what you typed across re-renders AND reloads, so a
   search started in the library is still there when you come back */
let libQuery = store.getItem("remflash.q.lib") || "";
let homeQuery = store.getItem("remflash.q.home") || "";
let statsQuery = store.getItem("remflash.q.stats") || "";
let examPickQuery = "";

const SEARCH_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>`;

/* every search field lives behind a magnifying glass: the field opens on
   click (and stays open while it holds a query) to keep the headers clean */
function searchBoxHtml(boxId, inputId, placeholder, value) {
  const open = String(value || "").trim() ? " open" : "";
  return `<div class="search-box${open}" id="${boxId}">
    <button type="button" class="search-toggle" aria-label="Search" title="Search">${SEARCH_SVG}</button>
    <input class="search-input" id="${inputId}" type="search" placeholder="${placeholder}" autocomplete="off" value="${esc(value)}" />
  </div>`;
}

document.addEventListener("click", (e) => {
  const t = e.target.closest?.(".search-toggle");
  if (!t) return;
  const box = t.closest(".search-box");
  if (!box) return;
  box.classList.add("open");
  const inp = box.querySelector(".search-input");
  if (inp) inp.focus();
});
document.addEventListener("focusin", (e) => {
  const box = e.target.closest?.(".search-box");
  if (box) box.classList.add("open");
});
document.addEventListener("focusout", (e) => {
  const box = e.target.closest?.(".search-box");
  if (!box) return;
  setTimeout(() => {
    const inp = box.querySelector(".search-input");
    if (!inp || !inp.isConnected) return;
    if (box.contains(document.activeElement)) return;
    if (!String(inp.value || "").trim()) box.classList.remove("open");
  }, 140);
});

function renderSidebar() {
  buildTree($("#node-list"), { dnd: true });
  $$(".nav [data-nav]").forEach((b) =>
    b.classList.toggle("active", b.dataset.nav === view.name)
  );
}

/* ---------- Home ---------- */

function renderHome(main) {
  const due = state.cards.filter(isDue).length;
  const fresh = state.cards.filter(isNew).length;
  const total = state.cards.length;
  const allStudied = total > 0 && due + fresh === 0;
  const title = greeting();
  const exams = state.exams
    .map((e) => ({ exam: e, info: examInfo(e) }))
    .filter((x) => !x.info.passed)
    .sort((a, b) => a.info.end - b.info.end);
  const bits = [`${total.toLocaleString()} card${total === 1 ? "" : "s"}`];
  if (allStudied) bits.push("all caught up");
  else bits.push(`${due} due`, `${fresh} new`);
  if (exams.length)
    bits.push(`${exams.length} upcoming exam${exams.length === 1 ? "" : "s"}`);
  const subtitle = bits.join(" \u00b7 ");
  const next = exams[0];

  main.innerHTML = `
    <div class="view">
      <div class="view-header">
        <div>
          <h1>${title}</h1>
          <p class="subtitle">${subtitle}</p>
        </div>
        <div class="actions">
          <button class="btn btn-ghost" id="btn-import">${icoImport()} Import</button>
          <button class="btn btn-ghost" id="btn-new-exam">${icoCalendar()} New exam</button>
          <button class="btn btn-primary" id="btn-study-all" ${
            allStudied || due + fresh ? "" : "disabled"
          }>
            ${allStudied ? `${icoRedo()} Study again (${total})` : `${icoPlay()} Study all (${due + fresh})`}
          </button>
        </div>
      </div>

      <div class="chips">
        <span class="chip chip-again">${due} due</span>
        <span class="chip chip-easy">${fresh} new</span>
        ${state.streak ? `<span class="chip chip-hard">${state.streak}-day streak \ud83d\udd25</span>` : ""}
      </div>

      <div class="study-prefs">
        <button class="global-type pref-type ${state.typeAnswer ? "toggled" : ""}" id="btn-global-type"
                title="Global default for typing answers \u2014 decks and single cards can override it">
          <span class="pref-dot" aria-hidden="true"></span>
          \u2328 Type answers: ${state.typeAnswer ? "On" : "Off"}
        </button>
        <button class="global-type pref-smart ${smartCheckOn() ? "toggled" : ""}" id="btn-global-smart"
                title="Intelligent check for typed answers: forgives typos, word order and filler words. Runs 100% offline \u2014 no cloud, no AI model.">
          <span class="pref-dot" aria-hidden="true"></span>
          \u2713 Smart check: ${smartCheckOn() ? "On" : "Off"}
        </button>
      </div>

      ${
        next
          ? `<div class="exam-banner">
        <div class="exam-banner-info">
          <strong>${esc(next.exam.subject)}</strong>
          <p>Exam in ${next.info.daysLeft} day${next.info.daysLeft === 1 ? "" : "s"} \u00b7
            ${next.info.learned} of ${next.info.total} cards learned${
              next.info.fresh ? ` \u00b7 ~${next.info.needPerDay} new/day` : " \u00b7 all learned"
            }</p>
        </div>
        <button class="btn btn-primary" id="btn-exam-prep">Start exam prep</button>
      </div>`
          : ""
      }

      ${
        exams.length > 1
          ? `<div class="row-header"><h2>More exams</h2></div>
      <div class="exam-list">
        ${exams
          .slice(1)
          .map(({ exam, info }) => {
            const pct = info.total
              ? Math.round((info.learned / info.total) * 100)
              : 0;
            return `
          <button class="exam-chip" data-exam="${exam.id}">
            <span class="name">${icoCalendar()} ${esc(exam.subject)} \u2014 ${fmtDate(exam.date)} \u00b7 in ${
              info.daysLeft
            } day${info.daysLeft === 1 ? "" : "s"}</span>
            <span class="meta">${info.learned}/${info.total} learned${
              info.fresh ? ` \u00b7 ~${info.needPerDay} new/day` : " \u00b7 all learned"
            }</span>
            <div class="progress"><div class="progress-bar" style="width:${pct}%"></div></div>
          </button>`;
          })
          .join("")}
      </div>`
          : ""
      }

      <div class="row-header"><h2>Library</h2></div>
      ${searchBoxHtml("sb-home", "home-search", "Search your library\u2026", homeQuery)}
      <div class="deck-grid" id="node-grid"></div>
    </div>`;

  $$(".exam-chip", main).forEach((el) => {
    el.onclick = () => {
      setView({ name: "exam", examId: el.dataset.exam });
      render();
    };
  });
  if (next) {
    $("#btn-exam-prep", main).onclick = () => {
      setView({ name: "exam", examId: next.exam.id });
      render();
    };
  }
  $("#btn-import", main).onclick = importDialog;
  $("#btn-new-exam", main).onclick = () => examDialog();
  $("#btn-global-type", main).onclick = () => {
    state.typeAnswer = !state.typeAnswer;
    save();
    render();
    toast(state.typeAnswer ? "Type answers on by default" : "Type answers off by default");
  };
  $("#btn-global-smart", main).onclick = () => {
    state.answerCheck = smartCheckOn() ? "exact" : "smart";
    save();
    render();
    toast(
      smartCheckOn()
        ? "Smart check on \u2014 typos, word order and filler words are forgiven"
        : "Smart check off \u2014 answers must match exactly"
    );
  };

  const grid = $("#node-grid", main);
  const fillGrid = (q) => {
    const t = String(q || "").trim().toLowerCase();
    const matches = t
      ? state.nodes.filter((n) => n.name.toLowerCase().includes(t))
      : childNodes(null);
    grid.innerHTML = "";
    if (!matches.length) {
      grid.innerHTML = t
        ? `<div class="empty">Nothing matches \u201c${esc(q.trim())}\u201d.</div>`
        : `<div class="empty">Your library is empty.<br>Create a page to start adding cards.</div>`;
    }
    for (const node of matches) {
      const isFolder = node.type === "folder";
      const n = subtreeDue(node.id);
      const count = isFolder
        ? subtreeCards(node.id).length
        : nodeCards(node.id).length;
      const pct = count ? Math.round(((count - n) / count) * 100) : 0;
      const action = n ? "Study" : "Study again";
      const where = t && node.parentId ? `${esc(pathLabel(node.parentId))} \u00b7 ` : "";
      const el = document.createElement("button");
      el.className = "deck-card";
      el.innerHTML = `
      <span class="name">${isFolder ? folderIconHtml(node) : pageIconHtml()} ${esc(node.name)}</span>
      <span class="meta">${where}${isFolder
        ? `${descendantPages(node.id).length} page${descendantPages(node.id).length === 1 ? "" : "s"} \u00b7 `
        : ""}${count} card${count === 1 ? "" : "s"} \u00b7
        ${n ? `<strong>${n} to study</strong>` : "all caught up \ud83c\udf89"}</span>
      <div class="progress"><div class="progress-bar" style="width:${pct}%"></div></div>
      <span class="study-action">${action}</span>`;
      el.onclick = () => {
        setView({ name: "node", nodeId: node.id });
        render();
      };
      grid.appendChild(el);
    }
  };
  fillGrid(homeQuery);
  $("#home-search", main).oninput = (e) => {
    homeQuery = e.target.value;
    store.setItem("remflash.q.home", homeQuery);
    fillGrid(homeQuery);
  };

  $("#btn-study-all", main).onclick = () => {
    const cs = state.cards;
    startSession(null, cs.length > 0 && !cs.some((c) => isDue(c) || isNew(c)));
  };
}

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Burning the midnight oil 🌙";
  if (h < 12) return "Good morning ☀️";
  if (h < 18) return "Good afternoon 👋";
  return "Good evening 🌆";
}

/* ---------- Library page ---------- */

function renderLibrary(main) {
  const pages = state.nodes.filter((n) => n.type === "page").length;
  main.innerHTML = `
    ${backBtnHtml()}
    <div class="view">
      <div class="view-header">
        <div>
          <h1>${icoLibrary()} Library</h1>
          <p class="subtitle">${pages} page${pages === 1 ? "" : "s"} · ${
    state.cards.length
  } card${state.cards.length === 1 ? "" : "s"} · drag rows to organize</p>
        </div>
        <div class="actions">
          <button class="btn btn-ghost" id="btn-lib-expand" title="Expand all folders">Expand all</button>
          <button class="btn btn-ghost" id="btn-lib-collapse" title="Collapse all folders">Collapse all</button>
          <button class="btn btn-ghost" id="btn-import">${icoImport()} Import</button>
          <button class="btn btn-ghost" id="btn-add-folder">${folderGlyphHtml()} Folder</button>
          <button class="btn btn-ghost" id="btn-add-page">${pageIconHtml()} Page</button>
        </div>
      </div>
      <p class="subtitle" style="margin-bottom:0.75rem;">
        Drag onto the middle of a folder to nest inside it, onto its top or bottom
        edge (or another page) to reorder, or onto the empty space below to move
        back to the top level.
      </p>
      ${searchBoxHtml("sb-lib", "lib-search", "Search folders and pages\u2026", libQuery)}
      <div class="lib-tree" id="lib-tree"></div>
    </div>`;

  bindBack(main);
  const search = $("#lib-search", main);
  const tree = $("#lib-tree", main);
  const redrawTree = () => {
    buildTree(tree, { dnd: true, filter: filterMatchSet(libQuery) });
    attachRootDrop(tree);
    if (!tree.querySelector(".tree-row")) {
      const t = libQuery.trim();
      tree.innerHTML = t
        ? `<div class="empty">Nothing matches \u201c${esc(t)}\u201d.</div>`
        : `
      <div class="empty">Nothing here yet.<br>
        Create a folder or a page, or import your RemNote export.</div>`;
    }
  };
  redrawTree();
  search.oninput = () => {
    libQuery = search.value;
    store.setItem("remflash.q.lib", libQuery);
    redrawTree();
  };
  $("#btn-lib-expand", main).onclick = () => setAllFolders(false);
  $("#btn-lib-collapse", main).onclick = () => setAllFolders(true);
  $("#btn-add-folder", main).onclick = () => newNodeDialog("folder");
  $("#btn-add-page", main).onclick = () => newNodeDialog("page");
  $("#btn-import", main).onclick = importDialog;
}

/* ---------- Node view (folders & pages) ---------- */

function crumbsHtml(node) {
  const path = nodePath(node);
  const parts = [`<button class="crumb" data-crumb="">Home</button>`];
  path.forEach((n, i) => {
    parts.push(`<span class="crumb-sep">/</span>`);
    parts.push(
      i < path.length - 1
        ? `<button class="crumb" data-crumb="${n.id}">${esc(n.name)}</button>`
        : `<span class="crumb current">${esc(n.name)}</span>`
    );
  });
  return `<nav class="crumbs" aria-label="Breadcrumb">${parts.join("")}</nav>`;
}

function bindCrumbs(main) {
  $$(".crumb[data-crumb]", main).forEach((el) => {
    el.onclick = () => {
      setView(
        el.dataset.crumb
          ? { name: "node", nodeId: el.dataset.crumb }
          : { name: "home", nodeId: null }
      );
      render();
    };
  });
}

function appendNodeCard(grid, node) {
  const isFolder = node.type === "folder";
  const count = isFolder
    ? subtreeCards(node.id).length
    : nodeCards(node.id).length;
  const pages = isFolder ? descendantPages(node.id).length : 0;
  const n = subtreeDue(node.id);
  const el = document.createElement("button");
  el.className = "deck-card";
  el.innerHTML = `
    <span class="name">${isFolder ? folderIconHtml(node) : pageIconHtml()} ${esc(node.name)}</span>
    <span class="meta">${isFolder
      ? `${pages} page${pages === 1 ? "" : "s"} \u00b7 `
      : ""}${count} card${count === 1 ? "" : "s"} \u00b7
      ${n ? `<strong>${n} to study</strong>` : "all caught up 🎉"}</span>`;
  el.onclick = () => {
    setView({ name: "node", nodeId: node.id });
    render();
  };
  grid.appendChild(el);
}

function renderNode(main, nodeId) {
  const node = getNode(nodeId);
  if (!node) {
    view = { name: "home", nodeId: null };
    return render();
  }
  if (node.type === "folder") renderFolder(main, node);
  else renderPage(main, node);
}

function renderFolder(main, folder) {
  const pages = descendantPages(folder.id);
  const cards = subtreeCards(folder.id);
  const n = cards.filter((c) => isDue(c) || isNew(c)).length;
  const allStudied = cards.length > 0 && n === 0;
  const kids = childNodes(folder.id);

  main.innerHTML = `
    ${backBtnHtml()}
    <div class="view">
      ${crumbsHtml(folder)}
      <div class="view-header">
        <div>
          <h1>${folderIconHtml(folder)} ${esc(folder.name)}</h1>
          <p class="subtitle">${pages.length} page${pages.length === 1 ? "" : "s"} \u00b7
            ${cards.length} card${cards.length === 1 ? "" : "s"} \u00b7
            ${allStudied ? "all studied" : `${n} to study`}</p>
        </div>
        <div class="actions">
          <button class="btn btn-primary" id="btn-study" ${
            cards.length ? "" : "disabled"
          }>${allStudied ? `${icoRedo()} Study again (${cards.length})` : `${icoPlay()} Study (${n})`}</button>
          <button class="btn btn-ghost" id="btn-folder-expand" title="Expand all folders">Expand all</button>
          <button class="btn btn-ghost" id="btn-folder-collapse" title="Collapse all folders">Collapse all</button>
          <button class="btn btn-ghost" id="btn-add-page">${pageIconHtml()} Page</button>
          <button class="btn btn-ghost" id="btn-add-folder">${folderGlyphHtml()} Folder</button>
          <button class="btn btn-ghost" id="btn-rename">Rename</button>
          <button class="btn btn-danger" id="btn-delete-node">Delete</button>
        </div>
      </div>

      <div class="lib-tree" id="folder-tree"></div>
    </div>`;

  bindBack(main);
  bindCrumbs(main);

  const tree = $("#folder-tree", main);
  buildTree(tree, { dnd: true, rootId: folder.id });
  attachRootDrop(tree, folder.id);
  if (!kids.length) {
    tree.innerHTML = `<div class="empty">This folder is empty.<br>Add a page or a subfolder to organize your cards.</div>`;
  }

  $("#btn-folder-expand", main).onclick = () => setAllFolders(false);
  $("#btn-folder-collapse", main).onclick = () => setAllFolders(true);
  $("#btn-study", main).onclick = () => {
    const cs = subtreeCards(folder.id);
    startSession(folder.id, cs.length > 0 && !cs.some((c) => isDue(c) || isNew(c)));
  };
  $("#btn-add-page", main).onclick = () => newNodeDialog("page", folder.id);
  $("#btn-add-folder", main).onclick = () => newNodeDialog("folder", folder.id);
  $("#btn-rename", main).onclick = () => renameNodeDialog(folder);
  $("#btn-delete-node", main).onclick = () => deleteNodeDialog(folder);
}

/* ---------- Wiki page editor ----------
   Pages are documents: Markdown by default, with raw HTML (including CSS and
   JavaScript) auto-detected and rendered in a sandboxed frame. Flashcards are
   derived from the document: a "Q >> A" line is a basic card, {{cloze}} spans
   create cloze cards. Editing the document keeps the scheduling of matching
   cards. */

function docSplitBlocks(text) {
  const lines = String(text || "").split("\n");
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*(\S*)\s*$/);
    if (fence) {
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      blocks.push({ kind: "code", lang: fence[1].toLowerCase(), text: buf.join("\n") });
      continue;
    }
    if (/^\s*<[a-zA-Z!]/.test(line)) {
      const first = (line.match(/<([a-zA-Z][a-zA-Z0-9-]*)/) || [])[1];
      const closeRe = first ? new RegExp(`</\\s*${first}\\s*>`) : null;
      const buf = [line];
      i++;
      let closed = !first || closeRe.test(line);
      while (i < lines.length && !closed) {
        buf.push(lines[i]);
        if (closeRe.test(lines[i])) closed = true;
        i++;
      }
      blocks.push({ kind: "html", text: buf.join("\n") });
      continue;
    }
    const buf = [];
    while (
      i < lines.length &&
      !/^\s*```/.test(lines[i]) &&
      !/^\s*<[a-zA-Z!]/.test(lines[i])
    ) {
      buf.push(lines[i]);
      i++;
    }
    if (buf.length) blocks.push({ kind: "md", text: buf.join("\n") });
  }
  return blocks;
}

function docFrameTheme() {
  if (state.theme === "light") return { bg: "#ffffff", fg: "#1c1e26" };
  if (state.theme === "paper") return { bg: "#f7efdd", fg: "#3a3226" };
  return { bg: "#1b1f27", fg: "#e9ebf1" };
}

function docFrameDoc(body) {
  const t = docFrameTheme();
  return (
    `<!DOCTYPE html><html><head><meta charset="utf-8"><style>` +
    `body{font-family:system-ui,sans-serif;background:${t.bg};color:${t.fg};` +
    `margin:12px;font-size:14px;line-height:1.5}</style></head><body>${body}</body></html>`
  );
}

function docFrameAttr(body) {
  return docFrameDoc(body).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function mdInline(s) {
  let out = esc(s);
  /* backticks are cloze deletions now — CLOZE_RE below highlights them */
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  out = out.replace(
    /!\[([^\]]*)\]\(media:([A-Za-z0-9_-]+)\)/g,
    (_m, name, id) =>
      `<span class="doc-media" contenteditable="false" data-media="${escAttr(id)}" data-name="${escAttr(name)}"></span>`
  );
  out = out.replace(
    /!\[([^\]]*)\]\((https?:[^)\s]+)\)/g,
    '<img class="doc-img" src="$2" alt="$1" />'
  );
  out = out.replace(
    /\[([^\]]+)\]\((https?:[^)\s]+|#[^)\s]*)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  out = out.replace(CLOZE_RE, '<span class="cloze">$1</span>');
  return out;
}

/* inline markdown for an editor block; a paragraph that IS a bare link to a
   known provider (YouTube, SoundCloud, ...) renders as an embed */
function docInnerHtml(raw, bt) {
  const inner = mdInline(docInnerOf(raw, bt));
  if (bt === "p") {
    const bare = inner.trim();
    if (/^https?:\/\/\S+$/.test(bare)) {
      const emb = mediaEmbedSrc(bare);
      if (emb && emb.kind === "iframe")
        return `<span class="doc-embed" contenteditable="false" data-embed="${escAttr(emb.src)}"></span>`;
    }
  }
  return inner;
}

function mdBlocks(text) {
  const lines = text.split("\n");
  const out = [];
  let p = [];
  const flushP = () => {
    if (p.length) out.push(`<p>${p.map(mdInline).join("<br>")}</p>`);
    p = [];
  };
  for (const line of lines) {
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      flushP();
      const lvl = h[1].length + 1; /* # is h2: the page title is the h1 */
      out.push(`<h${lvl}>${mdInline(h[2])}</h${lvl}>`);
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushP();
      out.push('<hr class="doc-hr" />');
      continue;
    }
    const ul = line.match(/^(\s*)[-*]\s+(.*)$/);
    if (ul) {
      flushP();
      out.push(
        `<div class="doc-li" style="padding-left:${Math.min(8, ul[1].length / 2) + 0.6}em">${mdInline(ul[2])}</div>`
      );
      continue;
    }
    const ol = line.match(/^(\s*)\d+[.)]\s+(.*)$/);
    if (ol) {
      flushP();
      out.push(
        `<div class="doc-li doc-oli" style="padding-left:${Math.min(8, ol[1].length / 2) + 0.6}em">${mdInline(ol[2])}</div>`
      );
      continue;
    }
    const q = line.match(/^\s*>\s?(.*)$/);
    if (q) {
      flushP();
      out.push(`<blockquote class="doc-quote">${mdInline(q[1])}</blockquote>`);
      continue;
    }
    p.push(line);
  }
  flushP();
  return out.join("\n");
}

function renderDoc(text) {
  const parts = [];
  for (const b of docSplitBlocks(text)) {
    if (b.kind === "code") {
      if (b.lang === "css" || b.lang === "style") {
        parts.push(
          `<div class="doc-frame-wrap"><iframe class="doc-frame" sandbox="allow-scripts" ` +
            `srcdoc="${docFrameAttr(`<style>${esc(b.text)}</style><h2>Heading</h2><p>A paragraph to show text styles: <strong>bold</strong>, <em>italic</em> and a <a href="#">link</a>.</p><div class="box">.box element</div>`)}"></iframe></div>`
        );
      } else {
        parts.push(
          `<pre class="doc-code"${b.lang ? ` data-lang="${esc(b.lang)}"` : ""}><code>${esc(b.text)}</code></pre>`
        );
      }
      continue;
    }
    if (b.kind === "html") {
      parts.push(
        `<div class="doc-frame-wrap"><iframe class="doc-frame" sandbox="allow-scripts" ` +
          `srcdoc="${docFrameAttr(b.text)}"></iframe></div>`
      );
      continue;
    }
    parts.push(mdBlocks(b.text));
  }
  return parts.join("\n");
}

/* preview: the derived flashcards rendered the way they show up in a
   learning session — question first, click to flip to the answer side */
function previewCardsHtml(cards) {
  if (!cards.length) {
    return `<div class="preview-cards-empty hint">No flashcards on this page yet \u2014 write a line like <code>Question &gt;&gt; Answer</code> or use <code>\`cloze\`</code>.</div>`;
  }
  return `${cards
      .map(
        (card) => `
    <div class="preview-card" role="button" tabindex="0" aria-label="Flip flashcard">
      <div class="content">${renderSide(card.front)}</div>
      <div class="preview-answer">
        <span class="side-label">Answer</span>
        <div class="content">${answerHtml(card)}</div>
      </div>
    </div>`
      )
      .join("")}`;
}

function docExtractCards(text) {
  const out = [];
  const lines = String(text || "").split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || /^\s*</.test(line)) continue;
    let T = line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim();
    T = stripImportHints(T).trim();
    if (!T) continue;
    if (clozeParts(T).length) {
      pushImportClozes(T, out);
      continue;
    }
    if (/^(#{1,3}\s|>\s?)/.test(T)) continue;
    const lm = T.match(/^(.{2,}?)\s*(>>|==|::)\s*(.*)$/);
    if (!lm) continue;
    const front = stripInlineMd(lm[1]).trim();
    let back = stripInlineMd(lm[3]).trim();
    /* an indented line only extends the answer when it is a list item or
       plain text - an indented line that is itself a card (nested under
       this one) or opens a fence ends the answer instead, so sub-cards
       keep existing when the page is re-synced */
    const isContItem = (L) => /^\s*(?:[-*]|\d+[.)])\s+/.test(L);
    const isNestedCard = (L) => {
      const s = stripImportHints(L.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "")).trim();
      if (!s) return false;
      if (clozeParts(s).length) return true;
      return /^(.{2,}?)\s*(>>|==|::)\s*(.*)$/.test(s);
    };
    const collectItems = () => {
      const items = [];
      let j = i + 1;
      while (j < lines.length && !/^\s*$/.test(lines[j]) && /^\s+/.test(lines[j])) {
        if (!isContItem(lines[j]) && (isNestedCard(lines[j]) || /^\s*```/.test(lines[j]))) break;
        items.push(
          stripImportHints(lines[j].replace(/^\s*(?:[-*]|\d+[.)])\s+/, "")).trim()
        );
        j++;
      }
      return { items, j };
    };
    const res = collectItems();
    if (res.items.length) {
      i = res.j - 1;
      const clean = res.items.map((s2) => stripInlineMd(s2).trim()).filter(Boolean);
      if (clean.length) {
        if (back) {
          /* "Q >> A" followed by indented lines: the indented lines extend
             the answer into a multiline back */
          back = [back, ...clean].join("\n");
        } else if (res.items.some((s2) => s2.includes("**"))) {
          let ci = res.items.findIndex((s2) => s2.includes("**"));
          if (ci === -1) ci = 0;
          back = clean.map((s2, k) => (k === ci ? `\u2713 ${s2}` : s2)).join("\n");
        } else {
          back = clean.map((s2, k) => (clean.length > 1 ? `${k + 1}. ${s2}` : s2)).join("\n");
        }
      }
    }
    if (front && back) out.push({ type: "basic", front, back });
  }
  return out;
}

/* ---------- Learning-data memory (delete + re-import) ----------
   Deleting a card snapshots its schedule into a small archive keyed by the
   card's normalized content. Re-creating the same card - by re-importing it
   or retyping it in the editor - puts the old schedule back, so a card that
   was deleted along with its page comes back exactly as learned/due as it
   was before the deletion. */

function cardKey(front, back, type) {
  const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  return `${type || "basic"}\u0000${norm(front)}\u0000${norm(back)}`;
}

function archiveCardLearning(card) {
  if (!card) return;
  if (!Array.isArray(state.archive)) state.archive = [];
  /* only cards with real history (or a per-card type-answer setting) carry
     data worth remembering - fresh cards have nothing to lose */
  if (!card.reps && !card.lapses && !card.interval && card.typeAnswer === undefined)
    return;
  const k = cardKey(card.front, card.back, card.type);
  state.archive = state.archive.filter((a) => a.k !== k);
  state.archive.push({
    k,
    ease: card.ease ?? 2.5,
    interval: card.interval ?? 0,
    due: card.due ?? 0,
    reps: card.reps ?? 0,
    lapses: card.lapses ?? 0,
    typeAnswer: card.typeAnswer,
    ts: Date.now(),
  });
  if (state.archive.length > 5000) state.archive = state.archive.slice(-5000);
}

function restoreCardLearning(card) {
  if (!card || !Array.isArray(state.archive) || !state.archive.length) return;
  const k = cardKey(card.front, card.back, card.type);
  const i = state.archive.findIndex((a) => a.k === k);
  if (i === -1) return;
  const a = state.archive[i];
  card.ease = a.ease;
  card.interval = a.interval;
  card.due = a.due;
  card.reps = a.reps;
  card.lapses = a.lapses;
  if (a.typeAnswer !== undefined) card.typeAnswer = a.typeAnswer;
  state.archive.splice(i, 1); /* consumed - a match restores exactly once */
}

function syncPageCards(page, text) {
  const parsed = docExtractCards(text);
  const sig = (c) => `${c.type}\u0000${c.front}\u0000${c.clozeIndex ?? ""}`;
  const pool = new Map();
  for (const c of nodeCards(page.id)) {
    const k = sig(c);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(c);
  }
  const keptIds = [];
  const fresh = [];
  for (const pcard of parsed) {
    const bucket = pool.get(sig(pcard));
    let card;
    if (bucket && bucket.length) {
      card = bucket.shift();
      if (card.type === "basic" && card.back !== pcard.back) card.back = pcard.back;
    } else {
      card = {
        id: uid(),
        nodeId: page.id,
        type: pcard.type,
        front: pcard.front,
        back: pcard.back ?? "",
        clozeIndex: pcard.clozeIndex ?? null,
        typeAnswer: undefined,
        ease: 2.5,
        interval: 0,
        due: 0,
        reps: 0,
        lapses: 0,
      };
      fresh.push(card);
    }
    keptIds.push(card.id);
  }
  /* cards whose lines were removed keep their schedule in the archive */
  for (const c of state.cards) {
    if (c.nodeId === page.id && !keptIds.includes(c.id)) archiveCardLearning(c);
  }
  for (const c of fresh) restoreCardLearning(c);
  state.cards = [
    ...state.cards.filter((c) => c.nodeId !== page.id || keptIds.includes(c.id)),
    ...fresh,
  ];
  return { total: parsed.length, added: fresh.length };
}

/* ---------- cards -> page text ----------
   The editor and syncPageCards treat `page.content` as the source of truth,
   so every card that lives on a page must also exist as a line in its text.
   Imports use these helpers to write the card lines; without them an import
   left the editor blank (the cards only lived in state) and the next save
   "synced" the empty text - wiping every imported card on the page. */
function cardToLines(c) {
  if (c.type === "cloze") return [c.front];
  const front = String(c.front ?? "").trim();
  const back = String(c.back ?? "");
  const bl = back.split("\n");
  /* pick a separator the front itself does not use, so re-parsing yields
     the same front/back split */
  const sep = !front.includes(">>") ? ">>" : !front.includes("==") ? "==" : "::";
  if (bl.length <= 1) return [`${front} ${sep} ${bl[0] ?? ""}`.trimEnd()];
  /* multiline: first line after the separator, the rest as indented items -
     the extractor joins them back into the same multiline answer */
  return [`${front} ${sep} ${bl[0]}`, ...bl.slice(1).map((s) => `  - ${s}`)];
}
function cardsToText(cards) {
  return (cards || []).flatMap(cardToLines).join("\n");
}

/* =====================================================================
   Block editor — Anytype/RemNote-style editing over the line-based
   document model. `page.content` stays a plain markdown-ish string, so
   card extraction, previews and imports keep working unchanged.
   ===================================================================== */

function docBlockPrefix(bt, num) {
  if (bt === "h1") return "# ";
  if (bt === "h2") return "## ";
  if (bt === "h3") return "### ";
  if (bt === "quote") return "> ";
  if (bt === "todo") return "- [ ] ";
  if (bt === "ul") return "- ";
  if (bt === "ol") return `${num || 1}. `;
  if (bt === "answer") return "  - ";
  return "";
}

/* does this source line parse as a flashcard front >> back line? */
function docIsCardLine(s) {
  const line = String(s ?? "");
  if (/^\s*```/.test(line) || /^\s*</.test(line)) return false;
  if (/^(#{1,3}\s|>\s?)/.test(line.trimStart())) return false;
  const t = line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim();
  if (clozeParts(t).length) return false;
  return /^(.{2,}?)\s*(>>|==|::)\s*.*$/.test(t);
}

function docBtypeOf(raw) {
  if (/^\s+[-*]\s/.test(raw)) return "answer";
  if (/^\s+\d+[.)]\s/.test(raw)) return "answer";
  if (/^###\s/.test(raw)) return "h3";
  if (/^##\s/.test(raw)) return "h2";
  if (/^#\s/.test(raw)) return "h1";
  if (/^>\s?/.test(raw)) return "quote";
  if (/^[-*]\s\[[ xX]\]\s?/.test(raw)) return "todo";
  if (/^[-*]\s/.test(raw)) return "ul";
  if (/^\d+[.)]\s/.test(raw)) return "ol";
  return "p";
}

function docInnerOf(raw, bt) {
  if (bt === "answer") return raw.replace(/^\s+(?:[-*]|\d+[.)])\s+/, "");
  if (bt === "todo") return raw.replace(/^[-*]\s\[[ xX]\]\s?/, "");
  if (bt === "ul") return raw.replace(/^[-*]\s/, "");
  if (bt === "ol") return raw.replace(/^\d+[.)]\s/, "");
  if (bt === "quote") return raw.replace(/^>\s?/, "");
  if (bt === "h1") return raw.replace(/^#\s/, "");
  if (bt === "h2") return raw.replace(/^##\s/, "");
  if (bt === "h3") return raw.replace(/^###\s/, "");
  return raw;
}

/* serialize a contenteditable block DOM back to markdown text */
function domToMd(root) {
  const walk = (n) => {
    if (n.nodeType === 3) return n.data.replace(/\u00a0/g, " ");
    if (n.nodeType !== 1) return "";
    const kids = () => [...n.childNodes].map(walk).join("");
    if (n.classList && n.classList.contains("doc-media"))
      return `![${n.dataset.name || ""}](media:${n.dataset.media})`;
    if (n.classList && n.classList.contains("doc-embed")) return n.dataset.embed || "";
    switch (n.tagName) {
      case "IMG": return `![${n.getAttribute("alt") || ""}](${n.getAttribute("src") || ""})`;
      case "BR": return " ";
      case "B":
      case "STRONG": { const s = kids(); return s ? `**${s}**` : ""; }
      case "I":
      case "EM": { const s = kids(); return s ? `*${s}*` : ""; }
      case "S":
      case "STRIKE":
      case "DEL": { const s = kids(); return s ? `~~${s}~~` : ""; }
      case "CODE": { const s = kids(); return s ? `\`${s}\`` : ""; }
      case "A": { const s = kids(); return `[${s}](${n.getAttribute("href") || ""})`; }
      case "DIV":
      case "P": return kids();
      default: return kids();
    }
  };
  return [...root.childNodes].map(walk).join("").replace(/\s+/g, " ").trim();
}

function docPlaceCaret(el, where) {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(where !== "start");
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
}

function docCaretAt(el, where) {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || !sel.rangeCount) return false;
  const r = sel.getRangeAt(0);
  const probe = document.createRange();
  probe.selectNodeContents(el);
  if (where === "start") probe.setEnd(r.startContainer, r.startOffset);
  else probe.setStart(r.endContainer, r.endOffset);
  return probe.toString().length === 0;
}

const DOC_SHORTCUTS = [
  [/^###\s/, "h3"],
  [/^##\s/, "h2"],
  [/^#\s/, "h1"],
  [/^[-*]\s\[[xX ]\]\s?/, "todo"],
  [/^[-*]\s/, "ul"],
  [/^\d+[.)]\s/, "ol"],
  [/^>\s/, "quote"],
];

const DOC_SLASH_ITEMS = [
  ["p", "Text", "Plain paragraph"],
  ["bold", "Bold", "**bold**"],
  ["italic", "Italic", "*italic*"],
  ["link", "Link", "[text](url)"],
  ["image", "Image or file", "picture, audio, video, PDF"],
  ["embed", "Embed link", "YouTube, Vimeo, SoundCloud, Spotify"],
  ["h1", "Heading 1", "Big section title"],
  ["h2", "Heading 2", "Section title"],
  ["h3", "Heading 3", "Small title"],
  ["ul", "Bullet list", "- item"],
  ["ol", "Numbered list", "1. item"],
  ["todo", "To-do", "Checkbox item"],
  ["quote", "Quote", "> quotation"],
  ["code", "Code block", "Fenced code"],
  ["hr", "Divider", "Horizontal rule"],
  ["card", "Flashcard", "Question >> Answer"],
  ["answer", "Answer item", "multiline flashcard answer"],
  ["cloze", "Cloze", "`deletion`"],
  ["undo", "Undo", "Ctrl+Z"],
  ["redo", "Redo", "Ctrl+Shift+Z"],
];

function renderPage(main, page) {
  if (typeof page.content !== "string") page.content = "";
  const cards = nodeCards(page.id);
  /* heal pages created by older imports: cards existed in state but their
     lines were never written into the page text (blank editor, and the next
     save wiped the cards). Regenerate the text from the cards. */
  if (!page.content.trim() && cards.length) {
    page.content = cardsToText(cards);
    save();
  }
  /* heal the mirror case: the page text defines cards but none exist in
     state yet (e.g. seeded/edited outside the editor) - derive them once
     so preview and study work without forcing a manual save */
  if (!cards.length && page.content.split("\n").some((l) => docIsCardLine(l))) {
    syncPageCards(page, page.content);
    save();
  }
  const n = cards.filter((c) => isDue(c) || isNew(c)).length;
  const allStudied = cards.length > 0 && n === 0;

  main.innerHTML = `
    ${backBtnHtml()}
    <div class="view">
      ${crumbsHtml(page)}
      <div class="view-header">
        <div>
          <h1>${pageIconHtml()} ${esc(page.name)}</h1>
          <p class="subtitle" id="doc-subtitle">${cards.length} card${cards.length === 1 ? "" : "s"} \u00b7 ${
    allStudied ? "all studied" : `${n} to study`
  }</p>
        </div>
        <div class="actions">
          <button class="btn btn-primary" id="btn-study" ${cards.length ? "" : "disabled"}>${allStudied ? `${icoRedo()} Study again (${cards.length})` : `${icoPlay()} Study (${n})`}</button>
          <button class="btn btn-ghost ${page.typeAnswer ? "toggled" : ""}" id="btn-type"
                  title="Type-answer mode for this page: Default (follow global) \u2192 On \u2192 Off">
            \u2328 Type answers: ${
              page.typeAnswer === undefined ? "Default" : page.typeAnswer ? "On" : "Off"
            }
          </button>
          <button class="btn btn-ghost" id="btn-rename">Rename</button>
          <button class="btn btn-danger" id="btn-delete-node">Delete</button>
        </div>
      </div>

      <div class="doc-editor" id="doc-editor">
        <div class="doc-surface" id="doc-surface"></div>
        <input type="file" id="doc-media-file" hidden multiple
               accept="image/*,audio/*,video/*,application/pdf" />
      </div>


      <!-- floating toolbar: sits below the page, stays visible while scrolling -->
      <div class="doc-toolbar" id="doc-toolbar">
          <div class="doc-tabs">
            <button class="doc-tab active" id="doc-tab-write">Write</button>
            <button class="doc-tab" id="doc-tab-preview">Preview</button>
          </div>
          <div class="doc-tools" id="doc-tools">
            <button class="doc-btn" id="doc-undo" data-cmd="undo" title="Undo (Ctrl+Z)" aria-label="Undo">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>
              </svg>
            </button>
            <button class="doc-btn" id="doc-redo" data-cmd="redo" title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>
              </svg>
            </button>
            <span class="doc-tools-sep" aria-hidden="true"></span>
            <button class="doc-btn" data-cmd="bold" title="Bold (Ctrl+B)"><strong>B</strong></button>
            <button class="doc-btn" data-cmd="italic" title="Italic (Ctrl+I)"><em>I</em></button>
            <button class="doc-btn" data-cmd="h1" title="Heading 1 (Ctrl+Alt+1)">H1</button>
            <button class="doc-btn" data-cmd="h2" title="Heading 2 (Ctrl+Alt+2)">H2</button>
            <button class="doc-btn" data-cmd="h3" title="Heading 3 (Ctrl+Alt+3)">H3</button>
            <button class="doc-btn" data-cmd="ul" title="Bullet list (Ctrl+Shift+8)">\u2022 List</button>
            <button class="doc-btn" data-cmd="ol" title="Numbered list (Ctrl+Shift+7)">1. List</button>
            <button class="doc-btn" data-cmd="todo" title="To-do (Ctrl+Shift+9)">\u2610</button>
            <button class="doc-btn" data-cmd="quote" title="Quote (Ctrl+Shift+Q)">\u201c\u201d</button>
            <button class="doc-btn" data-cmd="link" title="Link (Ctrl+K)">Link</button>
            <button class="doc-btn" data-cmd="media" title="Insert picture, audio, video or PDF">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <circle cx="8.5" cy="9.5" r="1.4" />
                <path d="m21 15.5-4.2-4.2L8.5 19" />
              </svg>
            </button>
            <button class="doc-btn" data-cmd="cloze" title="Cloze deletion (Ctrl+Alt+C)">&#96;...&#96;</button>
            <button class="doc-btn" data-cmd="card" title="Flashcard: question &gt;&gt; answer (Ctrl+Alt+F)">&gt;&gt;</button>
            <button class="doc-btn" data-cmd="hr" title="Divider (Ctrl+Alt+-)">\u2500\u2500</button>
          </div>
          <span class="doc-status" id="doc-status">Saved</span>
      </div>

      <!-- collapsible cards view: the derived flashcards rendered exactly like
           a study session (click to flip). Hidden by default while writing;
           in Preview mode the editor steps aside and only this view remains. -->
      <div class="doc-cards-view" id="doc-cards-view" hidden>
        <button type="button" class="doc-cards-view-head" id="doc-cards-view-head" aria-expanded="false">
          <span class="doc-cards-view-chevron" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
                 stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
          </span>
          <span class="doc-cards-view-title">Flashcards from this page</span>
          <span id="doc-cards-view-count"></span>
          <span class="doc-cards-view-hint">click a card to flip it, like in a study session</span>
        </button>
        <div class="doc-cards-view-body" id="doc-cards-view-body"></div>
      </div>

      <div class="doc-cards open" hidden>
        <button type="button" class="doc-cards-head" id="doc-cards-head" aria-expanded="true">
          <span class="doc-cards-chevron" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
                 stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
          </span>
          <span id="doc-cards-count"></span>
          <span class="doc-cards-hint">click a card to jump to it in the editor</span>
        </button>
        <div class="card-list" id="doc-card-list"></div>
      </div>
    </div>`;

  const surface = $("#doc-surface", main);
  const editorEl = $("#doc-editor", main);
  const cardsView = $("#doc-cards-view", main);
  const cardsViewHead = $("#doc-cards-view-head", main);
  const cardsViewBody = $("#doc-cards-view-body", main);
  const status = $("#doc-status", main);
  let writeMode = true;
  let cardsViewOpen = false; /* the cards view starts hidden while writing */

  /* render the collapsible cards view: collapsed by default in Write mode,
     expanded when entering Preview — but collapsible in BOTH modes */
  function refreshCardsView() {
    const cs = nodeCards(page.id);
    cardsView.hidden = writeMode && !cs.length;
    /* the legacy jump/edit list is a Write-mode tool; Preview shows nothing
       but the study-like cards view, so collapsing it really clears the page */
    const legacy = main.querySelector(".doc-cards");
    if (legacy) legacy.hidden = !writeMode || !cs.length;
    $("#doc-cards-view-count", main).textContent = `${cs.length} card${
      cs.length === 1 ? "" : "s"
    }`;
    const open = cardsViewOpen;
    cardsView.classList.toggle("open", open);
    cardsViewHead.setAttribute("aria-expanded", String(open));
    if (open && !cardsView.hidden) {
      cardsViewBody.innerHTML = previewCardsHtml(cs);
      hydrateMedia(cardsViewBody).catch(() => {});
    }
  }
  let lines = page.content.split("\n");
  if (!lines.length) lines = [""];
  let saveTimer = null;
  let dirty = false; /* editor changed since the last flush? */
  let slash = null; /* { wrap, menu } */
  let dragRange = null;
  let lastTxt = null;

  /* ---------- block model ---------- */

  const btypeOfWrap = (wrap) => wrap.dataset.btype || "p";
  const prefixOf = (wrap) =>
    docBlockPrefix(btypeOfWrap(wrap), wrap.dataset.num);

  function computeBlocks() {
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const L = lines[i];
      if (/^\s*```/.test(L)) {
        const start = i;
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) i++;
        if (i < lines.length) i++;
        blocks.push({ kind: "code", start, end: i, lang: (/^\s*```(\S*)/.exec(L) || [])[1] || "" });
        continue;
      }
      if (/^\s*<[a-zA-Z!]/.test(L)) {
        const first = (L.match(/<([a-zA-Z][a-zA-Z0-9-]*)/) || [])[1];
        const closeRe = first ? new RegExp(`</\\s*${first}\\s*>`) : null;
        const start = i;
        i++;
        while (i < lines.length && !(closeRe && closeRe.test(lines[i]))) i++;
        if (i < lines.length) i++;
        blocks.push({ kind: "html", start, end: i });
        continue;
      }
      const bt = docBtypeOf(L);
      blocks.push({
        kind: "md",
        start: i,
        end: i + 1,
        btype: bt,
        num: bt === "ol" ? (L.match(/^\d+/) || ["1"])[0] : "",
        done: bt === "todo" ? (/\[\s*[xX]\s*\]/.test(L) ? "1" : "") : "",
      });
      i++;
    }
    return blocks;
  }

  function rawGroupText(b) {
    if (b.kind === "code") {
      const innerEnd = /^\s*```/.test(lines[b.end - 1]) && b.end - b.start > 1 ? b.end - 1 : b.end;
      return lines.slice(b.start + 1, innerEnd).join("\n");
    }
    return lines.slice(b.start, b.end).join("\n");
  }

  function writeRawGroup(wrap, text) {
    const start = +wrap.dataset.start;
    const end = +wrap.dataset.end;
    const inner = String(text ?? "").replace(/\n+$/, "");
    if (wrap.dataset.kind === "code") {
      const lang = (/^\s*```(\S*)/.exec(lines[start]) || [])[1] || "";
      const seg = ["```" + lang, ...inner.split("\n"), "```"];
      lines.splice(start, end - start, ...seg);
    } else {
      lines.splice(start, end - start, ...inner.split("\n"));
    }
  }

  /* ---------- rendering ---------- */

  const GRIP_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/>
      <circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/>
      <circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/>
    </svg>`;
  const CHECK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 12.5l5 5 10-11"/></svg>`;

  function buildBlockEl(b, first) {
    const wrap = document.createElement("div");
    wrap.className = "doc-block";
    wrap.dataset.kind = b.kind;
    wrap.dataset.start = String(b.start);
    wrap.dataset.end = String(b.end);
    if (b.kind === "md") {
      wrap.dataset.btype = b.btype;
      if (b.num) wrap.dataset.num = b.num;
      if (b.btype === "todo") wrap.dataset.done = b.done || "";
    } else if (b.lang) {
      wrap.dataset.lang = b.lang;
    }

    const gutter = document.createElement("div");
    gutter.className = "doc-gutter";
    gutter.innerHTML =
      `<button type="button" class="doc-grip" draggable="true" title="Drag to move block"
           aria-label="Drag to move block">${GRIP_SVG}</button>` +
      `<button type="button" class="doc-plus" title="Insert block below"
           aria-label="Insert block below">
         <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"
             stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
       </button>` +
      (b.lang ? `<span class="doc-lang">${esc(b.lang)}</span>` : "");
    wrap.appendChild(gutter);

    const txt = document.createElement("div");
    txt.className = "doc-block-text" + (b.kind === "md" ? "" : " doc-raw");
    txt.contentEditable = "true";
    txt.dataset.start = String(b.start);
    txt.setAttribute("role", "textbox");
    if (first && b.kind === "md") txt.dataset.ph = "Write, press / for blocks\u2026";
    if (b.kind === "md") {
      if (b.btype === "todo") {
        const check = document.createElement("button");
        check.type = "button";
        check.className = "doc-check";
        check.title = "Toggle to-do";
        check.setAttribute("aria-label", "Toggle to-do");
        check.innerHTML = CHECK_SVG;
        wrap.appendChild(check);
        wrap.classList.toggle("done", !!b.done);
      }
      txt.innerHTML = docInnerHtml(lines[b.start], b.btype);
    } else {
      txt.textContent = rawGroupText(b);
    }
    wrap.appendChild(txt);
    return wrap;
  }

  function renderBlocks(focus) {
    closeSlash(false);
    surface.innerHTML = "";
    const blocks = computeBlocks();
    if (!blocks.length) lines = [""], blocks.push(computeBlocks()[0]);
    blocks.forEach((b, i) => surface.appendChild(buildBlockEl(b, i === 0)));
    hydrateMedia(surface).catch(() => {});
    if (focus) {
      const el = surface.querySelector(`.doc-block-text[data-start="${focus.line}"]`);
      if (el) {
        docPlaceCaret(el, focus.pos === "start" ? "start" : "end");
        lastTxt = el;
      }
    }
  }

  function normalizeBlock(wrap) {
    if (!wrap || !wrap.isConnected) return;
    const txt = wrap.querySelector(".doc-block-text");
    if (!txt) return;
    if (wrap.dataset.kind === "md") {
      txt.innerHTML = docInnerHtml(
        lines[+wrap.dataset.start] ?? "",
        btypeOfWrap(wrap)
      );
    } else {
      txt.textContent = rawGroupText({
        kind: wrap.dataset.kind,
        start: +wrap.dataset.start,
        end: +wrap.dataset.end,
        lang: wrap.dataset.lang,
      });
    }
  }

  /* ---------- saving ---------- */

  const queueSave = () => {
    dirty = true;
    status.textContent = "Editing\u2026";
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(flushDoc, 700);
  };

  /* ---------- undo / redo ----------
     Every settled edit (debounced flush, drag & drop, slash pick …) pushes
     the previous document onto the undo stack; Ctrl+Z / Ctrl+Shift+Z (or the
     toolbar arrows) walk through it. */
  let undoStack = [];
  let redoStack = [];

  function syncHistoryButtons() {
    const u = $("#doc-undo", main);
    const r = $("#doc-redo", main);
    if (u) u.disabled = !undoStack.length;
    if (r) r.disabled = !redoStack.length;
  }

  function cancelPendingSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  function flushDoc() {
    cancelPendingSave();
    /* the page may have been deleted while a save was pending - never
       resurrect its cards by re-syncing them into state */
    if (!state.nodes.some((n) => n.id === page.id)) return;
    if (dirty) {
      dirty = false;
      /* an open slash menu stays open: the debounced autosave must never yank
         the menu away while the user is still reading or choosing a block
         (the pending "/" is just saved as literal text) */
      const next = lines.join("\n");
      if (next !== page.content) {
        undoStack.push(page.content);
        if (undoStack.length > 200) undoStack.shift();
        redoStack.length = 0;
        page.content = next;
      }
    }
    /* even an untouched editor re-derives its cards and persists: imports,
       device sync and load-time healing may have updated the page while this
       editor idled - but only an actually edited document may overwrite the
       page text (the dirty branch above) */
    syncPageCards(page, page.content);
    save();
    status.textContent = "Saved";
    refreshCards();
    syncHistoryButtons();
  }
  window.__docFlush = flushDoc;

  /* drop in uploaded media as ![name](media:ID) lines right where the user is */
  async function insertMediaFiles(fileList) {
    const files = [...(fileList || [])].slice(0, 10);
    if (!files.length) return;
    const refs = [];
    for (const f of files) {
      const rec = await mediaPut(f);
      if (rec) refs.push(`![${rec.name}](media:${rec.id})`);
    }
    if (!refs.length) return;
    const txt =
      lastTxt && lastTxt.isConnected
        ? lastTxt
        : surface.querySelector(".doc-block-text");
    let start = txt ? +txt.closest(".doc-block").dataset.start : lines.length - 1;
    const cur = txt ? domToMd(txt) : "";
    if (cur.trim()) {
      lines.splice(start + 1, 0, ...refs);
      renderBlocks({ line: start + refs.length, pos: "end" });
    } else {
      lines.splice(start, 1, ...refs);
      renderBlocks({ line: start + refs.length - 1, pos: "end" });
    }
    lastTxt = null;
    queueSave();
    status.textContent = "Media added";
  }
  $("#doc-media-file", main).addEventListener("change", async (e) => {
    const fl = e.target.files;
    e.target.value = "";
    await insertMediaFiles(fl);
  });

  function applyHistorySnapshot(content) {
    lines = content.split("\n");
    if (!lines.length) lines = [""];
    page.content = content;
    renderBlocks();
    syncPageCards(page, content);
    save();
    refreshCards();
  }

  function undoDoc() {
    if (!undoStack.length) return;
    cancelPendingSave();
    redoStack.push(lines.join("\n"));
    applyHistorySnapshot(undoStack.pop());
    status.textContent = "Undone";
    syncHistoryButtons();
  }

  function redoDoc() {
    if (!redoStack.length) return;
    cancelPendingSave();
    undoStack.push(lines.join("\n"));
    applyHistorySnapshot(redoStack.pop());
    status.textContent = "Redone";
    syncHistoryButtons();
  }

  /* ---------- slash menu ---------- */

  function closeSlash(strip) {
    if (!slash) return;
    const { wrap, menu } = slash;
    slash = null;
    menu.remove();
    if (strip) {
      const txt = wrap.querySelector(".doc-block-text");
      const t = domToMd(txt);
      if (t.startsWith("/")) {
        const rest = t.replace(/^\/\S*\s?/, "");
        lines[+wrap.dataset.start] = prefixOf(wrap) + rest;
        txt.innerHTML = mdInline(rest);
      }
    }
  }

  function openSlash(wrap) {
    closeSlash(false);
    const menu = document.createElement("div");
    menu.className = "doc-slash";
    wrap.appendChild(menu);
    /* near the bottom of the window (right above the floating toolbar) the
       menu would drop into the toolbar \u2014 flip it above the block instead */
    const r = wrap.getBoundingClientRect();
    if (window.innerHeight - r.bottom < 300 && r.top > 300) menu.classList.add("up");
    /* clicking an item must not blur the block, or the menu would close
       before the click ever lands */
    menu.addEventListener("mousedown", (e) => e.preventDefault());
    slash = { wrap, menu };
    updateSlash();
  }

  function updateSlash() {
    if (!slash) return;
    const txt = slash.wrap.querySelector(".doc-block-text");
    const t = domToMd(txt);
    if (!t.startsWith("/")) {
      closeSlash(false);
      return;
    }
    const q = t.slice(1).trim().toLowerCase();
    const items = DOC_SLASH_ITEMS.filter(
      ([label, , hint]) => !q || label.toLowerCase().includes(q) || hint.toLowerCase().includes(q)
    );
    slash.menu.innerHTML = items.length
      ? items
          .map(
            ([key, label, hint], i) =>
              `<button type="button" class="doc-slash-item${i === 0 ? " sel" : ""}"
                   data-slash="${key}"><span>${label}</span><em>${hint}</em></button>`
          )
          .join("")
      : `<div class="doc-slash-empty">No matching blocks</div>`;
  }

  function applySlash(key) {
    if (!slash) return;
    const wrap = slash.wrap;
    const start = +wrap.dataset.start;
    closeSlash(false);
    const txt = wrap.querySelector(".doc-block-text");
    if (key === "hr") {
      lines.splice(start, 1, "---", "");
      renderBlocks({ line: start + 1, pos: "end" });
    } else if (key === "code") {
      const inner = domToMd(txt).replace(/^\/\S*\s?/, "");
      lines.splice(start, 1, "```", inner, "```");
      renderBlocks({ line: start + 1, pos: "end" });
    } else if (key === "card") {
      lines[start] = "Question >> Answer";
      renderBlocks({ line: start, pos: "end" });
    } else if (key === "cloze") {
      lines[start] = "`...`";
      renderBlocks({ line: start + 1, pos: "end" });
    } else if (key === "bold" || key === "italic" || key === "link") {
      /* inline styles from the menu wrap the current block's text */
      const rest = domToMd(txt).replace(/^\/\S*\s?/, "") || "text";
      const marks = { bold: ["**", "**"], italic: ["*", "*"], link: ["[", "](https://)"] }[key];
      lines[start] = prefixOf(wrap) + marks[0] + rest + marks[1];
      renderBlocks({ line: start, pos: "end" });
    } else if (key === "image") {
      const rest = domToMd(txt).replace(/^\/\S*\s?/, "").trim();
      lines[start] = prefixOf(wrap) + rest;
      renderBlocks({ line: start, pos: "end" });
      const inp = $("#doc-media-file", main);
      if (inp) {
        inp.value = "";
        inp.click();
      }
    } else if (key === "embed") {
      const rest = domToMd(txt).replace(/^\/\S*\s?/, "").trim();
      lines[start] = prefixOf(wrap) + (mediaEmbedSrc(rest) ? rest : "https://");
      renderBlocks({ line: start, pos: "end" });
    } else if (key === "undo") {
      undoDoc();
    } else if (key === "redo") {
      redoDoc();
    } else {
      lines[start] = docBlockPrefix(key) + "";
      renderBlocks({ line: start, pos: "end" });
    }
    queueSave();
  }

  /* ---------- editing operations ---------- */

  function onBlockInput(txt) {
    const wrap = txt.closest(".doc-block");
    if (wrap.dataset.kind !== "md") {
      writeRawGroup(wrap, txt.innerText);
      queueSave();
      return;
    }
    const start = +wrap.dataset.start;
    const inner = domToMd(txt);

    /* markdown shortcuts: "# ", "- ", "1. ", "> ", "[] " … */
    for (const [re, nb] of DOC_SHORTCUTS) {
      if (re.test(inner)) {
        const rest = inner.replace(re, "");
        wrap.dataset.btype = nb;
        wrap.dataset.num = nb === "ol" ? "1" : "";
        delete wrap.dataset.done;
        const check = wrap.querySelector(".doc-check");
        if (nb === "todo" && !check) {
          const c = document.createElement("button");
          c.type = "button";
          c.className = "doc-check";
          c.title = "Toggle to-do";
          c.innerHTML = CHECK_SVG;
          wrap.insertBefore(c, txt);
        } else if (nb !== "todo" && check) {
          check.remove();
        }
        lines[start] = docBlockPrefix(nb) + rest;
        txt.innerHTML = mdInline(rest);
        docPlaceCaret(txt, "start");
        queueSave();
        return;
      }
    }

    lines[start] = prefixOf(wrap) + inner;
    if (inner.startsWith("/")) {
      if (!slash) openSlash(wrap);
      else updateSlash();
    } else if (slash) {
      closeSlash(false);
    }
    queueSave();
  }

  function convertBlock(wrap, nb, num) {
    const start = +wrap.dataset.start;
    const txt = wrap.querySelector(".doc-block-text");
    const inner = domToMd(txt);
    wrap.dataset.btype = nb;
    if (num) wrap.dataset.num = num;
    else delete wrap.dataset.num;
    lines[start] = docBlockPrefix(nb, num) + inner;
    txt.innerHTML = mdInline(inner);
    docPlaceCaret(txt, "end");
    queueSave();
  }

  function splitBlock(txt, wrap) {
    const start = +wrap.dataset.start;
    const bt = btypeOfWrap(wrap);
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    const inner = domToMd(txt);

    /* Enter on an empty list item: leave the list (RemNote behaviour) */
    if (!inner && (bt === "ul" || bt === "ol" || bt === "todo" || bt === "answer")) {
      lines[start] = "";
      renderBlocks({ line: start, pos: "start" });
      queueSave();
      return;
    }

    const atStart = docCaretAt(txt, "start");
    const atEnd = docCaretAt(txt, "end");
    const prefix = prefixOf(wrap);

    /* Enter at the end of a flashcard line opens its multiline answer list */
    if (bt === "p" && atEnd && docIsCardLine(lines[start] ?? "")) {
      lines.splice(start + 1, 0, "  - ");
      renderBlocks({ line: start + 1, pos: "start" });
      queueSave();
      return;
    }

    if (atStart && inner) {
      /* new empty block above */
      lines.splice(start, 0, prefixOf(wrap));
      renderBlocks({ line: start, pos: "start" });
      queueSave();
      return;
    }

    let right = "";
    if (!atEnd && txt.lastChild) {
      const after = document.createRange();
      after.setStart(r.endContainer, r.endOffset);
      after.setEndAfter(txt.lastChild);
      right = domToMd(after.extractContents());
    }
    const left = domToMd(txt);
    lines[start] = prefix + left;
    const cont =
      bt === "ul" || bt === "ol" || bt === "todo" || bt === "answer" ? prefix : "";
    lines.splice(start + 1, 0, cont + right);
    renderBlocks({ line: start + 1, pos: "start" });
    queueSave();
  }

  function mergeBackward(txt, wrap) {
    const start = +wrap.dataset.start;
    const bt = btypeOfWrap(wrap);
    const inner = domToMd(txt);
    const prev = wrap.previousElementSibling;

    if (!inner && bt !== "p") {
      lines[start] = "";
      wrap.dataset.btype = "p";
      delete wrap.dataset.num;
      renderBlocks({ line: start, pos: "start" });
      return;
    }
    if (bt !== "p") {
      lines[start] = inner; /* drop the prefix, become plain text */
      wrap.dataset.btype = "p";
      delete wrap.dataset.num;
      delete wrap.dataset.done;
      const check = wrap.querySelector(".doc-check");
      if (check) check.remove();
      txt.innerHTML = mdInline(inner);
      docPlaceCaret(txt, "start");
      queueSave();
      return;
    }
    if (!prev || !prev.classList.contains("doc-block")) return;
    if (prev.dataset.kind !== "md") {
      const pt = prev.querySelector(".doc-block-text");
      docPlaceCaret(pt, "end");
      return;
    }
    const prevStart = +prev.dataset.start;
    const pv = lines[prevStart] ?? "";
    const glue = /(>>|==|::)\s*$/.test(pv) && inner ? " " : "";
    lines[prevStart] = pv + glue + inner;
    lines.splice(start, 1);
    renderBlocks({ line: prevStart, pos: "end" });
    queueSave();
  }

  function wrapSelection(txt, pre, post) {
    const sel = window.getSelection();
    let s = "";
    if (sel && sel.rangeCount) {
      const r = sel.getRangeAt(0);
      if (txt.contains(r.commonAncestorContainer)) s = r.toString();
    }
    if (!s) s = "text";
    document.execCommand("insertText", false, pre + s + post);
    normalizeBlock(txt.closest(".doc-block"));
    docPlaceCaret(txt, "end");
    queueSave();
  }

  function docBlockCmd(cmd) {
    const txt =
      lastTxt && lastTxt.isConnected
        ? lastTxt
        : surface.querySelector(".doc-block-text");
    if (!txt) return;
    const wrap = txt.closest(".doc-block");
    const start = +wrap.dataset.start;
    const bt = btypeOfWrap(wrap);
    const inner = domToMd(txt);
    const save_ = () => {
      queueSave();
    };
    switch (cmd) {
      case "media": {
        const inp = $("#doc-media-file", main);
        if (inp) {
          inp.value = "";
          inp.click();
        }
        return;
      }
      case "undo":
        undoDoc();
        return;
      case "redo":
        redoDoc();
        return;
      case "bold":
        document.execCommand("bold");
        save_();
        return;
      case "italic":
        document.execCommand("italic");
        save_();
        return;
      case "cloze":
        wrapSelection(txt, "`", "`");
        return;
      case "link":
        wrapSelection(txt, "[", "](https://example.com)");
        return;
      case "h1":
      case "h2":
      case "h3":
      case "ul":
      case "quote":
      case "todo":
        convertBlock(wrap, cmd);
        return;
      case "ol":
        convertBlock(wrap, "ol", "1");
        return;
      case "card": {
        lines[start] =
          prefixOf(wrap) + (inner && !inner.endsWith(" >> ") ? `${inner} >> ` : inner || "Question >> ");
        renderBlocks({ line: start, pos: "end" });
        save_();
        return;
      }
      case "hr":
        lines.splice(start + 1, 0, "---", "");
        renderBlocks({ line: start, pos: "end" });
        save_();
        return;
      case "code": {
        const body = inner || "";
        lines.splice(start, 1, "\u0060\u0060\u0060", body, "\u0060\u0060\u0060");
        renderBlocks({ line: start + 1, pos: "end" });
        save_();
        return;
      }
    }
  }

  /* ---------- events ---------- */

  surface.addEventListener("focusin", (e) => {
    const txt = e.target.closest?.(".doc-block-text");
    if (txt) lastTxt = txt;
  });

  surface.addEventListener("blur", (e) => {
    const txt = e.target.closest?.(".doc-block-text");
    if (txt && !surface.contains(e.relatedTarget)) {
      normalizeBlock(txt.closest(".doc-block"));
      queueSave();
    }
    if (slash && !slash.menu.contains(e.relatedTarget)) closeSlash(true);
  }, true);

  surface.addEventListener("input", (e) => {
    const txt = e.target.closest?.(".doc-block-text");
    if (txt) onBlockInput(txt);
  });

  surface.addEventListener("paste", (e) => {
    const files = e.clipboardData && e.clipboardData.files;
    if (files && files.length) {
      /* pasted screenshots / audio / PDFs become media blocks */
      e.preventDefault();
      insertMediaFiles(files);
      return;
    }
    const txt = e.target.closest?.(".doc-block-text");
    if (!txt) return;
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData("text/plain");
    if (!text) return;
    const wrap = txt.closest(".doc-block");
    if (text.includes("\n") && wrap.dataset.kind === "md") {
      /* multi-line paste becomes several blocks (Anytype behaviour) */
      const start = +wrap.dataset.start;
      const inner = domToMd(txt);
      const bt = btypeOfWrap(wrap);
      lines[start] = prefixOf(wrap) + inner;
      const pasted = text.split("\n").map((l) => l.replace(/\s+$/, "")).filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""));
      lines.splice(start + 1, 0, ...pasted);
      renderBlocks({ line: start + 1, pos: "end" });
      queueSave();
    } else {
      document.execCommand("insertText", false, text);
    }
  });

  surface.addEventListener("keydown", (e) => {
    const txt = e.target.closest?.(".doc-block-text");
    if (!txt) return;
    const wrap = txt.closest(".doc-block");

    /* undo / redo — takes over from the browser's native contenteditable
       undo, which would desynchronize the block model */
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.stopPropagation(); /* the document-level fallback must not undo twice */
      if (e.shiftKey) redoDoc();
      else undoDoc();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "y") {
      e.preventDefault();
      e.stopPropagation();
      redoDoc();
      return;
    }

    if ((e.key === "Delete" || e.key === "Backspace") && selMedia && surface.contains(selMedia)) {
      e.preventDefault();
      e.stopPropagation();
      deleteMediaEl(selMedia);
      return;
    }

    /* editor shortcuts. They are mapped by physical e.code, which keeps them
       working on every keyboard layout (AltGr on German, Option on Mac):
       Ctrl+B / Ctrl+I / Ctrl+K are the universal text shortcuts, headings and
       lists follow the Google-Docs / Notion conventions (Ctrl+Alt+1..3,
       Ctrl+Shift+7/8/9) \u2014 no combo collides with a browser shortcut. */
    if (e.ctrlKey || e.metaKey) {
      const c = e.code;
      let cmd = null;
      if (e.altKey && !e.shiftKey) {
        cmd = { Digit1: "h1", Digit2: "h2", Digit3: "h3", KeyC: "cloze", KeyF: "card", KeyJ: "code", Minus: "hr" }[c];
      } else if (!e.altKey && e.shiftKey) {
        cmd = { Digit7: "ol", Digit8: "ul", Digit9: "todo", KeyQ: "quote" }[c];
      } else if (!e.altKey && !e.shiftKey) {
        cmd = { KeyB: "bold", KeyI: "italic", KeyK: "link" }[c];
      }
      if (cmd) {
        e.preventDefault();
        docBlockCmd(cmd);
        return;
      }
    }

    if (slash) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = [...slash.menu.querySelectorAll(".doc-slash-item")];
        if (!items.length) return;
        let i = items.findIndex((el) => el.classList.contains("sel"));
        i = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items.forEach((el, k) => el.classList.toggle("sel", k === i));
        items[i].scrollIntoView({ block: "nearest" });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const sel = slash.menu.querySelector(".doc-slash-item.sel") ||
          slash.menu.querySelector(".doc-slash-item");
        if (sel) applySlash(sel.dataset.slash);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeSlash(true);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      if (wrap.dataset.kind === "md") {
        e.preventDefault();
        splitBlock(txt, wrap);
      } else {
        /* keep raw blocks single-node: insert a plain newline */
        e.preventDefault();
        document.execCommand("insertText", false, "\n");
        writeRawGroup(wrap, txt.innerText);
        queueSave();
      }
      return;
    }

    if (e.key === "Backspace") {
      if (wrap.dataset.kind === "md" && docCaretAt(txt, "start")) {
        e.preventDefault();
        mergeBackward(txt, wrap);
      }
      return;
    }

    if (e.key === "ArrowUp" && docCaretAt(txt, "start")) {
      const prev = wrap.previousElementSibling?.querySelector(".doc-block-text");
      if (prev) {
        e.preventDefault();
        docPlaceCaret(prev, "end");
        lastTxt = prev;
      }
      return;
    }
    if (e.key === "ArrowDown" && docCaretAt(txt, "end")) {
      const next = wrap.nextElementSibling?.querySelector(".doc-block-text");
      if (next) {
        e.preventDefault();
        docPlaceCaret(next, "start");
        lastTxt = next;
      }
    }
  });

  surface.addEventListener("click", (e) => {
    const slashItem = e.target.closest?.(".doc-slash-item");
    if (slashItem) {
      applySlash(slashItem.dataset.slash);
      return;
    }
    const med = e.target.closest?.(".doc-media, .doc-embed, .doc-img");
    if (med) {
      selectMediaEl(med);
      return;
    }
    clearMediaSel();
    const check = e.target.closest?.(".doc-check");
    if (check) {
      const wrap = check.closest(".doc-block");
      const start = +wrap.dataset.start;
      const done = wrap.dataset.done === "1";
      wrap.dataset.done = done ? "" : "1";
      wrap.classList.toggle("done", !done);
      lines[start] = (done ? "- [ ] " : "- [x] ") + docInnerOf(lines[start], "todo");
      queueSave();
      return;
    }
    if (e.target.closest?.(".doc-plus")) {
      const wrap = e.target.closest(".doc-block");
      const at = +wrap.dataset.end;
      lines.splice(at, 0, "");
      renderBlocks({ line: at, pos: "start" });
      queueSave();
      return;
    }
    const block = e.target.closest?.(".doc-block");
    if (block && !e.target.closest(".doc-gutter")) {
      const txt = block.querySelector(".doc-block-text");
      if (txt && window.getSelection().isCollapsed) {
        txt.focus();
        lastTxt = txt;
      }
    }
  });

  /* drag & drop block reordering via the grip handle */
  surface.addEventListener("dragstart", (e) => {
    const grip = e.target.closest?.(".doc-grip");
    if (!grip) return;
    const wrap = grip.closest(".doc-block");
    dragRange = { start: +wrap.dataset.start, end: +wrap.dataset.end };
    e.dataTransfer.setData("text/plain", String(dragRange.start));
    e.dataTransfer.effectAllowed = "move";
  });
  surface.addEventListener("dragover", (e) => {
    if (!dragRange && e.dataTransfer && [...e.dataTransfer.types].includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      return;
    }
    if (!dragRange) return;
    const wrap = e.target.closest?.(".doc-block");
    if (!wrap) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const r = wrap.getBoundingClientRect();
    const before = e.clientY < r.top + r.height / 2;
    $$(".doc-block", surface).forEach((b) =>
      b.classList.remove("drop-above", "drop-below")
    );
    wrap.classList.add(before ? "drop-above" : "drop-below");
  });
  surface.addEventListener("drop", (e) => {
    if (!dragRange && e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      insertMediaFiles(e.dataTransfer.files);
      return;
    }
    if (!dragRange) return;
    const wrap = e.target.closest?.(".doc-block");
    e.preventDefault();
    $$(".doc-block", surface).forEach((b) =>
      b.classList.remove("drop-above", "drop-below")
    );
    if (!wrap) {
      dragRange = null;
      return;
    }
    const before = wrap.classList.contains("drop-above") ||
      (!wrap.classList.contains("drop-below") &&
        e.clientY < wrap.getBoundingClientRect().top + wrap.getBoundingClientRect().height / 2);
    const tStart = +wrap.dataset.start;
    const tEnd = +wrap.dataset.end;
    const seg = lines.splice(dragRange.start, dragRange.end - dragRange.start);
    const len = dragRange.end - dragRange.start;
    const shift = (v) => (v > dragRange.start ? v - len : v);
    const insertAt = before ? shift(tStart) : shift(tEnd);
    lines.splice(insertAt, 0, ...seg);
    dragRange = null;
    renderBlocks();
    queueSave();
  });
  surface.addEventListener("dragend", () => {
    dragRange = null;
    $$(".doc-block", surface).forEach((b) =>
      b.classList.remove("drop-above", "drop-below")
    );
  });

  /* clicking empty space below the last block appends one */
  surface.addEventListener("mousedown", (e) => {
    if (e.target !== surface) return;
    e.preventDefault();
    const last = surface.lastElementChild;
    if (last && last.dataset.kind === "md" && !domToMd(last.querySelector(".doc-block-text"))) {
      const txt = last.querySelector(".doc-block-text");
      txt.focus();
      docPlaceCaret(txt, "end");
      lastTxt = txt;
    } else {
      lines.push("");
      renderBlocks({ line: lines.length - 1, pos: "start" });
      queueSave();
    }
  });

  /* ---------- media selection, resizing & deleting ----------
     Click a picture, video, embed or file to select it: a corner handle
     appears for resizing (persisted as a percentage), Delete/Entf removes
     the selection, and right-click offers Delete. */

  let selMedia = null;
  let resizeState = null;

  function clearMediaSel() {
    if (selMedia) selMedia.classList.remove("media-selected");
    selMedia = null;
  }

  function selectMediaEl(el) {
    if (selMedia === el) return;
    clearMediaSel();
    selMedia = el;
    el.classList.add("media-selected");
    if (!el.querySelector(".media-resize-handle")) {
      const h = document.createElement("span");
      h.className = "media-resize-handle";
      h.title = "Drag to resize";
      el.appendChild(h);
    }
  }

  function deleteMediaEl(el) {
    const wrap = el.closest(".doc-block");
    el.remove();
    clearMediaSel();
    if (!wrap || wrap.dataset.kind !== "md") {
      renderBlocks();
      queueSave();
      return;
    }
    const txt = wrap.querySelector(".doc-block-text");
    const start = +wrap.dataset.start;
    const rest = domToMd(txt).trim();
    if (!rest) {
      lines.splice(start, 1);
      if (!lines.length) lines = [""];
      renderBlocks(start > 0 ? { line: start - 1, pos: "end" } : undefined);
    } else {
      lines[start] = prefixOf(wrap) + rest;
      renderBlocks({ line: start, pos: "end" });
    }
    queueSave();
  }

  function deleteBlockEl(wrap) {
    const start = +wrap.dataset.start;
    const end = +wrap.dataset.end;
    clearMediaSel();
    lines.splice(start, Math.max(1, end - start));
    if (!lines.length) lines = [""];
    renderBlocks({ line: Math.max(0, Math.min(start, lines.length - 1)), pos: "end" });
    queueSave();
  }

  window.__docEditorDelete = () => {
    if (selMedia && surface.contains(selMedia)) {
      deleteMediaEl(selMedia);
      return true;
    }
    return false;
  };

  surface.addEventListener("pointerdown", (e) => {
    const h = e.target.closest?.(".media-resize-handle");
    if (!h) return;
    const el = h.closest(".doc-media, .doc-embed, .card-media, .card-embed") || h.parentElement;
    selectMediaEl(el); /* outline + Delete-key support, even for iframe embeds */
    const pw = el.parentElement ? el.parentElement.getBoundingClientRect().width : 0;
    if (!pw) return;
    e.preventDefault();
    e.stopPropagation();
    resizeState = { el, x0: e.clientX, w0: el.getBoundingClientRect().width, pw };
  });
  document.addEventListener("pointermove", (e) => {
    if (!resizeState) return;
    const { el, x0, w0, pw } = resizeState;
    const w = Math.max(60, Math.min(w0 + (e.clientX - x0), pw));
    el.style.width = `${Math.round((w / pw) * 1000) / 10}%`;
  });
  document.addEventListener("pointerup", () => {
    if (!resizeState) return;
    const el = resizeState.el;
    resizeState = null;
    mediaSaveW(el);
    queueSave();
  });

  surface.addEventListener("contextmenu", (e) => {
    if (e.target.closest?.(".doc-gutter")) return;
    const med = e.target.closest?.(".doc-media, .doc-embed, .doc-img");
    const block = e.target.closest?.(".doc-block");
    if (!med && !block) return;
    e.preventDefault();
    if (med) selectMediaEl(med);
    const items = [];
    if (med) items.push({ label: "Delete media", run: () => deleteMediaEl(med) });
    if (block) items.push({ label: "Delete block", run: () => deleteBlockEl(block) });
    docCtxShow(e.clientX, e.clientY, items);
  });

  /* the formatting toolbar stays out of the way until text is selected */
  const toolsEl = $("#doc-tools", main);
  if (docSelHandler) document.removeEventListener("selectionchange", docSelHandler);
  docSelHandler = () => {
    if (!toolsEl.isConnected) return;
    let on = false;
    if (writeMode) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed) {
        const r = sel.getRangeAt(0);
        on = surface.contains(r.commonAncestorContainer) || r.commonAncestorContainer === surface;
      }
    }
    toolsEl.classList.toggle("show", on);
  };
  document.addEventListener("selectionchange", docSelHandler);
  /* clicking a tool must not collapse the text selection */
  toolsEl.addEventListener("mousedown", (e) => e.preventDefault());
  $("#doc-media-file", main).classList.add("media-input");

  renderBlocks();
  syncHistoryButtons();
  refreshCardsView();

  /* ---------- toolbar & tabs ---------- */

  for (const b of $$("#doc-tools .doc-btn", main)) {
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => docBlockCmd(b.dataset.cmd));
  }

  cardsViewHead.onclick = () => {
    cardsViewOpen = !cardsViewOpen;
    refreshCardsView();
  };

  const setMode = (m) => {
    writeMode = m === "write";
    if (docSelHandler) docSelHandler();
    $("#doc-tab-write", main).classList.toggle("active", writeMode);
    $("#doc-tab-preview", main).classList.toggle("active", !writeMode);
    $("#doc-tools", main).style.display = writeMode ? "" : "none";
    /* preview shows ONLY the cards view — the editor steps aside completely */
    editorEl.hidden = !writeMode;
    if (!writeMode) cardsViewOpen = true; /* Preview starts with the cards open */
    refreshCardsView();
  };
  $("#doc-tab-write", main).onclick = () => setMode("write");
  $("#doc-tab-preview", main).onclick = () => {
    closeSlash(true); /* settle a pending "/" before leaving the editor */
    if (saveTimer) flushDoc();
    setMode("preview");
  };
  /* click (or Enter) flips a flashcard, like in a study session */
  cardsViewBody.addEventListener("click", (e) => {
    const pc = e.target.closest?.(".preview-card");
    if (pc) pc.classList.toggle("revealed");
  });
  cardsViewBody.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const pc = e.target.closest?.(".preview-card");
    if (pc) {
      e.preventDefault();
      pc.classList.toggle("revealed");
    }
  });

  /* ---------- derived cards panel ---------- */

  let cardsOpen = true;
  const cardsWrap = $(".doc-cards", main);
  const cardsHead = $("#doc-cards-head", main);
  cardsHead.onclick = () => {
    cardsOpen = !cardsOpen;
    cardsWrap.classList.toggle("open", cardsOpen);
    cardsHead.setAttribute("aria-expanded", String(cardsOpen));
  };

  const findCardLine = (card) => {
    for (let i = 0; i < lines.length; i++) {
      if (typeof lines[i] === "string" && lines[i].includes(card.front)) return i;
    }
    return -1;
  };

  const jumpToCard = (card) => {
    setMode("write");
    const idx = findCardLine(card);
    if (idx === -1) {
      toast("This card is not in the page text (it may be a cloze split)");
      return;
    }
    const el = surface.querySelector(`.doc-block[data-start="${idx}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
    const txt = el.querySelector(".doc-block-text");
    txt.focus();
    docPlaceCaret(txt, "end");
    lastTxt = txt;
  };

  const refreshCards = () => {
    const cs = nodeCards(page.id);
    const nn = cs.filter((c) => isDue(c) || isNew(c)).length;
    const as = cs.length > 0 && nn === 0;
    const sub = $("#doc-subtitle", main);
    if (sub)
      sub.textContent = `${cs.length} card${cs.length === 1 ? "" : "s"} \u00b7 ${
        as ? "all studied" : `${nn} to study`
      }`;
    /* cardsWrap visibility is owned by refreshCardsView() (mode aware) */
    const cnt = $("#doc-cards-count", main);
    if (cnt)
      cnt.textContent = `${cs.length} card${cs.length === 1 ? "" : "s"} from this page`;
    const list = $("#doc-card-list", main);
    if (!list) return; /* the view moved on - nothing to refresh */
    list.innerHTML = "";
    for (const card of cs) {
      const st = cardStatus(card);
      const row = document.createElement("div");
      row.className = "card-row";
      row.innerHTML =
        `<button type="button" class="row-jump" title="Show in editor">
           <span class="front">${renderSide(card.front)}</span>
           <span class="due-tag ${st.cls}">${st.label}</span>
         </button>` +
        `<button type="button" class="row-edit" title="Edit card" aria-label="Edit card">
           <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"
               stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
             <path d="M4 20h4.5L19.5 9a2.1 2.1 0 0 0-3-3L5.5 17 4 20z"/>
             <path d="M13.5 6.5l3 3"/>
           </svg>
         </button>`;
      row.querySelector(".row-jump").onclick = () => jumpToCard(card);
      row.querySelector(".row-edit").onclick = () => editCardDialog(card);
      list.appendChild(row);
    }
    const bs = $("#btn-study", main);
    bs.disabled = !cs.length;
    bs.innerHTML = as ? `${icoRedo()} Study again (${cs.length})` : `${icoPlay()} Study (${nn})`;
    refreshCardsView();
  };
  refreshCards();

  bindBack(main);
  bindCrumbs(main);
  /* the cram decision belongs to click time: the render-time flag goes stale
     the moment cards are studied, added or synced - a stale "all studied"
     made the next click dump every card back into one session */
  $("#btn-study", main).onclick = () => {
    const cs = nodeCards(page.id);
    startSession(page.id, cs.length > 0 && !cs.some((c) => isDue(c) || isNew(c)));
  };
  $("#btn-type", main).onclick = () => {
    page.typeAnswer =
      page.typeAnswer === undefined ? true : page.typeAnswer === true ? false : undefined;
    save();
    render();
    toast(
      page.typeAnswer === undefined
        ? "Page follows the global setting"
        : page.typeAnswer
          ? "Type answers enabled for this page"
          : "Type answers disabled for this page"
    );
  };
  $("#btn-rename", main).onclick = () => renameNodeDialog(page);
  $("#btn-delete-node", main).onclick = () => deleteNodeDialog(page);

  /* test hooks */
  window.__doc.editor = {
    getLines: () => lines.slice(),
    undo: undoDoc,
    redo: redoDoc,
    history: () => ({ undo: undoStack.length, redo: redoStack.length }),
    setLines: (arr) => {
      lines = arr.slice();
      renderBlocks();
      queueSave();
    },
    flush: flushDoc,
    cmd: docBlockCmd,
    blocks: () =>
      [...surface.querySelectorAll(".doc-block")].map((b) => ({
        kind: b.dataset.kind,
        btype: b.dataset.btype,
        start: +b.dataset.start,
        end: +b.dataset.end,
      })),
    jumpToCard,
    updateToolbarSel: () => docSelHandler && docSelHandler(),
    insertFiles: (fl) => insertMediaFiles(fl),
  };
}

window.__doc = { docExtractCards, syncPageCards, renderDoc, docIsCardLine, backItems, stripItemPrefix, save, cardsToText, cardToLines, slashItems: DOC_SLASH_ITEMS, cardContextQuestions };

/* ---------- Review ---------- */

function startSession(nodeId, cram = false) {
  const base = nodeId ? subtreeCards(nodeId) : state.cards;
  const node = nodeId ? getNode(nodeId) : null;
  buildAndStart(base, cram, node ? node.name : null);
}

function startExamSession(examId) {
  const exam = getExam(examId);
  if (exam) buildAndStart(examCards(exam), false, exam.subject);
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/* Interleaving: spread cards from the same page apart so two consecutive
   reviews rarely come from the same topic. Mixing up categories is what
   makes knowledge stick (and it never feels like reading the library
   front to back). Greedy: always draw from the page with the most cards
   left, never the page of the previous card when there is an alternative. */
function interleaveByPage(ids) {
  const byNode = new Map();
  for (const id of ids) {
    const card = state.cards.find((c) => c.id === id);
    const key = card ? card.nodeId : "?";
    if (!byNode.has(key)) byNode.set(key, []);
    byNode.get(key).push(id);
  }
  for (const list of byNode.values()) shuffle(list);
  const out = [];
  let prev = null;
  while (out.length < ids.length) {
    let best = null;
    for (const [key, list] of byNode) {
      if (!list.length || key === prev) continue;
      if (!best || list.length > byNode.get(best).length) best = key;
    }
    if (best === null) best = prev; /* only same-page cards remain */
    out.push(byNode.get(best).shift());
    prev = best;
  }
  return out;
}

function buildAndStart(base, cram, label) {
  const pool = cram ? base.slice() : base.filter((c) => isDue(c) || isNew(c));
  if (!pool.length) {
    toast("Nothing to study right now 🎉");
    return;
  }
  /* Review order for good remembering: due cards come before new ones
     (the soonest exam still goes first), but within each group the order
     is shuffled and pages are interleaved — never the library order.
     Cram sessions keep the page order on purpose. */
  const queue = cram
    ? pool.map((c) => c.id)
    : interleaveByPage([
        ...shuffle(pool.filter(isDue).map((c) => c.id)),
        ...shuffle(pool.filter(isNew).map((c) => c.id)),
      ]);
  session = {
    label,
    queue,
    total: queue.length,
    done: 0,
    reviews: 0,
    again: 0,
    grades: {}, /* per-card grades given during this session */
    flipped: false,
    startedAt: Date.now(),
  };
  setView({ name: "review", nodeId: null, examId: null });
  render();
}

function currentCard() {
  return state.cards.find((c) => c.id === session?.queue[0]);
}

/* scrollIntoView is missing in some engines (tests) — never explode on it */
function scrollIntoViewSafe(el, opts) {
  if (el && typeof el.scrollIntoView === "function") {
    try { el.scrollIntoView(opts); } catch (err) { /* older engines reject options */ }
  }
}

function renderReview(main) {
  /* drop queue entries whose cards no longer exist (deleted mid-session
     elsewhere) so a stale id can never masquerade as a finished session */
  if (session) session.queue = session.queue.filter((id) => state.cards.some((c) => c.id === id));
  const card = currentCard();
  if (!card) return renderSessionEnd(main);

  const page = getCardPage(card);
  const typeOn = typeAnswerFor(card);
  main.innerHTML = `
    ${backBtnHtml()}
    <div class="review-wrap">
      <div class="progress"><div class="progress-bar" style="width:${(session.done / session.total) * 100}%"></div></div>
      <div class="progress-label">
        <span>${esc(session.label || (page ? page.name : "All pages"))}</span>
        <span>${session.done} / ${session.total}</span>
      </div>

      ${
        session.flipped
          ? ""
          : (() => {
              const qs = cardContextQuestions(card);
              return qs.length
                ? `<div class="card-context" title="This card sits under these questions on its page">${qs
                    .map((q) => `<span class="ctx-q">${esc(q)}</span>`)
                    .join('<span class="ctx-sep">\u203a</span>')}</div>`
                : "";
            })()
      }
      <div class="flashcard" id="flashcard" role="button" aria-label="Flip card" tabindex="0">
        ${session.flipped ? '<span class="side-label">Answer</span>' : ""}
        <div class="content">${
          session.flipped ? answerHtml(card) : renderSide(card.front)
        }</div>
        ${typedFeedbackHtml()}
        ${session.flipped ? "" : `<span class="hint">${
          typeOn ? "Type the answer below, or click the card to reveal" : "Click or press Space to reveal"
        }</span>`}
      </div>

      ${!session.flipped && typeOn ? typeRowHtml(card) : ""}
      ${
        session.flipped && !verdictPending()
          ? gradeRowHtml(card, session.selGrade ?? suggestedGrade(card))
          : ""
      }
      ${
        session.flipped && !verdictPending()
          ? `<div class="grade-hint hint">Enter confirms the highlighted button · ←/→ picks another</div>`
          : ""
      }
      <div class="review-footer">
        <button class="btn btn-ghost" id="btn-edit-card">${strokeIcon(`<path d="M4 20l1.2-4.2L16.6 4.4a2.1 2.1 0 0 1 3 3L8.2 18.8Z" /><path d="m14.5 6.5 3 3" />`)} Edit card</button>
        <button class="btn btn-ghost" id="btn-exit">${strokeIcon(`<path d="M6 6l12 12M18 6 6 18" />`)} Exit review</button>
      </div>
    </div>`;

  $("#flashcard", main).onclick = flip;
  bindBack(main);
  $("#btn-exit", main).onclick = exitReview;
  $("#btn-edit-card", main).onclick = () => editCardDialog(card);
  if (!session.flipped && typeOn) {
    const inputs = $$(".type-row input", main);
    (inputs[0] || { focus() {} }).focus();
    inputs.forEach((ti, idx) =>
      ti.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          /* multi-answer cards: Enter advances to the next answer field,
             the last field (or the Check button) submits them all */
          const next = inputs[idx + 1];
          if (next) {
            /* autohide: collapse the answered field behind the caret */
            if (ti.value.trim()) ti.classList.add("done");
            next.focus();
          }
          else submitTyped();
        }
      })
    );
    /* autoscroll keeps the active answer field in view; focusing a
       collapsed field re-expands it for corrections */
    inputs.forEach((ti) =>
      ti.addEventListener("focus", () => {
        ti.classList.remove("done");
        scrollIntoViewSafe(ti, { block: "nearest", behavior: "smooth" });
      })
    );
    /* a long question can push the first field below the fold */
    scrollIntoViewSafe(inputs[0], { block: "nearest", behavior: "smooth" });
    $("#btn-check", main).onclick = submitTyped;
  }
  if (session.flipped) bindGradeButtons(main, card);
  if (session.flipped) {
    /* autoscroll: bring an open verdict question or the grade buttons into
       view, so long (multi-answer) cards never hide them below the fold */
    scrollIntoViewSafe(
      $(".tf-row.close", main) || $(".grade-row", main) || $(".review-footer", main),
      { block: "nearest", behavior: "smooth" }
    );
  }
  $$(".tf-verdict", main).forEach((b) =>
    (b.onclick = () =>
      resolveTypedClose(
        b.dataset.ok === "1",
        b.dataset.idx !== undefined ? Number(b.dataset.idx) : undefined
      ))
  );
}

function typeRowHtml(card) {
  const items = card && card.type !== "cloze" ? backItems(card) : [];
  if (items.length > 1) {
    const inputs = items
      .map(
        (_, i) =>
          `<input class="type-input" data-idx="${i}" autocomplete="off" autocapitalize="off"
             spellcheck="false" placeholder="Answer ${i + 1} of ${items.length}"
             aria-label="Answer ${i + 1} of ${items.length}" />`
      )
      .join("");
    return `
    <div class="type-row multi">
      <div class="type-inputs">${inputs}</div>
      <button class="btn btn-primary" id="btn-check">Check</button>
    </div>`;
  }
  return `
    <div class="type-row">
      <input id="type-input" autocomplete="off" autocapitalize="off" spellcheck="false"
             placeholder="Type the answer, then press Enter" />
      <button class="btn btn-primary" id="btn-check">Check</button>
    </div>`;
}

function typedFeedbackHtml() {
  if (!session.flipped || session.typed === undefined) return "";
  const askRow = (i, typed, want) => `
    <div class="tf-row close">
      \u2714? Answer ${i + 1}: you typed \u201c${esc(typed)}\u201d \u2014 expected \u201c${esc(want)}\u201d
      <span class="tf-ask">Count it as correct?
        <button type="button" class="tf-verdict" data-ok="1" data-idx="${i}">Correct <span class="tf-key">\u21e71</span></button>
        <button type="button" class="tf-verdict" data-ok="0" data-idx="${i}">Wrong <span class="tf-key">\u21e72</span></button>
      </span>
    </div>`;
  if (Array.isArray(session.typedMulti)) {
    const rows = session.typedMulti
      .map((r, i) => {
        const want = (session.typedExpected || [])[i] ?? "";
        if (r.v === "close")
          return askRow(i, r.typed, want);
        return r.ok
          ? `<div class="tf-row ok">\u2714 Answer ${i + 1}: ${esc(want)}${r.v === "ok" && normAnswer(r.typed) !== normAnswer(want) ? " (smart match)" : ""}</div>`
          : `<div class="tf-row bad">\u2718 Answer ${i + 1}: you typed \u201c${esc(
              r.typed
            )}\u201d \u2014 expected \u201c${esc(want)}\u201d</div>`;
      })
      .join("");
    return `<div class="typed-feedback ${
      session.typedOk ? "correct" : "wrong"
    } multi">${rows}</div>`;
  }
  if (session.typedVerdict === "close")
    return `<div class="typed-feedback close">
      <div class="tf-row close">
        \u2714? You typed \u201c${esc(session.typed)}\u201d \u2014 expected \u201c${esc(session.typedBack)}\u201d
        <span class="tf-ask">Count it as correct?
          <button type="button" class="tf-verdict" data-ok="1">Correct <span class="tf-key">\u21e71</span></button>
          <button type="button" class="tf-verdict" data-ok="0">Wrong <span class="tf-key">\u21e72</span></button>
        </span>
      </div>
    </div>`;
  return session.typedOk
    ? `<div class="typed-feedback correct">\u2714 Correct${session.typedVerdict === "ok" && normAnswer(session.typed) !== normAnswer(session.typedBack) ? " (smart match)" : ""}</div>`
    : `<div class="typed-feedback wrong">\u2718 You typed: ${esc(session.typed)}</div>`;
}

function normAnswer(s) {
  return s
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.,!?;:'"„“”()\[\]]+/g, "");
}

/* ---------- intelligent answer check (100% local, offline) ----------
   No cloud model: a deterministic pipeline decides whether a typed answer is
   semantically right.  1) exact match after normalization, 2) article and
   number-word folding, 3) typo tolerance (Levenshtein similarity),
   4) stopword-stripped stem overlap (word order and filler words do not
   matter).  Borderline cases are never guessed \u2014 the user confirms. */

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

const SMART_SYNONYMS = {
  js: "javascript",
  cpu: "processor", prozessor: "processor",
  pc: "computer", rechner: "computer",
  handy: "smartphone", phone: "smartphone",
  webseite: "website", internetseite: "website", homepage: "website",
  pic: "image", picture: "image", bild: "image",
  movie: "film",
  auto: "car", automobile: "car",
  notebook: "laptop",
};
const SMART_NUMBERS = {
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6",
  seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12",
  null: "0", eins: "1", zwei: "2", drei: "3", vier: "4", fünf: "5",
  sechs: "6", sieben: "7", acht: "8", neun: "9", zehn: "10",
};
const SMART_STOPWORDS = new Set(
  ("a an the and or of to in on for with is are was were be been it its this that " +
   "by as at from into not no do does did can could will would must der die das den " +
   "dem des ein eine einen einem einer eines und oder von zu in an auf fur fuer mit " +
   "ist sind war waren sein werden kann koennen muss nicht kein keine man sich").split(" ")
);

function smartStem(w) {
  let t = w;
  for (const suf of ["ungen", "heiten", "ingen", "endes", "ende", "esten", "eres"]) {
    if (t.length > suf.length + 3 && t.endsWith(suf)) return t.slice(0, -suf.length);
  }
  for (const suf of ["ies", "es", "en", "er", "e", "s", "n"]) {
    if (t.length > suf.length + 2 && t.endsWith(suf)) return t.slice(0, -suf.length);
  }
  return t;
}

function smartTokens(text) {
  return normAnswer(text)
    .split(" ")
    .filter(Boolean)
    .map((w) => SMART_NUMBERS[w] ?? SMART_SYNONYMS[w] ?? w)
    .filter((w) => !SMART_STOPWORDS.has(w))
    .map(smartStem)
    .filter((w) => w.length > 1);
}

function smartTokensRaw(text) {
  /* tokens before stemming \u2014 used for exact-phrase token comparison */
  return normAnswer(text)
    .split(" ")
    .filter(Boolean)
    .map((w) => SMART_NUMBERS[w] ?? SMART_SYNONYMS[w] ?? w)
    .filter((w) => !SMART_STOPWORDS.has(w));
}

/* verdict: "ok" (accepted), "close" (borderline \u2014 the user decides) or "bad" */
function verdictAgainst(a, b) {
  if (!b) return "bad";
  if (a === b) return "ok";
  const fold = (t) => t.replace(/^(the|a|an|der|die|das|ein|eine|einen|einem|einer) /, "");
  if (fold(a) === fold(b)) return "ok";
  const lev = 1 - levenshtein(a, b) / Math.max(a.length, b.length, 1);
  if (lev >= 0.85) return "ok";
  if (lev >= 0.72) return "close";
  const ra = smartTokensRaw(a);
  const rb = smartTokensRaw(b);
  if (ra.length && rb.length && ra.join(" ") === rb.join(" ")) return "ok";
  const ta = smartTokens(a);
  const tb = smartTokens(b);
  if (ta.length && tb.length) {
    /* token-level fuzzy matching: one typo inside a word of a long answer
       no longer sinks the whole verdict */
    const sim = (x, y) => 1 - levenshtein(x, y) / Math.max(x.length, y.length, 1);
    const hit = (t) => ta.some((x) => x === t || (t.length >= 4 && x.length >= 4 && sim(x, t) >= 0.8));
    const matched = tb.filter(hit);
    const covered = ta.filter((x) => tb.some((t) => t === x || (t.length >= 4 && x.length >= 4 && sim(x, t) >= 0.8)));
    const coverage = covered.length / ta.length; /* expected content found */
    const extras = tb.length - matched.length; /* extra content typed */
    const dice = (2 * matched.length) / (ta.length + tb.length);
    if (coverage >= 0.99 && extras <= 1) return "ok";
    if (dice >= 0.99) return "ok";
    if (coverage >= 0.99) return "close";
    if (dice >= 0.6 || coverage >= 0.7) return "close";
  }
  /* the typed answer may simply embed the expected one (or most of it) */
  if (a.length >= 4 && b.includes(a)) return "ok";
  if (b.length >= 4 && a.includes(b) && b.length >= a.length * 0.6) return "close";
  return "bad";
}

/* what the back of a card actually means: the raw text becomes a small set
   of acceptable answers.  Every line of a multiline back is an answer of its
   own, "Paris (France)" also accepts "Paris", "input/output" accepts either
   word, and import hints plus list prefixes disappear. */
function answerVariantsOf(back) {
  const out = [];
  const push = (s) => {
    const t = String(s ?? "").replace(/\s+/g, " ").trim();
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  const items = backItems({ back });
  const multi = items.length > 1;
  push(String(back ?? ""));
  for (const it of items) {
    const base = stripImportHints(stripItemPrefix(it)).trim();
    push(base);
    const pm = base.match(/^(.*?)\s*\(([^)]+)\)\s*(.*)$/);
    if (pm) {
      push([pm[1], pm[3]].join(" "));
      push(`${pm[1]} ${pm[2]} ${pm[3]}`);
    }
    if (!multi) {
      const slash = base.split("/");
      if (slash.length === 2 && slash.every((x) => stripInlineMd(x).trim().length > 1)) {
        push(stripInlineMd(slash[0]));
        push(stripInlineMd(slash[1]));
      }
    }
  }
  if (!out.length) push(stripItemPrefix(String(back ?? "")));
  return out;
}

function answerVerdict(expected, typed) {
  const a0 = normAnswer(expected || "");
  const b = normAnswer(typed || "");
  if (!b) return "bad";
  if (a0 === b) return "ok";
  /* judge against the back as written first, then against everything the
     back also means (parentheses, alternatives, multiline answers) */
  let best = verdictAgainst(a0, b);
  if (best === "ok") return "ok";
  for (const v of answerVariantsOf(expected)) {
    const a = normAnswer(v);
    if (!a || a === a0) continue;
    const r = verdictAgainst(a, b);
    if (r === "ok") return "ok";
    if (r === "close") best = "close";
  }
  return best;
}

const smartCheckOn = () => state.answerCheck === "smart";

/* a borderline verdict is waiting for the user to confirm it */
function verdictPending() {
  if (!session || !session.flipped) return false;
  if (Array.isArray(session.typedMulti))
    return session.typedMulti.some((r) => r.v === "close");
  return session.typedVerdict === "close";
}

/* exposed for the test suite and for power users in the console */
window.__check = { answerVerdict, verdictAgainst, answerVariantsOf, verdictFor, levenshtein, smartTokens };

function resolveTypedClose(ok, idx) {
  if (!verdictPending()) return;
  if (Array.isArray(session.typedMulti)) {
    const row = session.typedMulti[idx ?? session.typedMulti.findIndex((r) => r.v === "close")];
    if (row) {
      row.v = ok ? "ok" : "bad";
      row.ok = ok;
    }
    session.typedOk = session.typedMulti.every((r) => r.ok);
  } else {
    session.typedVerdict = ok ? "ok" : "bad";
    session.typedOk = ok;
  }
  if (verdictPending()) {
    /* a multi-answer card still has an open verdict \u2014 wait for it */
    render();
    return;
  }
  /* the decision IS the grade: correct continues with the suggested grade,
     wrong counts as Again \u2014 the four grade buttons never show up here */
  const card = currentCard();
  if (card) gradeCard(card, suggestedGrade(card));
  else render();
}

function verdictFor(expected, typed) {
  if (!smartCheckOn()) return normAnswer(typed) === normAnswer(expected || "") ? "ok" : "bad";
  return answerVerdict(expected, typed);
}

function submitTyped() {
  const card = currentCard();
  if (!session || session.flipped || !card) return;
  const inputs = $$(".type-row .type-input");
  if (inputs.length > 1) {
    const items = backItems(card);
    session.typedExpected = items.map(stripItemPrefix);
    session.typedMulti = inputs.map((inp, i) => {
      const want = stripItemPrefix(items[i] ?? "");
      const v = verdictFor(want, inp.value);
      return { typed: inp.value, ok: v === "ok", v };
    });
    session.typed = session.typedMulti.map((r) => r.typed).filter(Boolean).join(" | ");
    session.typedOk = session.typedMulti.every((r) => r.ok);
  } else {
    const input = $("#type-input");
    session.typed = input ? input.value : "";
    session.typedVerdict = verdictFor(card.back || "", session.typed);
    session.typedBack = card.back || "";
    session.typedOk = session.typedVerdict === "ok";
    session.typedMulti = null;
  }
  session.flipped = true;
  render();
}

function renderExam(main, examId) {
  const exam = getExam(examId);
  if (!exam) {
    view = { name: "home", examId: null };
    return render();
  }
  const info = examInfo(exam);
  const studyable = examCards(exam).filter((c) => isDue(c) || isNew(c)).length;
  const pct = info.total ? Math.round((info.learned / info.total) * 100) : 0;
  const pace = info.fresh
    ? ` · learn ~${info.needPerDay} new card${info.needPerDay === 1 ? "" : "s"}/day to be ready`
    : " · all cards learned — keep up your reviews";

  const pages = state.nodes.filter((n) => n.type === "page");
  const assignedPageIds = new Set(exam.pageIds);
  const looseCards = state.cards.filter((c) => !assignedPageIds.has(c.nodeId));

  main.innerHTML = `
    ${backBtnHtml()}
    <div class="view">
      <div class="view-header">
        <div>
          <h1>${icoCalendar()} ${esc(exam.subject)}</h1>
          <p class="subtitle">${
            info.passed
              ? `${fmtDate(exam.date)} — date passed`
              : `${fmtDate(exam.date)} — in ${info.daysLeft} day${info.daysLeft === 1 ? "" : "s"}`
          }</p>
        </div>
        <div class="actions">
          <button class="btn btn-primary" id="btn-study-exam" ${
            studyable ? "" : "disabled"
          }>▶ Study (${studyable})</button>
          <button class="btn btn-ghost" id="btn-edit-exam">Edit</button>
          <button class="btn btn-danger" id="btn-delete-exam">Delete</button>
        </div>
      </div>

      <div class="exam-banner">
        <strong>${info.learned} of ${info.total} assigned cards learned${pace}</strong>
        <div class="progress"><div class="progress-bar" style="width:${pct}%"></div></div>
      </div>

      ${searchBoxHtml("sb-exam", "exam-pick-search", "Search pages and cards\u2026", examPickQuery)}
      <div class="row-header"><h2>Pages</h2></div>
      <div class="assign-list" id="page-assign">
        ${
          pages.length
            ? pages
                .map(
                  (p) => `
          <label class="assign-row">
            <input type="checkbox" data-page-id="${p.id}" ${
                    exam.pageIds.includes(p.id) ? "checked" : ""
                  } />
            <span class="name">${esc(pathLabel(p.id))}</span>
            <span class="meta">${nodeCards(p.id).length} cards</span>
          </label>`
                )
                .join("")
            : `<div class="empty">No pages yet — create one first, or assign cards below.</div>`
        }
      </div>

      <div class="row-header"><h2>Individual cards</h2></div>
      <p class="subtitle" style="margin-bottom:0.75rem;">
        Cards from the pages above are already included — these are the rest.
      </p>
      <div class="assign-list" id="card-assign">
        ${
          looseCards.length
            ? looseCards
                .map((c) => {
                  const p = getCardPage(c);
                  return `
          <label class="assign-row">
            <input type="checkbox" data-card-id="${c.id}" ${
                    exam.cardIds.includes(c.id) ? "checked" : ""
                  } />
            <span class="name">${renderSide(c.front)}</span>
            <span class="meta">${p ? esc(pathLabel(p.id)) : ""}</span>
          </label>`;
                })
                .join("")
            : `<div class="empty">All cards are covered through their pages.</div>`
        }
      </div>
    </div>`;

  bindBack(main);
  const applyPickFilter = () => {
    const t = examPickQuery.trim().toLowerCase();
    $$("#page-assign .assign-row, #card-assign .assign-row", main).forEach((row) => {
      row.style.display = !t || row.textContent.toLowerCase().includes(t) ? "" : "none";
    });
  };
  applyPickFilter();
  $("#exam-pick-search", main).oninput = (e) => {
    examPickQuery = e.target.value;
    applyPickFilter();
  };
  $("#btn-study-exam", main).onclick = () => startExamSession(examId);
  $("#btn-edit-exam", main).onclick = () => examDialog(exam);
  $("#btn-delete-exam", main).onclick = () => deleteExamDialog(exam);

  $$("#page-assign input", main).forEach((cb) => {
    cb.onchange = () => {
      exam.pageIds = exam.pageIds.filter((id) => id !== cb.dataset.pageId);
      if (cb.checked) exam.pageIds.push(cb.dataset.pageId);
      save();
      render();
    };
  });
  $$("#card-assign input", main).forEach((cb) => {
    cb.onchange = () => {
      exam.cardIds = exam.cardIds.filter((id) => id !== cb.dataset.cardId);
      if (cb.checked) exam.cardIds.push(cb.dataset.cardId);
      save();
      render();
    };
  });
}

function renderExams(main) {
  const exams = state.exams
    .map((e) => ({ exam: e, info: examInfo(e) }))
    .sort((a, b) => a.info.end - b.info.end);

  main.innerHTML = `
    ${backBtnHtml()}
    <div class="view">
      <div class="view-header">
        <div>
          <h1>Exams</h1>
          <p class="subtitle">${
            exams.length
              ? "Your exams at a glance."
              : "Schedule an exam to pace your learning."
          }</p>
        </div>
        <div class="actions">
          <button class="btn btn-primary" id="btn-new-exam-page">${icoCalendar()} New exam</button>
        </div>
      </div>

      <div class="exam-list">
        ${
          exams.length
            ? exams
                .map(({ exam, info }) => {
                  const pct = info.total
                    ? Math.round((info.learned / info.total) * 100)
                    : 0;
                  return `
          <button class="exam-chip" data-exam="${exam.id}">
            <span class="name">${icoCalendar()} ${esc(exam.subject)} — ${fmtDate(
                    exam.date
                  )} · ${
                    info.passed
                      ? "date passed"
                      : `in ${info.daysLeft} day${
                          info.daysLeft === 1 ? "" : "s"
                        }`
                  }</span>
            <span class="meta">${info.learned}/${info.total} learned${
                    info.fresh
                      ? ` · ~${info.needPerDay} new/day`
                      : " · all learned"
                  }</span>
            <div class="progress"><div class="progress-bar" style="width:${pct}%"></div></div>
          </button>`;
                })
                .join("")
            : `<div class="empty">No exams yet.<br>Click “New exam” to schedule one.</div>`
        }
      </div>
    </div>`;

  $$(".exam-chip", main).forEach((el) => {
    el.onclick = () => {
      setView({ name: "exam", examId: el.dataset.exam });
      render();
    };
  });
  bindBack(main);
  $("#btn-new-exam-page", main).onclick = () => examDialog();
}

function examDialog(exam = null) {
  openModal(`
    <div class="modal-inner">
      <h2>${exam ? "Edit exam" : "New exam"}</h2>
      <p class="subtitle" style="margin:-0.75rem 0 1rem;">
        New cards are paced day by day, and reviews are pulled in before the
        exam so everything is fresh.
      </p>
      <div class="field">
        <label for="f-subject">Subject</label>
        <input id="f-subject" name="subject" placeholder="e.g. History final" value="${
          exam ? esc(exam.subject) : ""
        }" autocomplete="off" />
        <div class="error">Please enter a subject.</div>
      </div>
      <div class="field">
        <label for="f-exam">Date</label>
        <input type="date" id="f-exam" name="exam" value="${exam ? exam.date : ""}" />
        <div class="error">Please pick a date.</div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="btn-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary">${exam ? "Save" : "Create exam"}</button>
      </div>
    </div>`);
  modalForm.dataset.action = "exam";
  modalForm.dataset.editing = exam ? exam.id : "";
  $("#btn-cancel", modalForm).onclick = () => modal.close();
}

function submitExam() {
  const subject = modalForm.elements.subject.value.trim();
  const date = modalForm.elements.exam.value;
  const okSubject = fieldErr("subject", !subject);
  const okDate = fieldErr("exam", !date);
  if (!okSubject || !okDate) return;

  if (modalForm.dataset.editing) {
    const exam = getExam(modalForm.dataset.editing);
    if (exam) {
      exam.subject = subject;
      exam.date = date;
    }
    save();
    modal.close();
    render();
    toast("Exam updated");
  } else {
    const exam = { id: uid(), subject, date, pageIds: [], cardIds: [] };
    state.exams.push(exam);
    save();
    modal.close();
    setView({ name: "exam", examId: exam.id });
    render();
    toast("Exam created — now assign pages or cards");
  }
}

function deleteExamDialog(exam) {
  openModal(`
    <div class="modal-inner">
      <h2>Delete “${esc(exam.subject)}”?</h2>
      <p class="subtitle">Assigned pages and cards stay untouched. This cannot be undone.</p>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="btn-cancel">Cancel</button>
        <button type="button" class="btn btn-danger" id="btn-confirm">Delete exam</button>
      </div>
    </div>`);
  modalForm.dataset.action = "";
  $("#btn-cancel", modalForm).onclick = () => modal.close();
  $("#btn-confirm", modalForm).onclick = () => {
    state.exams = state.exams.filter((e) => e.id !== exam.id);
    save();
    modal.close();
    setView({ name: "home", examId: null });
    render();
    toast("Exam deleted");
  };
}

/* ---------- Exam dialogs (restored - they were dropped by the
   wiki-editor refactor, leaving every New/Edit/Delete exam button
   pointing at a missing function) ---------- */

function getCardPage(card) {
  return state.nodes.find((n) => n.id === card.nodeId);
}

/* the questions a card sits under in its page: sub-cards that are indented
   below other cards show those higher-level questions as context while
   studying, so an answer never appears out of thin air */
function cardContextQuestions(card) {
  const page = getCardPage(card);
  if (!page || !page.content) return [];
  const lines = String(page.content).split("\n");
  const indentOf = (s) => (s.match(/^\s*/) || [""])[0].length;
  const frontOf = (L) => {
    if (/^\s*(```|<)/.test(L)) return null;
    let T = L.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim();
    T = stripImportHints(T).trim();
    if (!T) return null;
    if (clozeParts(T).length) return stripInlineMd(T).trim();
    if (/^#{1,3}\s|^>\s?/.test(T)) return null;
    const lm = T.match(/^(.{2,}?)\s*(>>|==|::)\s*(.*)$/);
    if (!lm) return null;
    return stripInlineMd(lm[1]).trim();
  };
  /* find the line this card was written on */
  let idx = -1;
  let inFence = false;
  const want = String(card.front || "").trim();
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const f = frontOf(lines[i]);
    if (f !== null && f === want) {
      idx = i;
      break;
    }
  }
  if (idx <= 0) return [];
  /* walk up to the nearest less-indented card lines */
  const out = [];
  let cur = indentOf(lines[idx]);
  for (let j = idx - 1; j >= 0 && out.length < 3; j--) {
    if (/^\s*$/.test(lines[j]) || /^\s*```/.test(lines[j])) continue;
    const ind = indentOf(lines[j]);
    if (ind >= cur) continue;
    const f = frontOf(lines[j]);
    if (f) {
      out.unshift(f);
      cur = ind;
    }
  }
  return out;
}

function answerHtml(card) {
  if (card.type === "cloze") {
    return (
      renderSide(card.front, card.clozeIndex) +
      `<span class="hint">Cloze answer: <strong>${esc(card.back)}</strong></span>`
    );
  }
  return backAnswerHtml(card);
}

/* Auto-selection, step by step — Flashy picks the grade it expects for this
   card and pre-highlights it; Enter confirms, ←/→ picks another, 1-4 grade
   directly. The suggestion follows, in order of confidence:
   1. a typed answer that was just wrong              → Again
   2. a typed answer that was just correct            → Good (Easy on mature cards)
   3. the card failed earlier in this session         → Hard (conservative next step)
   4. a card that keeps slipping (lapses / low ease)  → Hard
   5. a mature card (interval ≥ 21 days)              → Easy
   6. everything else (new & young cards)             → Good */
function suggestedGrade(card) {
  if (!card) return 2;
  if (session?.typedOk === false) return 0;
  if (session?.typedOk === true) return (card.interval ?? 0) >= 21 ? 3 : 2;
  if (session?.grades?.[card.id] === 0) return 1;
  if (card.reps > 0 && ((card.lapses ?? 0) >= 2 || (card.ease ?? 2.5) < 2.1)) return 1;
  if ((card.interval ?? 0) >= 21) return 3;
  return 2;
}

function gradeRowHtml(card, sel) {
  const previews = [0, 1, 2, 3].map((g) => {
    const s = schedule(card, g);
    return g === 0 ? "1m" : fmtInterval(s.due - Date.now());
  });
  const defs = [
    ["again", "Again", "0", previews[0]],
    ["hard", "Hard", "1", previews[1]],
    ["good", "Good", "2", previews[2]],
    ["easy", "Easy", "3", previews[3]],
  ];
  return `
    <div class="grade-row">
      ${defs
        .map(
          ([cls, label, key, next]) => `
        <button class="grade-btn ${cls}${Number(key) === sel ? " sel" : ""}" data-grade="${key}">
          <span>${label}</span>
          <span class="key">${key} · ${next}</span>
        </button>`
        )
        .join("")}
    </div>`;
}

function bindGradeButtons(main, card) {
  $$(".grade-btn", main).forEach((btn) => {
    btn.onclick = () => gradeCard(card, Number(btn.dataset.grade));
  });
}

function flip() {
  if (!session || session.flipped || !currentCard()) return;
  session.flipped = true;
  session.selGrade = null; /* fall back to the suggested grade */
  render();
}

function gradeCard(card, grade) {
  session.typed = undefined;
  session.typedOk = undefined;
  session.typedMulti = null;
  session.typedExpected = null;
  session.selGrade = null;
  const s = schedule(card, grade);

  /* Statistics: remember every review (grades 0-3) for retention & activity */
  state.log.push({ t: Date.now(), g: grade });
  if (state.log.length > 2000) state.log = state.log.slice(-2000);

  /* Exam scheduler: never push a review past the exam date */
  const examEnd = cardExamTs(card);
  if (examEnd !== Infinity && s.due > examEnd) s.due = examEnd;
  Object.assign(card, s, {
    reps: card.reps + 1,
    lapses: card.lapses + (grade === 0 ? 1 : 0),
  });

  session.queue.shift();
  session.reviews = (session.reviews || 0) + 1;
  /* Pomodoro: count reviews answered inside the current focus round */
  if (pomo.running && pomo.phase === "work") pomo.studied++;
  if (grade === 0) {
    /* the card is NOT finished — it comes back later in this session, so it
       must not bump the counter and can never push it past the session total */
    session.again++;
    session.grades[card.id] = 0;
    /* comes back soon, with a bit of variability so it never sits at a
       predictable fixed slot */
    const back = Math.min(2 + Math.floor(Math.random() * 3), session.queue.length);
    session.queue.splice(back, 0, card.id);
  } else {
    session.done++;
    session.grades[card.id] = grade;
  }

  if (!session.queue.length) {
    updateStreak();
  }
  save();
  session.flipped = false;
  render();
}

/* ---------- Statistics ---------- */

const LONG_TERM_DAYS = 21;

function memoryStage(c) {
  if (c.reps === 0) return "new";
  return c.interval >= LONG_TERM_DAYS ? "long" : "short";
}

function cardStrength(c) {
  if (c.reps === 0) return 0;
  return Math.max(3, Math.min(100, Math.round((c.interval / 60) * 100)));
}

function retentionOf(entries) {
  if (!entries.length) return null;
  return Math.round((entries.filter((e) => e.g > 0).length / entries.length) * 100);
}

function barChart(counts, labels) {
  const max = Math.max(...counts, 1);
  return `<div class="chart">
    ${counts
      .map(
        (v, i) => `
    <div class="chart-col" title="${labels[i]}: ${v}">
      <span class="chart-value">${v || ""}</span>
      <div class="chart-track"><div class="chart-bar" style="height:${Math.round((v / max) * 100)}%"></div></div>
      <span class="chart-label">${labels[i]}</span>
    </div>`
      )
      .join("")}
  </div>`;
}

function renderStats(main) {
  const cards = state.cards;
  const log = state.log;
  const total = cards.length;
  const due = cards.filter(isDue).length;
  const fresh = cards.filter(isNew).length;
  const now = Date.now();

  const startToday = new Date();
  startToday.setHours(0, 0, 0, 0);
  const todayStart = startToday.getTime();

  /* memory distribution: new vs short-term vs long-term */
  const stages = { new: 0, short: 0, long: 0 };
  cards.forEach((c) => stages[memoryStage(c)]++);
  const pct = (n) => (total ? Math.round((n / total) * 100) : 0);
  const rawStrength = total
    ? cards.reduce((a, c) => a + cardStrength(c), 0) / total
    : 0;
  const avgStrength = Math.round(rawStrength);
  /* a real but tiny average (many new cards, a few just started) must not
     display as a flat 0% — that would read as "nothing in memory" */
  const strengthLabel =
    avgStrength === 0 && rawStrength > 0 ? "<1%" : `${avgStrength}%`;
  const strengthWidth = avgStrength === 0 && rawStrength > 0 ? 1 : avgStrength;

  /* remembering: retention + grade mix */
  const retAll = retentionOf(log);
  const ret30 = retentionOf(log.filter((e) => e.t >= now - 30 * DAY));
  const gradeCounts = [0, 0, 0, 0];
  log.forEach((e) => gradeCounts[e.g]++);
  const pctOfLog = (n) => (log.length ? Math.round((n / log.length) * 100) : 0);
  const gradeNames = ["Again", "Hard", "Good", "Easy"];
  const gradeColors = ["var(--again)", "var(--hard)", "var(--good)", "var(--easy)"];

  /* activity: reviews per day, last 14 days */
  const ACT_DAYS = 14;
  const perDay = Array.from({ length: ACT_DAYS }, () => 0);
  log.forEach((e) => {
    const idx = ACT_DAYS - 1 - Math.floor((todayStart - e.t) / DAY);
    if (idx >= 0 && idx < ACT_DAYS) perDay[idx]++;
  });
  const dayLabel = (t) =>
    new Date(t)
      .toLocaleDateString(undefined, { weekday: "short" })
      .slice(0, 2);
  const actLabels = Array.from({ length: ACT_DAYS }, (_, i) =>
    dayLabel(todayStart + (i - ACT_DAYS + 1) * DAY)
  );

  /* workload forecast: reviews due over the next 7 days */
  const forecast = Array.from({ length: 7 }, () => 0);
  cards.forEach((c) => {
    if (c.reps === 0) return;
    const idx = Math.floor((c.due - todayStart) / DAY);
    if (idx < 0) forecast[0]++;
    else if (idx < 7) forecast[idx]++;
  });
  const fcLabels = Array.from({ length: 7 }, (_, i) =>
    i === 0 ? "Today" : dayLabel(todayStart + i * DAY)
  );

  /* focus: pomodoro rounds over the last 7 days */
  const FOCUS_DAYS = 7;
  const pomoToday = state.pomo.history[dayKey()] || { rounds: 0, minutes: 0, cards: 0 };
  const focusPerDay = Array.from({ length: FOCUS_DAYS }, (_, i) =>
    state.pomo.history[dayKey(todayStart + (i - FOCUS_DAYS + 1) * DAY)]?.rounds || 0
  );
  const focusLabels = Array.from({ length: FOCUS_DAYS }, (_, i) =>
    dayLabel(todayStart + (i - FOCUS_DAYS + 1) * DAY)
  );

  main.innerHTML = `
    ${backBtnHtml()}
    <div class="view">
      <div class="view-header">
        <div>
          <h1>${icoStats()} Statistics</h1>
          <p class="subtitle">Your memory at a glance.</p>
        </div>
      </div>

      <div class="stats">
        <div class="stat accent"><div class="value">${due}</div><div class="label">Due now</div></div>
        <div class="stat"><div class="value">${fresh}</div><div class="label">New cards</div></div>
        <div class="stat"><div class="value">${ret30 === null ? "—" : ret30 + "%"}</div><div class="label">Retention · 30 days</div></div>
        <div class="stat"><div class="value">${state.streak}${state.streak ? "🔥" : ""}</div><div class="label">Day streak</div></div>
      </div>

      <div class="row-header"><h2>Memory</h2></div>
      <div class="stat-card">
        ${
          total
            ? `<div class="mem-bar">
          <div class="seg seg-new" style="flex:${stages.new}"></div>
          <div class="seg seg-short" style="flex:${stages.short}"></div>
          <div class="seg seg-long" style="flex:${stages.long}"></div>
        </div>`
            : `<div class="empty">No cards yet — start studying to build memory.</div>`
        }
        <div class="legend">
          <span class="legend-item"><i class="dot seg-new"></i>New · ${stages.new} (${pct(stages.new)}%)</span>
          <span class="legend-item"><i class="dot seg-short"></i>Short-term memory · ${stages.short} (${pct(stages.short)}%)</span>
          <span class="legend-item"><i class="dot seg-long"></i>Long-term memory · ${stages.long} (${pct(stages.long)}%)</span>
        </div>
        <p class="hint">Cards reach long-term memory once their review interval grows past ${LONG_TERM_DAYS} days.</p>
        <div class="strength-row">
          <span>Average memory strength</span>
          <strong>${strengthLabel}</strong>
        </div>
        <div class="progress"><div class="progress-bar" style="width:${strengthWidth}%"></div></div>
      </div>

      <div class="row-header"><h2>Remembering</h2></div>
      <div class="stat-card">
        <div class="ret-row">
          <div><div class="ret-value">${retAll === null ? "—" : retAll + "%"}</div><div class="ret-label">Remembered · all time</div></div>
          <div><div class="ret-value">${ret30 === null ? "—" : ret30 + "%"}</div><div class="ret-label">Remembered · 30 days</div></div>
          <div><div class="ret-value">${log.length}</div><div class="ret-label">Reviews total</div></div>
        </div>
        ${
          log.length
            ? gradeNames
                .map(
                  (n, i) => `
        <div class="grade-row">
          <span class="grade-name">${n}</span>
          <div class="grade-track"><div class="grade-fill" style="width:${pctOfLog(gradeCounts[i])}%; background:${gradeColors[i]}"></div></div>
          <span class="grade-pct">${gradeCounts[i]} · ${pctOfLog(gradeCounts[i])}%</span>
        </div>`
                )
                .join("")
            : `<div class="empty">Review some cards to see how well you remember.</div>`
        }
      </div>

      <div class="row-header"><h2>Reviews · last 14 days</h2></div>
      <div class="stat-card">
        ${log.length ? barChart(perDay, actLabels) : `<div class="empty">No reviews yet.</div>`}
      </div>

      <div class="row-header"><h2>Upcoming reviews · next 7 days</h2></div>
      <div class="stat-card">
        ${
          total
            ? barChart(forecast, fcLabels)
            : `<div class="empty">No cards yet.</div>`
        }
      </div>

      <div class="row-header"><h2>Focus \u00b7 pomodoro</h2></div>
      <div class="stat-card">
        <div class="ret-row">
          <div><div class="ret-value">${pomoToday.rounds}</div><div class="ret-label">Rounds today</div></div>
          <div><div class="ret-value">${pomoToday.minutes}m</div><div class="ret-label">Focused today</div></div>
          <div><div class="ret-value">${pomoToday.cards}</div><div class="ret-label">Cards in focus</div></div>
        </div>
        ${
          pomoToday.rounds || Object.keys(state.pomo.history).length
            ? barChart(focusPerDay, focusLabels)
            : `<div class="empty">No focus rounds yet \u2014 open the focus timer in the sidebar and study in focused sprints.</div>`
        }
        <p class="hint">Short, focused rounds with real breaks give your memory time to consolidate \u2014 the timer is built around that idea and counts the cards you finish per round.</p>
      </div>

      <div class="row-header"><h2>Cards</h2></div>
      ${searchBoxHtml("sb-stats", "stats-search", "Search cards\u2026", statsQuery)}
      <div class="stat-card" id="stats-cards"></div>
    </div>`;

  bindBack(main);

  /* searchable per-card breakdown; the query persists like the other searches */
  const drawCards = () => {
    const host = $("#stats-cards", main);
    if (!host) return;
    const q = statsQuery.trim().toLowerCase();
    const pages = new Map(state.nodes.map((n) => [n.id, n.name]));
    const stageName = { new: "New", short: "Short-term", long: "Long-term" };
    const matched = state.cards
      .map((c) => ({ c, page: pages.get(c.nodeId) || "" }))
      .filter(
        ({ c, page }) =>
          !q ||
          String(c.front).toLowerCase().includes(q) ||
          String(c.back).toLowerCase().includes(q) ||
          page.toLowerCase().includes(q)
      );
    host.innerHTML = !state.cards.length
      ? `<div class="empty">No cards yet.</div>`
      : !matched.length
        ? `<div class="empty">Nothing matches \u201c${esc(statsQuery.trim())}\u201d.</div>`
        : matched
            .slice(0, 200)
            .map(
              ({ c, page }) => `
      <div class="stats-card-row">
        <div class="sc-main">
          <span class="sc-front">${esc(String(c.front).split("\n")[0])}</span>
          <span class="sc-page">${esc(page)}</span>
        </div>
        <div class="sc-side">
          <span class="sc-stage stage-${memoryStage(c)}">${stageName[memoryStage(c)]}</span>
          <span class="sc-str">${cardStrength(c)}%</span>
        </div>
      </div>`
            )
            .join("") +
            (matched.length > 200
              ? `<p class="hint">Showing 200 of ${matched.length} matches \u2014 refine the search to narrow it down.</p>`
              : "");
  };
  drawCards();
  $("#stats-search", main).oninput = (e) => {
    statsQuery = e.target.value;
    store.setItem("remflash.q.stats", statsQuery);
    $("#sb-stats", main).classList.add("open");
    drawCards();
  };
}

function editCardDialog(card) {
  const isCloze = card.type === "cloze";
  openModal(`
    <div class="modal-inner">
      <h2>Edit card</h2>
      <p class="subtitle" style="margin:-0.5rem 0 1rem;">
        Fix it right away — the change applies to this review instantly
        and is written back into the page it belongs to.
      </p>
      <div class="field">
        <label for="ec-front">${isCloze ? "Text (`…` spans stay cloze deletions)" : "Front (question)"}</label>
        <textarea id="ec-front" rows="2">${esc(card.front)}</textarea>
      </div>
      <div class="field">
        <label for="ec-back">${isCloze ? "Hidden answer" : "Back (answer)"}</label>
        <textarea id="ec-back" rows="3">${esc(card.back)}</textarea>
      </div>
      ${!isCloze ? `
      <label class="check-row" for="ec-tia" style="margin-bottom:1rem;">
        <input type="checkbox" id="ec-tia" ${card.typeAnswer ? "checked" : ""} />
        Type-in answer for this card
      </label>` : ""}
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="btn-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="ec-save">Save</button>
      </div>
    </div>`);
  modalForm.dataset.action = "";
  $("#btn-cancel", modalForm).onclick = () => modal.close();
  $("#ec-save", modalForm).onclick = () => {
    const front = $("#ec-front", modalForm).value.trim();
    const back = $("#ec-back", modalForm).value.trim();
    if (!front) {
      toast("The card needs a front");
      return;
    }
    const tia = !isCloze ? $("#ec-tia", modalForm).checked : undefined;
    applyCardEdit(card, front, back, tia);
  };
}

function applyCardEdit(card, front, back, tia) {
  const oldFront = card.front;
  const oldBack = card.back;
  card.front = front;
  card.back = back;
  if (tia !== undefined) card.typeAnswer = tia || undefined;

  /* keep the page document in step so the card survives the next sync;
     matching is best-effort — formatted fronts may not appear verbatim */
  const page = state.nodes.find((n) => n.id === card.nodeId);
  if (page && typeof page.content === "string" && page.content.includes(oldFront)) {
    const idsBefore = new Set(state.cards.map((c) => c.id));
    const ls = page.content.split("\n");
    for (let i = 0; i < ls.length; i++) {
      const L = ls[i];
      if (!L.includes(oldFront)) continue;
      const m = L.match(/^(.*?)(>>|==|::)(.*)$/);
      if (m && m[1].includes(oldFront)) {
        const head = m[1].split(oldFront).join(front);
        const parts = back.split("\n").map((s) => s.trim()).filter(Boolean);
        /* swallow the old indented answer lines below the card line */
        let stale = 0;
        for (let k = i + 1; k < ls.length && !/^\s*$/.test(ls[k]) && /^\s+/.test(ls[k]); k++) {
          stale++;
        }
        if (parts.length > 1) {
          ls.splice(i, 1 + stale, `${head}${m[2]}`, ...parts.map((s) => `  - ${s}`));
        } else {
          ls.splice(i, 1 + stale, `${head}${m[2]} ${parts[0] ?? ""}`);
        }
      } else {
        ls[i] = L.split(oldFront).join(front);
      }
      page.content = ls.join("\n");
      syncPageCards(page, page.content);
      /* The sync matches cards by their parsed front text. If the edited
         front renders differently than it is stored (markdown like **bold**,
         import hints, …), the card would be dropped and re-created with
         a NEW id — which kills this very review session. Put the original
         card (with its schedule!) back in place of the fresh duplicate. */
      if (!state.cards.includes(card)) {
        const dupIdx = state.cards.findIndex(
          (c) => !idsBefore.has(c.id) && c.nodeId === card.nodeId
        );
        if (dupIdx !== -1) state.cards.splice(dupIdx, 1, card);
        else state.cards.push(card);
      }
      break;
    }
  }
  save();
  modal.close();
  render();
  toast("Card updated");
}

function renderSessionEnd(main) {
  const mins = Math.max(1, Math.round((Date.now() - session.startedAt) / MIN));
  const total = session.done;
  const reviews = session.reviews || 0;
  main.innerHTML = `
    <div class="review-wrap">
      <div class="session-done">
        <h2>Session complete! 🎉</h2>
        <p>${total} card${total === 1 ? "" : "s"} studied in ${mins} min ·
           ${reviews} review${reviews === 1 ? "" : "s"}${
             session.again
               ? ` · ${session.again} needed repetition${session.again === 1 ? "" : "s"}`
               : ""
           }</p>
        <button class="btn btn-primary" id="btn-done">Done</button>
      </div>
    </div>`;
  $("#btn-done", main).onclick = exitReview;
}

function exitReview() {
  session = null;
  const prev = viewHistory.pop();
  view = prev && prev.name !== "review" ? prev : { name: "home", nodeId: null };
  render();
}

/* ---------- Keyboard ---------- */

document.addEventListener("keydown", (e) => {
  const modal = $("#modal");
  if (modal.open) return;
  const ae = document.activeElement;
  /* ignore leftover focus inside an already-closed dialog */
  const tag = ae && modal.contains(ae) ? null : ae?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  /* editor undo/redo works no matter where the caret rests inside a page
     (even after clicking a picture) - but never hijacks Strg+Z while the
     user is typing in a field, a dialog or another view like Statistics */
  if (ae && ae.isContentEditable) return; /* the editor surface handles its own keys */
  if (document.getElementById("doc-editor") && window.__doc && window.__doc.editor) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) window.__doc.editor.redo();
      else window.__doc.editor.undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "y") {
      e.preventDefault();
      window.__doc.editor.redo();
      return;
    }
    if (
      (e.key === "Delete" || e.key === "Backspace") &&
      typeof window.__docEditorDelete === "function" &&
      window.__docEditorDelete()
    ) {
      e.preventDefault();
      return;
    }
  }

  if (view.name === "review" && session) {
    /* a borderline smart-check verdict is on screen: Enter accepts it as
       correct, everything else waits until the user decided */
    if (verdictPending()) {
      if (e.key === "Enter" || (e.shiftKey && e.code === "Digit1")) {
        e.preventDefault();
        return resolveTypedClose(true);
      }
      if (e.shiftKey && e.code === "Digit2") {
        e.preventDefault();
        return resolveTypedClose(false);
      }
      return;
    }
    if (!currentCard()) {
      /* session finished — Enter activates the Done button */
      if (e.key === "Enter") {
        e.preventDefault();
        return exitReview();
      }
      return;
    }
    if (e.key === "Escape") return exitReview();
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      /* Enter confirms the highlighted (suggested) grade */
      return session.flipped
        ? gradeCard(currentCard(), session.selGrade ?? suggestedGrade(currentCard()))
        : flip();
    }
    if (session.flipped && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      const cur = session.selGrade ?? suggestedGrade(currentCard());
      session.selGrade =
        (cur + (e.key === "ArrowRight" ? 1 : 3)) % 4;
      return render();
    }
    if (session.flipped && ["1", "2", "3", "4"].includes(e.key)) {
      e.preventDefault();
      return gradeCard(currentCard(), Number(e.key) - 1);
    }
  }
});

/* ---------- Dialogs ---------- */

const modal = $("#modal");
const modalForm = $("#modal-form");

function openModal(html) {
  modalForm.innerHTML = html;
  modal.showModal();
  const first = modalForm.querySelector("input, textarea");
  if (first) first.focus();
}

modalForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const action = modalForm.dataset.action;
  if (action === "new-node") submitNewNode();
  else if (action === "rename-node") submitRenameNode();
  else if (action === "exam") submitExam();
  else if (action === "pomo-settings") submitPomoSettings();
  else if (action === "import") submitImport();
});

modal.addEventListener("click", (e) => {
  if (e.target === modal) modal.close();
});
modal.addEventListener("close", () => {
  if (typeof syncClose === "function" && syncConn) syncClose(syncConn);
});

/* Ctrl+Enter (Cmd+Enter) presses the dialog's primary button — so editing a
   card can be saved without leaving the keyboard. Works while typing in any
   field of the dialog. */
modal.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key !== "Enter") return;
  e.preventDefault();
  e.stopPropagation();
  const primary =
    modalForm.querySelector(".modal-actions .btn-primary") ||
    modalForm.querySelector("button[type='submit']");
  if (primary) primary.click();
  else if (typeof modalForm.requestSubmit === "function") modalForm.requestSubmit();
  else modalForm.dispatchEvent(new Event("submit", { cancelable: true }));
});

function fieldErr(name, show) {
  const f = modalForm.querySelector(`[name="${name}"]`)?.closest(".field");
  if (f) f.classList.toggle("invalid", show);
  return !show;
}

function newNodeDialog(type, parentId = null) {
  const isPage = type === "page";
  openModal(`
    <div class="modal-inner">
      <h2>New ${isPage ? "page" : "folder"}</h2>
      <div class="field">
        <label for="f-name">${isPage ? "Page" : "Folder"} name</label>
        <input id="f-name" name="name" placeholder="${
          isPage ? "e.g. Spanish vocabulary" : "e.g. School"
        }" autocomplete="off" />
        <div class="error">Please enter a name.</div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="btn-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary">Create ${isPage ? "page" : "folder"}</button>
      </div>
    </div>`);
  modalForm.dataset.action = "new-node";
  modalForm.dataset.nodeType = type;
  modalForm.dataset.parentId = parentId || "";
  $("#btn-cancel", modalForm).onclick = () => modal.close();
}

function submitNewNode() {
  const type = modalForm.dataset.nodeType === "folder" ? "folder" : "page";
  const name = modalForm.elements.name.value.trim();
  if (!fieldErr("name", !name)) return;
  const parentId = modalForm.dataset.parentId || null;
  const siblings = childNodes(parentId);
  const order = siblings.length ? Math.max(...siblings.map((n) => n.order ?? 0)) + 1 : 0;
  state.nodes.push({ id: uid(), parentId, type, name, createdAt: Date.now(), order });
  save();
  modal.close();
  setView({ name: "node", nodeId: state.nodes.at(-1).id });
  render();
  toast(type === "page" ? "Page created" : "Folder created");
}

function renameNodeDialog(node) {
  openModal(`
    <div class="modal-inner">
      <h2>Rename ${node.type === "page" ? "page" : "folder"}</h2>
      <div class="field">
        <label for="f-name">Name</label>
        <input id="f-name" name="name" value="${esc(node.name)}" autocomplete="off" />
        <div class="error">Please enter a name.</div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="btn-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary">Save</button>
      </div>
    </div>`);
  modalForm.dataset.action = "rename-node";
  modalForm.dataset.nodeId = node.id;
  $("#btn-cancel", modalForm).onclick = () => modal.close();
}

function submitRenameNode() {
  const node = getNode(modalForm.dataset.nodeId);
  const name = modalForm.elements.name.value.trim();
  if (!node) return modal.close();
  if (!fieldErr("name", !name)) return;
  node.name = name;
  save();
  modal.close();
  render();
  toast(node.type === "page" ? "Page renamed" : "Folder renamed");
}

function deleteNodeDialog(node) {
  const isPage = node.type === "page";
  const cards = subtreeCards(node.id);
  const pages = isPage ? 1 : descendantPages(node.id).length;
  const folders = isPage ? 0 : state.nodes.filter((n) => n.parentId === node.id && n.type === "folder").length;
  openModal(`
    <div class="modal-inner">
      <h2>Delete “${esc(node.name)}”?</h2>
      <p class="subtitle">${
        isPage
          ? `This will also delete its ${cards.length} card${cards.length === 1 ? "" : "s"}.`
          : `This will delete ${pages} page${pages === 1 ? "" : "s"}${
              folders ? ` and ${folders} subfolder${folders === 1 ? "" : "s"}` : ""
            } with ${cards.length} card${cards.length === 1 ? "" : "s"} in total.`
      } This cannot be undone.</p>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="btn-cancel">Cancel</button>
        <button type="button" class="btn btn-danger" id="btn-confirm">Delete ${isPage ? "page" : "folder"}</button>
      </div>
    </div>`);
  modalForm.dataset.action = "";
  $("#btn-cancel", modalForm).onclick = () => modal.close();
  $("#btn-confirm", modalForm).onclick = () => {
    const doomed = new Set([node.id]);
    const walk = (id) => {
      for (const n of state.nodes.filter((x) => x.parentId === id)) {
        doomed.add(n.id);
        walk(n.id);
      }
    };
    walk(node.id);
    state.nodes = state.nodes.filter((n) => !doomed.has(n.id));
    for (const c of state.cards) {
      if (doomed.has(c.nodeId)) archiveCardLearning(c); /* remember the schedule */
    }
    state.cards = state.cards.filter((c) => !doomed.has(c.nodeId));
    for (const exam of state.exams) {
      exam.pageIds = exam.pageIds.filter((id) => !doomed.has(id));
      exam.cardIds = exam.cardIds.filter(
        (cid) => state.cards.some((c) => c.id === cid)
      );
    }
    save();
    modal.close();
    setView({ name: "home", nodeId: null });
    render();
    toast(isPage ? "Page deleted" : "Folder deleted");
  };
}


/* ---------- Import (RemNote exports & friends) ---------- */

const IMPORT_HINT_RE = /\s*\{\(\{([^}]*)\}\)\}/g;

function cleanImportText(t) {
  return String(t ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/^---\n[\s\S]*?\n---\n/, "");
}

function stripImportHints(t) {
  return t.replace(IMPORT_HINT_RE, "");
}

function stripInlineMd(t) {
  /* media refs survive card parsing: park them on real placeholders, since
     wrapping alone would not stop the image-strip regex below */
  const keep = [];
  const parked = String(t).replace(
    /!\[[^\]]*\]\(media:[^)]*\)/g,
    (m) => `\u0001${keep.push(m) - 1}\u0001`
  );
  return parked
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/#\[\[[^\]]+\]\]/g, "")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/(^|\s)#[^\s#]+/g, "$1")
    .replace(/^#{1,6}\s+/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/ {2,}/g, " ")
    .replace(/\u0001(\d+)\u0001/g, (_m, i) => keep[+i] ?? "")
    .replace(/\u0001/g, "")
    .trim();
}

function parseOutlineLines(text) {
  const lines = text
    .split("\n")
    .map((l) => l.replace(/^(\t+)/, (t) => "    ".repeat(t.length)));
  const widths = new Set();
  for (const l of lines) {
    const w = l.match(/^ */)[0].length;
    if (w) widths.add(w);
  }
  const unit = widths.size ? Math.min(...widths) : 0;
  const root = { text: "", children: [] };
  const stack = [{ depth: -1, node: root }];
  for (const l of lines) {
    if (!l.trim()) continue;
    const indent = l.match(/^ */)[0].length;
    const depth = unit ? Math.max(0, Math.round(indent / unit)) : 0;
    const body = l
      .slice(indent)
      .replace(/^[-*+•]\s+/, "")
      .replace(/^\d+[.)]\s+/, "");
    const node = { text: body, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ depth, node });
  }
  return root;
}

function subtreeText(node) {
  const lines = [];
  const walk = (n, d) => {
    for (const c of n.children) {
      lines.push("  ".repeat(d) + stripInlineMd(stripImportHints(c.text)));
      walk(c, d + 1);
    }
  };
  walk(node, 0);
  return lines.join("\n").trim();
}

const IMPORT_SEPS = [
  { m: "→" },
  { m: "->", spaced: true },
  { m: ">>" },
  { m: "<<" },
  { m: "<>" },
  { m: "==" },
  { m: ":>" },
  { m: "::" },
  { m: ";;" },
  { m: ";<" },
  { m: ">-", skip: true },
  { m: ":-", skip: true },
  { m: ";-", skip: true },
];

function findImportSep(T) {
  let best = null;
  for (const s of IMPORT_SEPS) {
    let i = -1;
    if (s.spaced) {
      const m = T.match(/\s->\s/);
      if (m) i = m.index + 1;
    } else {
      i = T.indexOf(s.m);
    }
    if (i !== -1 && (!best || i < best.i)) best = { i, m: s.m, skip: s.skip };
  }
  return best;
}

function pushImportClozes(T, out) {
  clozeParts(T).forEach((part, i) =>
    out.push({ type: "cloze", front: T, back: part, clozeIndex: i })
  );
}

function emitRemNoteNode(node, out) {
  const rawT = stripImportHints(node.text);
  const T = stripInlineMd(rawT);
  const kids = node.children;

  if (!T) {
    for (const c of kids) emitRemNoteNode(c, out);
    return;
  }

  /* cloze must be detected on the RAW line: stripInlineMd would eat the
     backticks and silently drop standalone cloze lines on import */
  if (clozeParts(rawT).length) {
    pushImportClozes(rawT.trim(), out);
    return;
  }

  const lm = kids.length
    ? T.match(/^(.*?)\s*(>>|<<|<>)(1\.|A\))\s*$/)
    : null;
  if (lm && lm[1].trim()) {
    const front = lm[1].trim();
    const items = kids
      .map((k) => stripInlineMd(stripImportHints(k.text)).trim())
      .filter(Boolean);
    if (lm[3] === "1.") {
      const back = items.map((s, i) => `${i + 1}. ${s}`).join("\n");
      if (back) out.push({ type: "basic", front, back });
    } else {
      const raws = kids.map((k) => stripImportHints(k.text));
      let ci = raws.findIndex((r) => r.includes("**"));
      if (ci === -1) ci = 0;
      const back = items.map((s, i) => (i === ci ? `✓ ${s}` : s)).join("\n");
      if (back) out.push({ type: "basic", front, back });
    }
    return;
  }

  const me = kids.length ? T.match(/^(.*?)\s*(>>>|<<<|>>=|<<=|>>|<<)\s*$/) : null;
  if (me && me[1].trim()) {
    const back = subtreeText(node);
    if (back) out.push({ type: "basic", front: me[1].trim(), back });
    return;
  }

  const sep = findImportSep(T);
  if (sep) {
    if (sep.skip) {
      for (const c of kids) emitRemNoteNode(c, out);
      return;
    }
    const front = T.slice(0, sep.i).trim();
    const right = T.slice(sep.i + sep.m.length).trim();
    const extra = subtreeText(node);
    const back = [right, extra].filter(Boolean).join("\n");
    if (front && back) out.push({ type: "basic", front, back });
    return;
  }

  for (const c of kids) emitRemNoteNode(c, out);
}

function extractSimpleCards(root, out) {
  const walk = (n) => {
    for (const c of n.children) {
      const T = stripInlineMd(stripImportHints(c.text));
      if (!T || /^#{1,6}\s/.test(T)) {
        walk(c);
        continue;
      }
      if (clozeParts(T).length) {
        pushImportClozes(T, out);
        continue;
      }
      const back = subtreeText(c);
      if (back) out.push({ type: "basic", front: T, back });
    }
  };
  walk(root);
}

function extractPairCards(text, out) {
  const lines = text
    .split("\n")
    .map((l) => stripInlineMd(stripImportHints(l.trim())))
    .filter(Boolean);
  for (let i = 0; i + 1 < lines.length; i += 2) {
    if (clozeParts(lines[i]).length) pushImportClozes(lines[i], out);
    else out.push({ type: "basic", front: lines[i], back: lines[i + 1] });
  }
}

function parseCsvLine(line, delim) {
  const out = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === delim) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function extractCsvCards(text, out) {
  const lines = text.split("\n").filter((l) => l.trim());
  if (!lines.length) return;
  const commas = (lines[0].match(/,/g) || []).length;
  const tabs = (lines[0].match(/\t/g) || []).length;
  const delim = tabs > commas ? "\t" : ",";
  let start = 0;
  const first = parseCsvLine(lines[0], delim).map((s) => s.trim().toLowerCase());
  if (first.some((f) => /^(front|back|question|answer)$/.test(f))) start = 1;
  for (let i = start; i < lines.length; i++) {
    const f = parseCsvLine(lines[i], delim).map((s) => stripInlineMd(s.trim()));
    const front = f[0] || "";
    const back = f.slice(1).join(delim === "\t" ? "\n" : ", ").trim();
    if (clozeParts(front).length) pushImportClozes(front, out);
    else if (front && back) out.push({ type: "basic", front, back });
  }
}

function detectImportFormat(text) {
  const t = cleanImportText(text);
  const rawLines = t.split("\n");
  const lines = rawLines.map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "empty";
  const hasMarker =
    /(>>>|<<<|>>=|<<=|>>1\.|>>A\)|<<1\.|<<A\)|>>|<<|<>|>-|→|==|::|:>|;;|;<|\{\{|\s->\s)/.test(
      t
    );
  if (hasMarker) return "remnote";
  const nonEmpty = rawLines.filter((l) => l.trim());
  const counts = nonEmpty.map(
    (l) =>
      (l.replace(/"[^"]*"/g, "").match(/,/g) || []).length +
      (l.match(/\t/g) || []).length
  );
  if (nonEmpty.length >= 2 && counts.every((c) => c >= 1) && new Set(counts).size === 1)
    return "csv";
  if (rawLines.some((l) => /^[ \t]+\S/.test(l))) return "simple";
  return "pairs";
}

/* "Q >>" alone on a line followed by plain lines: the lines below belong to
   the answer until a blank line. Indent them so they parse as its children. */
function joinSepContinuations(text) {
  const lines = text.split("\n");
  const out = [];
  const endSep = /^(.*\S)\s*(>>|==|::|<<|<>)\s*$/;
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    const m = L.match(endSep);
    if (!m || !m[1].trim()) {
      out.push(L);
      continue;
    }
    const cont = [];
    let j = i + 1;
    while (j < lines.length) {
      const nt = lines[j];
      const t = nt.trim();
      if (!t) break;                          /* blank line ends the block */
      if (/^[ \t]+\S/.test(nt)) break;        /* already indented = child  */
      if (findImportSep(t) || clozeParts(t).length) break;
      if (endSep.test(t)) break;              /* next multiline front      */
      cont.push(t);
      j++;
    }
    if (!cont.length) {
      out.push(L);
      continue;
    }
    out.push(`${m[1]} ${m[2]} ${cont[0]}`);
    for (let k = 1; k < cont.length; k++) out.push(`  ${cont[k]}`);
    i = j - 1;
  }
  return out.join("\n");
}

function parseImportText(text, format = "auto") {
  const t = cleanImportText(text);
  const fmt = format === "auto" ? detectImportFormat(t) : format;
  const out = [];
  if (fmt === "remnote" || fmt === "simple") {
    const root = parseOutlineLines(joinSepContinuations(t));
    if (fmt === "remnote") {
      for (const c of root.children) emitRemNoteNode(c, out);
    } else {
      extractSimpleCards(root, out);
      if (!out.length) extractPairCards(t, out);
    }
  } else if (fmt === "csv") {
    extractCsvCards(t, out);
  } else if (fmt === "pairs") {
    extractPairCards(t, out);
  }
  return { mode: fmt, cards: out.filter((c) => c.front && (c.type === "cloze" || c.back)) };
}

/* ---------- .rem import (RemNote Complete export) ---------- */

function remClozeKey(el) {
  if (el && typeof el === "object") {
    if (typeof el.cId === "string") return el.cId;
    const k = Object.keys(el).find(
      (k) => k.toLowerCase() === "cloze" && typeof el[k] === "string"
    );
    if (k) return el[k];
  }
  return null;
}

function remElText(el, byId) {
  if (el == null) return "";
  if (typeof el === "string") return el;
  if (Array.isArray(el)) return el.map((e) => remElText(e, byId)).join("");
  if (typeof el !== "object") return "";
  const code = String(el.i ?? "");
  if (code === "q" || code === "REM" || code === "rem") {
    const ref = byId && (byId.get(el._id) || byId.get(el.id));
    if (ref) return remRemText(ref, byId);
  }
  if (typeof el.text === "string") {
    if (code === "i" || code === "IMAGE" || code === "a" || code === "AUDIO") return "";
    return el.text;
  }
  if (typeof el.latex === "string") return `$${el.latex}$`;
  return "";
}

function remRichToText(rt, byId) {
  if (rt == null) return "";
  if (typeof rt === "string") return rt;
  if (!Array.isArray(rt)) return remElText(rt, byId);
  let out = "";
  let openCloze = false;
  let prevKey = null;
  for (const el of rt) {
    const key = el && typeof el === "object" && !Array.isArray(el) ? remClozeKey(el) : null;
    if (key && !openCloze) {
      out += "`";
      openCloze = true;
    } else if (!key && openCloze) {
      out += "`";
      openCloze = false;
    } else if (key && openCloze && prevKey && key !== prevKey) {
      out += "` `";
    }
    out += remElText(el, byId);
    prevKey = key;
  }
  if (openCloze) out += "`";
  return out;
}

function remRemText(rem, byId) {
  return remRichToText(rem.text ?? rem.key ?? rem.name ?? "", byId);
}

function remRemBack(rem, byId) {
  const bt = rem.backText ?? rem.value;
  return bt ? remRichToText(bt, byId).trim() : "";
}

function collectRemNodes(obj, byId, parentId, out) {
  const seen = new Set();
  let synth = 0;
  const walk = (o, parent, mapKey) => {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o)) {
      for (const x of o) walk(x, parent, null);
      return;
    }
    if (seen.has(o)) return;
    seen.add(o);
    const isEl =
      o.i !== undefined || Object.keys(o).some((k) => k.toLowerCase() === "cloze");
    const content =
      o.text !== undefined ||
      o.name !== undefined ||
      o.key !== undefined ||
      o.backText !== undefined ||
      o.children !== undefined ||
      o.childrenIds !== undefined ||
      o.subBlocks !== undefined;
    if (isEl || !content) {
      if (!isEl)
        for (const [k, v] of Object.entries(o)) walk(v, parent, k);
      return;
    }
    const id =
      (typeof o._id === "string" && o._id) ||
      (typeof o.id === "string" && o.id) ||
      (typeof mapKey === "string" && /^[A-Za-z0-9_-]{5,}$/.test(mapKey) && mapKey) ||
      `__rf${synth++}`;
    if (byId.has(id)) return;
    if (o._id === undefined) o._id = id;
    if (o.isDeleted === undefined && o.deletionReason != null) o.isDeleted = true;
    if (o.parent === undefined && o.parentId === undefined) o._inParent = parent || null;
    byId.set(id, o);
    out.push(o);
    for (const [k, v] of Object.entries(o)) walk(v, id, k);
  };
  walk(obj, parentId, null);
  return out;
}

function remChildren(rem, byId) {
  const ids = rem.children ?? rem.childrenIds ?? rem.subBlocks;
  let kids = [];
  if (Array.isArray(ids) && ids.length && typeof ids[0] === "string") {
    kids = ids.map((id) => byId.get(id)).filter(Boolean);
  } else if (Array.isArray(ids)) {
    kids = ids.filter((k) => k && typeof k === "object");
  } else {
    kids = [...byId.values()].filter((r) => (r.parent ?? r.parentId ?? r._inParent) === rem._id);
  }
  return kids.sort((a, b) => (a.x ?? a.o ?? 0) - (b.x ?? b.o ?? 0));
}

function remParentId(rem) {
  return rem.parent ?? rem.parentId ?? rem._inParent ?? null;
}

function remTagList(rem, byId) {
  const tags = rem.typeTags ?? rem.typeParents ?? rem.tags ?? [];
  return tags
    .map((t) => byId.get(typeof t === "string" ? t : t?._id))
    .filter(Boolean)
    .map((r) => remRemText(r, byId).trim().toLowerCase());
}

function remCardKind(rem, byId) {
  const apuKeys =
    rem.apu && typeof rem.apu === "object" && !Array.isArray(rem.apu)
      ? Object.keys(rem.apu)
      : [];
  if (apuKeys.includes("mc")) return "mc";
  const names = remTagList(rem, byId);
  const crt = rem.crt && typeof rem.crt === "object" ? Object.keys(rem.crt) : [];
  if (names.some((n) => /list answer|list-answer|\blist\b/.test(n)) || crt.includes("sup"))
    return "list";
  if (
    names.some((n) => /multiple choice|multiple-choice|\bmc\b/.test(n)) ||
    crt.includes("tl")
  )
    return "mc";
  if (
    names.some((n) =>
      /^(prompt limbo|prompt|card|flashcard|basic card|multi-line|multiline|multi line)$/.test(n)
    ) ||
    crt.includes("v") ||
    crt.includes("ia")
  )
    return "basic";
  return null;
}

function remWantsTyped(rem, byId) {
  return remTagList(rem, byId).some((n) => /type in answer|\btia\b/.test(n));
}

function remIsDoc(rem, byId) {
  if (rem.apu && typeof rem.apu === "object" && rem.apu.o && rem.apu.o.v !== false) return true;
  if (rem.crt && rem.crt.o !== undefined && rem.crt.o !== null) return true;
  if (rem.type === 3) return true;
  return remTagList(rem, byId).some(
    (n) => (n.includes("document") || n.includes("folder")) && !n.includes("daily")
  );
}

function remIsFolder(rem, byId) {
  const ps = rem.ps && typeof rem.ps === "object" ? rem.ps : null;
  if (ps && ps.o_f) {
    const flag = ps.o_f.v;
    const raw = flag && typeof flag === "object" ? (flag.s ?? flag.v) : flag;
    if (
      raw === "true" ||
      raw === true ||
      (Array.isArray(raw) && raw.includes("true"))
    )
      return true;
  }
  return remTagList(rem, byId).some((n) => n.includes("folder") && !n.includes("daily"));
}

function remIsBold(rem, byId) {
  const rt = rem.text ?? rem.key ?? rem.name;
  if (!Array.isArray(rt)) return false;
  return rt.some(
    (el) =>
      el &&
      typeof el === "object" &&
      !Array.isArray(el) &&
      (el.b === true || el.bold === true)
  );
}

const REM_POWERUP_NAME_RE =
  /^(?:[^\p{L}\p{N}]*)(card|prompt limbo|prompt|list answer|multiple choice|document|folder|tag|concept|descriptor|extra card detail|image occlusion|type in answer|daily document|all documents|today's documents|trash)\s*$/iu;

function remNodeName(rem, byId) {
  return stripInlineMd(remRemText(rem, byId)) || "(Untitled)";
}

function remExtractCards(rem, byId, out, opts = {}) {
  const tia = remWantsTyped(rem, byId);
  const push = (card) => {
    if (!card.front || (card.type !== "cloze" && !card.back)) return;
    out.push(tia ? { ...card, typeAnswer: true } : card);
  };
  const front = remRemText(rem, byId).trim();
  const back = remRemBack(rem, byId);

  if (clozeParts(front).length) {
    clozeParts(front).forEach((part, i) =>
      push({ type: "cloze", front, back: part, clozeIndex: i })
    );
    if (back) push({ type: "basic", front, back });
    return;
  }

  const kind = remCardKind(rem, byId);
  const kids = remChildren(rem, byId).filter((k) => !k.isDeleted && k.type !== 6);

  if (kind === "list" || kind === "mc") {
    const items = kids.map((k) => remRemText(k, byId).trim()).filter(Boolean);
    if (!items.length) {
      push({ type: "basic", front, back });
      return;
    }
    if (kind === "list") {
      push({
        type: "basic",
        front,
        back: items.map((s, i) => `${i + 1}. ${s}`).join("\n"),
      });
    } else {
      let ci = kids.findIndex((k) => remIsBold(k, byId));
      if (ci === -1) ci = 0;
      push({
        type: "basic",
        front,
        back: items.map((s, i) => (i === ci ? `\u2713 ${s}` : s)).join("\n"),
      });
    }
    return;
  }

  if (kind === "basic" && !back && rem.type !== 1 && rem.type !== 2 && kids.length) {
    const lines = kids
      .filter((k) => k.type !== 2)
      .map((k) => remRemText(k, byId).trim())
      .filter(Boolean);
    if (lines.length) {
      push({ type: "basic", front, back: lines.join("\n") });
      return;
    }
  }

  if (rem.type === 2) {
    const parent = byId.get(remParentId(rem));
    if (parent && parent.type === 1) {
      const pf = remRemText(parent, byId).trim();
      const cardBack = [front, back].filter(Boolean).join("\n");
      push({ type: "basic", front: pf, back: cardBack, twoWay: true });
      if (opts.bothWays)
        push({ type: "basic", front: cardBack, back: pf, twoWay: true });
      return;
    }
  }

  if (front && back) {
    push({ type: "basic", front, back });
    return;
  }

  if (front && !remIsDoc(rem, byId)) {
    const sep = findImportSep(front);
    if (sep && !sep.skip) {
      const f = front.slice(0, sep.i).trim();
      const b = front.slice(sep.i + sep.m.length).trim();
      push({ type: "basic", front: f, back: b });
    }
  }
}

function remRecordCards(rem, code, byId, out) {
  const tia = remWantsTyped(rem, byId);
  const push = (card) => {
    if (!card.front || (card.type !== "cloze" && !card.back)) return;
    out.push(tia ? { ...card, typeAnswer: true } : card);
  };
  const codeStr = String(code ?? "f");
  const front = remRemText(rem, byId).trim();
  const back = remRemBack(rem, byId);

  if (codeStr !== "f" && codeStr !== "b") {
    const parts = clozeParts(front);
    if (!parts.length) return false;
    parts.forEach((part, i) =>
      push({ type: "cloze", front, back: part, clozeIndex: i })
    );
    return true;
  }

  let f = front;
  let b = back;
  const kids = remChildren(rem, byId).filter((k) => !k.isDeleted && k.type !== 6);

  if (rem.type === 2) {
    const parent = byId.get(remParentId(rem));
    if (!f && parent) f = remRemText(parent, byId).trim();
  } else if (remCardKind(rem, byId) === "mc") {
    const items = kids.map((k) => remRemText(k, byId).trim()).filter(Boolean);
    if (items.length) {
      let ci = kids.findIndex((k) => remIsBold(k, byId));
      if (ci === -1) ci = 0;
      b = items.map((s, i) => (i === ci ? `\u2713 ${s}` : s)).join("\n");
    }
  } else if (!b && kids.length) {
    const lines = kids
      .filter((k) => k.type !== 2)
      .map((k) => remRemText(k, byId).trim())
      .filter(Boolean);
    if (lines.length) b = lines.join("\n");
  }

  if (codeStr === "b") {
    if (!b) return true;
    push({ type: "basic", front: b, back: f });
  } else {
    push({ type: "basic", front: f, back: b });
  }
  return true;
}

function remJsonToText(json) {
  const byId = new Map();
  const rems = collectRemNodes(json, byId, null, []);
  const roots = rems.filter((r) => {
    const p = remParentId(r);
    return !p || !byId.has(p);
  });
  const lines = [];
  let docName = null;
  const emit = (rem, depth) => {
    if (rem.isDeleted) return;
    const pad = "\t".repeat(depth);
    const text = remRemText(rem, byId).trim();
    const kids = remChildren(rem, byId);
    if (!text) {
      for (const k of kids) emit(k, depth);
      return;
    }
    if (depth === 0 && docName === null) {
      docName = text;
    }
    const back = remRemBack(rem, byId);
    if (clozeParts(text).length) {
      lines.push(`${pad}- ${text}`);
    } else if (back) {
      if (back.includes("\n")) {
        lines.push(`${pad}- ${text} >>`);
        for (const l of back.split("\n")) lines.push(`${pad}\t- ${l}`);
      } else {
        lines.push(`${pad}- ${text} >> ${back}`);
      }
    } else {
      const kind = remCardKind(rem, byId);
      if (kind === "basic") lines.push(`${pad}- ${text} >>`);
      else if (kind === "list") lines.push(`${pad}- ${text} >>1.`);
      else if (kind === "mc") lines.push(`${pad}- ${text} >>A)`);
      else lines.push(`${pad}- ${text}`);
    }
    for (const k of kids) emit(k, depth + 1);
  };
  for (const r of roots) emit(r, 0);
  return { text: lines.join("\n"), docName };
}

/* ---------- .rem structure import (RemNote docs/folders -> Flashy nodes) ---------- */

function remJsonToStructure(json, opts = {}) {
  const byId = new Map();
  const rems = collectRemNodes(json, byId, null, []);
  const cardDocs = Array.isArray(opts.cardDocs) ? opts.cardDocs : null;
  const cardsOf = new Map();
  let occluded = 0;
  if (cardDocs) {
    for (const cd of cardDocs) {
      const rem = byId.get(cd.rId) || byId.get(cd.remId) || byId.get(cd.rem);
      if (!rem || rem.isDeleted) continue;
      const cards = [];
      if (!remRecordCards(rem, cd.c, byId, cards)) {
        occluded++;
        continue;
      }
      const kept = cards.filter(
        (c) => c.front && (c.type === "cloze" || c.back)
      );
      if (!kept.length) continue;
      const list = (cardsOf.get(rem._id) ?? []).concat(kept);
      cardsOf.set(rem._id, list);
    }
  } else {
    for (const rem of rems) {
      if (rem.isDeleted) continue;
      const cards = [];
      remExtractCards(rem, byId, cards, opts);
      if (cards.length) cardsOf.set(rem._id, cards);
    }
  }

  const kidsIndex = new Map();
  for (const rem of rems) {
    if (rem.isDeleted || rem.type === 6) continue;
    let p = remParentId(rem);
    while (p && byId.has(p) && byId.get(p).type === 6) p = remParentId(byId.get(p));
    if (!p) continue;
    if (!kidsIndex.has(p)) kidsIndex.set(p, []);
    kidsIndex.get(p).push(rem);
  }
  const structKids = (rem) =>
    (kidsIndex.get(rem._id) ?? []).sort((a, b) => {
      // prefer the real RemNote creation date (old to newest), fall back to x
      if (
        Number.isFinite(Number(a.createdAt)) &&
        Number.isFinite(Number(b.createdAt)) &&
        Number(a.createdAt) !== Number(b.createdAt)
      )
        return Number(a.createdAt) - Number(b.createdAt);
      return (a.x ?? a.o ?? 0) - (b.x ?? b.o ?? 0);
    });

  const subCards = new Map();
  const inProgress = new Set();
  const computeSub = (rem) => {
    if (subCards.has(rem._id)) return subCards.get(rem._id);
    if (inProgress.has(rem._id)) return [];
    inProgress.add(rem._id);
    let cards = [...(cardsOf.get(rem._id) ?? [])];
    for (const k of structKids(rem)) {
      if (k.isDeleted || k.type === 6) continue;
      cards = cards.concat(computeSub(k));
    }
    inProgress.delete(rem._id);
    subCards.set(rem._id, cards);
    return cards;
  };
  for (const rem of rems) computeSub(rem);

  const structural = new Map();
  const structInProgress = new Set();
  const isStructural = (rem) => {
    if (structural.has(rem._id)) return structural.get(rem._id);
    if (structInProgress.has(rem._id)) return false;
    structInProgress.add(rem._id);
    let s;
    if (remIsDoc(rem, byId) || rem.type === 1 || rem.type === 2) s = true;
    else s = structKids(rem).some((k) => !k.isDeleted && k.type !== 6 && isStructural(k));
    structInProgress.delete(rem._id);
    structural.set(rem._id, s);
    return s;
  };

  const build = (rem, path) => {
    if (path.has(rem._id)) return null;
    path.add(rem._id);
    const kids = structKids(rem).filter(
      (k) => !k.isDeleted && k.type !== 6 && isStructural(k)
    );
    const childNodes = [];
    for (const k of kids) {
      const sub = build(k, path);
      if (sub) childNodes.push(sub);
    }
    path.delete(rem._id);

    const covered = new Set();
    for (const cn of childNodes) for (const c of cn._sub) covered.add(c);
    const loose = (subCards.get(rem._id) ?? []).filter((c) => !covered.has(c));
    const name = remNodeName(rem, byId);
    const isDoc = remIsDoc(rem, byId);

    const createdAt = Number(rem.createdAt) || null;
    if (!childNodes.length) {
      if (loose.length)
        return {
          name,
          kind: "page",
          cards: loose,
          children: [],
          createdAt,
          _sub: [...loose],
        };
      if (!isDoc || REM_POWERUP_NAME_RE.test(name)) return null;
      return {
        name,
        kind: remIsFolder(rem, byId) ? "folder" : "page",
        cards: [],
        children: [],
        createdAt,
        _sub: [],
      };
    }
    const node = { name, kind: "folder", cards: [], children: childNodes, createdAt };
    if (loose.length)
      node.children.unshift({
        name,
        kind: "page",
        cards: loose,
        children: [],
        createdAt,
        _sub: [...loose],
      });
    node._sub = [...loose];
    for (const cn of childNodes) node._sub.push(...cn._sub);
    return node;
  };

  const clean = (node) => ({
    name: node.name,
    kind: node.kind,
    cards: node.cards,
    createdAt: node.createdAt ?? null,
    children: node.children.map(clean),
  });

  const roots = [];
  for (const rem of rems) {
    if (rem.isDeleted || rem.type === 6) continue;
    const p = remParentId(rem);
    if (p && byId.has(p)) continue;
    const node = build(rem, new Set());
    if (node) roots.push(clean(node));
  }
  // top-level items oldest first, matching the old-to-newest order inside folders
  roots.sort((a, b) => (a.createdAt ?? Infinity) - (b.createdAt ?? Infinity));

  let pages = 0;
  let cards = 0;
  const count = (node) => {
    if (node.kind === "page") {
      pages++;
      cards += node.cards.length;
    } else node.children.forEach(count);
  };
  roots.forEach(count);
  const skipped = cardDocs ? Math.max(0, cardDocs.length - cards - occluded) : 0;
  return {
    roots,
    totals: { pages, cards, occluded: cardDocs ? occluded : 0, skipped },
    exact: !!cardDocs,
  };
}

function unzipBuffer(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.byteLength - 22; i >= Math.max(0, u8.byteLength - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a .rem archive (missing zip directory).");
  let count = dv.getUint16(eocd + 10, true);
  let ptr = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || ptr === 0xffffffff) {
    if (eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) {
      const z64 = Number(dv.getBigUint64(eocd - 16, true));
      if (z64 + 56 <= u8.length && dv.getUint32(z64, true) === 0x06064b50) {
        count = Number(dv.getBigUint64(z64 + 32, true));
        ptr = Number(dv.getBigUint64(z64 + 48, true));
      }
    }
  }
  const files = new Map();
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (ptr + 46 > u8.length || dv.getUint32(ptr, true) !== 0x02014b50) break;
    const method = dv.getUint16(ptr + 10, true);
    let csize = dv.getUint32(ptr + 20, true);
    const nameLen = dv.getUint16(ptr + 28, true);
    const extraLen = dv.getUint16(ptr + 30, true);
    const commLen = dv.getUint16(ptr + 32, true);
    let lho = dv.getUint32(ptr + 42, true);
    const name = dec.decode(u8.subarray(ptr + 46, ptr + 46 + nameLen));
    if ((csize === 0xffffffff || lho === 0xffffffff) && extraLen > 0) {
      let ep = ptr + 46 + nameLen;
      const eEnd = ep + extraLen;
      while (ep + 4 <= eEnd) {
        const eid = dv.getUint16(ep, true);
        const esz = dv.getUint16(ep + 2, true);
        if (eid === 0x0001) {
          let dp = ep + 4;
          if (dv.getUint32(ptr + 24, true) === 0xffffffff) dp += 8;
          if (csize === 0xffffffff) {
            csize = Number(dv.getBigUint64(dp, true));
            dp += 8;
          }
          if (lho === 0xffffffff) lho = Number(dv.getBigUint64(dp, true));
          break;
        }
        ep += 4 + esz;
      }
    }
    if (!name.endsWith("/") && lho + 30 <= u8.length) {
      const lNameLen = dv.getUint16(lho + 26, true);
      const lExtraLen = dv.getUint16(lho + 28, true);
      const start = lho + 30 + lNameLen + lExtraLen;
      if (start + csize <= u8.length)
        files.set(name, { method, data: u8.subarray(start, start + csize) });
    }
    ptr += 46 + nameLen + extraLen + commLen;
  }
  return files;
}

function scanLocalHeaders(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const dec = new TextDecoder();
  const files = new Map();
  let i = 0;
  while (i + 30 <= u8.length) {
    if (dv.getUint32(i, true) !== 0x04034b50) {
      i++;
      continue;
    }
    const method = dv.getUint16(i + 8, true);
    const csize = dv.getUint32(i + 18, true);
    const nameLen = dv.getUint16(i + 26, true);
    const extraLen = dv.getUint16(i + 28, true);
    const start = i + 30 + nameLen + extraLen;
    if (start + csize > u8.length) break;
    const name = dec.decode(u8.subarray(i + 30, i + 30 + nameLen));
    if (!name.endsWith("/") && csize > 0 && csize !== 0xffffffff)
      files.set(name, { method, data: u8.subarray(start, start + csize) });
    i = start + csize;
  }
  return files;
}

function parseJsonLoose(raw) {
  try {
    return [JSON.parse(raw)];
  } catch {}
  const vals = [];
  let i = 0;
  while (i < raw.length) {
    if (raw[i] !== "{" && raw[i] !== "[") {
      i++;
      continue;
    }
    const open = raw[i];
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    let inStr = false;
    let esc = false;
    let j = i;
    for (; j < raw.length; j++) {
      const ch = raw[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) {
        j++;
        break;
      }
    }
    if (depth !== 0) break;
    try {
      vals.push(JSON.parse(raw.slice(i, j)));
    } catch {}
    i = j;
  }
  return vals;
}

async function inflateRemEntry(data) {
  if (typeof DecompressionStream === "undefined")
    throw new Error(
      "This browser can't unzip .rem files — please export as Markdown instead."
    );
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readRemFile(buffer, opts = {}) {
  const u8 = new Uint8Array(buffer);
  const dec = new TextDecoder();
  const entries = [];
  const cardDocsArrs = [];
  const pushJson = (name, data) => {
    const vals = parseJsonLoose(dec.decode(data));
    if (/cards\.json$/i.test(name)) {
      for (const v of vals) {
        const docs = Array.isArray(v)
          ? v
          : Array.isArray(v?.docs)
          ? v.docs
          : null;
        if (docs) cardDocsArrs.push(docs);
      }
      return;
    }
    if (vals.length > 1) entries.push({ name, json: vals });
    else entries.push(...vals.map((json) => ({ name, json })));
  };
  if (u8[0] === 0x50 && u8[1] === 0x4b) {
    let inflateErr = null;
    const readZip = async (fm) => {
      const names = [...fm.keys()].sort((a, b) => {
        const ar = /rem\.json$/i.test(a) ? 0 : 1;
        const br = /rem\.json$/i.test(b) ? 0 : 1;
        return ar - br || a.length - b.length;
      });
      for (const name of names) {
        if (!/\.json$/i.test(name)) continue;
        const f = fm.get(name);
        try {
          const data = f.method === 8 ? await inflateRemEntry(f.data) : f.data;
          pushJson(name, data);
        } catch (e) {
          inflateErr = inflateErr || e;
        }
      }
    };
    let files = new Map();
    try {
      files = unzipBuffer(u8);
    } catch {}
    await readZip(files);
    if (!entries.length) await readZip(scanLocalHeaders(u8));
    if (!entries.length)
      throw new Error(
        inflateErr
          ? inflateErr.message
          : "Couldn't find any JSON data in this .rem archive."
      );
  } else {
    pushJson("rem.json", u8);
  }
  let best = null;
  const cardDocs = cardDocsArrs[0] ?? null;
  for (const { json } of entries) {
    try {
      const st = remJsonToStructure(json, { ...opts, cardDocs });
      if (!best || st.totals.cards > best.totals.cards) best = st;
    } catch {}
  }
  for (const { json } of entries) {
    const { text, docName } = remJsonToText(json);
    if (text.trim()) return { text, docName, structure: best };
  }
  if (best && (best.totals.pages || best.totals.cards))
    return { text: "", docName: null, structure: best };
  throw new Error("No rems found in this .rem file.");
}

const IMPORT_MODE_LABELS = {
  remnote: "RemNote text",
  simple: "Indented Q&A",
  csv: "CSV / TSV",
  pairs: "Line pairs",
  empty: "Empty",
};

let impRemStructure = null;
let impRemBuffer = null;

function renderRemStructurePreview(box, btn) {
  const st = impRemStructure;
  const lines = [];
  const walk = (node, depth) => {
    if (lines.length >= 14) return;
    lines.push(
      `<div class="imp-row"${
        depth ? ` style="padding-left:${10 + depth * 16}px"` : ""
      }><span class="imp-front">${esc(
        node.kind === "folder" ? `${node.name}/` : node.name
      )}</span><span class="imp-back">${esc(
        node.kind === "page"
          ? `${node.cards.length} card${node.cards.length === 1 ? "" : "s"}`
          : ""
      )}</span></div>`
    );
    for (const c of node.children) walk(c, depth + 1);
  };
  for (const r of st.roots) walk(r, 0);
  const shown = lines.length;
  let total = 0;
  const count = (n) => {
    total++;
    n.children.forEach(count);
  };
  st.roots.forEach(count);
  const occ = st.totals.occluded ?? 0;
  const skip = st.totals.skipped ?? 0;
  box.innerHTML = `
    <div class="imp-meta">RemNote structure · <strong>${st.totals.pages}</strong> page${
    st.totals.pages === 1 ? "" : "s"
  } · <strong>${st.totals.cards}</strong> card${st.totals.cards === 1 ? "" : "s"}${
    occ ? ` · ${occ} image occlusion` : ""
  }${skip ? ` · ${skip} skipped (deleted or image-only)` : ""}</div>
    ${lines.join("")}
    ${total > shown ? `<div class="imp-more">+ ${total - shown} more…</div>` : ""}`;
  btn.textContent = `Import ${st.totals.pages} page${
    st.totals.pages === 1 ? "" : "s"
  } · ${st.totals.cards} card${st.totals.cards === 1 ? "" : "s"}`;
}

function updateImportPreview() {
  const box = $("#imp-preview", modalForm);
  const err = $("#imp-err", modalForm);
  const btn = $("#btn-do-import", modalForm);
  err.hidden = true;
  const targetField = $("#f-target-field", modalForm);
  if (targetField) targetField.hidden = !!impRemStructure;
  const bwField = $("#f-bothways-field", modalForm);
  if (bwField) bwField.hidden = !impRemStructure || !!impRemStructure.exact;
  if (impRemStructure) {
    $("#f-newpage-field", modalForm).hidden = true;
    renderRemStructurePreview(box, btn);
    return;
  }
  const text = $("#f-text", modalForm).value;
  if (!text.trim()) {
    box.innerHTML = `<div class="imp-empty">Paste text or choose a file to see a preview.</div>`;
    btn.textContent = "Import";
    return;
  }
  const { mode, cards } = parseImportText(text, "auto");
  const clozes = cards.filter((c) => c.type === "cloze").length;
  const basics = cards.length - clozes;
  const rows = cards
    .slice(0, 4)
    .map((c) => {
      const raw = c.type === "cloze" ? `\u0060${c.back}\u0060` : c.back.replace(/\n/g, " ⏎ ");
      const back = raw.length > 70 ? `${raw.slice(0, 70)}…` : raw;
      return `<div class="imp-row"><span class="imp-front">${esc(c.front)}</span><span class="imp-sep">→</span><span class="imp-back">${esc(back)}</span></div>`;
    })
    .join("");
  box.innerHTML = `
    <div class="imp-meta">${IMPORT_MODE_LABELS[mode] || mode} · <strong>${cards.length}</strong> card${
    cards.length === 1 ? "" : "s"
  } detected${cards.length ? ` (${basics} basic · ${clozes} cloze)` : ""}</div>
    ${rows}
    ${cards.length > 4 ? `<div class="imp-more">+ ${cards.length - 4} more…</div>` : ""}
    ${!cards.length ? `<div class="imp-empty">No cards detected — check the text format.</div>` : ""}`;
  btn.textContent = cards.length
    ? `Import ${cards.length} card${cards.length === 1 ? "" : "s"}`
    : "Import";
}

function importDialog() {
  impRemStructure = null;
  impRemBuffer = null;
  const pages = state.nodes
    .filter((n) => n.type === "page")
    .sort((a, b) => pathLabel(a.id).localeCompare(pathLabel(b.id)));
  const opts = pages
    .map((p) => `<option value="${p.id}">${esc(pathLabel(p.id))}</option>`)
    .join("");
  openModal(`
    <div class="modal-inner">
      <h2>Import cards</h2>
      <div class="field">
        <label for="f-file">Import from file (.rem, .md, .txt, .csv, .tsv)</label>
        <input type="file" id="f-file" accept=".rem,.md,.markdown,.txt,.csv,.tsv,text/plain" />
      </div>
      <div class="field invalid" id="imp-file-err" hidden>
        <div class="error"></div>
      </div>
      <div class="field">
        <label for="f-text">…or paste exported text</label>
        <textarea id="f-text" rows="7" placeholder="- Question >> Answer\n- What is a multi-line card? >>\n  - Its indented bullets are the answer\n- Cloze: the &#96;mitochondria&#96; makes ATP"></textarea>
        <div class="hint">Understands RemNote exports: <code>Q &gt;&gt; A</code>, <code>Q == A</code>, <code>Q → A</code>, multi-line fronts ending in <code>&gt;&gt;</code>, <code>&#96;cloze&#96;</code> with <code>{({hints})}</code>, <code>&gt;&gt;1.</code> lists, <code>&gt;&gt;A)</code> choices, <code>::</code> concepts — plus CSV and plain indented Q&amp;A.</div>
      </div>
      <div class="field" id="f-target-field">
        <label for="f-target">Import into</label>
        <select id="f-target">
          <option value="new">New page…</option>
          ${opts}
        </select>
      </div>
      <div class="field" id="f-newpage-field">
        <label for="f-name">New page name</label>
        <input id="f-name" placeholder="Imported cards" autocomplete="off" />
      </div>
      <div class="field" id="f-bothways-field" hidden>
        <label class="check-row" for="f-bothways">
          <input type="checkbox" id="f-bothways" />
          <span>Concept cards in both directions (like RemNote counts them)</span>
        </label>
      </div>
      <div class="import-preview" id="imp-preview"></div>
      <div class="field invalid" id="imp-err" hidden>
        <div class="error">No cards were detected in this text.</div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="btn-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary" id="btn-do-import">Import</button>
      </div>
    </div>`);
  modalForm.dataset.action = "import";
  $("#btn-cancel", modalForm).onclick = () => modal.close();
  $("#f-text", modalForm).addEventListener("input", updateImportPreview);
  $("#f-target", modalForm).addEventListener("change", (e) => {
    $("#f-newpage-field", modalForm).hidden = e.target.value !== "new";
  });
  const bothWaysBox = $("#f-bothways", modalForm);
  bothWaysBox.checked = state.remBothWays !== false;
  bothWaysBox.addEventListener("change", async (e) => {
    state.remBothWays = e.target.checked;
    save();
    if (impRemBuffer) {
      try {
        const { structure } = await readRemFile(impRemBuffer, {
          bothWays: e.target.checked,
        });
        impRemStructure =
          structure && (structure.totals.pages || structure.totals.cards)
            ? structure
            : null;
      } catch {
        impRemStructure = null;
      }
      updateImportPreview();
    }
  });
  const fileErr = $("#imp-file-err", modalForm);
  $("#f-file", modalForm).addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const textArea = $("#f-text", modalForm);
    const nameInput = $("#f-name", modalForm);
    const prevText = textArea.value;
    const prevName = nameInput.value;
    fileErr.hidden = true;
    textArea.value = "";
    try {
      if (/\.rem$/i.test(file.name)) {
        const buf = await file.arrayBuffer();
        const { text, docName, structure } = await readRemFile(buf, {
          bothWays: state.remBothWays !== false,
        });
        impRemBuffer = buf;
        textArea.value = text;
        impRemStructure =
          structure && (structure.totals.pages || structure.totals.cards)
            ? structure
            : null;
        if (docName) nameInput.value = docName;
        else if (!prevName.trim())
          nameInput.value = file.name.replace(/\.[^.]+$/, "");
      } else {
        impRemStructure = null;
        impRemBuffer = null;
        const txt = await file.text();
        textArea.value = txt;
        if (!prevName.trim())
          nameInput.value = file.name.replace(/\.[^.]+$/, "");
      }
    } catch (err) {
      impRemStructure = null;
      impRemBuffer = null;
      textArea.value = prevText;
      nameInput.value = prevName;
      const msg = err && err.message ? err.message : "Could not read this file";
      fileErr.firstElementChild.textContent = msg;
      fileErr.hidden = false;
      toast(msg);
    }
    updateImportPreview();
  });
  updateImportPreview();
}

function submitImport() {
  if (impRemStructure) {
    submitRemStructureImport();
    return;
  }
  const { cards } = parseImportText($("#f-text", modalForm).value, "auto");
  const err = $("#imp-err", modalForm);
  if (!cards.length) {
    err.hidden = false;
    return;
  }
  const targetSel = $("#f-target", modalForm).value;
  let pageId;
  let pageName;
  if (targetSel === "new") {
    const name = $("#f-name", modalForm).value.trim() || "Imported cards";
    const siblings = childNodes(null);
    const order = siblings.length
      ? Math.max(...siblings.map((n) => n.order ?? 0)) + 1
      : 0;
    const node = { id: uid(), parentId: null, type: "page", name, createdAt: Date.now(), order };
    state.nodes.push(node);
    pageId = node.id;
    pageName = name;
  } else {
    pageId = targetSel;
    pageName = getNode(pageId)?.name || "page";
  }
  const seen = new Set(
    state.cards
      .filter((c) => c.nodeId === pageId)
      .map((c) => `${c.type}|${c.front}|${c.type === "cloze" ? c.clozeIndex : c.back}`)
  );
  let added = 0;
  let dups = 0;
  const addedCards = [];
  for (const c of cards) {
    const base = {
      id: uid(),
      nodeId: pageId,
      typeAnswer: undefined,
      ease: 2.5,
      interval: 0,
      due: 0,
      reps: 0,
      lapses: 0,
    };
    const card =
      c.type === "cloze"
        ? { ...base, type: "cloze", front: c.front, back: c.back, clozeIndex: c.clozeIndex }
        : { ...base, type: "basic", front: c.front, back: c.back, clozeIndex: 0 };
    const k = `${card.type}|${card.front}|${card.type === "cloze" ? card.clozeIndex : card.back}`;
    if (seen.has(k)) {
      dups++;
      continue;
    }
    seen.add(k);
    restoreCardLearning(card); /* re-imported cards keep their old schedule */
    state.cards.push(card);
    addedCards.push(card);
    added++;
  }
  /* write the card lines into the page text so the editor shows them and
     the next save cannot wipe them */
  const targetPage = getNode(pageId);
  if (targetPage && addedCards.length) {
    const txt = cardsToText(addedCards);
    targetPage.content = targetPage.content
      ? `${targetPage.content.replace(/\s+$/, "")}\n\n${txt}`
      : txt;
  }
  save();
  modal.close();
  setView({ name: "node", nodeId: pageId });
  render();
  toast(
    `Imported ${added} card${added === 1 ? "" : "s"} into "${pageName}"${
      dups ? ` — ${dups} duplicate${dups === 1 ? "" : "s"} skipped` : ""
    }`
  );
}

function submitRemStructureImport() {
  const st = impRemStructure;
  impRemStructure = null;
  const tops = childNodes(null);
  let order = tops.length ? Math.max(...tops.map((n) => n.order ?? 0)) + 1 : 0;
  let pages = 0;
  let added = 0;
  let dups = 0;
  let rootId = null;

  const addCards = (pageId, cards) => {
    const addedCards = [];
    const seen = new Set(
      state.cards
        .filter((c) => c.nodeId === pageId)
        .map((c) => `${c.type}|${c.front}|${c.type === "cloze" ? c.clozeIndex : c.back}`)
    );
    for (const c of cards) {
      const base = {
        id: uid(),
        nodeId: pageId,
        typeAnswer: c.typeAnswer,
        ease: 2.5,
        interval: 0,
        due: 0,
        reps: 0,
        lapses: 0,
      };
      const card =
        c.type === "cloze"
          ? { ...base, type: "cloze", front: c.front, back: c.back, clozeIndex: c.clozeIndex }
          : { ...base, type: "basic", front: c.front, back: c.back, clozeIndex: 0 };
      const k = `${card.type}|${card.front}|${
        card.type === "cloze" ? card.clozeIndex : card.back
      }`;
      if (seen.has(k)) {
        dups++;
        continue;
      }
      seen.add(k);
      restoreCardLearning(card); /* re-imported cards keep their old schedule */
      state.cards.push(card);
      addedCards.push(card);
      added++;
    }
    return addedCards;
  };

  const walk = (t, parentId) => {
    const node = {
      id: uid(),
      parentId,
      type: t.children.length ? "folder" : "page",
      name: t.name,
      createdAt: t.createdAt || Date.now(),
      order: order++,
    };
    state.nodes.push(node);
    pages++;
    if (!rootId) rootId = node.id;
    if (t.kind === "page") {
      const got = addCards(node.id, t.cards);
      /* the editor renders page.content - write the card lines so imported
         pages are never blank and a later save cannot wipe the cards */
      if (got.length) node.content = cardsToText(got);
    }
    for (const ch of t.children) walk(ch, node.id);
  };
  for (const r of st.roots) walk(r, null);

  save();
  modal.close();
  if (rootId) setView({ name: "node", nodeId: rootId });
  render();
  toast(
    `Imported ${pages} page${pages === 1 ? "" : "s"} and ${added} card${
      added === 1 ? "" : "s"
    }${dups ? ` — ${dups} duplicate${dups === 1 ? "" : "s"} skipped` : ""}`
  );
}

let toastTimer = null;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

/* ---------- Pomodoro focus timer ----------
   Focused sprints + real breaks: reviewing in short blocks with breaks in
   between gives memory time to consolidate. The timer counts the cards you
   finish per round so you can see how much each sprint actually moved. */

function pomoDefaults() {
  return {
    work: 25,      // focus minutes per round
    brk: 5,        // short break minutes
    longBrk: 15,   // long break minutes
    cycles: 4,     // focus rounds before a long break
    autoStart: false,
    sound: true,
    history: {},   // "YYYY-MM-DD" -> { rounds, minutes, cards }
  };
}

const POMO_LABELS = { work: "Focus", brk: "Short break", longBrk: "Long break" };

let pomo = { phase: "work", running: false, endsAt: 0, leftMs: 0, cycle: 0, studied: 0, timer: null };
let pomoAudio = null;

/* ---------- cross-session timer persistence ----------
   The countdown is paused whenever the tab closes and continues from the
   stored remainder the next time Flashy is opened. */

function pomoSnapshot() {
  if (!state.pomo || typeof state.pomo !== "object") return;
  state.pomo.session = {
    phase: pomo.phase,
    running: pomo.running,
    leftMs: Math.max(0, Math.round(pomo.running ? pomo.endsAt - Date.now() : pomo.leftMs)),
    cycle: pomo.cycle,
    studied: pomo.studied,
  };
}

function pomoPersist() {
  pomoSnapshot();
  save();
}

function pomoRestoreSession() {
  const s = state.pomo && state.pomo.session;
  if (!s || typeof s !== "object") return;
  if (s.phase !== "work" && s.phase !== "brk" && s.phase !== "longBrk") {
    delete state.pomo.session;
    return;
  }
  pomo.phase = s.phase;
  pomo.cycle = Number(s.cycle) || 0;
  pomo.studied = Number(s.studied) || 0;
  const dur = pomoDuration(s.phase);
  pomo.leftMs = Math.min(Math.max(0, Number(s.leftMs) || 0), dur);
  pomo.running = false;
  clearInterval(pomo.timer);
  pomo.timer = null;
  if (s.running) {
    /* recomputes endsAt from the stored remainder and resumes; a reloaded
       app shows only the running clock - the buttons stay collapsed */
    pomoRun(false);
    const pop = $("#pomo-pop");
    if (pop) {
      pop.hidden = false;
      $("#pomo").classList.add("open", "mini");
    }
  } else {
    if (!pomo.leftMs) pomo.leftMs = dur;
    pomoSync();
  }
}

function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
}

function pomoDuration(phase) {
  const P = state.pomo;
  return (phase === "work" ? P.work : phase === "brk" ? P.brk : P.longBrk) * MIN;
}

function pomoFmt(ms) {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

function pomoOpenPanel() {
  const pop = $("#pomo-pop");
  if (!pop) return;
  pop.hidden = false;
  $("#pomo").classList.add("open");
  $("#pomo").classList.remove("mini");
}

function pomoRun(expand = true) {
  if (pomo.running) return;
  pomo.running = true;
  /* a fresh phase has leftMs 0 -> use the phase's full duration */
  if (!pomo.leftMs) pomo.leftMs = pomoDuration(pomo.phase);
  pomo.endsAt = Date.now() + pomo.leftMs;
  pomoRequestNotify();
  clearInterval(pomo.timer);
  pomo.timer = setInterval(pomoTick, 500);
  if (expand) pomoOpenPanel(); /* a fresh start expands its section in the sidebar */
  pomoTick();
}

function pomoPause() {
  pomo.running = false;
  clearInterval(pomo.timer);
  pomo.timer = null;
  pomo.leftMs = Math.max(0, pomo.endsAt - Date.now());
  pomoPersist();
  pomoSync();
}

function pomoResetCurrent() {
  pomo.running = false;
  clearInterval(pomo.timer);
  pomo.timer = null;
  pomo.endsAt = 0;
  pomo.leftMs = pomoDuration(pomo.phase);
  if (pomo.phase === "work") pomo.studied = 0;
  pomoPersist();
  pomoSync();
}

function pomoSetPhase(phase, autoStart) {
  pomo.phase = phase;
  pomo.endsAt = 0;
  pomo.leftMs = pomoDuration(phase);
  if (phase === "work") pomo.studied = 0;
  /* stop whatever is running first — a stale interval would fire
     pomoTick against the new phase's zeroed endsAt */
  pomo.running = false;
  clearInterval(pomo.timer);
  pomo.timer = null;
  if (autoStart) pomoRun();
  else {
    pomoPersist();
    pomoSync();
  }
}

function pomoTick() {
  if (!pomo.running) return;
  pomo.leftMs = pomo.endsAt - Date.now();
  if (pomo.leftMs <= 0) {
    pomoComplete();
    return;
  }
  /* persist the remainder every ~5s so a closed tab never loses the clock */
  pomo._sinceSave = (pomo._sinceSave || 0) + 500;
  if (pomo._sinceSave >= 5000) {
    pomo._sinceSave = 0;
    pomoPersist();
  }
  pomoSync();
}

function pomoComplete() {
  if (pomo.phase === "work") {
    const P = state.pomo;
    const key = dayKey();
    const h = P.history[key] || (P.history[key] = { rounds: 0, minutes: 0, cards: 0 });
    h.rounds++;
    h.minutes += P.work;
    h.cards += pomo.studied;
    pomo.cycle++;
    save();
    const longNext = pomo.cycle % P.cycles === 0;
    pomoNotify(
      "Focus round complete",
      `${pomo.studied} card${pomo.studied === 1 ? "" : "s"} reviewed \u2014 time for a ${longNext ? "long" : "short"} break.`
    );
    toast(
      `Focus round done \u2014 ${pomo.studied} card${pomo.studied === 1 ? "" : "s"}. Break time \ud83c\udf70`
    );
    pomoSetPhase(longNext ? "longBrk" : "brk", P.autoStart);
  } else {
    pomoNotify("Break over", "Ready for another focus round?");
    toast("Break over \u2014 ready to focus again");
    pomoSetPhase("work", state.pomo.autoStart);
  }
}

function pomoSkip() {
  if (pomo.phase === "work") {
    const longNext = (pomo.cycle + 1) % state.pomo.cycles === 0;
    if (longNext) pomo.cycle++;
    pomoSetPhase(longNext ? "longBrk" : "brk", false);
    toast("Skipped to break");
  } else {
    pomoSetPhase("work", false);
    toast("Skipped to focus");
  }
}

function pomoBeep() {
  if (!state.pomo.sound) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    pomoAudio = pomoAudio || new Ctx();
    if (pomoAudio.state === "suspended") pomoAudio.resume();
    const t = pomoAudio.currentTime;
    [[0, 880], [0.2, 1318.5]].forEach(([off, freq]) => {
      const osc = pomoAudio.createOscillator();
      const gain = pomoAudio.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + off);
      gain.gain.exponentialRampToValueAtTime(0.16, t + off + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.18);
      osc.connect(gain).connect(pomoAudio.destination);
      osc.start(t + off);
      osc.stop(t + off + 0.22);
    });
  } catch {
    /* audio is a nice-to-have */
  }
}

function pomoRequestNotify() {
  try {
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission();
    }
  } catch {
    /* notifications unsupported */
  }
}

function pomoNotify(title, body) {
  pomoBeep();
  try {
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification(title, { body, tag: "flashy-pomo" });
    }
  } catch {
    /* notifications unsupported */
  }
}

function pomoSync() {
  const el = $("#pomo");
  if (!el) return;
  const P = state.pomo;
  const total = pomoDuration(pomo.phase);
  const left = pomo.running ? Math.max(0, pomo.endsAt - Date.now()) : pomo.leftMs;
  const shown = left || total;
  const time = pomoFmt(shown);

  el.classList.toggle("running", pomo.running);
  el.dataset.phase = pomo.phase;
  $("#pomo-time").textContent = time;
  $("#pomo-phase").textContent = POMO_LABELS[pomo.phase];
  $("#pomo-cycle").textContent =
    pomo.phase === "work"
      ? `Round ${(pomo.cycle % P.cycles) + 1} of ${P.cycles}`
      : `Next: round ${(pomo.cycle % P.cycles) + 1}`;
  $("#pomo-meta").textContent =
    pomo.phase === "work"
      ? pomo.running || shown < total
        ? `${pomo.studied} card${pomo.studied === 1 ? "" : "s"} reviewed this round`
        : "Ready to focus"
      : "Breaks let your brain consolidate what you just reviewed";
  $("#pomo-toggle").textContent = pomo.running
    ? "Pause"
    : shown < total
      ? "Resume"
      : pomo.phase === "work"
        ? "Start focus"
        : "Start break";
  const ring = $("#pomo-ring");
  if (ring) {
    const CIRC = 2 * Math.PI * 50;
    ring.style.strokeDashoffset = String((shown / total) * CIRC);
  }
  $("#pomo-pill-time").textContent = pomo.running ? time : POMO_LABELS[pomo.phase];
  document.title = pomo.running
    ? `${time} ${pomo.phase === "work" ? "\u00b7 Focus" : "\u00b7 Break"} \u2014 Flashy`
    : "Flashy \u2014 Spaced Repetition Flashcards";
}

function pomoSettingsDialog() {
  const P = state.pomo;
  openModal(`
    <div class="modal-inner">
      <h2>Focus timer</h2>
      <p class="subtitle" style="margin:-0.75rem 0 1rem;">
        Study in short, focused sprints and take real breaks \u2014 breaks are when
        your brain consolidates what you just reviewed.
      </p>
      <div class="field">
        <label for="p-work">Focus length (minutes)</label>
        <input id="p-work" name="work" type="number" min="1" max="180" value="${P.work}" />
        <div class="error">Between 1 and 180.</div>
      </div>
      <div class="field">
        <label for="p-brk">Short break (minutes)</label>
        <input id="p-brk" name="brk" type="number" min="1" max="60" value="${P.brk}" />
        <div class="error">Between 1 and 60.</div>
      </div>
      <div class="field">
        <label for="p-long">Long break (minutes)</label>
        <input id="p-long" name="longBrk" type="number" min="1" max="90" value="${P.longBrk}" />
        <div class="error">Between 1 and 90.</div>
      </div>
      <div class="field">
        <label for="p-cycles">Focus rounds before a long break</label>
        <input id="p-cycles" name="cycles" type="number" min="1" max="8" value="${P.cycles}" />
        <div class="error">Between 1 and 8.</div>
      </div>
      <label class="check-row" for="p-auto">
        <input type="checkbox" id="p-auto" name="autoStart" ${P.autoStart ? "checked" : ""} />
        Auto-start the next round
      </label>
      <label class="check-row" for="p-sound">
        <input type="checkbox" id="p-sound" name="sound" ${P.sound ? "checked" : ""} />
        Play a sound when a round ends
      </label>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="btn-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary">Save</button>
      </div>
    </div>`);
  modalForm.dataset.action = "pomo-settings";
  $("#btn-cancel", modalForm).onclick = () => modal.close();
}

function submitPomoSettings() {
  const P = state.pomo;
  const num = (name, fallback, min, max) => {
    const v = parseInt(modalForm.elements[name].value, 10);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  };
  P.work = num("work", P.work, 1, 180);
  P.brk = num("brk", P.brk, 1, 60);
  P.longBrk = num("longBrk", P.longBrk, 1, 90);
  P.cycles = num("cycles", P.cycles, 1, 8);
  P.autoStart = modalForm.elements.autoStart.checked;
  P.sound = modalForm.elements.sound.checked;
  save();
  modal.close();
  if (!pomo.running) pomoResetCurrent();
  pomoSync();
  toast("Focus timer updated");
}

/* small hooks so the timer can be exercised in tests */
window.__pomoTick = pomoTick;
window.__pomoState = () => pomo;

/* ---------- Media: images, audio, video and PDFs ----------
   Files live in IndexedDB (localStorage is far too small) and are referenced
   from page text and card text as ![name](media:ID). Bare links to YouTube,
   Vimeo, SoundCloud, Spotify or a plain media file embed themselves - only
   well-known providers, never arbitrary pages. */

const MEDIA_DB_NAME = "flashy-media";
const MEDIA_STORE = "media";
const MEDIA_MAX_BYTES = 50 * 1024 * 1024;
let mediaMem = null; /* in-memory fallback: private mode, old WebView, tests */

function mediaDbOpen() {
  return new Promise((resolve) => {
    try {
      if (!window.indexedDB) return resolve(null);
      const req = window.indexedDB.open(MEDIA_DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(MEDIA_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function mediaPut(file) {
  if (!file) return null;
  if (file.size > MEDIA_MAX_BYTES) {
    toast("File too large - the limit is 50 MB per file");
    return null;
  }
  const rec = {
    id: "m" + uid(),
    /* brackets/newlines would break the ![name](media:ID) reference syntax */
    name: String(file.name || "file").replace(/[\[\]\r\n]/g, "_"),
    mime: String(file.type || "application/octet-stream"),
    size: file.size,
    createdAt: Date.now(),
    blob: file,
  };
  const db = await mediaDbOpen();
  if (db) {
    const okPut = await new Promise((resolve) => {
      try {
        const rq = db.transaction(MEDIA_STORE, "readwrite").objectStore(MEDIA_STORE).put(rec, rec.id);
        rq.onsuccess = () => resolve(true);
        rq.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    if (okPut) return { id: rec.id, name: rec.name, mime: rec.mime };
  }
  if (!mediaMem) mediaMem = new Map();
  mediaMem.set(rec.id, rec);
  return { id: rec.id, name: rec.name, mime: rec.mime };
}

async function mediaGet(id) {
  if (!id) return null;
  const db = await mediaDbOpen();
  if (db) {
    const rec = await new Promise((resolve) => {
      try {
        const rq = db.transaction(MEDIA_STORE, "readonly").objectStore(MEDIA_STORE).get(String(id));
        rq.onsuccess = () => resolve(rq.result ?? null);
        rq.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (rec) return rec;
  }
  return mediaMem ? mediaMem.get(String(id)) || null : null;
}

async function mediaAll() {
  const db = await mediaDbOpen();
  if (db) {
    const all = await new Promise((resolve) => {
      try {
        const rq = db.transaction(MEDIA_STORE, "readonly").objectStore(MEDIA_STORE).getAll();
        rq.onsuccess = () => resolve(rq.result || []);
        rq.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (all) return all;
  }
  return mediaMem ? [...mediaMem.values()] : [];
}

/* used by backup restore: re-creates the IndexedDB records from base64 */
async function mediaRestore(entries) {
  for (const e of Array.isArray(entries) ? entries : []) {
    try {
      if (!e || !e.id || typeof e.dataB64 !== "string") continue;
      const bin = atob(String(e.dataB64).replace(/\s+/g, ""));
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const mime = String(e.mime || "application/octet-stream");
      const rec = {
        id: String(e.id),
        name: String(e.name || "file"),
        mime,
        size: e.size ?? u8.length,
        createdAt: e.createdAt ?? Date.now(),
        blob: new Blob([u8], { type: mime }),
      };
      const db = await mediaDbOpen();
      if (db) {
        await new Promise((resolve) => {
          try {
            const rq = db.transaction(MEDIA_STORE, "readwrite").objectStore(MEDIA_STORE).put(rec, rec.id);
            rq.onsuccess = () => resolve(true);
            rq.onerror = () => resolve(false);
          } catch {
            resolve(false);
          }
        });
      } else {
        if (!mediaMem) mediaMem = new Map();
        mediaMem.set(rec.id, rec);
      }
    } catch {}
  }
  mediaUrlCache.clear();
}

const mediaUrlCache = new Map();
async function mediaUrl(id) {
  if (mediaUrlCache.has(id)) return mediaUrlCache.get(id);
  const rec = await mediaGet(id);
  if (!rec || !rec.blob) return null;
  let url = "";
  try {
    url = URL.createObjectURL(rec.blob);
  } catch {}
  mediaUrlCache.set(id, url);
  return url;
}

/* saved media widths: resizing an image/video/embed in the editor stores a
   percentage of the container (keyed by media id, embed src or image src), so
   the size survives saves, re-renders and study sessions */
let MEDIA_W = {};
try { MEDIA_W = JSON.parse(store.getItem("remflash.mediaW") || "{}") || {}; } catch { MEDIA_W = {}; }

function mediaWKey(el) {
  if (!el || !el.dataset) return null;
  if (el.dataset.media) return "m:" + el.dataset.media;
  if (el.dataset.embed) return "e:" + el.dataset.embed;
  if (el.tagName === "IMG") return "i:" + (el.getAttribute("src") || "");
  return null;
}

function mediaApplyW(el) {
  const k = mediaWKey(el);
  if (!k) return;
  const w = MEDIA_W[k];
  if (w) el.style.width = `${w}%`;
}

function mediaSaveW(el) {
  const k = mediaWKey(el);
  if (!k) return;
  const parent = el.parentElement;
  const ew = el.getBoundingClientRect().width;
  const pw = parent ? parent.getBoundingClientRect().width : 0;
  const w = pw > 0 ? (ew / pw) * 100 : 0;
  if (w > 99.5 || w <= 0) delete MEDIA_W[k];
  else MEDIA_W[k] = Math.round(w * 10) / 10;
  try { store.setItem("remflash.mediaW", JSON.stringify(MEDIA_W)); } catch {}
}

/* right-click menu inside the page editor (Delete media / Delete block).
   Visibility is class-based: an explicit CSS display rule would beat the
   hidden attribute and leave the menu stuck on screen forever. */
function docCtxHide() {
  const m = document.getElementById("doc-ctx");
  if (m) m.classList.remove("open");
}
function docCtxShow(x, y, items) {
  let m = document.getElementById("doc-ctx");
  if (!m) {
    m = document.createElement("div");
    m.id = "doc-ctx";
    m.className = "doc-ctx-menu";
    document.body.appendChild(m);
    /* any press, right-click or scroll outside the menu closes it */
    const close = (ev) => {
      if (ev && ev.target && m.contains(ev.target)) return;
      m.classList.remove("open");
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("click", close, true);
    document.addEventListener("contextmenu", close, true);
    document.addEventListener("scroll", close, true);
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") m.classList.remove("open");
    });
  }
  m.innerHTML = items
    .map((it, i) => `<button type="button" data-i="${i}">${esc(it.label)}</button>`)
    .join("");
  m.classList.add("open");
  m.style.left = `${Math.max(4, Math.min(x, window.innerWidth - 170))}px`;
  m.style.top = `${Math.max(4, Math.min(y, window.innerHeight - 44 * items.length - 8))}px`;
  m.querySelectorAll("button").forEach((b) => {
    b.onclick = (ev) => {
      ev.stopPropagation();
      m.classList.remove("open");
      items[+b.dataset.i].run();
    };
  });
}

/* which bare links may embed themselves (whitelist - never arbitrary pages) */
function mediaEmbedSrc(raw) {
  try {
    const u = new URL(String(raw).trim(), location.href);
    if (!/^https?:$/.test(u.protocol)) return null;
    const h = u.hostname.replace(/^www\./, "");
    if (/(^|\.)youtube\.com$/.test(h)) {
      const v = u.searchParams.get("v");
      if (u.pathname === "/watch" && v)
        return { kind: "iframe", src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v)}` };
      if (/^\/shorts\/[^/]+/.test(u.pathname))
        return { kind: "iframe", src: `https://www.youtube-nocookie.com/embed/${u.pathname.split("/")[2]}` };
      if (/^\/embed\//.test(u.pathname))
        return { kind: "iframe", src: `https://www.youtube-nocookie.com${u.pathname}` };
      if (u.pathname === "/playlist" && u.searchParams.get("list"))
        return { kind: "iframe", src: `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(u.searchParams.get("list"))}` };
      return null;
    }
    if (h === "youtu.be" && /^\/[A-Za-z0-9_-]+/.test(u.pathname))
      return { kind: "iframe", src: `https://www.youtube-nocookie.com/embed${u.pathname}` };
    if (/(^|\.)vimeo\.com$/.test(h) && /^\/\d+/.test(u.pathname))
      return { kind: "iframe", src: `https://player.vimeo.com/video${u.pathname}` };
    if (/(^|\.)soundcloud\.com$/.test(h))
      return { kind: "iframe", src: `https://w.soundcloud.com/player/?url=${encodeURIComponent(u.href)}&auto_play=false&hide_related=true&show_comments=false&visual=true` };
    if (/(^|\.)spotify\.com$/.test(h) && /\/(track|album|playlist|episode|show)\//.test(u.pathname))
      return { kind: "iframe", src: `https://open.spotify.com/embed${u.pathname}` };
    const p = u.pathname.toLowerCase();
    if (/\.(png|jpe?g|gif|webp|svg|avif|bmp)$/.test(p)) return { kind: "img", src: u.href };
    if (/\.(mp3|wav|ogg|m4a|flac|opus)$/.test(p)) return { kind: "audio", src: u.href };
    if (/\.(mp4|webm|mov)$/.test(p)) return { kind: "video", src: u.href };
    return null;
  } catch {
    return null;
  }
}

function mediaTagHtml(rec, url) {
  const m = String(rec.mime || "");
  const name = escAttr(rec.name || "file");
  if (m.startsWith("image/")) return `<img class="media-img" src="${escAttr(url)}" alt="${name}" />`;
  if (m.startsWith("audio/")) return `<audio class="media-audio" controls src="${escAttr(url)}"></audio>`;
  if (m.startsWith("video/")) return `<video class="media-video" controls src="${escAttr(url)}"></video>`;
  if (m === "application/pdf") return `<iframe class="media-pdf" src="${escAttr(url)}" title="${name}"></iframe>`;
  return `<a class="media-file" href="${escAttr(url)}" download="${name}">${esc(name)}</a>`;
}

/* fill every media placeholder under root (idempotent, safe to call often) */
async function hydrateMedia(root) {
  if (!root || !root.querySelectorAll) return;
  for (const el of root.querySelectorAll("[data-media]:not([data-hydrated])")) {
    el.dataset.hydrated = "1";
    const rec = await mediaGet(el.dataset.media);
    const url = rec ? await mediaUrl(el.dataset.media) : null;
    if (!rec || !url) {
      el.classList.add("media-missing");
      el.textContent = "Media not found on this device";
      continue;
    }
    el.innerHTML = mediaTagHtml(rec, url);
    mediaApplyW(el);
  }
  for (const el of root.querySelectorAll("[data-embed]:not([data-hydrated])")) {
    el.dataset.hydrated = "1";
    const src2 = el.dataset.embed || "";
    if (el.dataset.kind === "audio") el.innerHTML = `<audio class="media-audio" controls src="${escAttr(src2)}"></audio>`;
    else if (el.dataset.kind === "video") el.innerHTML = `<video class="media-video" controls src="${escAttr(src2)}"></video>`;
    else
      el.innerHTML = `<iframe class="media-embed" src="${escAttr(src2)}" allowfullscreen loading="lazy" referrerpolicy="no-referrer" title="Embedded content"></iframe>`;
    /* iframes swallow every click and right-click, so an embed could never
       be selected to get its resize handle - give it one right away; CSS
       only reveals it on hover or once selected */
    if (!el.querySelector(".media-resize-handle")) {
      const h = document.createElement("span");
      h.className = "media-resize-handle";
      h.title = "Drag to resize";
      el.appendChild(h);
    }
    mediaApplyW(el);
  }
  /* bare-link images resized by the user carry their width too */
  for (const el of root.querySelectorAll("img.doc-img:not([data-wapp])")) {
    el.dataset.wapp = "1";
    mediaApplyW(el);
  }
}

/* media refs inside card text: ![name](media:ID) and standalone embed links */
function sideMediaHtml(html) {
  let out = String(html).replace(
    /!\[([^\]]*)\]\(media:([A-Za-z0-9_-]+)\)/g,
    (_m, name, id) => `<span class="card-media" data-media="${escAttr(id)}" data-name="${escAttr(name)}"></span>`
  );
  out = out.replace(/(^|<br>)\s*(https?:\/\/[^\s<]+?)\s*(?=<br>|$)/g, (m, pre, url) => {
    const emb = mediaEmbedSrc(url);
    if (!emb) return m;
    if (emb.kind === "iframe") return `${pre}<span class="card-embed" data-embed="${escAttr(emb.src)}"></span>`;
    if (emb.kind === "img") return `${pre}<img class="card-img" src="${escAttr(emb.src)}" alt="" />`;
    if (emb.kind === "audio") return `${pre}<span class="card-embed" data-embed="${escAttr(emb.src)}" data-kind="audio"></span>`;
    if (emb.kind === "video") return `${pre}<span class="card-embed" data-embed="${escAttr(emb.src)}" data-kind="video"></span>`;
    return m;
  });
  return out;
}

window.__media = { put: mediaPut, get: mediaGet, all: mediaAll, restore: mediaRestore, hydrate: hydrateMedia, embed: mediaEmbedSrc, applyW: mediaApplyW };

/* ---------- Backup & restore ---------- */

const BACKUP_IDB_NAME = "flashy-backup";
const BACKUP_IDB_STORE = "handles";
let backupDirHandle = null;

function backupStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function backupName() {
  return `flashy-backup-${backupStamp()}.json`;
}

/* One file with the whole application state: cards, folders, pages, exams,
   statistics, focus-timer history, settings and the current theme. */
/* read a Blob's bytes (FileReader fallback for engines without arrayBuffer) */
async function blobToU8(blob) {
  if (typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer());
  return await new Promise((resolve, reject) => {
    try {
      const fr = new FileReader();
      fr.onload = () => resolve(new Uint8Array(fr.result));
      fr.onerror = () => reject(fr.error || new Error("read failed"));
      fr.readAsArrayBuffer(blob);
    } catch (e) {
      reject(e);
    }
  });
}

async function backupData() {
  const media = [];
  try {
    for (const m of await mediaAll()) {
      if (!m || !m.blob) continue;
      const buf = await blobToU8(m.blob);
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000)
        bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      media.push({
        id: m.id, name: m.name, mime: m.mime, size: m.size, createdAt: m.createdAt,
        dataB64: btoa(bin),
      });
    }
  } catch {}
  return JSON.stringify({ ...state, media }, null, 2);
}

function idbOpen() {
  return new Promise((resolve) => {
    try {
      if (!window.indexedDB) return resolve(null);
      const req = window.indexedDB.open(BACKUP_IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(BACKUP_IDB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbGet(key) {
  return idbOpen().then(
    (db) =>
      new Promise((resolve) => {
        if (!db) return resolve(null);
        try {
          const store = db.transaction(BACKUP_IDB_STORE, "readonly").objectStore(BACKUP_IDB_STORE);
          const req = store.get(key);
          req.onsuccess = () => resolve(req.result ?? null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      })
  );
}

function idbSet(key, value) {
  return idbOpen().then(
    (db) =>
      new Promise((resolve) => {
        if (!db) return resolve(false);
        try {
          const store = db.transaction(BACKUP_IDB_STORE, "readwrite").objectStore(BACKUP_IDB_STORE);
          const req = store.put(value, key);
          req.onsuccess = () => resolve(true);
          req.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      })
  );
}

/* Fallback for browsers without the File System Access API. */
function downloadBackup(json) {
  try {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = backupName();
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast("Backup downloaded \u2014 save it in your Flashy folder");
  } catch {
    toast("Backup failed in this browser");
  }
}

async function writeBackupFile(handle, json) {
  const file = await handle.getFileHandle(backupName(), { create: true });
  const writable = await file.createWritable();
  await writable.write(json);
  await writable.close();
}

async function saveBackupToFolder() {
  const json = await backupData();
  if (typeof window.showDirectoryPicker !== "function") {
    downloadBackup(json);
    return;
  }
  try {
    if (!backupDirHandle) backupDirHandle = await idbGet("dir");
    if (backupDirHandle) {
      let perm = await backupDirHandle.queryPermission({ mode: "readwrite" });
      if (perm !== "granted") perm = await backupDirHandle.requestPermission({ mode: "readwrite" });
      if (perm !== "granted") backupDirHandle = null;
    }
    if (!backupDirHandle) {
      backupDirHandle = await window.showDirectoryPicker({ id: "flashy", mode: "readwrite" });
      await idbSet("dir", backupDirHandle);
    }
    await writeBackupFile(backupDirHandle, json);
    toast(`Backup saved as ${backupName()}`);
  } catch (err) {
    if (err && err.name === "AbortError") return;
    downloadBackup(json);
  }
}

/* ---------- Auto-backup ----------
   Opt-in: writes the same full-state backup into the remembered Flashy folder
   every N minutes. Never triggers folder pickers or downloads on its own \u2014
   if the folder is unavailable the next manual backup fixes it. */

let autoBackupTimer = null;
let autoBackupWarned = false;

/* interval units: internally everything is stored in seconds */
const BACKUP_UNITS = [
  ["seconds", 1],
  ["minutes", 60],
  ["hours", 3600],
  ["days", 86400],
  ["weeks", 604800],
  ["months", 2592000], /* 30 days */
];

function autoBackupClamp(seconds) {
  const n = Math.round(Number(seconds));
  if (!Number.isFinite(n)) return 600;
  return Math.min(31536000, Math.max(5, n)); /* 5 s .. 1 year */
}

/* pick the largest unit that divides the interval evenly */
function autoBackupSplit(seconds) {
  seconds = autoBackupClamp(seconds);
  for (let i = BACKUP_UNITS.length - 1; i > 0; i--) {
    const [name, f] = BACKUP_UNITS[i];
    if (seconds % f === 0) return { value: seconds / f, unit: name };
  }
  return { value: seconds, unit: "seconds" };
}

function autoBackupRestart() {
  if (autoBackupTimer) {
    clearTimeout(autoBackupTimer);
    autoBackupTimer = null;
  }
  if (!state.autoBackup || !state.autoBackup.enabled) return;
  const ms = autoBackupClamp(state.autoBackup.seconds) * 1000;
  autoBackupTimer = setTimeout(() => {
    autoBackupTimer = null;
    autoBackupRun();
  }, ms);
}

async function autoBackupRun() {
  try {
    if (!state.autoBackup || !state.autoBackup.enabled) return;
    autoBackupRestart(); // keep the loop alive even if the write fails below
    if (typeof window.showDirectoryPicker !== "function") return; // never auto-download
    const json = await backupData();
    if (!backupDirHandle) backupDirHandle = await idbGet("dir");
    if (backupDirHandle) {
      const perm = await backupDirHandle.queryPermission({ mode: "readwrite" });
      if (perm !== "granted") backupDirHandle = null;
    }
    if (!backupDirHandle) {
      if (!autoBackupWarned) {
        autoBackupWarned = true;
        toast("Auto-backup paused \u2014 open Backup once to re-allow folder access");
      }
      return;
    }
    await writeBackupFile(backupDirHandle, json);
    toast(`Auto-backup saved as ${backupName()}`);
  } catch {
    /* silent \u2014 the next tick or manual backup retries */
  }
}

function restoreFromFile(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    toast("That file is not a valid backup");
    return;
  }
  if (!obj || typeof obj !== "object" || !Array.isArray(obj.nodes) || !Array.isArray(obj.cards)) {
    toast("That file is not a Flashy backup");
    return;
  }
  openModal(`
    <div class="modal-inner">
      <h2>Restore backup?</h2>
      <p class="subtitle" style="margin:-0.5rem 0 1rem;">
        Everything in Flashy will be replaced with this backup: ${obj.nodes.length} folders/pages,
        ${obj.cards.length} cards, ${(obj.exams || []).length} exams.
      </p>
      <div class="modal-actions">
        <button type="button" class="btn" id="btn-cancel">Cancel</button>
        <button type="button" class="btn btn-danger" id="btn-confirm">Restore</button>
      </div>
    </div>
  `);
  modalForm.dataset.action = "";
  $("#btn-cancel", modalForm).onclick = () => modal.close();
  $("#btn-confirm", modalForm).onclick = () => applyBackup(obj);
}

async function applyBackup(obj) {
  const mediaEntries = obj.media;
  delete obj.media;
  const s = { ...defaults(), ...obj };
  migrate(s);
  state = s;
  save();
  setTheme(state.theme || "dark");
  view = { name: "home", nodeId: null };
  viewHistory = [];
  session = null;
  pomoResetCurrent();
  modal.close();
  render();
  await mediaRestore(mediaEntries);
  toast("Backup restored");
}

async function backupSettingsDialog() {
  const split = autoBackupSplit(state.autoBackup.seconds);
  openModal(`
    <div class="modal-inner">
      <h2>Backup settings</h2>
      <p class="subtitle" style="margin:-0.5rem 0 1rem;">
        A backup is one dated JSON file with everything: cards, folders, exams,
        statistics, focus history, settings and theme.
      </p>
      <div class="field">
        <span>Backup folder</span>
        <p class="hint" id="backup-folder-name" style="margin:0 0 0.45rem;">No folder chosen yet</p>
        <button type="button" class="btn" id="btn-choose-folder">Choose folder\u2026</button>
        <p class="hint" style="margin:0.35rem 0 0;">
          The rail button next to the sidebar saves straight into this folder.
          Browsers without folder support download the file instead.
        </p>
      </div>
      <label class="check-row" for="backup-auto" style="margin-top:0.9rem;">
        <input type="checkbox" id="backup-auto" ${state.autoBackup.enabled ? "checked" : ""} />
        Back up automatically
      </label>
      <div class="field" style="margin-top:0.5rem;">
        <label for="backup-auto-num">Auto-backup interval</label>
        <div class="interval-row">
          <input id="backup-auto-num" class="interval-num" type="number" min="1" step="1"
                 inputmode="numeric" autocomplete="off" value="${split.value}" />
          <select id="backup-auto-unit" class="interval-unit">
            ${BACKUP_UNITS.map(
              ([name]) => `<option value="${name}" ${name === split.unit ? "selected" : ""}>${name}</option>`
            ).join("")}
          </select>
        </div>
        <p class="hint" id="backup-auto-preview" style="margin:0.35rem 0 0;">
          Writes a backup into your Flashy folder at this interval while Flashy is open.
        </p>
      </div>
      <div class="modal-actions" style="margin-top:1rem;">
        <button type="button" class="btn btn-primary" id="btn-backup-now">Save backup now</button>
        <button type="button" class="btn" id="btn-cancel">Close</button>
      </div>
    </div>
  `);
  modalForm.dataset.action = "";
  $("#btn-cancel", modalForm).onclick = () => modal.close();
  $("#btn-backup-now", modalForm).onclick = saveBackupToFolder;

  const folderName = $("#backup-folder-name", modalForm);
  if (backupDirHandle && backupDirHandle.name) folderName.textContent = backupDirHandle.name;
  else {
    idbGet("dir").then((h) => {
      if (h && h.name && folderName.isConnected) folderName.textContent = h.name;
    });
  }
  $("#btn-choose-folder", modalForm).onclick = async () => {
    if (typeof window.showDirectoryPicker !== "function") {
      toast("This browser can't pick folders \u2014 backups download instead");
      return;
    }
    try {
      backupDirHandle = await window.showDirectoryPicker({ id: "flashy", mode: "readwrite" });
      await idbSet("dir", backupDirHandle);
      folderName.textContent = backupDirHandle.name;
      autoBackupWarned = false;
      toast(`Backup folder set: ${backupDirHandle.name}`);
      autoBackupRestart();
    } catch (err) {
      if (!err || err.name !== "AbortError") toast("Could not set the backup folder");
    }
  };

  const autoBox = $("#backup-auto", modalForm);
  const autoNum = $("#backup-auto-num", modalForm);
  const autoUnit = $("#backup-auto-unit", modalForm);
  const preview = $("#backup-auto-preview", modalForm);

  const unitFactor = () =>
    (BACKUP_UNITS.find(([n]) => n === autoUnit.value) || BACKUP_UNITS[0])[1];

  /* read the interval without fighting the user mid-typing: an empty or
     half-typed field keeps the previous value instead of slamming to 5 s */
  const readInterval = () => {
    if (autoNum.value === "") return null;
    const v = Number(autoNum.value);
    if (!Number.isFinite(v)) return null;
    return autoBackupClamp(Math.round(v * unitFactor()));
  };

  const updatePreview = () => {
    const s = readInterval() ?? state.autoBackup.seconds;
    const sp = autoBackupSplit(s);
    const noun = sp.value === 1 ? sp.unit.slice(0, -1) : sp.unit;
    preview.textContent =
      `Backs up every ${sp.value} ${noun} into your Flashy folder while Flashy is open.`;
  };

  const applyInterval = () => {
    const s = readInterval();
    if (s === null) return;
    state.autoBackup.seconds = s;
    save();
    autoBackupRestart();
    updatePreview();
  };

  /* live updates on every keystroke/spin, plus change for pickers */
  autoNum.addEventListener("input", applyInterval);
  autoNum.addEventListener("change", applyInterval);
  autoNum.addEventListener("blur", () => {
    /* normalize the field back to a clean stored value */
    const sp = autoBackupSplit(state.autoBackup.seconds);
    const f = unitFactor();
    if (sp.unit === autoUnit.value) autoNum.value = state.autoBackup.seconds / f;
    else {
      autoNum.value = sp.value;
      autoUnit.value = sp.unit;
    }
  });
  autoUnit.addEventListener("change", () => {
    const s = readInterval();
    if (s !== null) {
      state.autoBackup.seconds = s;
      save();
      autoBackupRestart();
    }
    updatePreview();
  });
  autoBox.addEventListener("change", () => {
    state.autoBackup.enabled = autoBox.checked;
    save();
    autoBackupRestart();
  });
  updatePreview();
}

window.__backup = { backupData, applyBackup, restoreFromFile, autoBackupRun, autoBackupRestart };
window.__rem = { remJsonToStructure, parseImportText };

/* ---------- Wire up static UI ---------- */

$("#btn-new-page").onclick = () => newNodeDialog("page");
$("#btn-new-folder").onclick = () => newNodeDialog("folder");
$("#btn-expand-all").onclick = () => setAllFolders(false);
$("#btn-collapse-all").onclick = () => setAllFolders(true);
$("#btn-library").onclick = () => {
  setView({ name: "library", nodeId: null });
  render();
};
attachRootDrop($(".sidebar-section"));
$$(".nav [data-nav]").forEach((btn) => {
  btn.onclick = () => {
    closeMobileNav();
    setView({ name: btn.dataset.nav, nodeId: null });
    render();
  };
});
$$(".theme-switch button").forEach((btn) => {
  btn.onclick = () => setTheme(btn.dataset.themeOpt);
});

/* mobile drawer navigation */
$("#btn-nav-toggle")?.addEventListener("click", () => {
  document.body.classList.toggle("nav-open");
});
$("#nav-scrim")?.addEventListener("click", closeMobileNav);

/* storage blocked (e.g. opened from a device folder on Android): say so */
if (!storagePersistent) {
  const bar = document.createElement("div");
  bar.className = "storage-banner";
  bar.innerHTML = `
    <span>\u26a0\ufe0f This browser blocks saving here (that happens when index.html is
    opened straight from a device folder). Flashy runs, but <strong>changes won't be
    kept</strong> after you close it. Open Flashy from a web address \u2014 e.g. its
    GitHub Pages site \u2014 or via a local web-server app to keep your data.</span>
    <button type="button" class="icon-btn" aria-label="Dismiss">\u2715</button>`;
  bar.querySelector("button").onclick = () => bar.remove();
  document.body.appendChild(bar);
}

/* ---------- Device sync (peer-to-peer, end-to-end encrypted) ----------
   Two devices connect DIRECTLY over a WebRTC data channel - on the local
   network or over the internet. There is no server and no account: the
   connection codes are exchanged by hand (copy & paste), so nothing but the
   two devices is involved. Security layers:
   - WebRTC's built-in DTLS encryption on the data channel, plus
   - a second, application-level AES-GCM-256 layer keyed by a passphrase the
     user picks (PBKDF2-SHA-256, 200 000 iterations, per-session random
     salt) - so someone who merely intercepts the connection codes can read
     nothing and inject nothing;
   - a short safety code derived from the key, shown on BOTH devices - if
     they match, you are talking to the right device (no man-in-the-middle);
   - nothing about the sync is persisted, the connection is closed after.
   Public STUN servers only help the devices discover each other's network
   addresses - they never see plaintext. */

const SYNC_ICE = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];
const SYNC_CHUNK = 48000; /* base64 chars per data-channel message */

function b64enc(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000)
    s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64dec(str) {
  const s = atob(String(str).replace(/\s+/g, ""));
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}

async function syncDeriveKey(pass, salt) {
  const base = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(pass)),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 200000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    true, /* extractable, so the safety code can be derived from it */
    ["encrypt", "decrypt"]
  );
}

/* six unambiguous characters, derived from the key - compare on both
   devices to be sure no one is sitting in the middle */
async function syncSafetyCode(key) {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
  const n = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0;
  const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++) out += A[(n >>> (i * 5)) % A.length];
  return `${out.slice(0, 3)}-${out.slice(3)}`;
}

/* ---------- one-code sync ----------
   The devices find each other through a tiny public WebRTC-signaling
   relay. The relay never sees your data: the library travels directly
   between the two devices, and it is end-to-end encrypted with a key
   derived from the sync code - which the relay never learns. */

const SYNC_RELAY_WS = "wss://0.peerjs.com/peerjs?key=peerjs&version=1.5.5";
const SYNC_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; /* no I L O 0 1 */

function syncMakeCode() {
  const g = () => {
    const b = crypto.getRandomValues(new Uint8Array(4));
    let s = "";
    for (const x of b) s += SYNC_CODE_ALPHABET[x % SYNC_CODE_ALPHABET.length];
    return s;
  };
  return `${g()}-${g()}-${g()}`;
}

/* users type the code in any shape - tolerate spaces, dashes, lowercase;
   reject characters that are not part of the unambiguous alphabet */
function syncNormCode(raw) {
  const c = String(raw || "").toUpperCase().replace(/[^A-Z2-9]/g, "");
  if (!c) return null;
  for (const ch of c) if (!SYNC_CODE_ALPHABET.includes(ch)) return null;
  return c;
}

/* the "room" both devices meet in is derived from the first 8 characters;
   the relay therefore never learns enough to decrypt anything.
   The code is canonicalised first (dashes removed) so the showing device
   and the typing device always derive the SAME room. */
function syncCanonCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
async function syncRoomIds(code) {
  const canon = syncCanonCode(code);
  const h = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode("flashy-room:" + canon.slice(0, 8))
    )
  );
  const hex = [...h.slice(0, 5)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return { host: `flashy-${hex}-h`, guest: `flashy-${hex}-g` };
}

/* the encryption key comes from the FULL code (canonicalised the same way) */
async function syncKeyFromCode(code) {
  const canon = syncCanonCode(code);
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode("flashy-key:" + canon)
    )
  );
  return syncDeriveKey(canon, digest.slice(0, 16));
}

/* connect to the signaling relay; resolves once the relay confirms our
   address (OPEN). Rejects with a short machine-readable reason. */
function syncRelayOpen(peerId, hooks = {}) {
  return new Promise((resolve, reject) => {
    let token = "";
    crypto
      .getRandomValues(new Uint8Array(8))
      .forEach((b) => (token += b.toString(16).padStart(2, "0")));
    let ws;
    try {
      ws = new WebSocket(
        `${SYNC_RELAY_WS}&id=${encodeURIComponent(peerId)}&token=${token}`
      );
    } catch {
      return reject(new Error("relay-unreachable"));
    }
    let opened = false;
    let relayObj = null; /* callers attach onMessage/onClose to this */
    const hb = setInterval(() => {
      try {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: "HEARTBEAT" }));
      } catch {}
    }, 4500);
    const to = setTimeout(() => {
      if (!opened) {
        clearInterval(hb);
        try { ws.close(); } catch {}
        reject(new Error("relay-unreachable"));
      }
    }, 12000);
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.type === "OPEN" && !opened) {
        opened = true;
        clearTimeout(to);
        relayObj = {
          ws,
          send: (msg) => {
            try { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); } catch {}
          },
          close: () => {
            clearInterval(hb);
            try { ws.close(); } catch {}
          },
        };
        return resolve(relayObj);
      }
      if (m.type === "ID-TAKEN") {
        clearInterval(hb);
        clearTimeout(to);
        try { ws.close(); } catch {}
        return reject(new Error("id-taken"));
      }
      if (m.type === "ERROR" && !opened) {
        clearInterval(hb);
        clearTimeout(to);
        try { ws.close(); } catch {}
        return reject(new Error("relay-error"));
      }
      if (opened && relayObj && typeof relayObj.onMessage === "function")
        relayObj.onMessage(m);
    };
    ws.onerror = () => {
      if (!opened) {
        clearInterval(hb);
        clearTimeout(to);
        reject(new Error("relay-unreachable"));
      }
    };
    ws.onclose = () => {
      clearInterval(hb);
      if (!opened) {
        clearTimeout(to);
        reject(new Error("relay-unreachable"));
      } else if (relayObj && typeof relayObj.onClose === "function")
        relayObj.onClose();
    };
  });
}

/* the device that SHOWS the code: waits in the room and answers whoever
   shows up with the right code */
async function syncHostCode(code, hooks = {}) {
  const key = await syncKeyFromCode(code);
  const ids = await syncRoomIds(code);
  const relay = await syncRelayOpen(ids.host);
  const pc = new RTCPeerConnection({ iceServers: SYNC_ICE });
  const conn = {
    pc, ch: null, key, peer: null, buf: {}, cid: 0,
    role: "host", auto: true, relay,
  };
  pc.ondatachannel = (e) => syncWireChannel(conn, e.channel);
  syncWatch(conn);
  let answered = false;
  relay.onMessage = (m) => {
    if (m.type === "OFFER" && !answered) {
      answered = true;
      (async () => {
        await conn.pc.setRemoteDescription({
          type: "offer",
          sdp: (m.payload && m.payload.sdp && m.payload.sdp.sdp) || m.payload.sdp,
        });
        await conn.pc.setLocalDescription(await conn.pc.createAnswer());
        await syncIceDone(conn.pc);
        relay.send({
          type: "ANSWER",
          dst: m.src,
          payload: { sdp: conn.pc.localDescription },
        });
        if (hooks.status) hooks.status("The other device is connecting\u2026");
      })().catch((e) =>
        syncErr("Could not link the devices: " + (e && e.message ? e.message : e))
      );
    }
  };
  relay.onClose = () => {
    if (!conn.ch || conn.ch.readyState !== "open")
      syncErr(
        "The connection dropped before the other device joined. Check your internet and press \u201cShow my code\u201d again."
      );
  };
  if (hooks.status) hooks.status("Waiting for the other device\u2026");
  return conn;
}

/* the device that TYPES the code: connects automatically, no reply codes */
async function syncGuestCode(code, hooks = {}) {
  const key = await syncKeyFromCode(code);
  const ids = await syncRoomIds(code);
  const relay = await syncRelayOpen(ids.guest);
  const pc = new RTCPeerConnection({ iceServers: SYNC_ICE });
  const conn = {
    pc, ch: null, key, peer: null, buf: {}, cid: 0,
    role: "guest", auto: true, relay,
  };
  syncWireChannel(conn, pc.createDataChannel("flashy", { ordered: true }));
  syncWatch(conn);
  await pc.setLocalDescription(await pc.createOffer());
  await syncIceDone(pc);
  relay.send({ type: "OFFER", dst: ids.host, payload: { sdp: pc.localDescription } });
  if (hooks.status) hooks.status("Connecting\u2026");
  const ansMsg = await new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error("no-answer")), 25000);
    relay.onMessage = (m) => {
      if (m.type === "ANSWER") {
        clearTimeout(to);
        resolve(m);
      } else if (m.type === "LEAVE") {
        clearTimeout(to);
        reject(new Error("no-answer"));
      }
    };
    relay.onClose = () => {
      clearTimeout(to);
      reject(new Error("relay-unreachable"));
    };
  });
  await pc.setRemoteDescription({
    type: "answer",
    sdp: (ansMsg.payload && ansMsg.payload.sdp && ansMsg.payload.sdp.sdp) || ansMsg.payload.sdp,
  });
  return conn;
}

async function syncEncrypt(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const pt = new TextEncoder().encode(JSON.stringify(obj));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, pt)
  );
  return { i: b64enc(iv), d: b64enc(ct) };
}

async function syncDecrypt(key, msg) {
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64dec(msg.i) },
    key,
    b64dec(msg.d)
  );
  return JSON.parse(new TextDecoder().decode(pt));
}

/* large snapshots are split into chunks (data channels limit message size) */
function syncSplit(data) {
  if (data.length <= SYNC_CHUNK) return null;
  const n = Math.ceil(data.length / SYNC_CHUNK);
  return {
    n,
    parts: Array.from({ length: n }, (_, i) =>
      data.slice(i * SYNC_CHUNK, (i + 1) * SYNC_CHUNK)
    ),
  };
}
function syncJoin(parts) {
  return parts.join("");
}

/* ---------- merge strategy ----------
   Both libraries are combined; nothing is deleted on either side.
   - nodes/cards/exams: union by id
   - a card that differs on both devices: the MORE-STUDIED version wins
     (reps, then interval, then the earlier due date)
   - a page that differs on both: the richer text wins
   - the learning-data archive: union, newest entry wins
   - settings (theme, timer, ...) stay per-device on purpose */
function syncBetterCard(a, b) {
  const d =
    (b.reps || 0) - (a.reps || 0) ||
    (b.interval || 0) - (a.interval || 0) ||
    (a.due ?? 0) - (b.due ?? 0);
  return d > 0 ? b : a;
}

function mergeState(local, remote) {
  const nodeById = new Map((local.nodes || []).map((n) => [n.id, n]));
  for (const r of remote.nodes || []) {
    const l = nodeById.get(r.id);
    if (!l) nodeById.set(r.id, r);
    else if (String(r.content ?? "").length > String(l.content ?? "").length)
      nodeById.set(r.id, r);
  }
  const cardById = new Map((local.cards || []).map((c) => [c.id, c]));
  for (const r of remote.cards || []) {
    const l = cardById.get(r.id);
    if (!l) cardById.set(r.id, r);
    else cardById.set(r.id, syncBetterCard(l, r));
  }
  const examById = new Map((local.exams || []).map((x) => [x.id, x]));
  for (const r of remote.exams || []) if (!examById.has(r.id)) examById.set(r.id, r);
  const archive = new Map((local.archive || []).map((a) => [a.k, a]));
  for (const a of remote.archive || []) {
    const l = archive.get(a.k);
    if (!l || (a.ts || 0) > (l.ts || 0)) archive.set(a.k, a);
  }

  /* renumber sibling order per parent so both devices agree */
  const nodes = [...nodeById.values()];
  const byParent = new Map();
  for (const n of nodes) {
    const p = n.parentId ?? null;
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(n);
  }
  for (const list of byParent.values()) {
    list.sort(
      (a, b) =>
        (a.order ?? 0) - (b.order ?? 0) ||
        (a.createdAt ?? 0) - (b.createdAt ?? 0) ||
        String(a.id).localeCompare(String(b.id))
    );
    list.forEach((n, i) => {
      n.order = i;
    });
  }
  return {
    nodes,
    cards: [...cardById.values()],
    exams: [...examById.values()],
    archive: [...archive.values()],
  };
}

function syncSnapshot() {
  return {
    nodes: state.nodes.map((n) => ({ ...n })),
    cards: state.cards.map((c) => ({ ...c })),
    exams: (state.exams || []).map((x) => ({ ...x })),
    archive: (state.archive || []).map((a) => ({ ...a })),
  };
}

function syncApplySnap(snap, mode) {
  /* "merge": combine both libraries; "overwrite": the incoming snapshot wins */
  const data =
    mode === "merge"
      ? mergeState(syncSnapshot(), snap)
      : {
          nodes: snap.nodes || [],
          cards: snap.cards || [],
          exams: snap.exams || [],
          archive: snap.archive || [],
        };
  state.nodes = data.nodes;
  state.cards = data.cards;
  state.exams = data.exams;
  state.archive = data.archive || [];
  save();
  render();
}

function syncDeviceName() {
  try {
    return (
      (navigator.userAgentData && navigator.userAgentData.platform) ||
      navigator.platform ||
      "Device"
    );
  } catch {
    return "Device";
  }
}

function syncCounts() {
  return {
    pages: state.nodes.filter((n) => n.type === "page").length,
    cards: state.cards.length,
  };
}

function syncPack(obj) {
  return b64enc(new TextEncoder().encode(JSON.stringify(obj)));
}
function syncUnpack(code) {
  return JSON.parse(new TextDecoder().decode(b64dec(code)));
}

function syncIceDone(pc) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((res) => {
    /* STUN answers can be slow - cutting gathering short would ship an SDP
       without the candidates needed to reach the other device */
    const to = setTimeout(res, 8000);
    const fn = () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(to);
        pc.removeEventListener("icegatheringstatechange", fn);
        res();
      }
    };
    pc.addEventListener("icegatheringstatechange", fn);
  });
}

let syncConn = null;

function syncClose(conn) {
  if (!conn) return;
  try { if (conn.ch) conn.ch.close(); } catch {}
  try { if (conn.pc) conn.pc.close(); } catch {}
  try { if (conn.relay) conn.relay.close(); } catch {}
  if (syncConn === conn) syncConn = null;
  syncStatus("Disconnected.");
  const acts = modalForm.querySelector("#sync-actions");
  if (acts) acts.hidden = true;
}

function syncStatus(text) {
  const el = modalForm.querySelector("#sync-status");
  if (el) el.textContent = text || "";
}

async function syncSend(conn, obj) {
  if (!conn.ch || conn.ch.readyState !== "open") return;
  const enc = await syncEncrypt(conn.key, obj);
  const data = JSON.stringify(enc);
  const split = syncSplit(data);
  if (!split) {
    conn.ch.send(JSON.stringify({ t: "one", d: data }));
    return;
  }
  /* each part travels as its OWN data-channel message: a single message
     carrying every part would blow past the ~256 KB SCTP message limit and
     fail silently on larger libraries */
  const id = conn.cid++;
  for (let i = 0; i < split.parts.length; i++) {
    conn.ch.send(
      JSON.stringify({ t: "chunk", id, i, n: split.n, d: split.parts[i] })
    );
    conn.sent = (conn.sent || 0) + split.parts[i].length;
    if (i % 8 === 7) {
      /* let the channel drain and show that something is happening */
      syncStatus(`Syncing\u2026 ${Math.round(conn.sent / 1024)} KB sent`);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}

function syncFeed(conn, raw) {
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  if (m.t === "one") {
    Promise.resolve(syncHandle(conn, m.d)).catch(() => {});
    return;
  }
  if (m.t === "chunk" && typeof m.id === "number" && typeof m.d === "string") {
    const buf = conn.buf[m.id] || (conn.buf[m.id] = { n: m.n || 0, parts: [] });
    buf.parts[m.i] = m.d;
    conn.recv = (conn.recv || 0) + m.d.length;
    if (!(buf.n && buf.parts.filter((p) => typeof p === "string").length === buf.n))
      syncStatus(`Syncing\u2026 ${Math.round(conn.recv / 1024)} KB received`);
    if (
      buf.n &&
      buf.parts.filter((p) => typeof p === "string").length === buf.n
    ) {
      delete conn.buf[m.id];
      Promise.resolve(syncHandle(conn, buf.parts.join(""))).catch(() => {});
    }
  }
}

async function syncHandle(conn, data) {
  let msg;
  try {
    msg = await syncDecrypt(conn.key, JSON.parse(data));
  } catch {
    syncClose(conn);
    syncStatus("Decryption failed - the passphrases do not match. Nothing was changed.");
    return;
  }
  if (msg.t === "hello") {
    conn.peer = msg;
    syncShowConnected(conn);
    /* one-code sessions merge automatically: the joining device starts
       the two-way merge, the host answers with its merged snapshot */
    if (conn.auto && conn.role === "guest" && conn.ch && conn.ch.readyState === "open") {
      syncStatus("Verified \u2014 combining both libraries\u2026");
      await syncSend(conn, { t: "req", mode: "merge", snap: syncSnapshot() });
    }
    return;
  }
  if (msg.t === "req") {
    if (msg.mode === "merge") {
      const merged = mergeState(syncSnapshot(), msg.snap);
      state.nodes = merged.nodes;
      state.cards = merged.cards;
      state.exams = merged.exams;
      state.archive = merged.archive;
      save();
      render();
      await syncSend(conn, { t: "push", mode: "merge", snap: syncSnapshot() });
      syncStatus("Merged - both devices now share the same library.");
      toast("Sync: libraries merged");
    } else if (msg.mode === "pull") {
      await syncSend(conn, { t: "push", mode: "pull", snap: syncSnapshot() });
    }
    return;
  }
  if (msg.t === "push") {
    syncApplySnap(msg.snap, "overwrite");
    await syncSend(conn, { t: "ack", mode: msg.mode });
    syncStatus(
      msg.mode === "merge"
        ? "Merged - both devices now share the same library."
        : "Received the other device's library."
    );
    toast(msg.mode === "merge" ? "Sync: libraries merged" : "Sync: library received");
    return;
  }
  if (msg.t === "ack") {
    syncStatus(
      msg.mode === "send"
        ? "Sent - the other device now has your library."
        : "Done."
    );
    toast("Sync complete");
  }
}

/* a copy helper that also works where the async clipboard API is missing
   (older WebViews, non-secure contexts) */
function syncCopyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const done = document.execCommand("copy");
    ta.remove();
    return done;
  } catch {
    return false;
  }
}

/* surface connection problems instead of failing silently */
function syncWatch(conn) {
  try {
    conn.pc.onconnectionstatechange = () => {
      const st = conn.pc.connectionState;
      if (st === "connected") syncStatus("Devices linked \u2026");
      else if (st === "failed") {
        syncErr(
          "The two devices could not link up directly. Easiest fixes: connect both to the SAME Wi-Fi network, or try again \u2014 then sync. Some office, university or public networks block direct connections entirely; a mobile hotspot works."
        );
        syncStatus("");
      }
    };
  } catch {}
}

function syncWireChannel(conn, ch) {
  conn.ch = ch;
  ch.onopen = () => {
    syncSend(conn, { t: "hello", name: syncDeviceName(), counts: syncCounts() });
  };
  ch.onmessage = (e) => syncFeed(conn, String(e.data));
  ch.onclose = () => syncClose(conn);
  ch.onerror = () => {};
}

function syncShowConnected(conn) {
  const safety = modalForm.querySelector("#sync-safety");
  const peer = modalForm.querySelector("#sync-peer");
  const acts = modalForm.querySelector("#sync-actions");
  const flow = modalForm.querySelector("#sync-flow");
  if (!acts) return;
  if (flow) flow.hidden = true; /* the code exchange is over - step aside */
  acts.hidden = false;
  if (safety) safety.hidden = false;
  if (peer) {
    peer.textContent = `Connected to ${conn.peer?.name || "device"} \u00b7 ${
      conn.peer?.counts?.pages ?? "?"
    } pages \u00b7 ${conn.peer?.counts?.cards ?? "?"} cards`;
  }
  if (safety) {
    syncSafetyCode(conn.key).then((code) => {
      const s = modalForm.querySelector("#sync-safety strong");
      if (s) s.textContent = code;
    });
  }
  const lbl = modalForm.querySelector("#sync-safety span");
  if (lbl)
    lbl.textContent = conn.auto
      ? "Verified \u2014 both devices used the same sync code"
      : "Safety code (must match on both devices)";
  syncStatus(
    conn.auto
      ? "Verified \u2014 syncing your libraries\u2026"
      : "Choose how to combine the two devices below."
  );
}

async function syncCreateInvite(pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await syncDeriveKey(pass, salt);
  const pc = new RTCPeerConnection({ iceServers: SYNC_ICE });
  const conn = { pc, ch: null, key, peer: null, buf: {}, cid: 0 };
  syncWireChannel(
    conn,
    pc.createDataChannel("flashy", { ordered: true })
  );
  syncWatch(conn);
  await pc.setLocalDescription(await pc.createOffer());
  await syncIceDone(pc);
  conn.code = syncPack({
    t: "o",
    sdp: pc.localDescription.sdp,
    salt: b64enc(salt),
  });
  return conn;
}

async function syncAcceptInvite(pass, inviteCode) {
  const inv = syncUnpack(inviteCode);
  if (inv.t !== "o" || !inv.sdp) throw new Error("not an invite code");
  const key = await syncDeriveKey(pass, b64dec(inv.salt));
  const pc = new RTCPeerConnection({ iceServers: SYNC_ICE });
  const conn = { pc, ch: null, key, peer: null, buf: {}, cid: 0 };
  pc.ondatachannel = (e) => syncWireChannel(conn, e.channel);
  syncWatch(conn);
  await pc.setRemoteDescription({ type: "offer", sdp: inv.sdp });
  await pc.setLocalDescription(await pc.createAnswer());
  await syncIceDone(pc);
  conn.code = syncPack({ t: "a", sdp: pc.localDescription.sdp });
  return conn;
}

function syncErr(text) {
  const el = modalForm.querySelector("#sync-err");
  if (el) {
    el.textContent = text || "";
    el.hidden = !text;
  }
}

function syncErrorText(e) {
  const m = String((e && e.message) || e);
  if (m === "relay-unreachable")
    return "Can't reach the sync relay \u2014 check your internet connection and try again. (The relay only helps the devices find each other \u2014 your data never touches it.)";
  if (m === "id-taken")
    return "This code is already in use \u2014 press \u201cShow my code\u201d to get a fresh one.";
  if (m === "relay-error")
    return "The sync relay refused the connection \u2014 please try again in a moment.";
  if (m === "no-answer")
    return "The other device didn't answer. Make sure it is showing its sync code right now, then try again.";
  return "Sync failed: " + m;
}

/* shared action buttons once two devices are connected */
function syncWireActions(conn) {
  $("#sync-merge", modalForm).onclick = async () => {
    if (!conn.ch || conn.ch.readyState !== "open") return;
    syncStatus("Merging\u2026");
    await syncSend(conn, { t: "req", mode: "merge", snap: syncSnapshot() });
  };
  $("#sync-send", modalForm).onclick = async () => {
    if (!conn.ch || conn.ch.readyState !== "open") return;
    if (!confirm("Replace the OTHER device's library with this one?")) return;
    syncStatus("Sending\u2026");
    await syncSend(conn, { t: "push", mode: "send", snap: syncSnapshot() });
  };
  $("#sync-take", modalForm).onclick = async () => {
    if (!conn.ch || conn.ch.readyState !== "open") return;
    if (!confirm("Replace THIS device's library with the other device's?")) return;
    syncStatus("Receiving\u2026");
    await syncSend(conn, { t: "req", mode: "pull" });
  };
}

function syncDialog() {
  if (typeof RTCPeerConnection === "undefined") {
    openModal(`
      <div class="modal-inner">
        <h2>Sync devices</h2>
        <p class="hint">This browser does not support direct device-to-device
        connections (WebRTC). Try a current version of Chrome, Edge, Firefox
        or Safari.</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="sync-close">Close</button>
        </div>
      </div>`);
    $("#sync-close", modalForm).onclick = () => modal.close();
    return;
  }
  if (typeof WebSocket === "undefined" || typeof crypto === "undefined" || !crypto.subtle) {
    openModal(`
      <div class="modal-inner">
        <h2>Sync devices</h2>
        <p class="hint">This browser cannot open the connection helper
        (no secure WebSocket or WebCrypto). Try a current version of Chrome,
        Edge, Firefox or Safari.</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="sync-close">Close</button>
        </div>
      </div>`);
    $("#sync-close", modalForm).onclick = () => modal.close();
    return;
  }
  openModal(`
    <div class="modal-inner">
      <h2>Sync devices</h2>
      <p class="hint">Your data travels <strong>directly</strong> between the
      devices \u2014 over the same Wi-Fi or the internet \u2014 and is
      <strong>end-to-end encrypted</strong> with a key derived from a sync
      code. One device <strong>shows the code</strong>, the other
      <strong>types it in</strong>: the devices find each other, verify the
      code and merge your libraries automatically. No accounts, nothing in
      any cloud.</p>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="sync-close">Cancel</button>
        <button type="button" class="btn btn-primary" id="sync-create">Show my code</button>
        <button type="button" class="btn btn-primary" id="sync-join">I have a code</button>
      </div>
      <p class="hint" id="sync-err" hidden></p>
      <div id="sync-flow"></div>
      <div class="sync-safety" id="sync-safety" hidden>
        <span>Verified \u2014 both devices used the same sync code</span>
        <strong>\u2014\u2014\u2014</strong>
      </div>
      <p class="hint" id="sync-peer" style="margin:0.5rem 0 0;"></p>
      <div id="sync-actions" hidden>
        <p class="hint">Your libraries are merged automatically. <strong>Advanced</strong> below can replace one side's library instead.</p>
        <details id="sync-advanced">
          <summary>Advanced</summary>
          <div class="modal-actions" style="flex-wrap:wrap;">
            <button type="button" class="btn btn-ghost" id="sync-merge">Merge again</button>
            <button type="button" class="btn btn-ghost" id="sync-send">Replace their library</button>
            <button type="button" class="btn btn-ghost" id="sync-take">Replace this library</button>
          </div>
          <p class="hint"><strong>Merge</strong> combines both libraries (nothing
          is deleted; a card that differs keeps its more-studied version).
          Settings like the theme stay per-device.</p>
        </details>
        <div class="modal-actions">
          <button type="button" class="btn btn-danger" id="sync-disc">Disconnect</button>
        </div>
      </div>
      <p class="hint" id="sync-status" style="margin:0.35rem 0 0;"></p>
      <p class="hint" style="margin:0.75rem 0 0;">
        <a href="#" id="sync-manual">Connection problems? Use manual connection codes instead</a>
      </p>
    </div>`);

  $("#sync-close", modalForm).onclick = () => {
    syncClose(syncConn);
    modal.close();
  };
  $("#sync-disc", modalForm).onclick = () => {
    syncClose(syncConn);
    modal.close();
    toast("Sync disconnected");
  };
  $("#sync-manual", modalForm).onclick = (e) => {
    e.preventDefault();
    syncClose(syncConn);
    syncConn = null;
    syncDialogManual();
  };

  const flow = $("#sync-flow", modalForm);

  $("#sync-create", modalForm).onclick = async () => {
    syncClose(syncConn);
    syncConn = null;
    try {
      syncErr("");
      flow.hidden = false;
      flow.innerHTML = `<p class="hint">Preparing your code\u2026</p>`;
      const code = syncMakeCode();
      const conn = await syncHostCode(code, { status: (t) => syncStatus(t) });
      syncConn = conn;
      flow.innerHTML = `
        <div class="field">
          <label for="sync-code-out">Your sync code \u2014 enter it on the other device (already copied)</label>
          <textarea class="sync-code sync-code-big" id="sync-code-out" readonly></textarea>
          <button type="button" class="btn btn-ghost" id="sync-copy" style="margin-top:0.35rem;">Copy again</button>
        </div>
        <ol class="sync-steps">
          <li>Open Flashy on the other device</li>
          <li>Tap the sync button on the left rail</li>
          <li>Choose <strong>I have a code</strong> and type this code \u2014 the devices connect and merge on their own</li>
        </ol>
        <p class="hint">Both devices need internet. Your data itself never
        passes through the helper \u2014 it travels directly between the
        devices, encrypted with a key derived from this code.</p>`;
      const out = $("#sync-code-out", modalForm);
      out.value = code;
      out.addEventListener("focus", () => out.select());
      out.addEventListener("click", () => out.select());
      syncCopyText(code);
      toast("Code copied - enter it on the other device");
      $("#sync-copy", modalForm).onclick = () => {
        const done = syncCopyText(code);
        toast(done ? "Code copied" : "Select the code and copy it manually");
      };
      syncWireActions(conn);
      syncStatus("Waiting for the other device\u2026");
    } catch (e) {
      flow.hidden = true;
      syncErr(syncErrorText(e));
    }
  };

  $("#sync-join", modalForm).onclick = () => {
    syncClose(syncConn);
    syncConn = null;
    syncErr("");
    flow.hidden = false;
    flow.innerHTML = `
      <div class="field">
        <label for="sync-code-in">Type the code shown on the other device</label>
        <input id="sync-code-in" type="text" autocomplete="off" autocapitalize="characters"
               spellcheck="false" placeholder="XXXX-XXXX-XXXX" class="sync-code-in" />
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-primary" id="sync-connect">Connect</button>
      </div>
      <p class="hint">As soon as the code is complete, the devices find each
      other, verify the code and merge your libraries automatically.</p>`;
    const input = $("#sync-code-in", modalForm);
    input.addEventListener("focus", () => input.select());
    let joining = false;
    const tryJoin = async () => {
      if (joining) return;
      const code = syncNormCode(input.value);
      if (!code) {
        if (input.value.trim().length >= 6)
          syncErr("That doesn't look like a sync code \u2014 it uses A\u2013Z (without I, L, O) and the digits 2\u20139.");
        return;
      }
      if (code.length !== 12) {
        if (input.value.trim().length >= 12)
          syncErr("A sync code has 12 characters \u2014 please check for typos.");
        return;
      }
      joining = true;
      syncErr("");
      try {
        const conn = await syncGuestCode(code, { status: (t) => syncStatus(t) });
        syncConn = conn;
        syncWireActions(conn);
        flow.hidden = true;
      } catch (e) {
        joining = false;
        syncErr(syncErrorText(e));
      }
    };
    input.addEventListener("input", () => tryJoin()); /* tryJoin shows typo hints while typing */
    $("#sync-connect", modalForm).onclick = tryJoin;
  };
}

/* fallback for blocked helpers or air-gapped LANs: the classic
   invite/reply codes, protected by a passphrase */
function syncDialogManual() {
  openModal(`
    <div class="modal-inner">
      <h2>Manual connection</h2>
      <p class="hint">For networks where the automatic connection fails:
      exchange two longer codes between the devices by hand. The passphrase
      still encrypts everything end-to-end (AES-256-GCM, PBKDF2 with
      200 000 rounds) and never leaves your devices.</p>
      <div class="field">
        <label for="sync-pass">Sync passphrase (same on both devices)</label>
        <input id="sync-pass" type="password" autocomplete="off"
               placeholder="Pick a long passphrase" />
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="sync-close">Cancel</button>
        <button type="button" class="btn btn-primary" id="sync-create">Show my code</button>
        <button type="button" class="btn btn-primary" id="sync-join">I have a code</button>
      </div>
      <p class="hint" id="sync-err" hidden></p>
      <div id="sync-flow"></div>
      <div class="sync-safety" id="sync-safety" hidden>
        <span>Safety code (must match on both devices)</span>
        <strong>\u2014\u2014\u2014</strong>
      </div>
      <p class="hint" id="sync-peer" style="margin:0.5rem 0 0;"></p>
      <div id="sync-actions" hidden>
        <div class="modal-actions" style="flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="sync-merge">Merge both devices</button>
          <button type="button" class="btn btn-ghost" id="sync-send">Send my data</button>
          <button type="button" class="btn btn-ghost" id="sync-take">Take their data</button>
          <button type="button" class="btn btn-danger" id="sync-disc">Disconnect</button>
        </div>
        <p class="hint"><strong>Merge</strong> combines both libraries (nothing
        is deleted; a card that differs keeps its more-studied version).
        <strong>Send</strong> replaces the other device's library with yours.
        <strong>Take</strong> replaces yours with theirs. Settings like the
        theme stay per-device.</p>
      </div>
      <p class="hint" id="sync-status" style="margin:0.35rem 0 0;"></p>
    </div>`);

  $("#sync-close", modalForm).onclick = () => {
    syncClose(syncConn);
    modal.close();
  };
  $("#sync-disc", modalForm).onclick = () => {
    syncClose(syncConn);
    modal.close();
    toast("Sync disconnected");
  };

  const readPass = () => {
    const pass = $("#sync-pass", modalForm).value;
    if (String(pass).length < 6) {
      syncErr("Use a passphrase with at least 6 characters.");
      return null;
    }
    syncErr("");
    return pass;
  };

  $("#sync-create", modalForm).onclick = async () => {
    const pass = readPass();
    if (!pass) return;
    const flow = $("#sync-flow", modalForm);
    try {
      syncStatus("Preparing your code\u2026");
      const conn = await syncCreateInvite(pass);
      syncConn = conn;
      flow.hidden = false;
      flow.innerHTML = `
        <div class="field">
          <label for="sync-code-out">Step 2 \u00b7 Send this code to your other device (already copied)</label>
          <textarea class="sync-code" id="sync-code-out" readonly></textarea>
          <button type="button" class="btn btn-ghost" id="sync-copy" style="margin-top:0.35rem;">Copy again</button>
        </div>
        <div class="field">
          <label for="sync-code-in">Step 3 \u00b7 Paste the code that comes back \u2014 connecting starts automatically</label>
          <textarea class="sync-code" id="sync-code-in" placeholder="Paste the reply here"></textarea>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" id="sync-connect">Connect now</button>
        </div>
        <p class="hint">Send the code with any messenger or email \u2014 the data
        itself stays end-to-end encrypted with your passphrase. Tapping the
        code box selects everything.</p>`;
      const out = $("#sync-code-out", modalForm);
      out.value = conn.code;
      out.addEventListener("focus", () => out.select());
      out.addEventListener("click", () => out.select());
      syncCopyText(conn.code);
      toast("Code copied - send it to the other device");
      $("#sync-copy", modalForm).onclick = () => {
        const done = syncCopyText(conn.code);
        toast(done ? "Code copied" : "Select the code and copy it manually");
      };
      let settled = false;
      const tryConnect = async () => {
        if (settled) return;
        const reply = $("#sync-code-in", modalForm).value.trim();
        if (!reply) return;
        try {
          const ans = syncUnpack(reply);
          if (ans.t !== "a") return;
          settled = true;
          await conn.pc.setRemoteDescription({ type: "answer", sdp: ans.sdp });
          syncErr("");
          syncStatus("Connecting\u2026");
        } catch {
          /* still typing or a stray character - wait for a clean paste */
        }
      };
      $("#sync-code-in", modalForm).addEventListener("input", tryConnect);
      $("#sync-code-in", modalForm).addEventListener("focus", (e) => e.target.select());
      $("#sync-connect", modalForm).onclick = async () => {
        try {
          const reply = $("#sync-code-in", modalForm).value;
          const ans = syncUnpack(reply);
          if (ans.t !== "a") throw new Error("not a reply code");
          settled = true;
          await conn.pc.setRemoteDescription({ type: "answer", sdp: ans.sdp });
          syncStatus("Connecting\u2026");
        } catch (e) {
          syncErr("That reply code could not be read. Paste the full code from the other device.");
        }
      };
      syncWireActions(conn);
      syncErr("");
      syncStatus("Send the code, then paste the reply here.");
    } catch (e) {
      syncErr("Could not create an invite: " + (e && e.message ? e.message : e));
    }
  };

  $("#sync-join", modalForm).onclick = async () => {
    const pass = readPass();
    if (!pass) return;
    const flow = $("#sync-flow", modalForm);
    flow.hidden = false;
    flow.innerHTML = `
      <div class="field">
        <label for="sync-code-in">Step 2 \u00b7 Paste the code from the other device \u2014 the reply is generated automatically</label>
        <textarea class="sync-code" id="sync-code-in" placeholder="Paste the code here"></textarea>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-primary" id="sync-answer">Generate reply now</button>
      </div>
      <div class="field" id="sync-reply-wrap" hidden>
        <label for="sync-code-out">Step 3 \u00b7 Send this reply back (already copied)</label>
        <textarea class="sync-code" id="sync-code-out" readonly></textarea>
        <button type="button" class="btn btn-ghost" id="sync-copy" style="margin-top:0.35rem;">Copy again</button>
      </div>
      <p class="hint">As soon as the other device pastes your reply, the two
      devices connect on their own \u2014 you'll both see a safety code.</p>`;
    const invIn = $("#sync-code-in", modalForm);
    const outWrap = $("#sync-reply-wrap", modalForm);
    const out = $("#sync-code-out", modalForm);
    let answered = false;
    const answerFromInvite = async () => {
      if (answered) return;
      const invite = invIn.value.trim();
      if (!invite) return;
      try {
        syncUnpack(invite);
      } catch {
        return; /* still typing - wait for a clean paste */
      }
      answered = true;
      try {
        const conn = await syncAcceptInvite(pass, invite);
        syncConn = conn;
        outWrap.hidden = false;
        out.value = conn.code;
        out.addEventListener("focus", () => out.select());
        out.addEventListener("click", () => out.select());
        syncCopyText(conn.code);
        toast("Reply copied - send it back");
        $("#sync-copy", modalForm).onclick = () => {
          const done = syncCopyText(conn.code);
          toast(done ? "Reply copied" : "Select the code and copy it manually");
        };
        syncWireActions(conn);
        syncErr("");
        syncStatus("Waiting for the other device\u2026");
      } catch (e) {
        answered = false;
        syncErr("That code could not be read. Paste the full code - and check that the passphrase matches.");
      }
    };
    invIn.addEventListener("input", answerFromInvite);
    invIn.addEventListener("focus", () => invIn.select());
    $("#sync-answer", modalForm).onclick = answerFromInvite;
  };
}

window.__sync = {
  syncDeriveKey,
  syncEncrypt,
  syncDecrypt,
  syncSafetyCode,
  mergeState,
  syncSnapshot,
  syncApplySnap,
  syncSplit,
  syncJoin,
  syncSend,
  syncFeed,
  syncCopyText,
  b64enc,
  b64dec,
  syncMakeCode,
  syncNormCode,
  syncRoomIds,
  syncKeyFromCode,
  syncRelayOpen,
  syncHostCode,
  syncGuestCode,
  syncErrorText,
};

/* permanent backup rail */
$("#btn-rail-backup").onclick = () => saveBackupToFolder();
$("#btn-rail-sync").onclick = syncDialog;
$("#btn-rail-settings").onclick = backupSettingsDialog;
$("#btn-rail-restore").onclick = () => $("#restore-file").click();
$("#restore-file").addEventListener("change", (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => restoreFromFile(String(r.result));
  r.readAsText(f);
  e.target.value = "";
});

/* resizable sidebar */
const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 480;
const SIDEBAR_DEFAULT = 250;

function setSidebarWidth(w) {
  w = Math.round(Number(w));
  if (!Number.isFinite(w)) w = SIDEBAR_DEFAULT;
  w = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w));
  document.documentElement.style.setProperty("--sidebar-w", `${w}px`);
  return w;
}

function resetSidebarWidth() {
  store.removeItem("remflash.sidebarW");
  document.documentElement.style.setProperty("--sidebar-w", `${SIDEBAR_DEFAULT}px`);
}

{
  const saved = parseInt(store.getItem("remflash.sidebarW"), 10);
  if (Number.isFinite(saved)) setSidebarWidth(saved);
}

$("#sidebar-resizer").addEventListener("pointerdown", (e) => {
  e.preventDefault();
  const startX = e.clientX;
  const startW = $(".sidebar").getBoundingClientRect().width || SIDEBAR_DEFAULT;
  const onMove = (ev) => {
    const w = setSidebarWidth(startW + (ev.clientX - startX));
    store.setItem("remflash.sidebarW", String(w));
  };
  const onUp = () => {
    document.body.classList.remove("resizing");
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
  };
  document.body.classList.add("resizing");
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
});
$("#sidebar-resizer").addEventListener("dblclick", resetSidebarWidth);

window.__ui = { setSidebarWidth, resetSidebarWidth };

$("#pomo-dock").onclick = () => {
  const pop = $("#pomo-pop");
  pop.hidden = !pop.hidden;
  $("#pomo").classList.toggle("open", !pop.hidden);
  if (!pop.hidden) $("#pomo").classList.remove("mini");
};
/* clicking an empty area of the app collapses the timer panel; clicks on
   buttons, inputs or dialogs (e.g. closing the timer settings) never do */
document.addEventListener("click", (e) => {
  const pomoEl = $("#pomo");
  if (!pomoEl.classList.contains("open") || pomoEl.contains(e.target)) return;
  const t = e.target;
  if (t && t.closest && t.closest("button, a, input, select, textarea, label, dialog, #modal")) {
    return;
  }
  if (pomo.running) {
    /* keep the running clock visible; only the buttons collapse */
    pomoEl.classList.add("mini");
    return;
  }
  pomoEl.classList.remove("open", "mini");
  $("#pomo-pop").hidden = true;
});
/* clicking the running clock brings the buttons back */
$("#pomo-pop").addEventListener("click", (e) => {
  const pomoEl = $("#pomo");
  if (!pomoEl.classList.contains("mini")) return;
  if (e.target && e.target.closest && e.target.closest("button, input, label")) return;
  pomoEl.classList.remove("mini");
});
$("#pomo-toggle").onclick = () => (pomo.running ? pomoPause() : pomoRun());
$("#pomo-reset").onclick = pomoResetCurrent;
$("#pomo-skip").onclick = pomoSkip;
$("#pomo-settings").onclick = pomoSettingsDialog;
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && pomo.running) pomoTick();
  if (document.hidden && pomo.running) pomoPersist();
});
window.addEventListener("beforeunload", () => {
  if (pomo.running || pomo.leftMs) pomoPersist();
});
pomoRestoreSession();
pomoSync();
/* ---------- Init ---------- */

setTheme(state.theme);
autoBackupRestart();
render();
