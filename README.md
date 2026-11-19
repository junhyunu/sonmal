# 손말

웹캠으로 한국수어를 하면 AI가 알아듣고 글과 수어로 대답하는 웹 서비스입니다.

## 구조

| 파일 | 역할 |
|---|---|
| `index.html`, `styles.css` | 화면 |
| `app.js` | 카메라, 실시간 인식, 연습 모드, 채팅 |
| `recognizer.js` | 손 좌표를 정규화하고 DTW로 단어를 찾는 인식 엔진 |
| `player.js` | 손 뼈대 애니메이션 (예시 동작, 수어 답변) |
| `data/signs.json` | 한국수어사전 영상 12개에서 뽑은 손·몸 좌표 (영상 자체는 포함하지 않음) |
| `data/extra-samples.json` | 직접 녹화해 보강한 동작 (처음엔 비어 있음) |
| `models/*.task` | MediaPipe 손·자세 인식 모델 |
| `api/chat.js` | Claude API를 부르는 Vercel 서버 함수 |
| `dev-server.mjs` | 로컬 개발 서버 |

영상은 브라우저 안에서만 처리하고, 서버에는 알아들은 단어만 보냅니다.

## 로컬 실행

```bash
npm install
PORT=5173 npm run dev        # http://localhost:5173
```

- `ANTHROPIC_API_KEY`가 있으면 Claude API로, 없으면 PC에 설치된 Claude Code(`claude -p`)로 답합니다.

## 배포 (Vercel)

1. https://console.anthropic.com 에서 API 키를 만듭니다.
2. 이 폴더에서 `npx vercel` 실행 후 안내에 따라 프로젝트를 만듭니다.
3. Vercel 프로젝트 설정 → Environment Variables에 `ANTHROPIC_API_KEY`를 넣습니다.
4. `npx vercel --prod`로 배포하면 https 주소가 나오고, 누구나 카메라를 켜고 쓸 수 있습니다.

## 인식 보강하기

1. 단어 카드 → "카메라로 따라 하기"로 연습합니다.
2. 잘 안 맞는 단어는 "이 동작으로 기억하기"를 눌러 저장합니다 (브라우저에 저장).
3. 화면 맨 아래 "내 동작 내보내기"로 받은 `extra-samples.json`을 `data/`에 덮어쓰고 다시 배포하면 모든 사용자에게 적용됩니다.

## 출처

수어 동작: 국립국어원 한국수어사전 (https://sldict.korean.go.kr). 공개 배포 전에 사전의 저작권 정책을 확인하세요.
