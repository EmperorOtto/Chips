import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase,
  ref,
  get,
  set,
  onValue,
  runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

const STORAGE_KEYS = {
  playerId: "poker_player_id",
  roomCode: "poker_room_code",
  playerName: "poker_player_name",
  sound: "poker_sound"
};

let myId = localStorage.getItem(STORAGE_KEYS.playerId);
if (!myId) {
  myId = "p_" + Math.random().toString(36).slice(2, 10);
  localStorage.setItem(STORAGE_KEYS.playerId, myId);
}

let currentRoomCode = null;
let currentRoom = null;
let unsubscribeRoom = null;
let stagedBet = 0;
let selectedWinners = new Set();
let hostOverrideShowdown = false;
let soundEnabled = localStorage.getItem(STORAGE_KEYS.sound) !== "0";
let audioCtx = null;

// Трекинг переходов для анимации фишек
let isFirstSnapshot = true;
let lastStreet = null;
let lastPayoutId = null;

const $ = (id) => document.getElementById(id);

const authScreen = $("auth-screen");
const gameScreen = $("game-screen");
const authError = $("auth-error");

const inputName = $("input-name");
const inputCode = $("input-code");
const inputStack = $("input-stack");
const inputSb = $("input-sb");
const inputBb = $("input-bb");

const roomCodeDisplay = $("room-code-display");
const streetBadge = $("street-badge");
const playersBar = $("players-bar");
const tableFelt = $("table-felt");
const tableBanner = $("table-banner");
const potBox = $("pot-box");
const potAmount = $("pot-amount");
const potChipsVisual = $("pot-chips-visual");
const sidePotsList = $("side-pots-list");
const currentBetDisplay = $("current-bet-display");
const myStackDisplay = $("my-stack-display");
const tableBets = $("table-bets");
const stagedArea = $("staged-area");
const stagedChipsVisual = $("staged-chips-visual");
const stagedAmount = $("staged-amount");
const btnStartHand = $("btn-start-hand");
const dropHint = $("drop-hint");
const fxLayer = $("fx-layer");

const btnFold = $("btn-fold");
const btnCall = $("btn-call");
const btnBet = $("btn-bet");
const btnAllin = $("btn-allin");
const btnSound = $("btn-sound");

const showdownModal = $("showdown-modal");
const showdownTitle = $("showdown-title");
const showdownSubtitle = $("showdown-subtitle");
const showdownPotBadge = $("showdown-pot-badge");
const showdownCandidates = $("showdown-candidates");
const btnConfirmWinner = $("btn-confirm-winner");
const btnHostTakeover = $("btn-host-takeover");

const menuModal = $("menu-modal");
const donateTarget = $("donate-target");
const donateAmount = $("donate-amount");
const donateMsg = $("donate-msg");
const logsList = $("logs-list");
const hostPlayersList = $("host-players-list");
const tabBtnHost = $("tab-btn-host");
const toastEl = $("toast");

// === ЗВУК ФИШЕК ===
function playChipSound(pitch = 1) {
  if (!soundEnabled) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();

    const now = audioCtx.currentTime;
    const osc1 = audioCtx.createOscillator();
    const osc2 = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc1.type = "triangle";
    osc2.type = "sine";
    osc1.frequency.setValueAtTime(2100 * pitch, now);
    osc2.frequency.setValueAtTime(3600 * pitch, now);

    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(audioCtx.destination);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.07);
    osc2.stop(now + 0.07);
  } catch (_) {}
}

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2200);
}

// === РАЗБИВКА СУММЫ НА ВИЗУАЛЬНЫЕ ФИШКИ И АНИМАЦИИ ===
function decomposeChips(amount, maxChips = 6) {
  const denoms = [500, 100, 25, 10, 5];
  const res = [];
  let left = amount;
  for (const d of denoms) {
    while (left >= d && res.length < maxChips) {
      res.push(d);
      left -= d;
    }
  }
  if (res.length === 0 && amount > 0) res.push(5);
  return res;
}

function renderMiniChipsHtml(amount, maxChips = 6) {
  return decomposeChips(amount, maxChips)
    .map((d) => `<span class="mini-chip mc-${d}"></span>`)
    .join("");
}

function spawnFlyingChip(fromX, fromY, toX, toY, denom, delayMs = 0) {
  const chip = document.createElement("div");
  chip.className = `fx-chip mc-${denom}`;
  chip.style.left = `${fromX - 11}px`;
  chip.style.top = `${fromY - 11}px`;
  chip.style.opacity = "1";
  fxLayer.appendChild(chip);

  setTimeout(() => {
    requestAnimationFrame(() => {
      const jitterX = (Math.random() - 0.5) * 14;
      const jitterY = (Math.random() - 0.5) * 10;
      chip.style.transform = `translate(${toX - fromX + jitterX}px, ${toY - fromY + jitterY}px) scale(0.85)`;
      chip.style.opacity = "0";
    });
  }, delayMs);

  setTimeout(() => chip.remove(), delayMs + 680);
}

function animateSweepToPot(pileSnapshots) {
  const potRect = potBox.getBoundingClientRect();
  const toX = potRect.left + potRect.width / 2;
  const toY = potRect.top + potRect.height / 2;

  let any = false;
  pileSnapshots.forEach((snap, idx) => {
    const chips = decomposeChips(snap.amount, 5);
    chips.forEach((d, cIdx) => {
      any = true;
      spawnFlyingChip(snap.x, snap.y, toX, toY, d, idx * 45 + cIdx * 35);
    });
  });
  if (any) playChipSound(1.15);
}

function animatePotToWinners(winnerIds, amount) {
  if (!winnerIds || !winnerIds.length) return;
  const potRect = potBox.getBoundingClientRect();
  const fromX = potRect.left + potRect.width / 2;
  const fromY = potRect.top + potRect.height / 2;
  const chips = decomposeChips(Math.max(amount, 25), 8);

  winnerIds.forEach((wId, wIdx) => {
    const pill = playersBar.querySelector(`[data-player-id="${wId}"]`);
    const targetRect = pill ? pill.getBoundingClientRect() : { left: window.innerWidth / 2, top: 45, width: 0, height: 0 };
    const toX = targetRect.left + targetRect.width / 2;
    const toY = targetRect.top + targetRect.height / 2;

    chips.forEach((d, i) => {
      spawnFlyingChip(fromX, fromY, toX, toY, d, wIdx * 90 + i * 50);
    });
  });
  playChipSound(1.3);
}

function captureCurrentPilePositions() {
  const snaps = [];
  tableBets.querySelectorAll(".bet-pile").forEach((el) => {
    const rect = el.getBoundingClientRect();
    snaps.push({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      amount: parseInt(el.dataset.amount, 10) || 25
    });
  });
  return snaps;
}

// === ИГРОВАЯ ЛОГИКА ===
const STREET_NAMES = {
  lobby: "ПАУЗА",
  preflop: "ПРЕФЛОП",
  flop: "ФЛОП",
  turn: "ТЁРН",
  river: "РИВЕР",
  showdown: "ВСКРЫТИЕ"
};

function normalizeRoom(r) {
  if (!r) return null;
  return {
    ...r,
    players: Array.isArray(r.players) ? r.players : [],
    logs: Array.isArray(r.logs) ? r.logs : [],
    showdownPots: Array.isArray(r.showdownPots) ? r.showdownPots : []
  };
}

function addLog(room, text) {
  const logs = Array.isArray(room.logs) ? [...room.logs] : [];
  const time = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  logs.unshift(`[${time}] ${text}`);
  room.logs = logs.slice(0, 40);
}

function saveUndoSnapshot(room) {
  const copy = JSON.parse(JSON.stringify(room));
  delete copy.lastState;
  room.lastState = copy;
}

function getTotalPot(players) {
  return players.reduce((sum, p) => sum + (p.handContrib || 0), 0);
}

function calculatePots(players) {
  const contributors = players.filter((p) => (p.handContrib || 0) > 0);
  if (!contributors.length) return [];

  const levels = [...new Set(contributors.map((p) => p.handContrib))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;

  for (const level of levels) {
    const slice = level - prev;
    const involved = contributors.filter((p) => p.handContrib >= level);
    const amount = slice * involved.length;
    const eligible = involved.filter((p) => !p.folded).map((p) => p.id);

    if (amount > 0 && eligible.length > 0) {
      const last = pots[pots.length - 1];
      if (
        last &&
        last.eligible.length === eligible.length &&
        last.eligible.every((id) => eligible.includes(id))
      ) {
        last.amount += amount;
      } else {
        pots.push({ amount, eligible });
      }
    } else if (amount > 0 && eligible.length === 0 && pots.length > 0) {
      pots[pots.length - 1].amount += amount;
    }
    prev = level;
  }
  return pots;
}

function findNextIndex(players, fromIndex, predicate) {
  const n = players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIndex + step) % n;
    if (predicate(players[idx], idx)) return idx;
  }
  return -1;
}

function postBlind(player, amount) {
  const actual = Math.min(player.stack, amount);
  player.stack -= actual;
  player.bet += actual;
  player.handContrib += actual;
  if (player.stack === 0) player.allIn = true;
  return actual;
}

function transitionToShowdown(room, reasonText) {
  const pots = calculatePots(room.players);
  const unresolved = [];

  for (const pot of pots) {
    if (pot.eligible.length === 1) {
      const winner = room.players.find((p) => p.id === pot.eligible[0]);
      if (winner) {
        winner.stack += pot.amount;
        addLog(room, `${winner.name} автоматически получает ${pot.amount}.`);
      }
    } else if (pot.eligible.length > 1) {
      unresolved.push(pot);
    }
  }

  for (const p of room.players) p.bet = 0;

  if (unresolved.length === 0) {
    finishHandToLobby(room, "Раздача завершена.");
    return;
  }

  room.status = "showdown";
  room.street = "showdown";
  room.showdownPots = unresolved;
  room.turnIndex = -1;
  room.banner = reasonText || "Вскрытие! Дилер выбирает победителя.";
  addLog(room, room.banner);
}

function finishHandToLobby(room, bannerText) {
  room.status = "lobby";
  room.street = "lobby";
  room.currentBet = 0;
  room.turnIndex = -1;
  room.showdownPots = [];
  room.banner = bannerText;
  for (const p of room.players) {
    p.bet = 0;
    p.handContrib = 0;
    p.folded = false;
    p.allIn = false;
    p.acted = false;
    p.inHand = false;
  }
}

function advanceAfterAction(room) {
  const activeNotFolded = room.players.filter((p) => p.inHand && !p.folded);

  if (activeNotFolded.length === 1) {
    const winner = activeNotFolded[0];
    const total = getTotalPot(room.players);
    winner.stack += total;
    room.lastPayout = {
      id: Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      winnerIds: [winner.id],
      amount: total
    };
    const msg = `${winner.name} забирает банк ${total}.`;
    addLog(room, msg);
    finishHandToLobby(room, msg);
    return;
  }

  const canBet = activeNotFolded.filter((p) => !p.allIn);
  const allActedAndMatched = canBet.every((p) => p.acted && p.bet === room.currentBet);
  const noMoreBettingPossible =
    canBet.length === 0 || (canBet.length === 1 && canBet[0].bet >= room.currentBet);

  if (allActedAndMatched || noMoreBettingPossible) {
    if (room.street === "river" || noMoreBettingPossible) {
      const msg =
        noMoreBettingPossible && room.street !== "river"
          ? "All-in! Выкладывайте оставшиеся карты и вскрывайтесь."
          : "Ривер завершён! Вскрывайте карты.";
      transitionToShowdown(room, msg);
      return;
    }

    const nextStreetMap = { preflop: "flop", flop: "turn", turn: "river" };
    const streetPrompts = {
      flop: "Выкладывайте Флоп (3 карты)",
      turn: "Выкладывайте Тёрн (4-я карта)",
      river: "Выкладывайте Ривер (5-я карта)"
    };

    room.street = nextStreetMap[room.street];
    room.currentBet = 0;
    room.minRaise = room.settings.bigBlind;

    for (const p of room.players) {
      p.bet = 0;
      p.acted = false;
    }

    room.turnIndex = findNextIndex(
      room.players,
      room.dealerIndex,
      (p) => p.inHand && !p.folded && !p.allIn
    );
    room.banner = streetPrompts[room.street];
    addLog(room, `--- ${STREET_NAMES[room.street]} ---`);
    return;
  }

  room.turnIndex = findNextIndex(
    room.players,
    room.turnIndex,
    (p) => p.inHand && !p.folded && !p.allIn
  );
  const nextPlayer = room.players[room.turnIndex];
  if (nextPlayer) room.banner = `Ход: ${nextPlayer.name}`;
}

// === КОМНАТЫ ===
function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

async function createRoom() {
  const name = inputName.value.trim();
  if (!name) return (authError.textContent = "Введи ник!");

  const startingStack = Math.max(50, parseInt(inputStack.value, 10) || 1000);
  const smallBlind = Math.max(5, parseInt(inputSb.value, 10) || 10);
  const bigBlind = Math.max(smallBlind, parseInt(inputBb.value, 10) || 20);

  const code = generateRoomCode();
  const roomRef = ref(db, `rooms/${code}`);

  const initialRoom = {
    code,
    hostId: myId,
    status: "lobby",
    street: "lobby",
    settings: { startingStack, smallBlind, bigBlind },
    dealerIndex: -1,
    turnIndex: -1,
    currentBet: 0,
    minRaise: bigBlind,
    banner: "Стол открыт. Ждём игроков.",
    players: [
      {
        id: myId,
        name,
        stack: startingStack,
        bet: 0,
        handContrib: 0,
        folded: false,
        allIn: false,
        acted: false,
        inHand: false
      }
    ],
    showdownPots: [],
    logs: [`Стол ${code} создан (${name}).`],
    lastPayout: null,
    lastState: null
  };

  try {
    await set(roomRef, initialRoom);
    localStorage.setItem(STORAGE_KEYS.playerName, name);
    localStorage.setItem(STORAGE_KEYS.roomCode, code);
    enterRoom(code);
  } catch (err) {
    authError.textContent = "Ошибка Firebase. Проверь конфиг и правила БД.";
    console.error(err);
  }
}

async function joinRoom(codeInput, nameInput) {
  const name = (nameInput || inputName.value).trim();
  const code = (codeInput || inputCode.value).trim().toUpperCase();
  if (!name) return (authError.textContent = "Введи ник!");
  if (!code) return (authError.textContent = "Введи код комнаты!");

  const roomRef = ref(db, `rooms/${code}`);
  try {
    const snap = await get(roomRef);
    if (!snap.exists()) {
      authError.textContent = `Комната ${code} не найдена.`;
      localStorage.removeItem(STORAGE_KEYS.roomCode);
      return;
    }

    await runTransaction(roomRef, (raw) => {
      const room = normalizeRoom(raw);
      if (!room) return raw;
      const existing = room.players.find((p) => p.id === myId);
      if (!existing) {
        room.players.push({
          id: myId,
          name,
          stack: room.settings.startingStack,
          bet: 0,
          handContrib: 0,
          folded: false,
          allIn: false,
          acted: false,
          inHand: false
        });
        addLog(room, `${name} сел за стол.`);
      } else {
        existing.name = name;
      }
      return room;
    });

    localStorage.setItem(STORAGE_KEYS.playerName, name);
    localStorage.setItem(STORAGE_KEYS.roomCode, code);
    enterRoom(code);
  } catch (err) {
    authError.textContent = "Не удалось подключиться.";
    console.error(err);
  }
}

function enterRoom(code) {
  currentRoomCode = code;
  isFirstSnapshot = true;
  lastStreet = null;
  lastPayoutId = null;

  authScreen.classList.add("hidden");
  gameScreen.classList.remove("hidden");
  roomCodeDisplay.textContent = code;

  if (unsubscribeRoom) unsubscribeRoom();
  const roomRef = ref(db, `rooms/${code}`);
  unsubscribeRoom = onValue(roomRef, (snap) => {
    if (!snap.exists()) {
      leaveRoomLocal();
      return;
    }
    const room = normalizeRoom(snap.val());
    if (!room.players.some((p) => p.id === myId)) {
      showToast("Тебя удалили со стола");
      leaveRoomLocal();
      return;
    }

    // Проверяем анимации до перерисовки DOM
    const prevPiles = captureCurrentPilePositions();
    const streetChanged =
      !isFirstSnapshot &&
      lastStreet &&
      lastStreet !== "lobby" &&
      room.street !== lastStreet;

    const newPayout =
      !isFirstSnapshot &&
      room.lastPayout &&
      room.lastPayout.id !== lastPayoutId
        ? room.lastPayout
        : null;

    currentRoom = room;
    renderGame();

    if (streetChanged && prevPiles.length > 0) {
      animateSweepToPot(prevPiles);
    }
    if (newPayout) {
      setTimeout(() => animatePotToWinners(newPayout.winnerIds, newPayout.amount), streetChanged ? 380 : 60);
    }

    lastStreet = room.street;
    lastPayoutId = room.lastPayout ? room.lastPayout.id : null;
    isFirstSnapshot = false;
  });
}

function leaveRoomLocal() {
  if (unsubscribeRoom) unsubscribeRoom();
  unsubscribeRoom = null;
  currentRoomCode = null;
  currentRoom = null;
  stagedBet = 0;
  localStorage.removeItem(STORAGE_KEYS.roomCode);
  menuModal.classList.add("hidden");
  showdownModal.classList.add("hidden");
  gameScreen.classList.add("hidden");
  authScreen.classList.remove("hidden");
}

function mutateRoom(mutator) {
  if (!currentRoomCode) return;
  const roomRef = ref(db, `rooms/${currentRoomCode}`);
  return runTransaction(roomRef, (raw) => {
    if (!raw) return raw;
    const room = normalizeRoom(raw);
    const result = mutator(room);
    return result === false ? undefined : room;
  });
}

// === ДЕЙСТВИЯ ===
function startNewHand() {
  mutateRoom((room) => {
    if (room.status !== "lobby") return false;
    const eligible = room.players.filter((p) => p.stack > 0);
    if (eligible.length < 2) {
      showToast("Нужно минимум 2 игрока с фишками!");
      return false;
    }

    saveUndoSnapshot(room);

    for (const p of room.players) {
      p.bet = 0;
      p.handContrib = 0;
      p.folded = p.stack <= 0;
      p.allIn = false;
      p.acted = false;
      p.inHand = p.stack > 0;
    }

    const startSearch = room.dealerIndex < 0 ? room.players.length - 1 : room.dealerIndex;
    room.dealerIndex = findNextIndex(room.players, startSearch, (p) => p.inHand);

    let sbIdx, bbIdx, firstTurnIdx;
    if (eligible.length === 2) {
      sbIdx = room.dealerIndex;
      bbIdx = findNextIndex(room.players, sbIdx, (p) => p.inHand);
      firstTurnIdx = sbIdx;
    } else {
      sbIdx = findNextIndex(room.players, room.dealerIndex, (p) => p.inHand);
      bbIdx = findNextIndex(room.players, sbIdx, (p) => p.inHand);
      firstTurnIdx = findNextIndex(room.players, bbIdx, (p) => p.inHand);
    }

    const sbPaid = postBlind(room.players[sbIdx], room.settings.smallBlind);
    const bbPaid = postBlind(room.players[bbIdx], room.settings.bigBlind);

    room.status = "playing";
    room.street = "preflop";
    room.currentBet = Math.max(sbPaid, bbPaid);
    room.minRaise = room.settings.bigBlind;
    room.showdownPots = [];

    if (room.players[firstTurnIdx].allIn) {
      firstTurnIdx = findNextIndex(
        room.players,
        firstTurnIdx,
        (p) => p.inHand && !p.folded && !p.allIn
      );
    }
    room.turnIndex = firstTurnIdx;

    addLog(room, `Раздача началась. Дилер: ${room.players[room.dealerIndex].name} (${sbPaid}/${bbPaid}).`);

    if (room.turnIndex === -1) {
      transitionToShowdown(room, "Все в All-in на блайндах! Вскрытие.");
    } else {
      room.banner = `Префлоп • Ход: ${room.players[room.turnIndex].name}`;
    }
  });
}

function playerAction(type, customAmount = 0) {
  stagedBet = 0;
  mutateRoom((room) => {
    if (room.status !== "playing") return false;
    const p = room.players[room.turnIndex];
    if (!p || p.id !== myId) return false;

    saveUndoSnapshot(room);

    if (type === "fold") {
      p.folded = true;
      p.acted = true;
      addLog(room, `${p.name} — Fold.`);
    } else if (type === "call") {
      const toCall = Math.max(0, room.currentBet - p.bet);
      const actual = Math.min(p.stack, toCall);
      p.stack -= actual;
      p.bet += actual;
      p.handContrib += actual;
      p.acted = true;
      if (p.stack === 0) p.allIn = true;

      addLog(
        room,
        actual === 0
          ? `${p.name} — Check.`
          : `${p.name} уравнял ${actual}${p.allIn ? " [ALL-IN]" : ""}.`
      );
    } else if (type === "bet") {
      const put = Math.min(p.stack, Math.max(1, customAmount));
      const newTotalBet = p.bet + put;
      const toCall = Math.max(0, room.currentBet - p.bet);

      if (newTotalBet < room.currentBet && put < p.stack) return false;

      p.stack -= put;
      p.bet = newTotalBet;
      p.handContrib += put;
      p.acted = true;
      if (p.stack === 0) p.allIn = true;

      if (newTotalBet > room.currentBet) {
        room.minRaise = Math.max(room.minRaise, newTotalBet - room.currentBet);
        room.currentBet = newTotalBet;
        for (const other of room.players) {
          if (other.id !== p.id && other.inHand && !other.folded && !other.allIn) {
            other.acted = false;
          }
        }
        addLog(
          room,
          `${p.name} ${toCall === 0 ? "поставил" : "повысил до"} ${newTotalBet}${p.allIn ? " [ALL-IN]" : ""}.`
        );
      } else {
        addLog(room, `${p.name} доставил ${put}${p.allIn ? " [ALL-IN]" : ""}.`);
      }
    } else if (type === "allin") {
      const put = p.stack;
      const newTotalBet = p.bet + put;
      p.stack = 0;
      p.bet = newTotalBet;
      p.handContrib += put;
      p.allIn = true;
      p.acted = true;

      if (newTotalBet > room.currentBet) {
        room.minRaise = Math.max(room.minRaise, newTotalBet - room.currentBet);
        room.currentBet = newTotalBet;
        for (const other of room.players) {
          if (other.id !== p.id && other.inHand && !other.folded && !other.allIn) {
            other.acted = false;
          }
        }
      }
      addLog(room, `${p.name} пошёл ALL-IN (${newTotalBet})!`);
    }

    advanceAfterAction(room);
  });
  playChipSound(type === "allin" ? 1.25 : 0.95);
}

function awardCurrentPot() {
  const winnersArr = [...selectedWinners];
  if (winnersArr.length === 0) return;

  mutateRoom((room) => {
    if (room.status !== "showdown" || !room.showdownPots.length) return false;
    const dealer = room.players[room.dealerIndex];
    const isDealer = dealer && dealer.id === myId;
    const isHost = room.hostId === myId;
    if (!isDealer && !(isHost && hostOverrideShowdown)) return false;

    saveUndoSnapshot(room);

    const pot = room.showdownPots.shift();
    const share = Math.floor(pot.amount / winnersArr.length);
    let remainder = pot.amount % winnersArr.length;

    const winnerNames = [];
    for (const wId of winnersArr) {
      const wp = room.players.find((p) => p.id === wId);
      if (wp) {
        const bonus = remainder > 0 ? 1 : 0;
        if (remainder > 0) remainder--;
        wp.stack += share + bonus;
        winnerNames.push(wp.name);
      }
    }

    room.lastPayout = {
      id: Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      winnerIds: winnersArr,
      amount: pot.amount
    };

    addLog(room, `Банк ${pot.amount} забрал(и): ${winnerNames.join(", ")}.`);

    if (room.showdownPots.length === 0) {
      finishHandToLobby(room, `Победитель: ${winnerNames.join(", ")}.`);
    }
  });

  selectedWinners.clear();
  hostOverrideShowdown = false;
}

// === ПЕРЕВОДЫ И ХОСТ ===
function sendDonation() {
  const targetId = donateTarget.value;
  const amount = parseInt(donateAmount.value, 10);
  if (!targetId || !amount || amount <= 0) {
    donateMsg.textContent = "Укажи корректную сумму.";
    return;
  }

  mutateRoom((room) => {
    if (room.status !== "lobby") {
      donateMsg.textContent = "Переводы доступны только между раздачами.";
      return false;
    }
    const me = room.players.find((p) => p.id === myId);
    const target = room.players.find((p) => p.id === targetId);
    if (!me || !target || me.stack < amount) {
      donateMsg.textContent = "Недостаточно фишек.";
      return false;
    }
    me.stack -= amount;
    target.stack += amount;
    addLog(room, `${me.name} передал ${amount} → ${target.name}.`);
    donateMsg.textContent = `Переведено ${amount} → ${target.name}`;
  });
  playChipSound(1.1);
}

function hostUndo() {
  mutateRoom((room) => {
    if (room.hostId !== myId || !room.lastState) {
      showToast("Нечего откатывать");
      return false;
    }
    const restored = normalizeRoom(room.lastState);
    addLog(restored, "Хост откатил последний ход.");
    restored.lastState = null;
    Object.keys(room).forEach((k) => delete room[k]);
    Object.assign(room, restored);
  });
  menuModal.classList.add("hidden");
  showToast("Ход откачен");
}

function hostForceShowdown() {
  mutateRoom((room) => {
    if (room.hostId !== myId || room.status !== "playing") return false;
    saveUndoSnapshot(room);
    transitionToShowdown(room, "Хост завершил торги. Вскрытие!");
  });
  menuModal.classList.add("hidden");
}

function hostSetStack(playerId, newStack) {
  const val = Math.max(0, parseInt(newStack, 10) || 0);
  mutateRoom((room) => {
    if (room.hostId !== myId) return false;
    const p = room.players.find((x) => x.id === playerId);
    if (!p) return false;
    p.stack = val;
    addLog(room, `Хост обновил стек ${p.name}: ${val}.`);
  });
  showToast("Стек обновлён");
}

function hostKickPlayer(playerId) {
  if (playerId === myId) return;
  mutateRoom((room) => {
    if (room.hostId !== myId) return false;
    const idx = room.players.findIndex((x) => x.id === playerId);
    if (idx === -1) return false;
    const kicked = room.players.splice(idx, 1)[0];
    addLog(room, `Хост удалил игрока ${kicked.name}.`);
    if (room.dealerIndex >= room.players.length) room.dealerIndex = 0;
    if (room.status === "playing") {
      if (room.turnIndex === idx) {
        room.turnIndex = Math.max(0, idx - 1);
        advanceAfterAction(room);
      } else if (room.turnIndex > idx) {
        room.turnIndex--;
      }
    }
  });
}

// === ОТРИСОВКА ===
function renderGame() {
  const room = currentRoom;
  if (!room) return;

  const me = room.players.find((p) => p.id === myId);
  const isHost = room.hostId === myId;
  const dealer = room.players[room.dealerIndex];
  const isDealer = dealer && dealer.id === myId;
  const isMyTurn = room.status === "playing" && room.players[room.turnIndex]?.id === myId;

  const totalPot = getTotalPot(room.players);
  const currentRoundBetsTotal = room.players.reduce((s, p) => s + (p.bet || 0), 0);
  const centerPot = Math.max(0, totalPot - currentRoundBetsTotal);

  streetBadge.textContent = STREET_NAMES[room.street] || room.street.toUpperCase();
  tableBanner.textContent = room.banner || "";
  potAmount.textContent = totalPot;
  potChipsVisual.innerHTML = centerPot > 0 ? renderMiniChipsHtml(centerPot, 5) : "";
  currentBetDisplay.textContent = room.currentBet || 0;
  myStackDisplay.textContent = me ? me.stack : 0;

  // Сайд-поты
  const pots = calculatePots(room.players);
  sidePotsList.innerHTML =
    pots.length > 1
      ? pots.map((p, i) => `<span class="side-pot-pill">${i === 0 ? "Осн" : "Сайд " + i}: ${p.amount}</span>`).join("")
      : "";

  // Вкинутые на стол фишки игроков в текущем круге
  const activeBets = room.players.filter((p) => (p.bet || 0) > 0);
  tableBets.innerHTML = activeBets
    .map(
      (p) => `
      <div class="bet-pile" data-amount="${p.bet}">
        <div class="mini-stack">${renderMiniChipsHtml(p.bet, 5)}</div>
        <div class="bet-pile-info">
          <span class="bet-pile-name">${escapeHtml(p.name)}</span>
          <span class="bet-pile-sum">${p.bet}</span>
        </div>
      </div>
    `
    )
    .join("");

  // Игроки сверху
  playersBar.innerHTML = room.players
    .map((p, idx) => {
      const classes = ["player-pill"];
      if (p.id === myId) classes.push("is-me");
      if (room.status === "playing" && idx === room.turnIndex) classes.push("is-turn");
      if (p.folded && room.status !== "lobby") classes.push("is-folded");

      let statusTag = "";
      if (room.status !== "lobby") {
        if (p.folded) statusTag = `<span class="status-tag fold">FOLD</span>`;
        else if (p.allIn) statusTag = `<span class="status-tag allin">ALL-IN</span>`;
      }

      return `
        <div class="${classes.join(" ")}" data-player-id="${p.id}">
          ${idx === room.dealerIndex ? '<div class="dealer-btn">D</div>' : ""}
          <div class="player-name">${escapeHtml(p.name)}</div>
          <div class="player-stack">${p.stack}</div>
          ${p.bet > 0 ? `<div class="player-bet">На столе: ${p.bet}</div>` : ""}
          ${statusTag}
        </div>
      `;
    })
    .join("");

  const canStart = room.status === "lobby" && (isHost || isDealer || room.dealerIndex === -1);
  btnStartHand.classList.toggle("hidden", !canStart);
  const readyCount = room.players.filter((p) => p.stack > 0).length;
  btnStartHand.disabled = readyCount < 2;
  btnStartHand.textContent = readyCount < 2 ? "Нужно ≥ 2 игрока с фишками" : "Начать раздачу";

  if (!isMyTurn || !me) stagedBet = 0;
  else if (stagedBet > me.stack) stagedBet = me.stack;

  stagedArea.classList.toggle("hidden", stagedBet <= 0);
  stagedAmount.textContent = stagedBet;
  stagedChipsVisual.innerHTML = stagedBet > 0 ? renderMiniChipsHtml(stagedBet, 6) : "";
  dropHint.classList.toggle("hidden", !isMyTurn);

  const toCall = me ? Math.max(0, (room.currentBet || 0) - (me.bet || 0)) : 0;
  btnFold.disabled = !isMyTurn;
  btnCall.disabled = !isMyTurn;
  btnAllin.disabled = !isMyTurn || !me || me.stack <= 0;
  btnCall.textContent = toCall === 0 ? "Check" : `Call ${me ? Math.min(me.stack, toCall) : toCall}`;

  if (stagedBet > 0 && isMyTurn) {
    btnBet.classList.remove("hidden");
    const newTotal = (me?.bet || 0) + stagedBet;
    btnBet.disabled = !(newTotal >= room.currentBet || stagedBet === me.stack);
    btnBet.textContent = toCall === 0 ? `Поставить ${stagedBet}` : `Докинуть ${stagedBet}`;
  } else {
    btnBet.classList.add("hidden");
  }

  document.querySelectorAll(".chip-stack").forEach((el) => {
    const val = parseInt(el.dataset.value, 10);
    const canUse = isMyTurn && me && me.stack - stagedBet >= val;
    el.classList.toggle("disabled", !canUse);
  });

  renderShowdown(room, isDealer, isHost);

  tabBtnHost.classList.toggle("hidden", !isHost);
  if (!menuModal.classList.contains("hidden")) renderMenuContents(room, isHost);
}

function renderShowdown(room, isDealer, isHost) {
  if (room.status !== "showdown" || !room.showdownPots.length) {
    showdownModal.classList.add("hidden");
    selectedWinners.clear();
    hostOverrideShowdown = false;
    return;
  }

  showdownModal.classList.remove("hidden");
  const pot = room.showdownPots[0];
  const dealer = room.players[room.dealerIndex];
  const canControl = isDealer || (isHost && hostOverrideShowdown);

  showdownTitle.textContent =
    room.showdownPots.length > 1 ? "Вскрытие (несколько банков)" : "Вскрытие";
  showdownSubtitle.textContent = canControl
    ? "Выбери победителя (или нескольких при сплите):"
    : `Ждём решение дилера (${dealer ? dealer.name : "—"})...`;

  showdownPotBadge.textContent = `Банк: ${pot.amount}`;

  showdownCandidates.innerHTML = pot.eligible
    .map((id) => {
      const p = room.players.find((x) => x.id === id);
      if (!p) return "";
      const sel = selectedWinners.has(id) ? "selected" : "";
      return `
        <button class="candidate-btn ${sel}" data-winner-id="${id}" ${canControl ? "" : "disabled"}>
          <span>${escapeHtml(p.name)}</span>
          <span>${sel ? "✓" : ""}</span>
        </button>
      `;
    })
    .join("");

  showdownCandidates.querySelectorAll(".candidate-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.winnerId;
      if (selectedWinners.has(id)) selectedWinners.delete(id);
      else selectedWinners.add(id);
      renderShowdown(room, isDealer, isHost);
    });
  });

  btnConfirmWinner.classList.toggle("hidden", !canControl);
  btnConfirmWinner.disabled = selectedWinners.size === 0;
  btnHostTakeover.classList.toggle("hidden", canControl || !isHost);
}

function renderMenuContents(room, isHost) {
  const others = room.players.filter((p) => p.id !== myId);
  const prevVal = donateTarget.value;
  donateTarget.innerHTML = others.length
    ? others.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${p.stack})</option>`).join("")
    : `<option value="">Нет других игроков</option>`;
  if (others.some((p) => p.id === prevVal)) donateTarget.value = prevVal;

  logsList.innerHTML = room.logs.map((l) => `<li>${escapeHtml(l)}</li>`).join("");

  if (isHost) {
    hostPlayersList.innerHTML = room.players
      .map(
        (p) => `
      <div class="host-player-row">
        <span>${escapeHtml(p.name)}</span>
        <input type="number" value="${p.stack}" min="0" step="10" data-stack-id="${p.id}" />
        <button class="btn-tiny" data-save-stack="${p.id}">Ок</button>
        ${p.id !== myId ? `<button class="btn-tiny" style="border-color:#542326;color:#d8a5a7" data-kick="${p.id}">Кик</button>` : ""}
      </div>
    `
      )
      .join("");

    hostPlayersList.querySelectorAll("[data-save-stack]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.saveStack;
        const inp = hostPlayersList.querySelector(`[data-stack-id="${id}"]`);
        hostSetStack(id, inp.value);
      });
    });

    hostPlayersList.querySelectorAll("[data-kick]").forEach((btn) => {
      btn.addEventListener("click", () => hostKickPlayer(btn.dataset.kick));
    });
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// === DRAG & DROP + ТАП ПО ФИШКАМ ===
function initChipDragging() {
  document.querySelectorAll(".chip-stack").forEach((stackEl) => {
    stackEl.addEventListener("pointerdown", (e) => {
      if (stackEl.classList.contains("disabled")) return;
      const value = parseInt(stackEl.dataset.value, 10);
      const startX = e.clientX;
      const startY = e.clientY;
      let isDragging = false;
      let ghost = null;

      stackEl.setPointerCapture(e.pointerId);

      const onMove = (ev) => {
        if (!isDragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 10) {
          isDragging = true;
          ghost = stackEl.querySelector(".poker-chip").cloneNode(true);
          ghost.classList.add("chip-ghost");
          document.body.appendChild(ghost);
        }
        if (isDragging && ghost) {
          ghost.style.left = `${ev.clientX}px`;
          ghost.style.top = `${ev.clientY}px`;
          const feltRect = tableFelt.getBoundingClientRect();
          tableFelt.classList.toggle("drop-active", ev.clientY <= feltRect.bottom + 24);
        }
      };

      const onUp = (ev) => {
        stackEl.removeEventListener("pointermove", onMove);
        stackEl.removeEventListener("pointerup", onUp);
        stackEl.removeEventListener("pointercancel", onUp);
        tableFelt.classList.remove("drop-active");

        if (ghost) {
          ghost.remove();
          ghost = null;
        }

        const feltRect = tableFelt.getBoundingClientRect();
        if (!isDragging || ev.clientY <= feltRect.bottom + 24) {
          addStagedChip(value);
        }
      };

      stackEl.addEventListener("pointermove", onMove);
      stackEl.addEventListener("pointerup", onUp);
      stackEl.addEventListener("pointercancel", onUp);
    });
  });
}

function addStagedChip(value) {
  if (!currentRoom) return;
  const me = currentRoom.players.find((p) => p.id === myId);
  if (!me || stagedBet + value > me.stack) return;
  stagedBet += value;
  playChipSound(0.9 + Math.min(value / 1000, 0.35));
  renderGame();
}

// === СОБЫТИЯ UI ===
document.querySelectorAll("[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-tab]").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
    authError.textContent = "";
  });
});

document.querySelectorAll("[data-menu-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-menu-tab]").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".menu-tab-content").forEach((c) => c.classList.remove("active"));
    btn.classList.add("active");
    $(`menu-${btn.dataset.menuTab}`).classList.add("active");
  });
});

$("btn-create").addEventListener("click", createRoom);
$("btn-join").addEventListener("click", () => joinRoom());
$("btn-start-hand").addEventListener("click", startNewHand);

$("btn-clear-staged").addEventListener("click", () => {
  stagedBet = 0;
  renderGame();
});

btnFold.addEventListener("click", () => playerAction("fold"));
btnCall.addEventListener("click", () => playerAction("call"));
btnBet.addEventListener("click", () => playerAction("bet", stagedBet));
btnAllin.addEventListener("click", () => playerAction("allin"));

btnConfirmWinner.addEventListener("click", awardCurrentPot);
btnHostTakeover.addEventListener("click", () => {
  hostOverrideShowdown = true;
  renderGame();
});

$("btn-copy-code").addEventListener("click", () => {
  if (!currentRoomCode) return;
  navigator.clipboard?.writeText(currentRoomCode);
  showToast(`Код ${currentRoomCode} скопирован`);
});

btnSound.textContent = soundEnabled ? "🔊" : "🔇";
btnSound.addEventListener("click", () => {
  soundEnabled = !soundEnabled;
  localStorage.setItem(STORAGE_KEYS.sound, soundEnabled ? "1" : "0");
  btnSound.textContent = soundEnabled ? "🔊" : "🔇";
});

$("btn-menu").addEventListener("click", () => {
  donateMsg.textContent = "";
  menuModal.classList.remove("hidden");
  if (currentRoom) renderMenuContents(currentRoom, currentRoom.hostId === myId);
});

$("btn-close-menu").addEventListener("click", () => menuModal.classList.add("hidden"));
$("btn-send-donate").addEventListener("click", sendDonation);
$("btn-undo").addEventListener("click", hostUndo);
$("btn-force-showdown").addEventListener("click", hostForceShowdown);
$("btn-leave-room").addEventListener("click", leaveRoomLocal);

const handsDrawer = $("hands-drawer");
const handsBackdrop = $("hands-backdrop");
const toggleHandsDrawer = (open) => {
  handsDrawer.classList.toggle("open", open);
  handsBackdrop.classList.toggle("hidden", !open);
};
$("btn-hands").addEventListener("click", () => toggleHandsDrawer(true));
$("btn-close-hands").addEventListener("click", () => toggleHandsDrawer(false));
handsBackdrop.addEventListener("click", () => toggleHandsDrawer(false));

initChipDragging();

const savedName = localStorage.getItem(STORAGE_KEYS.playerName);
const savedCode = localStorage.getItem(STORAGE_KEYS.roomCode);
if (savedName) inputName.value = savedName;
if (savedCode && savedName) joinRoom(savedCode, savedName);
