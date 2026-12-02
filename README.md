# 거제공고 온라인 방탈출 게임 (모듈형 멀티 파일 구조)

## 1. 폴더 및 파일 구조
- `index.html` : 10개 테마를 장르별로 확인하고 선택하는 메인 로비 페이지
- `css/common.css` : 전체 페이지 공통 다크 UI 스타일시트
- `js/engine.js` : 팀 입장 코드, 5인 협업 단서 분배, 20분 타이머, 5가지 퍼즐 공통 엔진
- `games/` : 테마별 독립 HTML 파일 (문제 수정 시 해당 파일만 열어서 수정)
  - `01-dormitory.html` : 거제공고 기숙사 (공포)
  - `02-welding-hell.html` : 무한지옥 용접실 (공포)
  - `03-electric-torture.html` : 여기가 전기과 고문실 (공포)
  - `04-admission.html` : 입학은 공고 (드라마)
  - `05-craftsman.html` : 기능사 취득 (드라마)
  - `06-welder-tomorrow.html` : 내일은 용접공 (드라마)
  - `07-employment.html` : 취업은 공고 (드라마)
  - `08-kepco.html` : 니가 한전에 간다고? (추리)
  - `09-samsung.html` : 미쳤어?! 삼성전자 (추리)
  - `10-shipyard.html` : 거제 조선소의 비밀 설계도 (추리)

## 2. GitHub Pages 업로드 방법
1. 압축을 푼 뒤 `index.html`, `css/`, `js/`, `games/` 폴더 전체를 GitHub 저장소 최상위(root) 경로에 업로드합니다.
2. 저장소의 **Settings > Pages**에서 **Branch**를 `main` / `/ (root)`로 선택하고 **Save**를 누릅니다.
3. 1~2분 후 `https://hijaebong-alt.github.io/escape-game/` 주소로 접속합니다.

## 3. 문제 및 정답 수정 방법
각 `games/*.html` 파일을 메모장이나 VS Code로 열면 하단에 `window.GAME_DATA = { ... }` 부분이 있습니다.
- `title`, `prologue`, `timeLimitMinutes` 값을 바꾸면 제목과 제한시간이 즉시 바뀝니다.
- `steps` 배열 안의 `question`, `clues`(P1~P5 단서), `answer`만 수정하면 엔진 코드(`js/engine.js`)를 건드리지 않고도 문제를 쉽게 바꿀 수 있습니다.
