/**
 * 거제공고 온라인 방탈출 공통 게임 엔진 v2.1 (js/engine.js)
 * - js/firebase-config.js에 설정된 defaultDatabaseUrl을 항상 기본 DB로 사용합니다.
 */
(function () {
  const data = window.GAME_DATA;
  if (!data) {
    alert("게임 데이터(GAME_DATA)를 찾을 수 없습니다.");
    return;
  }

  const ROLES = [
    "P1 (팀장/기록관)",
    "P2 (설계/도면)",
    "P3 (전기/계측)",
    "P4 (기계/장비)",
    "P5 (보안/추리)"
  ];

  const STORAGE_ROOM_PREFIX = "geoje_escape_room_v2_";
  const STORAGE_RECORD_PREFIX = "geoje_escape_best_v2_";
  const STORAGE_FIREBASE_URL = "geoje_escape_firebase_rtdb_url";

  function normalizeFirebaseUrl(url) {
    if (!url) return "";
    return String(url).trim().replace(/\/+$/, "");
  }

  function getConfiguredDatabaseUrl() {
    const cfg = window.ESCAPE_DB_CONFIG || {};
    const fixedUrl = normalizeFirebaseUrl(cfg.defaultDatabaseUrl || "");
    if (fixedUrl) return fixedUrl;

    if (cfg.allowCustomUrlOverride) {
      try {
        return normalizeFirebaseUrl(localStorage.getItem(STORAGE_FIREBASE_URL) || "");
      } catch (_) {
        return "";
      }
    }
    return "";
  }

  let state = {
    mode: "team",
    roomCode: "",
    nickname: "",
    myRoleIndex: 0,
    players: [],
    currentStep: 0,
    timeLeft: (data.timeLimitMinutes || 20) * 60,
    timerId: null,
    isSubmitting: false,
    isFinished: false,
    stepTimeoutId: null,
    keypadInput: "",
    selectedWords: [],
    selectedChoice: null,
    switches: [false, false, false, false],
    channel: null,
    firebaseUrl: getConfiguredDatabaseUrl(),
    firebasePollId: null,
    roomPollId: null,
    seenRemoteEvents: {}
  };

  function generateRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return code;
  }

  function formatTime(sec) {
    const safeSec = Math.max(0, Math.floor(sec));
    const m = String(Math.floor(safeSec / 60)).padStart(2, "0");
    const s = String(safeSec % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  function getBestRecord(themeId) {
    try {
      const raw = localStorage.getItem(STORAGE_RECORD_PREFIX + themeId);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function saveBestRecordIfFaster(themeId, elapsedSec, nickname) {
    const prev = getBestRecord(themeId);
    if (!prev || elapsedSec < prev.elapsedSec) {
      const record = {
        elapsedSec,
        nickname,
        date: new Date().toLocaleDateString("ko-KR")
      };
      try {
        localStorage.setItem(STORAGE_RECORD_PREFIX + themeId, JSON.stringify(record));
      } catch (_) {}
      return true;
    }
    return false;
  }

  function readLocalRoom(code) {
    try {
      const raw = localStorage.getItem(STORAGE_ROOM_PREFIX + data.id + "_" + code);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writeLocalRoom(code, roomObj) {
    try {
      localStorage.setItem(STORAGE_ROOM_PREFIX + data.id + "_" + code, JSON.stringify(roomObj));
    } catch (_) {}
  }

  function getRoomDbPath(code) {
    const base = normalizeFirebaseUrl(state.firebaseUrl);
    return `${base}/rooms/${encodeURIComponent(data.id)}/${encodeURIComponent(code)}.json`;
  }

  function getEventsDbPath(code) {
    const base = normalizeFirebaseUrl(state.firebaseUrl);
    return `${base}/rooms/${encodeURIComponent(data.id)}/${encodeURIComponent(code)}/events.json`;
  }

  async function fetchRemoteRoom(code) {
    if (!state.firebaseUrl || !code) return null;
    try {
      const res = await fetch(getRoomDbPath(code));
      if (!res.ok) return null;
      const json = await res.json();
      if (!json || typeof json !== "object") return null;
      return json;
    } catch (_) {
      return null;
    }
  }

  async function saveRemoteRoom(code, roomObj) {
    if (!state.firebaseUrl || !code) return false;
    try {
      const res = await fetch(getRoomDbPath(code), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(roomObj)
      });
      return res.ok;
    } catch (_) {
      return false;
    }
  }

  async function saveSoloRecordToDb(elapsedSec, nickname) {
    if (!state.firebaseUrl) return;
    const base = normalizeFirebaseUrl(state.firebaseUrl);
    const path = `${base}/records/${encodeURIComponent(data.id)}.json`;
    try {
      await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nickname,
          elapsedSec,
          createdAt: new Date().toISOString()
        })
      });
    } catch (_) {}
  }

  async function sendRemoteEvent(eventObj) {
    const payload = {
      ...eventObj,
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      ts: Date.now()
    };
    state.seenRemoteEvents[payload.id] = true;

    if (state.channel) {
      try {
        state.channel.postMessage(payload);
      } catch (_) {}
    }

    if (state.firebaseUrl && state.roomCode) {
      try {
        await fetch(getEventsDbPath(state.roomCode), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      } catch (_) {}
    }
  }

  function handleIncomingEvent(msg) {
    if (!msg || !msg.id || state.seenRemoteEvents[msg.id] || state.isFinished) return;
    state.seenRemoteEvents[msg.id] = true;

    if (msg.type === "JOIN") {
      if (state.players.length < 5 && !state.players.some((p) => p.name === msg.name)) {
        state.players.push({ name: msg.name });
        renderSlots();
        const currentRoom = readLocalRoom(state.roomCode) || { code: state.roomCode, players: [] };
        currentRoom.players = state.players;
        writeLocalRoom(state.roomCode, currentRoom);
      }
    } else if (msg.type === "CHAT") {
      addChatMessage(msg.sender || "팀원", msg.text || "");
    } else if (msg.type === "SYNC_STEP") {
      if (typeof msg.step === "number" && msg.step > state.currentStep) {
        if (state.stepTimeoutId) {
          clearTimeout(state.stepTimeoutId);
          state.stepTimeoutId = null;
        }
        state.isSubmitting = false;
        state.currentStep = msg.step;
        addChatMessage("시스템", `${msg.by || "팀원"}님이 관문을 통과해 ${state.currentStep + 1}단계로 이동했습니다.`);
        if (state.currentStep >= data.steps.length) {
          finishGame(true);
        } else {
          renderStep();
        }
      }
    }
  }

  function startFirebasePolling() {
    if (state.firebasePollId) clearInterval(state.firebasePollId);
    if (!state.firebaseUrl || !state.roomCode) return;

    const path = getEventsDbPath(state.roomCode);
    state.firebasePollId = setInterval(async () => {
      if (state.isFinished) return;
      try {
        const res = await fetch(path);
        if (!res.ok) return;
        const json = await res.json();
        if (!json || typeof json !== "object") return;
        const list = Object.values(json).sort((a, b) => (a.ts || 0) - (b.ts || 0));
        for (const item of list) {
          handleIncomingEvent(item);
        }
      } catch (_) {}
    }, 1500);
  }

  function setupSyncChannel(code) {
    if (state.channel) {
      try { state.channel.close(); } catch (_) {}
    }
    if ("BroadcastChannel" in window) {
      state.channel = new BroadcastChannel("geoje_escape_v2_" + data.id + "_" + code);
      state.channel.onmessage = (e) => handleIncomingEvent(e.data);
    }

    if (state.firebaseUrl) {
      startFirebasePolling();
    }
  }

  function initLobbyUI() {
    state.firebaseUrl = getConfiguredDatabaseUrl();
    const cfg = window.ESCAPE_DB_CONFIG || {};
    const isDbConnected = Boolean(state.firebaseUrl);

    const badgeClass =
      data.genre === "공포"
        ? "badge-horror"
        : data.genre === "드라마"
        ? "badge-drama"
        : "badge-mystery";

    const best = getBestRecord(data.id);
    const bestText = best
      ? `🏅 내 개인 최단 기록: ${formatTime(best.elapsedSec)} (${best.nickname})`
      : "🏅 아직 개인 기록전 클리어 기록이 없습니다.";

    const dbBadgeHtml = isDbConnected
      ? `<div class="db-status-pill db-status-connected">🟢 Firebase DB 상시 연결됨 (별도 URL 입력 불필요)</div>`
      : `<div class="db-status-pill db-status-unconfigured">🟡 기본 DB 미설정 (js/firebase-config.js에 defaultDatabaseUrl을 설정하면 항상 연결됩니다)</div>`;

    const overrideFieldHtml = cfg.allowCustomUrlOverride
      ? `
        <div class="input-group" style="margin-top:14px;">
          <label for="firebaseUrlInput">실시간 DB URL (임시 재정의용)</label>
          <input type="url" id="firebaseUrlInput" class="text-input" value="${escapeTextForDisplay(state.firebaseUrl)}" placeholder="https://xxxx-default-rtdb.firebaseio.com" style="font-size:0.88rem; padding:10px 12px;" />
        </div>
      `
      : "";

    const app = document.getElementById("gameApp");
    app.innerHTML = `
      <section id="entranceView">
        <div class="panel">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
            <span class="badge ${badgeClass}">${data.genre} 테마</span>
            <span style="font-size:0.85rem; color:#94a3b8;">난이도 ${data.difficulty} · 총 ${data.steps.length}단계 · ${data.timeLimitMinutes}분</span>
          </div>
          <h1 style="font-size:1.6rem; font-weight:900; margin-bottom:10px;">${data.title}</h1>
          <p style="color:#cbd5e1; font-size:0.94rem; background:#0f141f; padding:14px; border-radius:10px; border:1px solid #2a3447; margin-bottom:12px;">
            ${data.prologue}
          </p>
          <div style="font-size:0.85rem; color:#6ee7b7; font-weight:700;">${bestText}</div>
        </div>

        <div class="panel">
          <h2>참가자 등록 및 입장 방식</h2>
          ${dbBadgeHtml}
          <div class="input-group">
            <label for="playerNameInput">참가자 이름 (예: 2학년 1반 홍길동)</label>
            <input type="text" id="playerNameInput" class="text-input" placeholder="이름 또는 닉네임을 입력하세요" maxlength="16" />
          </div>

          <label style="display:block; font-size:0.85rem; color:#94a3b8; margin-bottom:6px; font-weight:600;">게임 모드 선택</label>
          <div class="mode-tabs" role="tablist">
            <button type="button" class="mode-tab active" id="tabTeam" role="tab" aria-selected="true" onclick="EscapeEngine.selectMode('team')">
              <div style="font-weight:800; font-size:1rem;">👥 팀 대항전 (최대 5명)</div>
              <div style="font-size:0.78rem; color:#94a3b8; margin-top:4px;">배정 역할(P1~P5) 단서 협업</div>
            </button>
            <button type="button" class="mode-tab" id="tabSolo" role="tab" aria-selected="false" onclick="EscapeEngine.selectMode('solo')">
              <div style="font-weight:800; font-size:1rem;">⏱️ 개인 기록전 (1인)</div>
              <div style="font-size:0.78rem; color:#94a3b8; margin-top:4px;">모든 단서 열람 · 최단 기록 저장</div>
            </button>
          </div>

          <div id="teamSetupBox">
            <div style="display:flex; gap:8px; margin-bottom:12px;">
              <button type="button" class="btn btn-outline btn-full" onclick="EscapeEngine.createRoom()">새 팀 방 만들기</button>
              <button type="button" class="btn btn-outline btn-full" onclick="EscapeEngine.toggleJoinInput()">초대 코드로 입장</button>
            </div>

            <div id="joinCodeBox" class="input-group hidden">
              <label for="joinCodeInput">생성된 팀 방 코드 6자리 입력</label>
              <div style="display:flex; gap:8px;">
                <input type="text" id="joinCodeInput" class="text-input" placeholder="예: A7K9P2" maxlength="6" style="text-transform:uppercase;" />
                <button type="button" class="btn btn-primary" onclick="EscapeEngine.joinRoom()">코드 확인 및 참여</button>
              </div>
              <div class="helper-note">방장이 만든 유효한 6자리 코드를 입력하면 연결된 DB를 통해 입장합니다.</div>
            </div>

            <div id="waitingRoomBox" class="hidden" style="background:#0f141f; padding:14px; border-radius:12px; border:1px solid #2a3447; margin-top:10px;">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <span style="font-size:0.85rem; color:#94a3b8;">팀 대기실 코드</span>
                <strong id="displayRoomCode" style="font-family:monospace; font-size:1.3rem; color:#38bdf8; letter-spacing:0.15em;">------</strong>
              </div>
              <div class="player-slots" id="playerSlots"></div>
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                <button type="button" class="btn btn-outline btn-sm" onclick="EscapeEngine.addBotPlayer()">+ 가상 팀원 추가 (테스트용)</button>
                <span id="myAssignedRoleText" style="font-size:0.8rem; color:#fbbf24; font-weight:700;">배정 역할: P1</span>
              </div>
            </div>

            ${overrideFieldHtml}
          </div>

          <button type="button" class="btn btn-primary btn-full" style="margin-top:12px; font-size:1.05rem;" onclick="EscapeEngine.startGame()">
            방탈출 게임 시작하기
          </button>
        </div>
      </section>

      <section id="playView" class="hidden">
        <div class="hud-bar">
          <div>
            <div style="font-size:0.75rem; color:#94a3b8;" id="hudRoomInfo">개인 기록전</div>
            <div style="font-weight:800; font-size:1rem;" id="hudStepProgress">1 / ${data.steps.length} 단계</div>
          </div>
          <div class="timer-box" id="hudTimer" aria-live="polite">${formatTime(state.timeLeft)}</div>
        </div>

        <div class="panel" style="padding:14px;">
          <div style="font-size:0.8rem; color:#94a3b8; margin-bottom:6px; font-weight:700;" id="roleGuideLabel">
            📡 내 단서 단말기
          </div>
          <div class="role-switcher" id="roleSwitcher"></div>
          <div class="clue-card">
            <div class="clue-role-tag" id="clueRoleLabel">P1 단서</div>
            <div id="clueText" style="font-size:0.94rem; color:#f8fafc;"></div>
          </div>
        </div>

        <div class="panel" id="puzzlePanel"></div>

        <div class="panel" id="chatPanel" style="padding:14px;">
          <div style="font-size:0.85rem; font-weight:700; margin-bottom:6px;">📻 팀 실시간 무전 메모</div>
          <div class="chat-box" id="chatBox" aria-live="polite"></div>
          <div style="display:flex; gap:8px;">
            <input type="text" id="chatInput" class="text-input" placeholder="팀원에게 단서나 숫자 공유..." maxlength="200" style="padding:9px 12px; font-size:0.9rem;" onkeypress="if(event.key==='Enter') EscapeEngine.sendChat()" />
            <button type="button" class="btn btn-outline btn-sm" onclick="EscapeEngine.sendChat()">전송</button>
          </div>
        </div>
      </section>

      <section id="resultView" class="hidden">
        <div class="panel" style="text-align:center; padding:32px 20px;">
          <div id="resultIcon" style="font-size:3rem; margin-bottom:10px;">🎉</div>
          <h2 id="resultTitle" style="font-size:1.6rem; font-weight:900; margin-bottom:8px;">방탈출 성공!</h2>
          <p id="resultDesc" style="color:#94a3b8; margin-bottom:20px;"></p>
          <div style="background:#0f141f; padding:16px; border-radius:12px; border:1px solid #2a3447; margin-bottom:20px;">
            <div style="font-size:0.85rem; color:#94a3b8;">최종 기록</div>
            <div id="resultRecord" style="font-size:1.45rem; font-weight:900; color:#10b981; margin-top:4px;"></div>
            <div id="resultBestBadge" style="font-size:0.85rem; color:#fbbf24; font-weight:700; margin-top:6px;"></div>
          </div>
          <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
            <button type="button" class="btn btn-outline" onclick="location.reload()">다시 도전하기</button>
            <a href="../index.html" class="btn btn-primary">다른 테마 선택하기</a>
          </div>
        </div>
      </section>
    `;
  }

  function renderSlots() {
    const container = document.getElementById("playerSlots");
    if (!container) return;
    let html = "";
    for (let i = 0; i < 5; i++) {
      const p = state.players[i];
      if (p) {
        html += `<div class="slot-box filled"><strong>P${i + 1}</strong><br/>${escapeTextForDisplay(p.name)}</div>`;
      } else {
        html += `<div class="slot-box">P${i + 1}<br/><span style="color:#64748b;">대기중</span></div>`;
      }
    }
    container.innerHTML = html;

    const assignedEl = document.getElementById("myAssignedRoleText");
    if (assignedEl) {
      assignedEl.textContent = `내 배정 역할: ${ROLES[state.myRoleIndex] || ROLES[0]}`;
    }
  }

  function escapeTextForDisplay(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function addChatMessage(sender, text) {
    const box = document.getElementById("chatBox");
    if (!box) return;
    const div = document.createElement("div");
    div.className = "chat-msg";

    const strong = document.createElement("span");
    strong.className = "chat-sender";
    strong.textContent = `[${sender}]`;

    const bodySpan = document.createElement("span");
    bodySpan.textContent = ` ${text}`;

    div.appendChild(strong);
    div.appendChild(bodySpan);
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  function setControlsDisabled(disabled) {
    const submitBtn = document.getElementById("submitAnswerBtn");
    if (submitBtn) submitBtn.disabled = disabled;
    document.querySelectorAll("#puzzlePanel button, #puzzlePanel input").forEach((el) => {
      el.disabled = disabled;
    });
  }

  function renderStep() {
    if (state.isFinished) return;
    state.isSubmitting = false;

    const step = data.steps[state.currentStep];
    document.getElementById("hudStepProgress").textContent = `${state.currentStep + 1} / ${data.steps.length} 단계`;

    const isSolo = state.mode === "solo";
    document.getElementById("roleGuideLabel").textContent = isSolo
      ? "📡 개인 모드 단말기 (P1~P5 모든 단서 시점 열람 가능)"
      : `🔒 팀 협업 단말기 (내 배정 역할 ${ROLES[state.myRoleIndex]} 단서만 열람 가능)`;

    const switcher = document.getElementById("roleSwitcher");
    switcher.innerHTML = ROLES.map((r, idx) => {
      const canView = isSolo || idx === state.myRoleIndex;
      const active = idx === state.myRoleIndex ? "active" : "";
      const lockedClass = canView ? "" : "locked";
      const label = canView ? r : `🔒 P${idx + 1} (잠김)`;
      return `<button type="button" class="role-btn ${active} ${lockedClass}" ${canView ? "" : 'aria-disabled="true"'} onclick="EscapeEngine.switchRole(${idx})">${label}</button>`;
    }).join("");

    updateClueDisplay();

    state.keypadInput = "";
    state.selectedWords = [];
    state.selectedChoice = null;
    state.switches = [false, false, false, false];

    const panel = document.getElementById("puzzlePanel");
    let interactiveHtml = "";

    if (step.type === "keypad") {
      interactiveHtml = `
        <div class="keypad-display" id="keypadDisplay">------</div>
        <div class="keypad-grid">
          ${[1, 2, 3, 4, 5, 6, 7, 8, 9, "C", 0, "←"]
            .map((k) => `<button type="button" class="key-btn" onclick="EscapeEngine.pressKey('${k}')">${k}</button>`)
            .join("")}
        </div>
        <button type="button" id="submitAnswerBtn" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">6자리 비밀번호 해제</button>
      `;
    } else if (step.type === "sentence") {
      const shuffled = [...step.words].sort(() => Math.random() - 0.5);
      interactiveHtml = `
        <div style="font-size:0.82rem; color:#94a3b8; margin-bottom:4px;">선택한 문장 순서 (클릭 시 취소)</div>
        <div class="sentence-box" id="sentenceBox"></div>
        <div style="font-size:0.82rem; color:#94a3b8; margin-bottom:4px;">단어 조각</div>
        <div class="word-bank" id="wordBank">
          ${shuffled
            .map(
              (w, i) =>
                `<button type="button" class="word-chip" data-idx="${i}" onclick="EscapeEngine.pickWord(this, '${String(w).replace(/'/g, "\'")}')">${escapeTextForDisplay(w)}</button>`
            )
            .join("")}
        </div>
        <button type="button" id="submitAnswerBtn" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">문장 제출하기</button>
      `;
    } else if (step.type === "choice") {
      interactiveHtml = `
        <div class="choice-list">
          ${step.options
            .map(
              (opt, idx) =>
                `<button type="button" class="choice-item" id="opt_${idx}" onclick="EscapeEngine.pickChoice(${idx})">${idx + 1}. ${escapeTextForDisplay(opt)}</button>`
            )
            .join("")}
        </div>
        <button type="button" id="submitAnswerBtn" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">최종 추리 지목하기</button>
      `;
    } else if (step.type === "switches") {
      interactiveHtml = `
        <div class="switch-row">
          ${[0, 1, 2, 3]
            .map(
              (i) =>
                `<button type="button" class="switch-btn" id="sw_${i}" aria-pressed="false" onclick="EscapeEngine.toggleSwitch(${i})">스위치 ${i + 1}<br/><span>OFF</span></button>`
            )
            .join("")}
        </div>
        <button type="button" id="submitAnswerBtn" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">회로 전원 인가</button>
      `;
    } else if (step.type === "scratch") {
      interactiveHtml = `
        <div class="scratch-wrap">
          <div class="scratch-secret">${escapeTextForDisplay(step.hiddenHint)}</div>
          <canvas id="scratchCanvas" width="360" height="130"></canvas>
        </div>
        <div class="input-group" style="margin-top:10px;">
          <label for="scratchAnswerInput">정답 입력</label>
          <input type="text" id="scratchAnswerInput" class="text-input" placeholder="닦아낸 단서와 팀원 힌트를 조합한 정답" />
        </div>
        <button type="button" id="submitAnswerBtn" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">정답 확인</button>
      `;
    }

    panel.innerHTML = `
      <div style="font-size:0.82rem; color:#38bdf8; font-weight:700; margin-bottom:4px;">STAGE ${state.currentStep + 1}</div>
      <h3 style="font-size:1.18rem; font-weight:800; margin-bottom:8px;">${escapeTextForDisplay(step.title)}</h3>
      <p style="color:#cbd5e1; font-size:0.93rem; margin-bottom:16px;">${escapeTextForDisplay(step.question)}</p>
      ${interactiveHtml}
      <div id="feedbackToast" class="feedback-toast" role="status" aria-live="polite"></div>
    `;

    if (step.type === "scratch") {
      initScratchCanvas();
    }
  }

  function updateClueDisplay() {
    const step = data.steps[state.currentStep];
    const clues = step.clues || [];
    const viewIdx = state.mode === "solo" ? state.myRoleIndex : state.myRoleIndex;
    const clueText = clues[viewIdx] || clues[0] || "팀원들과 단서를 공유하세요.";
    document.getElementById("clueRoleLabel").textContent = `${ROLES[viewIdx]} 단서`;
    document.getElementById("clueText").textContent = clueText;
  }

  function initScratchCanvas() {
    const canvas = document.getElementById("scratchCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#475569";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "bold 14px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("손가락이나 마우스로 문질러 먼지를 닦아내세요", canvas.width / 2, canvas.height / 2 + 5);

    let drawing = false;
    function scratch(x, y) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.beginPath();
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.fill();
    }
    function getPos(e) {
      const rect = canvas.getBoundingClientRect();
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      return {
        x: ((clientX - rect.left) / rect.width) * canvas.width,
        y: ((clientY - rect.top) / rect.height) * canvas.height
      };
    }
    canvas.addEventListener("mousedown", (e) => { drawing = true; const p = getPos(e); scratch(p.x, p.y); });
    canvas.addEventListener("mousemove", (e) => { if (!drawing) return; const p = getPos(e); scratch(p.x, p.y); });
    window.addEventListener("mouseup", () => { drawing = false; });
    canvas.addEventListener("touchstart", (e) => { drawing = true; const p = getPos(e); scratch(p.x, p.y); }, { passive: true });
    canvas.addEventListener("touchmove", (e) => { if (!drawing) return; const p = getPos(e); scratch(p.x, p.y); }, { passive: true });
    canvas.addEventListener("touchend", () => { drawing = false; });
  }

  function showFeedback(msg, isSuccess) {
    const toast = document.getElementById("feedbackToast");
    if (!toast) return;
    toast.textContent = msg;
    toast.className = "feedback-toast " + (isSuccess ? "feedback-success" : "feedback-error");
    toast.style.display = "block";
  }

  function finishGame(isSuccess) {
    if (state.isFinished) return;
    state.isFinished = true;
    state.isSubmitting = true;

    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
    if (state.stepTimeoutId) {
      clearTimeout(state.stepTimeoutId);
      state.stepTimeoutId = null;
    }
    if (state.firebasePollId) {
      clearInterval(state.firebasePollId);
      state.firebasePollId = null;
    }

    document.getElementById("playView").classList.add("hidden");
    document.getElementById("resultView").classList.remove("hidden");

    const totalSec = (data.timeLimitMinutes || 20) * 60;
    const elapsed = Math.max(1, totalSec - state.timeLeft);
    const elapsedStr = `${Math.floor(elapsed / 60)}분 ${elapsed % 60}초`;
    const bestBadgeEl = document.getElementById("resultBestBadge");
    bestBadgeEl.textContent = "";

    if (isSuccess) {
      document.getElementById("resultIcon").textContent = "🏆";
      document.getElementById("resultTitle").textContent = `[${data.title}] 탈출 성공!`;
      document.getElementById("resultDesc").textContent = `${state.nickname} 참가자(${state.mode === "team" ? "팀 코드: " + state.roomCode : "개인 기록전"})가 모든 관문을 통과했습니다.`;
      document.getElementById("resultRecord").textContent = `클리어 소요 시간: ${elapsedStr}`;

      if (state.mode === "solo") {
        const isNewBest = saveBestRecordIfFaster(data.id, elapsed, state.nickname);
        const best = getBestRecord(data.id);
        bestBadgeEl.textContent = isNewBest
          ? `🎉 새로운 개인 최단 기록 달성! (${formatTime(elapsed)})`
          : `🏅 역대 개인 최단 기록: ${formatTime(best.elapsedSec)} (${best.nickname})`;
        saveSoloRecordToDb(elapsed, state.nickname);
      }
    } else {
      document.getElementById("resultIcon").textContent = "⏰";
      document.getElementById("resultTitle").textContent = "제한 시간 초과!";
      document.getElementById("resultDesc").textContent = "제한 시간 내에 모든 단계를 완료하지 못했습니다. 팀원과 단서를 다시 조합해보세요.";
      document.getElementById("resultRecord").textContent = `도달 단계: ${state.currentStep + 1} / ${data.steps.length} 단계`;
    }
  }

  function resolveActiveDbUrl() {
    const cfg = window.ESCAPE_DB_CONFIG || {};
    const fixedUrl = normalizeFirebaseUrl(cfg.defaultDatabaseUrl || "");
    if (fixedUrl) return fixedUrl;

    const fbInput = document.getElementById("firebaseUrlInput");
    if (cfg.allowCustomUrlOverride && fbInput && fbInput.value.trim()) {
      const custom = normalizeFirebaseUrl(fbInput.value);
      try { localStorage.setItem(STORAGE_FIREBASE_URL, custom); } catch (_) {}
      return custom;
    }
    return "";
  }

  window.EscapeEngine = {
    selectMode(mode) {
      state.mode = mode;
      const isTeam = mode === "team";
      document.getElementById("tabTeam").classList.toggle("active", isTeam);
      document.getElementById("tabTeam").setAttribute("aria-selected", String(isTeam));
      document.getElementById("tabSolo").classList.toggle("active", !isTeam);
      document.getElementById("tabSolo").setAttribute("aria-selected", String(!isTeam));
      document.getElementById("teamSetupBox").classList.toggle("hidden", !isTeam);
    },
    async createRoom() {
      const name = document.getElementById("playerNameInput").value.trim();
      if (!name) {
        alert("참가자 이름을 먼저 입력해주세요!");
        document.getElementById("playerNameInput").focus();
        return;
      }
      state.firebaseUrl = resolveActiveDbUrl();
      state.nickname = name;
      state.roomCode = generateRoomCode();
      state.players = [{ name }];
      state.myRoleIndex = 0;

      const roomObj = {
        code: state.roomCode,
        createdAt: Date.now(),
        players: state.players
      };
      writeLocalRoom(state.roomCode, roomObj);
      await saveRemoteRoom(state.roomCode, roomObj);

      document.getElementById("joinCodeBox").classList.add("hidden");
      document.getElementById("waitingRoomBox").classList.remove("hidden");
      document.getElementById("displayRoomCode").textContent = state.roomCode;
      renderSlots();
      setupSyncChannel(state.roomCode);
    },
    toggleJoinInput() {
      document.getElementById("joinCodeBox").classList.toggle("hidden");
    },
    async joinRoom() {
      const name = document.getElementById("playerNameInput").value.trim();
      if (!name) {
        alert("참가자 이름을 먼저 입력해주세요!");
        document.getElementById("playerNameInput").focus();
        return;
      }
      const code = document.getElementById("joinCodeInput").value.trim().toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code)) {
        alert("영문·숫자 6자리 초대 코드를 정확히 입력하세요.");
        return;
      }

      state.firebaseUrl = resolveActiveDbUrl();
      const remoteRoom = await fetchRemoteRoom(code);
      const localRoom = readLocalRoom(code);
      const existingRoom = remoteRoom || localRoom;

      if (!existingRoom) {
        alert("존재하지 않거나 만료된 방 코드입니다. 방장이 만든 유효한 6자리 코드를 확인하거나 Firebase DB 설정을 확인해주세요.");
        return;
      }

      state.nickname = name;
      state.roomCode = code;
      const roomPlayers = Array.isArray(existingRoom.players) ? [...existingRoom.players] : [];
      if (roomPlayers.length >= 5) {
        alert("해당 팀은 이미 최대 인원(5명)이 가득 찼습니다.");
        return;
      }

      const existingIdx = roomPlayers.findIndex((p) => p.name === name);
      if (existingIdx >= 0) {
        state.myRoleIndex = Math.min(4, existingIdx);
      } else {
        roomPlayers.push({ name });
        state.myRoleIndex = Math.min(4, roomPlayers.length - 1);
      }

      state.players = roomPlayers;
      const updatedRoom = {
        code,
        createdAt: existingRoom.createdAt || Date.now(),
        players: state.players
      };
      writeLocalRoom(code, updatedRoom);
      await saveRemoteRoom(code, updatedRoom);

      document.getElementById("waitingRoomBox").classList.remove("hidden");
      document.getElementById("displayRoomCode").textContent = state.roomCode;
      renderSlots();
      setupSyncChannel(state.roomCode);
      await sendRemoteEvent({ type: "JOIN", name });
    },
    async addBotPlayer() {
      if (!state.roomCode) {
        alert("먼저 '새 팀 방 만들기'를 눌러 방 코드를 생성하세요.");
        return;
      }
      if (state.players.length >= 5) return;
      const botNames = ["김용접", "이전기", "박기계", "최조선"];
      const nextName = botNames[state.players.length - 1] || "팀원" + (state.players.length + 1);
      state.players.push({ name: nextName });
      const roomObj = { code: state.roomCode, players: state.players };
      writeLocalRoom(state.roomCode, roomObj);
      await saveRemoteRoom(state.roomCode, roomObj);
      renderSlots();
    },
    async startGame() {
      if (state.isFinished) return;
      const nameInput = document.getElementById("playerNameInput").value.trim();
      if (!nameInput) {
        alert("참가자 이름을 먼저 입력해주세요!");
        document.getElementById("playerNameInput").focus();
        return;
      }
      state.nickname = nameInput;
      state.firebaseUrl = resolveActiveDbUrl();

      if (state.mode === "team" && !state.roomCode) {
        await this.createRoom();
      } else if (state.mode === "team" && state.roomCode && state.firebaseUrl) {
        setupSyncChannel(state.roomCode);
      }

      document.getElementById("entranceView").classList.add("hidden");
      document.getElementById("playView").classList.remove("hidden");

      document.getElementById("hudRoomInfo").textContent =
        state.mode === "team"
          ? `팀전 [${state.roomCode}] · ${ROLES[state.myRoleIndex]} · ${state.nickname}`
          : `개인 기록전 · ${state.nickname}`;

      addChatMessage(
        "시스템",
        state.mode === "team"
          ? `[${data.title}] 시작! 내 배정 역할(${ROLES[state.myRoleIndex]}) 단서를 팀원들과 공유하세요.`
          : `[${data.title}] 개인 기록전 시작! 최단 클리어 타임에 도전하세요.`
      );
      renderStep();

      state.timerId = setInterval(() => {
        if (state.isFinished) return;
        state.timeLeft--;
        const timerEl = document.getElementById("hudTimer");
        if (timerEl) {
          timerEl.textContent = formatTime(state.timeLeft);
          timerEl.classList.toggle("danger", state.timeLeft <= 60);
        }
        if (state.timeLeft <= 0) {
          finishGame(false);
        }
      }, 1000);
    },
    switchRole(idx) {
      if (state.mode === "team" && idx !== state.myRoleIndex) {
        return;
      }
      state.myRoleIndex = idx;
      const btns = document.querySelectorAll(".role-btn");
      btns.forEach((b, i) => b.classList.toggle("active", i === idx));
      updateClueDisplay();
    },
    pressKey(k) {
      if (state.isSubmitting || state.isFinished) return;
      if (k === "C") state.keypadInput = "";
      else if (k === "←") state.keypadInput = state.keypadInput.slice(0, -1);
      else if (state.keypadInput.length < 6) state.keypadInput += k;

      const displayEl = document.getElementById("keypadDisplay");
      if (displayEl) {
        displayEl.textContent = state.keypadInput.padEnd(6, "-");
      }
    },
    pickWord(el, word) {
      if (state.isSubmitting || state.isFinished || el.disabled) return;
      el.disabled = true;
      el.style.opacity = "0.35";
      state.selectedWords.push({ word, idx: el.dataset.idx });
      renderSentenceBox();
    },
    removeWord(pos) {
      if (state.isSubmitting || state.isFinished) return;
      const removed = state.selectedWords.splice(pos, 1)[0];
      const chip = document.querySelector(`#wordBank .word-chip[data-idx="${removed.idx}"]`);
      if (chip) {
        chip.disabled = false;
        chip.style.opacity = "1";
      }
      renderSentenceBox();
    },
    pickChoice(idx) {
      if (state.isSubmitting || state.isFinished) return;
      state.selectedChoice = idx;
      document.querySelectorAll(".choice-item").forEach((el, i) => {
        el.classList.toggle("selected", i === idx);
      });
    },
    toggleSwitch(idx) {
      if (state.isSubmitting || state.isFinished) return;
      state.switches[idx] = !state.switches[idx];
      const btn = document.getElementById(`sw_${idx}`);
      btn.classList.toggle("on", state.switches[idx]);
      btn.setAttribute("aria-pressed", String(state.switches[idx]));
      btn.querySelector("span").textContent = state.switches[idx] ? "ON" : "OFF";
    },
    sendChat() {
      if (state.isFinished) return;
      const input = document.getElementById("chatInput");
      const text = input.value.trim();
      if (!text) return;
      addChatMessage(state.nickname, text);
      if (state.mode === "team") {
        sendRemoteEvent({ type: "CHAT", sender: state.nickname, text });
      }
      input.value = "";
    },
    checkAnswer() {
      if (state.isSubmitting || state.isFinished) return;

      const step = data.steps[state.currentStep];
      let isCorrect = false;

      if (step.type === "keypad") {
        isCorrect = state.keypadInput === String(step.answer);
      } else if (step.type === "sentence") {
        const userSentence = state.selectedWords.map((w) => w.word).join(" ");
        isCorrect = userSentence.replace(/\s+/g, "") === String(step.answer).replace(/\s+/g, "");
      } else if (step.type === "choice") {
        isCorrect = state.selectedChoice === step.answerIndex;
      } else if (step.type === "switches") {
        isCorrect = JSON.stringify(state.switches) === JSON.stringify(step.answer);
      } else if (step.type === "scratch") {
        const inputEl = document.getElementById("scratchAnswerInput");
        const val = inputEl ? inputEl.value.trim() : "";
        isCorrect = val.replace(/\s+/g, "").toUpperCase() === String(step.answer).replace(/\s+/g, "").toUpperCase();
      }

      if (isCorrect) {
        state.isSubmitting = true;
        setControlsDisabled(true);
        showFeedback("정답입니다! 다음 관문으로 이동합니다.", true);
        addChatMessage("시스템", `STAGE ${state.currentStep + 1} 해결!`);

        const nextStepIndex = state.currentStep + 1;
        state.stepTimeoutId = setTimeout(() => {
          if (state.isFinished) return;
          state.currentStep = nextStepIndex;
          if (state.mode === "team") {
            sendRemoteEvent({
              type: "SYNC_STEP",
              step: state.currentStep,
              by: state.nickname
            });
          }
          if (state.currentStep >= data.steps.length) {
            finishGame(true);
          } else {
            renderStep();
          }
        }, 750);
      } else {
        showFeedback("오답입니다! 제공된 단서들을 다시 조합해보세요.", false);
      }
    }
  };

  function renderSentenceBox() {
    const box = document.getElementById("sentenceBox");
    if (!box) return;
    box.innerHTML = state.selectedWords
      .map(
        (item, idx) =>
          `<button type="button" class="word-chip" onclick="EscapeEngine.removeWord(${idx})">${escapeTextForDisplay(item.word)} ✕</button>`
      )
      .join("");
  }

  document.addEventListener("DOMContentLoaded", initLobbyUI);
})();
