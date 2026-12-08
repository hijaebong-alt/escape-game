/**
 * 거제공고 온라인 방탈출 공통 게임 엔진 v2 (js/engine.js)
 */
(function () {
  const data = window.GAME_DATA;
  if (!data) {
    alert("게임 데이터(GAME_DATA)를 찾을 수 없습니다.");
    return;
  }

  const ROLE_TITLES = ["팀장", "공고1", "공고2", "공고3", "공고4"];

  // 역할 표시:
  // - 개인전(solo): P1(참가자이름), P2(참가자이름), P3(참가자이름), P4(참가자이름), P5(참가자이름)
  // - 팀전(team): P1팀장(참가자이름), P2(참가자이름), P3(참가자이름), P4(참가자이름), P5(참가자이름)
  function roleLabel(idx) {
    const soloName =
      state.nickname ||
      (document.getElementById("playerNameInput") &&
        document.getElementById("playerNameInput").value.trim()) ||
      "참가자";
    if (state.mode === "solo") {
      return `P${idx + 1}(${soloName})`;
    }
    const p = state.players[idx];
    const who =
      p && p.name
        ? p.name
        : idx === state.myRoleIndex && state.nickname
        ? state.nickname
        : "대기중";
    if (idx === 0) {
      return `P1팀장(${who})`;
    }
    return `P${idx + 1}(${who})`;
  }

  const STORAGE_ROOM_PREFIX = "geoje_escape_room_v2_";
  const STORAGE_RECORD_PREFIX = "geoje_escape_best_v2_";
  const DEFAULT_DATABASE_URL =
    "https://geoje-escape-game-default-rtdb.asia-southeast1.firebasedatabase.app";

  function resolveDatabaseUrl() {
    const cfgUrl =
      window.ESCAPE_DB_CONFIG && window.ESCAPE_DB_CONFIG.defaultDatabaseUrl
        ? window.ESCAPE_DB_CONFIG.defaultDatabaseUrl
        : "";
    return normalizeFirebaseUrl(cfgUrl || DEFAULT_DATABASE_URL);
  }

  function normalizeFirebaseUrl(url) {
    if (!url) return "";
    return String(url).trim().replace(/\/+$/, "");
  }

  let state = {
    mode: "team",
    roomCode: "",
    nickname: "",
    myRoleIndex: 0,
    players: [],
    currentStep: 0,
    timeLimitSec: (data.timeLimitMinutes || 20) * 60,
    timeLeft: (data.timeLimitMinutes || 20) * 60,
    startTimestamp: null,
    gameStarted: false,
    timerId: null,
    isSubmitting: false,
    isFinished: false,
    stepTimeoutId: null,
    keypadInput: "",
    selectedWords: [],
    selectedChoice: null,
    switches: [false, false, false, false],
    channel: null,
    firebaseUrl: resolveDatabaseUrl(),
    firebasePollId: null,
    metaPollId: null,
    seenRemoteEvents: {}
  };

  function generateRoomCode() {
    const num = Math.floor(Math.random() * 10000);
    return String(num).padStart(4, "0");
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
        localStorage.setItem(
          STORAGE_RECORD_PREFIX + themeId,
          JSON.stringify(record)
        );
      } catch (_) {}
      return true;
    }
    return false;
  }

  function readLocalRoom(code) {
    try {
      const raw = localStorage.getItem(
        STORAGE_ROOM_PREFIX + data.id + "_" + code
      );
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writeLocalRoom(code, roomObj) {
    try {
      localStorage.setItem(
        STORAGE_ROOM_PREFIX + data.id + "_" + code,
        JSON.stringify(roomObj)
      );
    } catch (_) {}
  }

  function dbRoomRootUrl(code) {
    const base = normalizeFirebaseUrl(state.firebaseUrl);
    return `${base}/rooms/${encodeURIComponent(data.id)}/${encodeURIComponent(code)}`;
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
      const path = `${dbRoomRootUrl(state.roomCode)}/events.json`;
      try {
        await fetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      } catch (_) {}
    }
  }

  async function writeRoomStartMeta(code, startTs) {
    const cur = readLocalRoom(code) || { code, players: state.players };
    cur.started = true;
    cur.startTimestamp = startTs;
    writeLocalRoom(code, cur);

    if (state.firebaseUrl && code) {
      try {
        await fetch(`${dbRoomRootUrl(code)}/meta.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            started: true,
            startTimestamp: startTs,
            startedBy: state.nickname || "팀장"
          })
        });
      } catch (_) {}
    }
  }

  async function fetchRoomStartMeta(code) {
    const local = readLocalRoom(code);
    if (local && local.started && typeof local.startTimestamp === "number") {
      return { started: true, startTimestamp: local.startTimestamp };
    }
    if (!state.firebaseUrl || !code) return null;
    try {
      const res = await fetch(`${dbRoomRootUrl(code)}/meta.json`);
      if (!res.ok) return null;
      const json = await res.json();
      if (json && json.started && typeof json.startTimestamp === "number") {
        return json;
      }
    } catch (_) {}
    return null;
  }

  /* ===== 팀 참가자 명단을 DB에 저장해 기기 간 역할(P1~P5) 배정을 맞춘다 ===== */
  function dbPlayersUrl(code, key) {
    const root = `${dbRoomRootUrl(code)}/players`;
    return key ? `${root}/${encodeURIComponent(key)}.json` : `${root}.json`;
  }

  async function dbFetchPlayers(code) {
    if (!state.firebaseUrl) return null;
    try {
      const res = await fetch(dbPlayersUrl(code));
      if (!res.ok) return null;
      const json = await res.json();
      if (!json || typeof json !== "object") return [];
      const list = Object.keys(json)
        .map((k) => ({
          key: k,
          name: json[k] && json[k].name,
          ts: (json[k] && json[k].ts) || 0
        }))
        .filter((p) => p.name)
        .sort((a, b) => a.ts - b.ts || (a.key < b.key ? -1 : 1));
      const seen = {};
      return list.filter((p) => (seen[p.name] ? false : (seen[p.name] = true)));
    } catch (_) {
      return null;
    }
  }

  async function dbAddPlayer(code, name) {
    if (!state.firebaseUrl) return null;
    try {
      const res = await fetch(dbPlayersUrl(code), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, ts: Date.now() })
      });
      if (!res.ok) return null;
      const json = await res.json();
      return json && json.name ? json.name : null;
    } catch (_) {
      return null;
    }
  }

  async function dbRemovePlayer(code, key) {
    if (!state.firebaseUrl || !key) return;
    try {
      await fetch(dbPlayersUrl(code, key), { method: "DELETE" });
    } catch (_) {}
  }

  async function syncPlayersFromDb() {
    if (!state.firebaseUrl || !state.roomCode) return;
    const list = await dbFetchPlayers(state.roomCode);
    if (!list || !list.length) return;
    state.players = list.slice(0, 5).map((p) => ({ name: p.name }));
    const idx = state.players.findIndex((p) => p.name === state.nickname);
    if (idx >= 0) state.myRoleIndex = idx;
    const cur = readLocalRoom(state.roomCode) || { code: state.roomCode };
    cur.players = state.players;
    writeLocalRoom(state.roomCode, cur);
    renderSlots();
  }

  function beginPlaySession(startTs) {
    if (state.gameStarted || state.isFinished) return;
    state.gameStarted = true;
    state.startTimestamp = typeof startTs === "number" ? startTs : Date.now();

    if (state.metaPollId) {
      clearInterval(state.metaPollId);
      state.metaPollId = null;
    }

    const elapsedInit = Math.max(
      0,
      Math.floor((Date.now() - state.startTimestamp) / 1000)
    );
    state.timeLeft = Math.max(0, state.timeLimitSec - elapsedInit);

    document.getElementById("entranceView").classList.add("hidden");
    document.getElementById("playView").classList.remove("hidden");

    const hudTimerEl = document.getElementById("hudTimer");
    if (hudTimerEl) {
      hudTimerEl.textContent = formatTime(state.timeLeft);
      hudTimerEl.classList.toggle("danger", state.timeLeft <= 60);
    }

    document.getElementById("hudRoomInfo").textContent =
      state.mode === "team"
        ? `팀전 [${state.roomCode}] · ${roleLabel(state.myRoleIndex)}`
        : `개인 기록전 · ${state.nickname}`;

    addChatMessage(
      "시스템",
      state.mode === "team"
        ? `[${data.title}] 팀 동시 시작! 배정 역할(${roleLabel(state.myRoleIndex)}) 단서를 함께 조합하세요.`
        : `[${data.title}] 개인 기록전 시작! 최단 클리어 타임에 도전하세요.`
    );
    renderStep();

    if (state.timerId) clearInterval(state.timerId);
    state.timerId = setInterval(() => {
      if (state.isFinished) return;
      const elapsedSec = Math.max(
        0,
        Math.floor((Date.now() - state.startTimestamp) / 1000)
      );
      state.timeLeft = Math.max(0, state.timeLimitSec - elapsedSec);
      const timerEl = document.getElementById("hudTimer");
      if (timerEl) {
        timerEl.textContent = formatTime(state.timeLeft);
        timerEl.classList.toggle("danger", state.timeLeft <= 60);
      }
      if (state.timeLeft <= 0) {
        finishGame(false);
      }
    }, 500);
  }

  function handleIncomingEvent(msg) {
    if (!msg || !msg.id || state.seenRemoteEvents[msg.id] || state.isFinished)
      return;
    state.seenRemoteEvents[msg.id] = true;

    if (msg.type === "JOIN") {
      if (
        state.players.length < 5 &&
        !state.players.some((p) => p.name === msg.name)
      ) {
        state.players.push({ name: msg.name });
        renderSlots();
        const currentRoom = readLocalRoom(state.roomCode) || {
          code: state.roomCode,
          players: []
        };
        currentRoom.players = state.players;
        writeLocalRoom(state.roomCode, currentRoom);
      }
      if (state.firebaseUrl) syncPlayersFromDb();
    } else if (msg.type === "START_GAME") {
      if (!state.gameStarted) {
        beginPlaySession(
          typeof msg.startTimestamp === "number" ? msg.startTimestamp : Date.now()
        );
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
        addChatMessage(
          "시스템",
          `${msg.by || "팀원"}님이 관문을 통과해 ${state.currentStep + 1}단계로 이동했습니다.`
        );
        if (state.currentStep >= data.steps.length) {
          finishGame(true);
        } else {
          renderStep();
        }
      }
    }
  }

  function startWaitingRoomSync(code) {
    if (state.metaPollId) clearInterval(state.metaPollId);
    if (!code) return;
    state.metaPollId = setInterval(async () => {
      if (state.gameStarted || state.isFinished) {
        clearInterval(state.metaPollId);
        state.metaPollId = null;
        return;
      }
      if (state.firebaseUrl) {
        await syncPlayersFromDb();
      }
      const meta = await fetchRoomStartMeta(code);
      if (meta && meta.started && !state.gameStarted) {
        beginPlaySession(meta.startTimestamp);
      }
    }, 1000);
  }

  function startFirebasePolling() {
    if (state.firebasePollId) clearInterval(state.firebasePollId);
    if (!state.firebaseUrl || !state.roomCode) return;

    const path = `${dbRoomRootUrl(state.roomCode)}/events.json`;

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
    }, 1200);
  }

  function setupSyncChannel(code) {
    if (state.channel) {
      try {
        state.channel.close();
      } catch (_) {}
    }
    if ("BroadcastChannel" in window) {
      state.channel = new BroadcastChannel(
        "geoje_escape_v2_" + data.id + "_" + code
      );
      state.channel.onmessage = (e) => handleIncomingEvent(e.data);
    }

    if (state.firebaseUrl) {
      startFirebasePolling();
    }
    startWaitingRoomSync(code);
  }

  function renderPrologueHtml(prologueText) {
    const blocks = String(prologueText || "")
      .split(/\n\n+/)
      .map((b) => b.trim())
      .filter(Boolean);
    if (!blocks.length) return "";
    return blocks
      .map((b) => `<p>${escapeTextForDisplay(b).replace(/\n/g, "<br/>")}</p>`)
      .join("");
  }

  function initLobbyUI() {
    const genre = data.genre || "추리";
    const bgClass =
      genre === "공포"
        ? "theme-bg-horror"
        : genre === "드라마"
        ? "theme-bg-drama"
         : genre === "학습"
        ? "theme-bg-learning"
        : "theme-bg-mystery";
    document.body.classList.add(bgClass);

    const badgeClass =
      genre === "공포"
        ? "badge-horror"
        : genre === "드라마"
        ? "badge-drama"
         : genre === "학습"
        ? "badge-learning"
        : "badge-mystery";

    const best = getBestRecord(data.id);
    const bestText = best
      ? `🏅 내 개인 최단 기록: ${formatTime(best.elapsedSec)} (${best.nickname})`
      : "🏅 아직 개인 기록전 클리어 기록이 없습니다.";

    const app = document.getElementById("gameApp");
    app.innerHTML = `
      <section id="entranceView">
        <div class="panel">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
            <span class="badge ${badgeClass}">${escapeTextForDisplay(genre)} 테마</span>
            <span style="font-size:0.85rem; color:#94a3b8;">난이도 ${escapeTextForDisplay(data.difficulty || "")} · 총 ${data.steps.length}단계 · ${data.timeLimitMinutes}분</span>
          </div>
          <h1 style="font-size:1.6rem; font-weight:900; margin-bottom:10px;">${escapeTextForDisplay(data.title)}</h1>
          <div class="story-box">${renderPrologueHtml(data.prologue)}</div>
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
            <div style="font-size:0.85rem; color:#6ee7b7; font-weight:700;">${bestText}</div>
            <div style="font-size:0.78rem; color:#94a3b8;">※ 시작 화면의 테마 정보와 이야기는 추리 단서와 연결됩니다.</div>
          </div>
        </div>

        <div class="panel">
          <h2>참가자 등록 및 입장 방식</h2>
          <div class="input-group">
            <label for="playerNameInput">참가자 이름 (예: 2학년 1반 홍길동)</label>
            <input type="text" id="playerNameInput" class="text-input" placeholder="이름 또는 닉네임을 입력하세요" maxlength="16" />
          </div>

          <label style="display:block; font-size:0.85rem; color:#94a3b8; margin-bottom:6px; font-weight:600;">게임 모드 선택</label>
          <div class="mode-tabs" role="tablist">
            <button type="button" class="mode-tab active" id="tabTeam" role="tab" aria-selected="true" onclick="EscapeEngine.selectMode('team')">
              <div style="font-weight:800; font-size:1rem;">👥 팀 대항전 (최대 5명)</div>
              <div style="font-size:0.78rem; color:#94a3b8; margin-top:4px;">팀장 시작 시 전원 동시 출발</div>
            </button>
            <button type="button" class="mode-tab" id="tabSolo" role="tab" aria-selected="false" onclick="EscapeEngine.selectMode('solo')">
              <div style="font-weight:800; font-size:1rem;">⏱️ 개인 기록전 (1인)</div>
              <div style="font-size:0.78rem; color:#94a3b8; margin-top:4px;">P1~P5 본인 이름 · 최단 기록 저장</div>
            </button>
          </div>

          <div id="teamSetupBox">
            <div style="display:flex; gap:8px; margin-bottom:12px;">
              <button type="button" class="btn btn-outline btn-full" onclick="EscapeEngine.createRoom()">새 팀 방 만들기</button>
              <button type="button" class="btn btn-outline btn-full" onclick="EscapeEngine.toggleJoinInput()">초대 코드로 입장</button>
            </div>

            <div id="joinCodeBox" class="input-group hidden">
              <label for="joinCodeInput">생성된 팀 방 코드 4자리 입력</label>
              <div style="display:flex; gap:8px;">
                <input type="text" id="joinCodeInput" class="text-input" inputmode="numeric" pattern="[0-9]*" placeholder="예: 4829" maxlength="4" style="letter-spacing:0.15em; font-weight:700;" />
                <button type="button" class="btn btn-primary" onclick="EscapeEngine.joinRoom()">코드 확인 및 참여</button>
              </div>
              <div class="helper-note">방장이 만든 유효한 숫자 4자리 코드를 입력하거나 QR코드를 스캔해 입장하세요.</div>
            </div>

            <div id="waitingRoomBox" class="hidden" style="background:#0f141f; padding:14px; border-radius:12px; border:1px solid #2a3447; margin-top:10px;">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
                <div>
                  <span style="font-size:0.85rem; color:#94a3b8; display:block;">팀 대기실 코드 (숫자 4자리)</span>
                  <strong id="displayRoomCode" style="font-family:monospace; font-size:1.5rem; color:#38bdf8; letter-spacing:0.2em;">----</strong>
                </div>
                <div id="roomQrBox" style="display:flex; align-items:center; gap:10px; background:#141b29; padding:8px 10px; border-radius:10px; border:1px solid #2a3447;">
                  <img id="roomQrImg" alt="팀 대기실 입장 QR코드" width="76" height="76" style="border-radius:6px; background:#ffffff; padding:3px; display:block;" />
                  <div style="font-size:0.75rem; color:#cbd5e1; line-height:1.35;">
                    <div style="font-weight:700; color:#fbbf24; margin-bottom:2px;">📱 QR코드로 바로 입장</div>
                    <div style="color:#94a3b8;">카메라 스캔 시<br/>대기실 자동 합류</div>
                  </div>
                </div>
              </div>
              <div class="player-slots" id="playerSlots"></div>
              <div id="teamSyncNotice" style="font-size:0.82rem; color:#93c5fd; background:rgba(37,99,235,0.12); border:1px solid rgba(59,130,246,0.3); padding:8px 12px; border-radius:8px; margin-bottom:10px;">
                팀장이 <strong>방탈출 게임 시작하기</strong>를 누르면 모든 팀원이 같은 타이머로 동시에 시작합니다.
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                <button type="button" class="btn btn-outline btn-sm" onclick="EscapeEngine.addBotPlayer()">+ 가상 팀원 추가 (테스트용)</button>
                <span id="myAssignedRoleText" style="font-size:0.8rem; color:#fbbf24; font-weight:700;">배정 역할: P1</span>
              </div>
            </div>
          </div>

          <button type="button" id="startGameBtn" class="btn btn-primary btn-full" style="margin-top:12px; font-size:1.05rem;" onclick="EscapeEngine.startGame()">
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

    initAtmosphereAndAudio(genre);
  }

  /* ===== 공통 분위기 배경 애니메이션 및 장르별 Web Audio 음향 ===== */
  function initAtmosphereAndAudio(genre) {
    if (document.getElementById("fxLayer")) return;

    const reduce =
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const fxLayer = document.createElement("div");
    fxLayer.id = "fxLayer";
    fxLayer.setAttribute("aria-hidden", "true");
    fxLayer.innerHTML = `
      <canvas id="fxCanvas"></canvas>
      <div id="fxVignette"></div>
      <svg id="fxDrips" viewBox="0 0 1000 160" preserveAspectRatio="none">
        <g fill="#7f0000">
          <path class="drip" d="M120 0 h14 v70 q7 22 0 30 q-7 -8 -14 -30z" />
          <path class="drip d2" d="M470 0 h10 v110 q5 18 0 24 q-5 -6 -10 -24z" />
          <path class="drip d3" d="M800 0 h16 v55 q8 26 0 36 q-8 -10 -16 -36z" />
        </g>
      </svg>
      <svg id="fxEyes" viewBox="0 0 120 44">
        <defs><radialGradient id="eg"><stop offset="0" stop-color="#fff7d6"/><stop offset=".5" stop-color="#ff7a1a"/><stop offset="1" stop-color="#7f1d1d" stop-opacity="0"/></radialGradient></defs>
        <ellipse cx="30" cy="22" rx="22" ry="11" fill="url(#eg)"/><ellipse cx="90" cy="22" rx="22" ry="11" fill="url(#eg)"/>
        <ellipse cx="30" cy="22" rx="4" ry="9" fill="#120000"/><ellipse cx="90" cy="22" rx="4" ry="9" fill="#120000"/>
      </svg>
      <div id="fxGhost">
        <svg viewBox="0 0 300 400">
          <rect width="300" height="400" fill="rgba(0,0,0,.82)"/>
          <path d="M70 400 V250 Q70 170 150 150 Q230 170 230 250 V400 Z" fill="#0b0b0b"/>
          <path d="M90 140 Q90 40 150 40 Q210 40 210 140 V170 Q150 190 90 170 Z" fill="#161616" stroke="#2a2a2a" stroke-width="3"/>
          <rect x="104" y="96" width="92" height="34" rx="6" fill="#000"/>
          <ellipse cx="128" cy="113" rx="9" ry="6" fill="#ff7a1a"/><ellipse cx="172" cy="113" rx="9" ry="6" fill="#ff7a1a"/>
          <path d="M120 160 Q150 172 180 160" stroke="#4a0000" stroke-width="4" fill="none"/>
        </svg>
      </div>
      <div id="fxFlicker"></div>
    `;
    document.body.appendChild(fxLayer);

    const fxCtl = document.createElement("div");
    fxCtl.id = "fxCtl";
    fxCtl.innerHTML = `
      <button id="btnSound" type="button">🔊 배경 음향 켜기</button>
      <button id="btnFx" type="button">👁 배경 연출 끄기</button>
    `;
    document.body.appendChild(fxCtl);

    let ctx = null,
      master = null,
      soundOn = false,
      fxOn = true,
      evTimer = null,
      nodes = {};

    function noiseBuffer() {
      const b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      return b;
    }

    function env(gain, t, a, d, peak) {
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(peak, t + a);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    }

    function buildAmbience() {
      master = ctx.createGain();
      master.gain.value = 0;
      master.connect(ctx.destination);

      if (genre === "공포") {
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 180;
        const g = ctx.createGain();
        g.gain.value = 0.28;
        [46, 49.3, 92.5].forEach((f, i) => {
          const o = ctx.createOscillator();
          o.type = i === 2 ? "triangle" : "sawtooth";
          o.frequency.value = f;
          const og = ctx.createGain();
          og.gain.value = i === 2 ? 0.25 : 0.5;
          o.connect(og);
          og.connect(lp);
          o.start();
        });
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 0.08;
        const lfoG = ctx.createGain();
        lfoG.gain.value = 70;
        lfo.connect(lfoG);
        lfoG.connect(lp.frequency);
        lfo.start();
        lp.connect(g);
        g.connect(master);

        const n = ctx.createBufferSource();
        n.buffer = noiseBuffer();
        n.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = 1400;
        bp.Q.value = 0.7;
        const ng = ctx.createGain();
        ng.gain.value = 0.05;
        n.connect(bp);
        bp.connect(ng);
        ng.connect(master);
        n.start();
        nodes.noiseBuf = n.buffer;
      } else if (genre === "드라마") {
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 650;
        const g = ctx.createGain();
        g.gain.value = 0.14;
        [130.81, 196.0, 246.94, 293.66].forEach((f, idx) => {
          const o = ctx.createOscillator();
          o.type = idx % 2 === 0 ? "sine" : "triangle";
          o.frequency.value = f;
          const og = ctx.createGain();
          og.gain.value = 0.25;
          o.connect(og);
          og.connect(lp);
          o.start();
        });
        lp.connect(g);
        g.connect(master);
      } else {
        // 추리
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 320;
        const g = ctx.createGain();
        g.gain.value = 0.16;
        [73.42, 110.0, 146.83].forEach((f, idx) => {
          const o = ctx.createOscillator();
          o.type = idx === 1 ? "sine" : "triangle";
          o.frequency.value = f;
          const og = ctx.createGain();
          og.gain.value = 0.3;
          o.connect(og);
          og.connect(lp);
          o.start();
        });
        lp.connect(g);
        g.connect(master);
      }
    }

    function playGenreCue() {
      if (!soundOn || !ctx) return;
      const t = ctx.currentTime;
      if (genre === "공포") {
        const o = ctx.createOscillator();
        o.type = "sine";
        o.frequency.setValueAtTime(72, t);
        o.frequency.exponentialRampToValueAtTime(36, t + 0.22);
        const g = ctx.createGain();
        env(g, t, 0.01, 0.26, 0.55);
        o.connect(g);
        g.connect(master);
        o.start(t);
        o.stop(t + 0.32);
      } else if (genre === "드라마") {
        const notes = [523.25, 659.25, 783.99];
        const f = notes[Math.floor(Math.random() * notes.length)];
        const o = ctx.createOscillator();
        o.type = "sine";
        o.frequency.setValueAtTime(f, t);
        const g = ctx.createGain();
        env(g, t, 0.05, 1.1, 0.14);
        o.connect(g);
        g.connect(master);
        o.start(t);
        o.stop(t + 1.2);
      } else {
        const o = ctx.createOscillator();
        o.type = "triangle";
        o.frequency.setValueAtTime(880, t);
        o.frequency.exponentialRampToValueAtTime(440, t + 0.08);
        const g = ctx.createGain();
        env(g, t, 0.005, 0.12, 0.14);
        o.connect(g);
        g.connect(master);
        o.start(t);
        o.stop(t + 0.15);
      }
    }

    function scheduleEvent() {
      if (!soundOn) return;
      playGenreCue();
      evTimer = setTimeout(scheduleEvent, 4500 + Math.random() * 6500);
    }

    function soundStart() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ctx = new AC();
        buildAmbience();
      }
      ctx.resume();
      soundOn = true;
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setTargetAtTime(0.5, ctx.currentTime, 0.5);
      clearTimeout(evTimer);
      evTimer = setTimeout(scheduleEvent, 1200);
      btnSound.textContent = "🔇 배경 음향 끄기";
    }

    function soundStop() {
      soundOn = false;
      clearTimeout(evTimer);
      if (ctx) master.gain.setTargetAtTime(0, ctx.currentTime, 0.2);
      btnSound.textContent = "🔊 배경 음향 켜기";
    }

    const eyes = document.getElementById("fxEyes");
    const ghost = document.getElementById("fxGhost");
    const flick = document.getElementById("fxFlicker");
    const canvas = document.getElementById("fxCanvas");
    const c2 = canvas.getContext("2d");
    let particles = [],
      W = 0,
      H = 0;

    function resize() {
      W = canvas.width = window.innerWidth;
      H = canvas.height = window.innerHeight;
    }
    window.addEventListener("resize", resize);
    resize();

    function spawnParticle() {
      if (genre === "공포") {
        particles.push({
          x: Math.random() * W,
          y: H + 10,
          vx: (Math.random() - 0.5) * 0.8,
          vy: -(0.6 + Math.random() * 1.5),
          r: 0.9 + Math.random() * 1.7,
          life: 1
        });
      } else if (genre === "드라마") {
        particles.push({
          x: Math.random() * W,
          y: Math.random() * H,
          vx: (Math.random() - 0.5) * 0.35,
          vy: -(0.2 + Math.random() * 0.5),
          r: 1.2 + Math.random() * 2.2,
          life: 1
        });
      } else {
        particles.push({
          x: Math.random() * W,
          y: Math.random() * H,
          vx: (Math.random() - 0.5) * 0.4,
          vy: (Math.random() - 0.5) * 0.4,
          r: 1 + Math.random() * 1.6,
          life: 1
        });
      }
    }

    function tick() {
      c2.clearRect(0, 0, W, H);
      if (fxOn && !reduce && particles.length < 48 && Math.random() < 0.32) {
        spawnParticle();
      }
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.life -= 0.004;
        if (p.life <= 0 || p.y < -15) {
          particles.splice(i, 1);
          continue;
        }
        c2.beginPath();
        if (genre === "공포") {
          c2.fillStyle = `rgba(255,${Math.floor(105 + 95 * p.life)},35,${p.life * 0.85})`;
        } else if (genre === "드라마") {
          c2.fillStyle = `rgba(147,197,253,${p.life * 0.45})`;
        } else {
          c2.fillStyle = `rgba(216,180,254,${p.life * 0.5})`;
        }
        c2.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        c2.fill();
      }
      requestAnimationFrame(tick);
    }
    tick();

    if (genre === "공포") {
      setInterval(() => {
        if (!fxOn || reduce || !eyes) return;
        eyes.style.left = 6 + Math.random() * 78 + "%";
        eyes.style.top = 12 + Math.random() * 68 + "%";
        eyes.style.opacity = ".85";
        setTimeout(() => {
          eyes.style.opacity = "0";
        }, 750);
      }, 14000);

      setInterval(() => {
        if (!fxOn || reduce || !ghost) return;
        ghost.style.opacity = ".45";
        setTimeout(() => {
          ghost.style.opacity = "0";
        }, 140);
      }, 36000);

      setInterval(() => {
        if (!fxOn || reduce || !flick) return;
        flick.style.background = "rgba(0,0,0,.32)";
        setTimeout(() => {
          flick.style.background = "rgba(0,0,0,0)";
        }, 80);
      }, 11000);
    }

    const btnSound = document.getElementById("btnSound");
    const btnFx = document.getElementById("btnFx");
    btnSound.addEventListener("click", () => {
      soundOn ? soundStop() : soundStart();
    });
    btnFx.addEventListener("click", () => {
      fxOn = !fxOn;
      fxLayer.style.display = fxOn ? "" : "none";
      btnFx.textContent = fxOn ? "👁 배경 연출 끄기" : "👁 배경 연출 켜기";
    });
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
      assignedEl.textContent = `내 배정 역할: ${roleLabel(state.myRoleIndex)}`;
    }
  }

  function updateRoomQr(code) {
    const qrBox = document.getElementById("roomQrBox");
    const qrImg = document.getElementById("roomQrImg");
    if (!qrImg || !qrBox) return;
    const url = new URL(window.location.href);
    url.searchParams.set("room", code);
    const inviteUrl = url.toString();
    qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&margin=4&data=${encodeURIComponent(inviteUrl)}`;
    qrImg.title = inviteUrl;
  }

  function applyQueryRoomCode() {
    try {
      const params = new URLSearchParams(window.location.search);
      const qRoom = (params.get("room") || "").trim();
      if (/^\d{4}$/.test(qRoom)) {
        const joinBox = document.getElementById("joinCodeBox");
        const joinInput = document.getElementById("joinCodeInput");
        const nameInput = document.getElementById("playerNameInput");
        if (joinBox) joinBox.classList.remove("hidden");
        if (joinInput) joinInput.value = qRoom;

        const tryInstantJoin = () => {
          const currentName = (nameInput && nameInput.value.trim()) || "";
          if (currentName && !state.roomCode && window.EscapeEngine) {
            window.EscapeEngine.joinRoom({
              silentMissingName: true,
              codeOverride: qRoom
            });
          }
        };

        if (nameInput && nameInput.value.trim()) {
          setTimeout(tryInstantJoin, 80);
        } else if (nameInput) {
          nameInput.focus();
          nameInput.addEventListener("change", tryInstantJoin);
          nameInput.addEventListener("blur", tryInstantJoin);
          nameInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") tryInstantJoin();
          });
        }
      }
    } catch (_) {}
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
    document
      .querySelectorAll("#puzzlePanel button, #puzzlePanel input")
      .forEach((el) => {
        el.disabled = disabled;
      });
  }

  function renderEvidenceMedia(step) {
    if (step.visual && Array.isArray(step.visual.items)) {
      const binaryRows = Array.isArray(step.visual.binaryRows)
        ? step.visual.binaryRows.map(([label, bits]) => `<div class="evidence-binary-row"><strong>${escapeTextForDisplay(label)}</strong><span class="evidence-bits" role="img" aria-label="${escapeTextForDisplay(label)}: ${escapeTextForDisplay(bits)}">${String(bits).split("").map((bit) => `<i class="${bit === "1" ? "is-on" : ""}"></i>`).join("")}</span></div>`).join("")
        : "";
      const colorBands = Array.isArray(step.visual.colorBands)
        ? `<div class="evidence-color-bands" role="img" aria-label="${step.visual.colorBands.map(([, , name]) => escapeTextForDisplay(name)).join(", ")}">${step.visual.colorBands.map(([label, color, name]) => `<div class="evidence-color-band"><span>${escapeTextForDisplay(label)}</span><i style="--band-color:${escapeTextForDisplay(color)}" aria-label="${escapeTextForDisplay(name)}"></i></div>`).join("")}</div>`
        : "";
      const mapRows = Array.isArray(step.visual.mapRows)
        ? `<div class="evidence-map" role="grid" aria-label="${escapeTextForDisplay(step.visual.title || "안내도")}">${step.visual.mapRows.map((row) => `<div class="evidence-map-row" style="grid-template-columns:repeat(${row.length},minmax(0,1fr))">${row.map((cell) => `<span role="gridcell" class="${cell === "★" ? "map-marked" : ""}">${escapeTextForDisplay(cell)}</span>`).join("")}</div>`).join("")}</div>`
        : "";
      const rows = step.visual.items.map((item, idx) => {
        const label = Array.isArray(item) ? item[0] : item.label;
        const value = Array.isArray(item) ? item[1] : item.value;
        return `<div class="evidence-row"><span class="evidence-index">${String(idx + 1).padStart(2, "0")}</span><strong>${escapeTextForDisplay(label)}</strong><span>${escapeTextForDisplay(value)}</span></div>`;
      }).join("");
      return `<figure class="evidence-visual"><figcaption>${escapeTextForDisplay(step.visual.title || "현장 증거")}</figcaption>${colorBands}${mapRows}${binaryRows}${rows}</figure>`;
    }
    if (Array.isArray(step.audioPattern)) {
      return `<div class="audio-evidence"><div><strong>◖ ${escapeTextForDisplay(step.audioLabel || "현장 녹음")}</strong><p>소리의 길이와 묶음 사이의 간격을 구분하세요.</p></div><button type="button" class="btn btn-outline btn-sm" onclick="EscapeEngine.playAudioClue()">▶ 녹음 재생</button></div>`;
    }
    return "";
  }

  function renderStep() {
    if (state.isFinished) return;
    state.isSubmitting = false;

    const step = data.steps[state.currentStep];
    document.getElementById("hudStepProgress").textContent = `${
      state.currentStep + 1
    } / ${data.steps.length} 단계`;

    const isSolo = state.mode === "solo";
    document.getElementById("roleGuideLabel").textContent = isSolo
      ? "📡 개인 모드 단말기 (P1~P5 모든 단서 시점 열람 가능)"
      : `🔒 팀 협업 단말기 (내 배정 역할 ${roleLabel(state.myRoleIndex)} 단서만 열람 가능)`;

    const switcher = document.getElementById("roleSwitcher");
    switcher.innerHTML = ROLE_TITLES.map((t, idx) => {
      const canView = isSolo || idx === state.myRoleIndex;
      const active = idx === state.myRoleIndex ? "active" : "";
      const lockedClass = canView ? "" : "locked";
      const label = canView
        ? escapeTextForDisplay(roleLabel(idx))
        : `🔒 P${idx + 1} (잠김)`;
      return `<button type="button" class="role-btn ${active} ${lockedClass}" ${
        canView ? "" : 'aria-disabled="true"'
      } onclick="EscapeEngine.switchRole(${idx})">${label}</button>`;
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
            .map(
              (k) =>
                `<button type="button" class="key-btn" onclick="EscapeEngine.pressKey('${k}')">${k}</button>`
            )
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
                `<button type="button" class="word-chip" data-idx="${i}" onclick="EscapeEngine.pickWord(this, '${String(
                  w
                ).replace(/'/g, "\'")}')">${escapeTextForDisplay(w)}</button>`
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
                `<button type="button" class="choice-item" id="opt_${idx}" onclick="EscapeEngine.pickChoice(${idx})">${
                  idx + 1
                }. ${escapeTextForDisplay(opt)}</button>`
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
                `<button type="button" class="switch-btn" id="sw_${i}" aria-pressed="false" onclick="EscapeEngine.toggleSwitch(${i})">스위치 ${
                  i + 1
                }<br/><span>OFF</span></button>`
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
      <div style="font-size:0.82rem; color:#38bdf8; font-weight:700; margin-bottom:4px;">STAGE ${
        state.currentStep + 1
      }</div>
      <h3 style="font-size:1.18rem; font-weight:800; margin-bottom:8px;">${escapeTextForDisplay(
        step.title
      )}</h3>
      <p style="color:#cbd5e1; font-size:0.93rem; margin-bottom:16px;">${escapeTextForDisplay(
        step.question
      )}</p>
      ${renderEvidenceMedia(step)}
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
    const viewIdx = state.myRoleIndex;
    const clueText = clues[viewIdx] || clues[0] || "팀원들과 단서를 공유하세요.";
    document.getElementById("clueRoleLabel").textContent = `${roleLabel(
      viewIdx
    )} 단서`;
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
    ctx.fillText(
      "손가락이나 마우스로 문질러 먼지를 닦아내세요",
      canvas.width / 2,
      canvas.height / 2 + 5
    );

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
    canvas.addEventListener("mousedown", (e) => {
      drawing = true;
      const p = getPos(e);
      scratch(p.x, p.y);
    });
    canvas.addEventListener("mousemove", (e) => {
      if (!drawing) return;
      const p = getPos(e);
      scratch(p.x, p.y);
    });
    window.addEventListener("mouseup", () => {
      drawing = false;
    });
    canvas.addEventListener(
      "touchstart",
      (e) => {
        drawing = true;
        const p = getPos(e);
        scratch(p.x, p.y);
      },
      { passive: true }
    );
    canvas.addEventListener(
      "touchmove",
      (e) => {
        if (!drawing) return;
        const p = getPos(e);
        scratch(p.x, p.y);
      },
      { passive: true }
    );
    canvas.addEventListener("touchend", () => {
      drawing = false;
    });
  }

  function showFeedback(msg, isSuccess) {
    const toast = document.getElementById("feedbackToast");
    if (!toast) return;
    toast.textContent = msg;
    toast.className =
      "feedback-toast " + (isSuccess ? "feedback-success" : "feedback-error");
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
    if (state.metaPollId) {
      clearInterval(state.metaPollId);
      state.metaPollId = null;
    }

    document.getElementById("playView").classList.add("hidden");
    document.getElementById("resultView").classList.remove("hidden");

    const totalSec = state.timeLimitSec;
    const elapsed = Math.max(1, totalSec - state.timeLeft);
    const elapsedStr = `${Math.floor(elapsed / 60)}분 ${elapsed % 60}초`;
    const bestBadgeEl = document.getElementById("resultBestBadge");
    bestBadgeEl.textContent = "";

    if (isSuccess) {
      document.getElementById("resultIcon").textContent = "🏆";
      document.getElementById("resultTitle").textContent = `[${data.title}] 탈출 성공!`;
      document.getElementById("resultDesc").textContent = `${
        state.nickname
      } 참가자(${
        state.mode === "team" ? "팀 코드: " + state.roomCode : "개인 기록전"
      })가 모든 관문을 통과했습니다.`;
      document.getElementById("resultRecord").textContent = `클리어 소요 시간: ${elapsedStr}`;

      if (state.mode === "solo") {
        const isNewBest = saveBestRecordIfFaster(data.id, elapsed, state.nickname);
        const best = getBestRecord(data.id);
        bestBadgeEl.textContent = isNewBest
          ? `🎉 새로운 개인 최단 기록 달성! (${formatTime(elapsed)})`
          : `🏅 역대 개인 최단 기록: ${formatTime(best.elapsedSec)} (${best.nickname})`;
      }
    } else {
      document.getElementById("resultIcon").textContent = "⏰";
      document.getElementById("resultTitle").textContent = "제한 시간 초과!";
      document.getElementById("resultDesc").textContent =
        "제한 시간 내에 모든 단계를 완료하지 못했습니다. 팀원과 단서를 다시 조합해보세요.";
      document.getElementById("resultRecord").textContent = `도달 단계: ${
        state.currentStep + 1
      } / ${data.steps.length} 단계`;
    }
  }

  window.EscapeEngine = {
    playAudioClue() {
      const step = data.steps[state.currentStep];
      if (!step || !Array.isArray(step.audioPattern)) return;
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) {
        showFeedback("이 브라우저에서는 오디오 재생을 지원하지 않습니다.", false);
        return;
      }
      const context = new AudioContextClass();
      const startAt = context.currentTime + 0.08;
      let cursor = startAt;
      const unit = 0.14;
      step.audioPattern.forEach((symbol) => {
        if (symbol === "/") {
          cursor += unit * 5;
          return;
        }
        if (symbol === " ") {
          cursor += unit * 2;
          return;
        }
        const duration = symbol === "-" ? unit * 3 : unit;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = 680;
        gain.gain.setValueAtTime(0.0001, cursor);
        gain.gain.linearRampToValueAtTime(0.11, cursor + 0.015);
        gain.gain.setValueAtTime(0.11, cursor + duration - 0.02);
        gain.gain.linearRampToValueAtTime(0.0001, cursor + duration);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(cursor);
        oscillator.stop(cursor + duration);
        cursor += duration + unit;
      });
      window.setTimeout(() => context.close(), Math.max(600, (cursor - startAt) * 1000 + 250));
    },
    selectMode(mode) {
      state.mode = mode;
      const nameInput = document.getElementById("playerNameInput");
      if (nameInput && nameInput.value.trim()) {
        state.nickname = nameInput.value.trim();
      }
      const isTeam = mode === "team";
      document.getElementById("tabTeam").classList.toggle("active", isTeam);
      document
        .getElementById("tabTeam")
        .setAttribute("aria-selected", String(isTeam));
      document.getElementById("tabSolo").classList.toggle("active", !isTeam);
      document
        .getElementById("tabSolo")
        .setAttribute("aria-selected", String(!isTeam));
      document
        .getElementById("teamSetupBox")
        .classList.toggle("hidden", !isTeam);
      if (!document.getElementById("playView").classList.contains("hidden")) {
        renderStep();
      }
    },
    createRoom() {
      const name = document.getElementById("playerNameInput").value.trim();
      if (!name) {
        alert("참가자 이름을 먼저 입력해주세요!");
        document.getElementById("playerNameInput").focus();
        return;
      }
      state.nickname = name;
      state.roomCode = generateRoomCode();
      state.players = [{ name }];
      state.myRoleIndex = 0;

      writeLocalRoom(state.roomCode, {
        code: state.roomCode,
        createdAt: Date.now(),
        players: state.players,
        started: false,
        startTimestamp: null
      });

      document.getElementById("joinCodeBox").classList.add("hidden");
      document.getElementById("waitingRoomBox").classList.remove("hidden");
      document.getElementById("displayRoomCode").textContent = state.roomCode;
      updateRoomQr(state.roomCode);
      renderSlots();
      setupSyncChannel(state.roomCode);
      if (state.firebaseUrl) dbAddPlayer(state.roomCode, name);
    },
    toggleJoinInput() {
      document.getElementById("joinCodeBox").classList.toggle("hidden");
    },
    async joinRoom(opts = {}) {
      const silentMissingName = Boolean(opts && opts.silentMissingName);
      const name = document.getElementById("playerNameInput").value.trim();
      if (!name) {
        if (!silentMissingName) {
          alert("참가자 이름을 먼저 입력해주세요!");
          document.getElementById("playerNameInput").focus();
        }
        return;
      }
      const rawCode =
        (opts && opts.codeOverride) ||
        document.getElementById("joinCodeInput").value.trim();
      const code = String(rawCode).trim();
      if (!/^\d{4}$/.test(code)) {
        if (!silentMissingName) {
          alert("숫자 4자리 초대 코드를 정확히 입력하세요.");
        }
        return;
      }

      const existingRoom = readLocalRoom(code);
      let roomPlayers =
        existingRoom && Array.isArray(existingRoom.players)
          ? [...existingRoom.players]
          : [];

      if (state.firebaseUrl) {
        const remote = await dbFetchPlayers(code);
        if (remote === null && !existingRoom) {
          alert(
            "방 정보를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요."
          );
          return;
        }
        if (remote && remote.length) {
          let list = remote;
          if (!list.some((p) => p.name === name)) {
            if (list.length >= 5) {
              alert("해당 팀은 이미 최대 인원(5명)이 가득 찼습니다.");
              return;
            }
            const key = await dbAddPlayer(code, name);
            const after = await dbFetchPlayers(code);
            if (after && after.length) list = after;
            if (list.findIndex((p) => p.name === name) >= 5) {
              await dbRemovePlayer(code, key);
              alert("해당 팀은 이미 최대 인원(5명)이 가득 찼습니다.");
              return;
            }
          }
          roomPlayers = list.slice(0, 5).map((p) => ({ name: p.name }));
        } else if (!existingRoom) {
          alert(
            "존재하지 않거나 만료된 방 코드입니다. 코드를 다시 확인해주세요."
          );
          return;
        }
      } else if (!existingRoom) {
        alert(
          "존재하지 않거나 만료된 방 코드입니다. 같은 브라우저에서 만든 방 코드만 입장할 수 있습니다."
        );
        return;
      }

      state.nickname = name;
      state.roomCode = code;

      const existingIdx = roomPlayers.findIndex((p) => p.name === name);
      if (existingIdx >= 0) {
        state.myRoleIndex = Math.min(4, existingIdx);
      } else {
        if (roomPlayers.length >= 5) {
          alert("해당 팀은 이미 최대 인원(5명)이 가득 찼습니다.");
          return;
        }
        roomPlayers.push({ name });
        state.myRoleIndex = Math.min(4, roomPlayers.length - 1);
      }

      state.players = roomPlayers;
      writeLocalRoom(code, {
        code,
        createdAt: existingRoom ? existingRoom.createdAt : Date.now(),
        players: state.players,
        started: existingRoom ? Boolean(existingRoom.started) : false,
        startTimestamp: existingRoom ? existingRoom.startTimestamp || null : null
      });

      const joinBoxEl = document.getElementById("joinCodeBox");
      if (joinBoxEl) joinBoxEl.classList.add("hidden");
      document.getElementById("waitingRoomBox").classList.remove("hidden");
      document.getElementById("displayRoomCode").textContent = state.roomCode;
      updateRoomQr(state.roomCode);
      renderSlots();
      setupSyncChannel(state.roomCode);
      await sendRemoteEvent({ type: "JOIN", name });

      const meta = await fetchRoomStartMeta(code);
      if (meta && meta.started) {
        beginPlaySession(meta.startTimestamp);
      }
    },
    addBotPlayer() {
      if (!state.roomCode) {
        alert("먼저 '새 팀 방 만들기'를 눌러 방 코드를 생성하세요.");
        return;
      }
      if (state.players.length >= 5) return;
      const botNames = ["김용접", "이전기", "박기계", "최조선"];
      const nextName =
        botNames[state.players.length - 1] ||
        "팀원" + (state.players.length + 1);
      state.players.push({ name: nextName });
      writeLocalRoom(state.roomCode, {
        code: state.roomCode,
        players: state.players
      });
      renderSlots();
      if (state.firebaseUrl) dbAddPlayer(state.roomCode, nextName);
    },
    async startGame() {
      if (state.isFinished || state.gameStarted) return;
      const nameInput = document.getElementById("playerNameInput").value.trim();
      if (!nameInput) {
        alert("참가자 이름을 먼저 입력해주세요!");
        document.getElementById("playerNameInput").focus();
        return;
      }
      state.nickname = nameInput;

      if (state.mode === "team" && !state.roomCode) {
        this.createRoom();
      }

      if (state.mode === "team" && state.roomCode) {
        const startTs = Date.now();
        await writeRoomStartMeta(state.roomCode, startTs);
        await sendRemoteEvent({
          type: "START_GAME",
          startTimestamp: startTs,
          by: state.nickname
        });
        beginPlaySession(startTs);
      } else {
        beginPlaySession(Date.now());
      }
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
      else if (k === "←")
        state.keypadInput = state.keypadInput.slice(0, -1);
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
      const chip = document.querySelector(
        `#wordBank .word-chip[data-idx="${removed.idx}"]`
      );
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
      btn.querySelector("span").textContent = state.switches[idx]
        ? "ON"
        : "OFF";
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
        isCorrect =
          userSentence.replace(/\s+/g, "") ===
          String(step.answer).replace(/\s+/g, "");
      } else if (step.type === "choice") {
        isCorrect = state.selectedChoice === step.answerIndex;
      } else if (step.type === "switches") {
        isCorrect =
          JSON.stringify(state.switches) === JSON.stringify(step.answer);
      } else if (step.type === "scratch") {
        const inputEl = document.getElementById("scratchAnswerInput");
        const val = inputEl ? inputEl.value.trim() : "";
        isCorrect =
          val.replace(/\s+/g, "").toUpperCase() ===
          String(step.answer).replace(/\s+/g, "").toUpperCase();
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
          `<button type="button" class="word-chip" onclick="EscapeEngine.removeWord(${idx})">${escapeTextForDisplay(
            item.word
          )} ✕</button>`
      )
      .join("");
  }

  document.addEventListener("DOMContentLoaded", () => {
    initLobbyUI();
    applyQueryRoomCode();
  });
})();
