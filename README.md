# 거제공고 온라인 방탈출 게임 v2.1

## Firebase DB 상시 연결 설정 방법
1. `js/firebase-config.js` 파일을 엽니다.
2. `defaultDatabaseUrl` 값에 본인의 Firebase Realtime Database URL(`https://...-default-rtdb.firebaseio.com`)을 입력하고 저장합니다.
3. 이후 모든 기기에서 URL을 매번 붙여넣지 않아도 자동으로 해당 DB를 사용해 팀 방 생성·입장·채팅·단계 동기화 및 개인 기록 저장이 동작합니다.
