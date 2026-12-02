/**
 * 거제공고 온라인 방탈출 공통 게임 엔진 (js/engine.js)
 * 각 games/*.html 파일에서 window.GAME_DATA 객체를 정의한 뒤 이 스크립트를 로드합니다.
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

  let state = {
    mode: "team", // 'team' | 'solo'
    roomCode: "",
    nickname: "",
    myRoleIndex: 0,
    players: [],
    currentStep: 0,
    timeLeft: (data.timeLimitMinutes || 20) * 60,
    timerId: null,
    keypadInput: "",
    selectedWords: [],
    selectedChoice: null,
    switches: [false, false, false, false],
    channel: null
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
    const m = String(Math.floor(sec / 60)).padStart(2, "0");
    const s = String(sec % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  function initLobbyUI() {
    const badgeClass =
      data.genre === "공포"
        ? "badge-horror"
        : data.genre === "드라마"
        ? "badge-drama"
        : "badge-mystery";

    const app = document.getElementById("gameApp");
    app.innerHTML = `
      <!-- 1단계: 방탈출 입구 및 참가자 등록 화면 -->
      <section id="entranceView">
        <div class="panel">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
            <span class="badge ${badgeClass}">${data.genre} 테마</span>
            <span style="font-size:0.85rem; color:#94a3b8;">난이도 ${data.difficulty} · 총 ${data.steps.length}단계 · ${data.timeLimitMinutes}분</span>
          </div>
          <h1 style="font-size:1.65rem; font-weight:900; margin-bottom:10px;">${data.title}</h1>
          <p style="color:#cbd5e1; font-size:0.95rem; background:#0f141f; padding:14px; border-radius:10px; border:1px solid #2a3447;">
            ${data.prologue}
          </p>
        </div>

        <div class="panel">
          <h2>참가자 등록 및 입장 방식</h2>
          <div class="input-group">
            <label for="playerNameInput">참가자 이름 (예: 2학년 1반 홍길동)</label>
            <input type="text" id="playerNameInput" class="text-input" placeholder="이름 또는 닉네임을 입력하세요" maxlength="16" />
          </div>

          <label style="display:block; font-size:0.85rem; color:#94a3b8; margin-bottom:6px; font-weight:600;">게임 모드 선택</label>
          <div class="mode-tabs">
            <div class="mode-tab active" id="tabTeam" onclick="EscapeEngine.selectMode('team')">
              <div style="font-weight:800; font-size:1rem;">👥 팀 대항전 (최대 5명)</div>
              <div style="font-size:0.78rem; color:#94a3b8; margin-top:4px;">역할별 단서를 모아 협업 탈출</div>
            </div>
            <div class="mode-tab" id="tabSolo" onclick="EscapeEngine.selectMode('solo')">
              <div style="font-weight:800; font-size:1rem;">⏱️ 개인 기록전 (1인)</div>
              <div style="font-size:0.78rem; color:#94a3b8; margin-top:4px;">혼자 모든 단서를 확인하며 최단 기록 도전</div>
            </div>
          </div>

          <!-- 팀 모드 설정 영역 -->
          <div id="teamSetupBox">
            <div style="display:flex; gap:8px; margin-bottom:12px;">
              <button type="button" class="btn btn-outline btn-full" onclick="EscapeEngine.createRoom()">새 팀 방 만들기</button>
              <button type="button" class="btn btn-outline btn-full" onclick="EscapeEngine.toggleJoinInput()">초대 코드로 입장</button>
            </div>

            <div id="joinCodeBox" class="input-group hidden">
              <label for="joinCodeInput">팀 방 코드 6자리 입력</label>
              <div style="display:flex; gap:8px;">
                <input type="text" id="joinCodeInput" class="text-input" placeholder="예: A7K9P2" maxlength="6" style="text-transform:uppercase;" />
                <button type="button" class="btn btn-primary" onclick="EscapeEngine.joinRoom()">참여</button>
              </div>
            </div>

            <div id="waitingRoomBox" class="hidden" style="background:#0f141f; padding:14px; border-radius:12px; border:1px solid #2a3447; margin-top:10px;">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <span style="font-size:0.85rem; color:#94a3b8;">팀 대기실 코드</span>
                <strong id="displayRoomCode" style="font-family:monospace; font-size:1.3rem; color:#38bdf8; letter-spacing:0.15em;">------</strong>
              </div>
              <div class="player-slots" id="playerSlots"></div>
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <button type="button" class="btn btn-outline btn-sm" onclick="EscapeEngine.addBotPlayer()">+ 가상 팀원 추가 (테스트용)</button>
                <span style="font-size:0.78rem; color:#94a3b8;">1~5명 준비 시 시작 가능</span>
              </div>
            </div>
          </div>

          <button type="button" class="btn btn-primary btn-full" style="margin-top:16px; font-size:1.05rem;" onclick="EscapeEngine.startGame()">
            방탈출 게임 시작하기
          </button>
        </div>
      </section>

      <!-- 2단계: 인게임 플레이 화면 -->
      <section id="playView" class="hidden">
        <div class="hud-bar">
          <div>
            <div style="font-size:0.75rem; color:#94a3b8;" id="hudRoomInfo">개인 기록전</div>
            <div style="font-weight:800; font-size:1rem;" id="hudStepProgress">1 / ${data.steps.length} 단계</div>
          </div>
          <div class="timer-box" id="hudTimer">20:00</div>
        </div>

        <!-- 팀원 시점 전환기 (단서 분배 확인용) -->
        <div class="panel" style="padding:14px;">
          <div style="font-size:0.8rem; color:#94a3b8; margin-bottom:6px; font-weight:700;">
            📡 내 단서 단말기 시점 (팀원들과 서로 다른 단서를 공유하세요)
          </div>
          <div class="role-switcher" id="roleSwitcher"></div>
          <div class="clue-card">
            <div class="clue-role-tag" id="clueRoleLabel">P1 단서</div>
            <div id="clueText" style="font-size:0.95rem; color:#f8fafc;"></div>
          </div>
        </div>

        <!-- 문제 및 정답 입력 패널 -->
        <div class="panel" id="puzzlePanel"></div>

        <!-- 팀 무전 채팅 -->
        <div class="panel" id="chatPanel" style="padding:14px;">
          <div style="font-size:0.85rem; font-weight:700; margin-bottom:6px;">📻 팀 실시간 무전 메모</div>
          <div class="chat-box" id="chatBox"></div>
          <div style="display:flex; gap:8px;">
            <input type="text" id="chatInput" class="text-input" placeholder="팀원에게 단서나 숫자 공유..." style="padding:9px 12px; font-size:0.9rem;" onkeypress="if(event.key==='Enter') EscapeEngine.sendChat()" />
            <button type="button" class="btn btn-outline btn-sm" onclick="EscapeEngine.sendChat()">전송</button>
          </div>
        </div>
      </section>

      <!-- 3단계: 탈출 성공 / 시간 초과 결과 화면 -->
      <section id="resultView" class="hidden">
        <div class="panel" style="text-align:center; padding:32px 20px;">
          <div id="resultIcon" style="font-size:3rem; margin-bottom:10px;">🎉</div>
          <h2 id="resultTitle" style="font-size:1.6rem; font-weight:900; margin-bottom:8px;">방탈출 성공!</h2>
          <p id="resultDesc" style="color:#94a3b8; margin-bottom:20px;"></p>
          <div style="background:#0f141f; padding:16px; border-radius:12px; border:1px solid #2a3447; margin-bottom:20px;">
            <div style="font-size:0.85rem; color:#94a3b8;">최종 기록</div>
            <div id="resultRecord" style="font-size:1.5rem; font-weight:900; color:#10b981; margin-top:4px;"></div>
          </div>
          <div style="display:flex; gap:10px; justify-content:center;">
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
        html += `<div class="slot-box filled"><strong>P${i + 1}</strong><br/>${p.name}</div>`;
      } else {
        html += `<div class="slot-box">P${i + 1}<br/><span style="color:#64748b;">대기중</span></div>`;
      }
    }
    container.innerHTML = html;
  }

  function setupSyncChannel(code) {
    if (state.channel) state.channel.close();
    if ("BroadcastChannel" in window) {
      state.channel = new BroadcastChannel("geoje_escape_" + data.id + "_" + code);
      state.channel.onmessage = (e) => {
        const msg = e.data;
        if (msg.type === "SYNC_STEP" && msg.step > state.currentStep) {
          state.currentStep = msg.step;
          addChatMessage("시스템", `${msg.by}님이 문제를 해결해 다음 단계로 이동했습니다!`);
          if (state.currentStep >= data.steps.length) {
            finishGame(true);
          } else {
            renderStep();
          }
        } else if (msg.type === "CHAT") {
          addChatMessage(msg.sender, msg.text);
        } else if (msg.type === "JOIN") {
          if (state.players.length < 5 && !state.players.some((p) => p.name === msg.name)) {
            state.players.push({ name: msg.name });
            renderSlots();
          }
        }
      };
    }
  }

  function addChatMessage(sender, text) {
    const box = document.getElementById("chatBox");
    if (!box) return;
    const div = document.createElement("div");
    div.className = "chat-msg";
    div.innerHTML = `<strong>[${sender}]</strong> ${text}`;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  function renderStep() {
    const step = data.steps[state.currentStep];
    document.getElementById("hudStepProgress").textContent = `${state.currentStep + 1} / ${data.steps.length} 단계`;

    // 역할 단서 버튼 렌더링
    const switcher = document.getElementById("roleSwitcher");
    switcher.innerHTML = ROLES.map((r, idx) => {
      const active = idx === state.myRoleIndex ? "active" : "";
      return `<button type="button" class="role-btn ${active}" onclick="EscapeEngine.switchRole(${idx})">${r}</button>`;
    }).join("");

    updateClueDisplay();

    // 퍼즐 패널 렌더링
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
        <button type="button" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">6자리 비밀번호 해제</button>
      `;
    } else if (step.type === "sentence") {
      const shuffled = [...step.words].sort(() => Math.random() - 0.5);
      interactiveHtml = `
        <div style="font-size:0.82rem; color:#94a3b8; margin-bottom:4px;">완성된 문장 (클릭 시 취소)</div>
        <div class="sentence-box" id="sentenceBox"></div>
        <div style="font-size:0.82rem; color:#94a3b8; margin-bottom:4px;">단어 조각 (순서대로 터치하세요)</div>
        <div class="word-bank" id="wordBank">
          ${shuffled
            .map(
              (w, i) =>
                `<span class="word-chip" data-idx="${i}" onclick="EscapeEngine.pickWord(this, '${w.replace(/'/g, "\'")}')">${w}</span>`
            )
            .join("")}
        </div>
        <button type="button" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">문장 제출하기</button>
      `;
    } else if (step.type === "choice") {
      interactiveHtml = `
        <div class="choice-list">
          ${step.options
            .map(
              (opt, idx) =>
                `<button type="button" class="choice-item" id="opt_${idx}" onclick="EscapeEngine.pickChoice(${idx})">${idx + 1}. ${opt}</button>`
            )
            .join("")}
        </div>
        <button type="button" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">최종 추리 지목하기</button>
      `;
    } else if (step.type === "switches") {
      interactiveHtml = `
        <div class="switch-row">
          ${[0, 1, 2, 3]
            .map(
              (i) =>
                `<button type="button" class="switch-btn" id="sw_${i}" onclick="EscapeEngine.toggleSwitch(${i})">차단기 ${i + 1}<br/><span>OFF</span></button>`
            )
            .join("")}
        </div>
        <button type="button" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">회로 전원 인가</button>
      `;
    } else if (step.type === "scratch") {
      interactiveHtml = `
        <div class="scratch-wrap">
          <div class="scratch-secret">${step.hiddenHint}</div>
          <canvas id="scratchCanvas" width="360" height="130"></canvas>
        </div>
        <div class="input-group" style="margin-top:10px;">
          <input type="text" id="scratchAnswerInput" class="text-input" placeholder="닦아낸 단서와 팀원 힌트를 조합한 정답 입력" />
        </div>
        <button type="button" class="btn btn-primary btn-full" onclick="EscapeEngine.checkAnswer()">정답 확인</button>
      `;
    }

    panel.innerHTML = `
      <div style="font-size:0.82rem; color:#38bdf8; font-weight:700; margin-bottom:4px;">STAGE ${state.currentStep + 1}</div>
      <h3 style="font-size:1.2rem; font-weight:800; margin-bottom:8px;">${step.title}</h3>
      <p style="color:#cbd5e1; font-size:0.93rem; margin-bottom:16px;">${step.question}</p>
      ${interactiveHtml}
      <div id="feedbackToast" class="feedback-toast"></div>
    `;

    if (step.type === "scratch") {
      initScratchCanvas();
    }
  }

  function updateClueDisplay() {
    const step = data.steps[state.currentStep];
    const clues = step.clues || [];
    const clueText = clues[state.myRoleIndex] || clues[0] || "주변의 단서를 자세히 살펴보세요.";
    document.getElementById("clueRoleLabel").textContent = `${ROLES[state.myRoleIndex]} 전용 단서`;
    document.getElementById("clueText").textContent = clueText;
  }

  function initScratchCanvas() {
    const canvas = document.getElementById("scratchCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#475569";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "bold 15px sans-serif";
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
    toast.textContent = msg;
    toast.className = "feedback-toast " + (isSuccess ? "feedback-success" : "feedback-error");
    toast.style.display = "block";
  }

  function finishGame(isSuccess) {
    clearInterval(state.timerId);
    document.getElementById("playView").classList.add("hidden");
    document.getElementById("resultView").classList.remove("hidden");

    const totalSec = (data.timeLimitMinutes || 20) * 60;
    const elapsed = totalSec - state.timeLeft;
    const elapsedStr = `${Math.floor(elapsed / 60)}분 ${elapsed % 60}초`;

    if (isSuccess) {
      document.getElementById("resultIcon").textContent = "🏆";
      document.getElementById("resultTitle").textContent = `[${data.title}] 탈출 성공!`;
      document.getElementById("resultDesc").textContent = `${state.nickname} 참가자(${state.mode === "team" ? "팀 코드: " + state.roomCode : "개인 기록전"})가 모든 관문을 통과했습니다.`;
      document.getElementById("resultRecord").textContent = `클리어 소요 시간: ${elapsedStr}`;
    } else {
      document.getElementById("resultIcon").textContent = "⏰";
      document.getElementById("resultTitle").textContent = "제한 시간 초과!";
      document.getElementById("resultDesc").textContent = "아쉽게도 20분 내에 탈출하지 못했습니다. 팀원들과 역할을 재정비해 다시 도전해보세요.";
      document.getElementById("resultRecord").textContent = `도달 단계: ${state.currentStep + 1} / ${data.steps.length} 단계`;
    }
  }

  window.EscapeEngine = {
    selectMode(mode) {
      state.mode = mode;
      document.getElementById("tabTeam").classList.toggle("active", mode === "team");
      document.getElementById("tabSolo").classList.toggle("active", mode === "solo");
      document.getElementById("teamSetupBox").classList.toggle("hidden", mode === "solo");
    },
    createRoom() {
      const name = document.getElementById("playerNameInput").value.trim() || "거제공고생";
      state.nickname = name;
      state.roomCode = generateRoomCode();
      state.players = [{ name }];
      state.myRoleIndex = 0;
      document.getElementById("joinCodeBox").classList.add("hidden");
      document.getElementById("waitingRoomBox").classList.remove("hidden");
      document.getElementById("displayRoomCode").textContent = state.roomCode;
      renderSlots();
      setupSyncChannel(state.roomCode);
    },
    toggleJoinInput() {
      document.getElementById("joinCodeBox").classList.toggle("hidden");
    },
    joinRoom() {
      const name = document.getElementById("playerNameInput").value.trim() || "팀원";
      const code = document.getElementById("joinCodeInput").value.trim().toUpperCase();
      if (code.length < 4) {
        alert("초대 코드 6자리를 정확히 입력하세요.");
        return;
      }
      state.nickname = name;
      state.roomCode = code;
      state.players = [{ name: "방장" }, { name }];
      state.myRoleIndex = 1;
      document.getElementById("waitingRoomBox").classList.remove("hidden");
      document.getElementById("displayRoomCode").textContent = state.roomCode;
      renderSlots();
      setupSyncChannel(state.roomCode);
      if (state.channel) state.channel.postMessage({ type: "JOIN", name });
    },
    addBotPlayer() {
      if (state.players.length >= 5) return;
      const botNames = ["김용접", "이전기", "박기계", "최조선"];
      const nextName = botNames[state.players.length - 1] || "팀원" + (state.players.length + 1);
      state.players.push({ name: nextName });
      renderSlots();
    },
    startGame() {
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

      document.getElementById("entranceView").classList.add("hidden");
      document.getElementById("playView").classList.remove("hidden");

      document.getElementById("hudRoomInfo").textContent =
        state.mode === "team"
          ? `팀전 [${state.roomCode}] · ${state.nickname}`
          : `개인 기록전 · ${state.nickname}`;

      addChatMessage("시스템", `[${data.title}] 작전이 시작되었습니다. P1~P5 단서를 조합하세요!`);
      renderStep();

      state.timerId = setInterval(() => {
        state.timeLeft--;
        document.getElementById("hudTimer").textContent = formatTime(state.timeLeft);
        if (state.timeLeft <= 0) {
          finishGame(false);
        }
      }, 1000);
    },
    switchRole(idx) {
      state.myRoleIndex = idx;
      const btns = document.querySelectorAll(".role-btn");
      btns.forEach((b, i) => b.classList.toggle("active", i === idx));
      updateClueDisplay();
    },
    pressKey(k) {
      if (k === "C") state.keypadInput = "";
      else if (k === "←") state.keypadInput = state.keypadInput.slice(0, -1);
      else if (state.keypadInput.length < 6) state.keypadInput += k;

      const padded = state.keypadInput.padEnd(6, "-");
      document.getElementById("keypadDisplay").textContent = padded;
    },
    pickWord(el, word) {
      if (el.classList.contains("used")) return;
      el.classList.add("used");
      el.style.opacity = "0.35";
      state.selectedWords.push({ word, idx: el.dataset.idx });
      renderSentenceBox();
    },
    removeWord(pos) {
      const removed = state.selectedWords.splice(pos, 1)[0];
      const chip = document.querySelector(`#wordBank .word-chip[data-idx="${removed.idx}"]`);
      if (chip) {
        chip.classList.remove("used");
        chip.style.opacity = "1";
      }
      renderSentenceBox();
    },
    pickChoice(idx) {
      state.selectedChoice = idx;
      document.querySelectorAll(".choice-item").forEach((el, i) => {
        el.classList.toggle("selected", i === idx);
      });
    },
    toggleSwitch(idx) {
      state.switches[idx] = !state.switches[idx];
      const btn = document.getElementById(`sw_${idx}`);
      btn.classList.toggle("on", state.switches[idx]);
      btn.querySelector("span").textContent = state.switches[idx] ? "ON" : "OFF";
    },
    sendChat() {
      const input = document.getElementById("chatInput");
      const text = input.value.trim();
      if (!text) return;
      addChatMessage(state.nickname, text);
      if (state.channel) {
        state.channel.postMessage({ type: "CHAT", sender: state.nickname, text });
      }
      input.value = "";
    },
    checkAnswer() {
      const step = data.steps[state.currentStep];
      let isCorrect = false;

      if (step.type === "keypad") {
        isCorrect = state.keypadInput === String(step.answer);
      } else if (step.type === "sentence") {
        const userSentence = state.selectedWords.map((w) => w.word).join(" ");
        isCorrect = userSentence.replace(/\s+/g, "") === step.answer.replace(/\s+/g, "");
      } else if (step.type === "choice") {
        isCorrect = state.selectedChoice === step.answerIndex;
      } else if (step.type === "switches") {
        isCorrect = JSON.stringify(state.switches) === JSON.stringify(step.answer);
      } else if (step.type === "scratch") {
        const val = document.getElementById("scratchAnswerInput").value.trim();
        isCorrect = val.replace(/\s+/g, "").toUpperCase() === String(step.answer).replace(/\s+/g, "").toUpperCase();
      }

      if (isCorrect) {
        showFeedback("정답입니다! 잠금장치가 해제됩니다.", true);
        addChatMessage("시스템", `STAGE ${state.currentStep + 1} 해결 성공!`);
        setTimeout(() => {
          state.currentStep++;
          if (state.channel) {
            state.channel.postMessage({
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
        showFeedback("오답입니다! P1~P5 팀원의 단서를 다시 조합해보세요.", false);
      }
    }
  };

  function renderSentenceBox() {
    const box = document.getElementById("sentenceBox");
    box.innerHTML = state.selectedWords
      .map(
        (item, idx) =>
          `<span class="word-chip" onclick="EscapeEngine.removeWord(${idx})">${item.word} ✕</span>`
      )
      .join("");
  }

  document.addEventListener("DOMContentLoaded", initLobbyUI);
})();
