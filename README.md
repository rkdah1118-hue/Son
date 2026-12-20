# 🎙️ Emma 영어전화 — 실시간 음성 통화 웹앱

초1 아이가 원어민 친구 **Emma**와 전화 통화하듯 주고받는 **마이크 중심(핸즈프리)** 영어 전화 웹앱입니다.
GitHub Pages(`https://`)에 올려 안드로이드 Chrome에서 열고 **홈 화면에 추가**해 앱처럼 쓸 수 있습니다.

- Emma의 인사·질문·반응은 원어민 녹음 클립(`./q_*.mp3`, `./r_*.mp3` 52개)으로 들려줍니다.
- Emma가 말을 마치면 **마이크(`SpeechRecognition`, `lang = 'en-US'`)가 저절로 켜지고**, 아이가 영어로 말하는 동안 실시간 자막(`interimResults`)이 화면에 보입니다.
- 말이 끝나면 Emma가 **반응 클립 + 다음 질문 클립**을 이어 말하고 다시 마이크가 켜지는 **전화 주고받기 루프**가 반복됩니다.
- 35가지 일상 주제 중 매번 7~8개를 랜덤 편성하고, 최근 14개 주제(`emmaCallRecentTopics_v1`)는 다음 통화에서 피합니다.
- 단답형을 넘어 완전한 문장·이유(`because`)·상상(`If...`)·과거/미래 표현을 끌어내는 질문과 한 단계 높은 추천 대답 힌트(칩)를 제공합니다.
- 추천 대답 칩은 **말하기 힌트(보조)**로만 남기고, 키보드 입력창은 기본 화면에서 숨겼습니다(통화 중 헤더의 작은 ⌨️ 버튼으로만 열림).

## 파일 구성

```
english-call-live/
├── index.html             # 앱 화면 (manifest·아이콘 연결, 큰 🎤 버튼 · 파형)
├── styles.css             # 반응형 + 듣는 중(listening) 상태 · 마이크 펄스/파형 애니메이션
├── app.js                 # 통화 흐름, SpeechRecognition 자동 듣기, 35주제 대화 엔진, 클립 재생
├── manifest.webmanifest   # 홈 화면 추가용 PWA 매니페스트 (name: "Emma 영어전화", standalone)
├── icons/
│   ├── icon.svg
│   ├── icon-192.png
│   ├── icon-512.png
│   ├── icon-maskable-512.png
│   └── apple-touch-icon.png
├── q_*.mp3 (40개)         # Emma 인사·질문 클립 (q_<stepId>.mp3, q_chaeni_start*.mp3, q_start_other, q_greeting)
├── r_*.mp3 (12개)         # Emma 반응 클립 (r_happy, r_yummy, r_fun, r_cute, r_gentle, r_bye, r_weather, r_friend, r_sweet, r_wow, r_cool, r_dream)
└── README.md
```

- 모든 자원은 **상대 경로(`./...`)**만 사용하므로 GitHub Pages 하위 경로(`https://<user>.github.io/<repo-name>/`)에서도 음성·아이콘·manifest가 깨지지 않습니다.
- 외부 CDN·폰트·라이브러리 없음. (브라우저 음성 인식 자체는 Chrome의 인터넷 연결을 사용합니다.)

## GitHub Pages에 올리기

`english-call-live/` 폴더의 파일을 저장소 루트(또는 `docs/` 등 Pages 소스 폴더)에 그대로 올리고 Pages를 활성화하면 됩니다.
예: `https://<user>.github.io/<repo>/index.html`

휴대폰 Chrome에서 주소를 연 뒤 **⋮ 메뉴 → 홈 화면에 추가(또는 앱 설치)**를 누르면
이름 **“Emma 영어전화”**, 독립 화면(`display: standalone`)으로 열립니다.

## 사용 방법

1. **📞 전화 걸기**를 누릅니다. (이 탭에서 `<audio>` unlock + 마이크 권한 요청 `getUserMedia({audio:true})`이 함께 진행됩니다. “허용”을 눌러 주세요.)
2. 연결되면 Emma가 인사 + 첫 질문을 말합니다.
3. 말이 끝나면 상태 표시가 **“듣고 있어요… 영어로 말해 보세요!”**로 바뀌고 마이크가 자동으로 켜집니다. 영어로 말하면 자막이 실시간으로 올라갑니다.
4. 말이 끝나면 Emma가 **반응 + 다음 질문**을 말한 뒤 다시 마이크가 켜집니다. 통화는 7~8개 주제를 지나 `day_end` 질문과 작별 인사로 자연스럽게 끝납니다.
5. 빨간 버튼으로 언제든 끊을 수 있고, 끝나면 통화 시간과 주고받은 횟수를 보여 줍니다.

### 화면의 버튼

| 버튼 | 기능 |
| --- | --- |
| 큰 **🎤 말하기 / 듣는 중…** 버튼 | 대기 중일 때: 한 번 탭해 바로 듣기 시작. 듣는 중일 때: 탭하면 말을 끝내고 지금까지 알아들은 내용을 전송. Emma가 말하는 동안에는 비활성 표시. |
| 🔁 다시 듣기 | Emma의 마지막 문장을 다시 들려주고 다시 마이크를 켭니다. |
| 한 | 영어 문장 아래 한국어 뜻 힌트 보기/숨기기. |
| 작은 ⌨️ (헤더, 통화 중에만) | 소리가 어려운 곳에서 쓰는 보조 직접 입력창을 엽니다. |
| ⚙️ 설정 | Emma 목소리(클립을 못 읽을 때의 SpeechSynthesis 보조), 말하기 속도, 한국어 힌트, 저장된 이름. |
| 📞 끊기 | 통화 종료. |

### 자동 듣기가 막히거나 못 들었을 때

- 안드로이드 Chrome 정책·무음 타임아웃 등으로 자동 시작이 막히면 상태 문구와 토스트가 **큰 🎤 버튼을 한 번 누르라고** 안내합니다. 버튼이 파랗게 펄스하며 기다리고, 한 번 탭하면 바로 다시 들을 수 있습니다.
- 듣는 중에 아무 말이 없으면(약 13초) “잘 못 들었어요! 🎤 버튼을 눌러 다시 말해볼까요?”로 돌아갑니다.
- 마이크 권한을 거부했거나 음성 인식을 지원하지 않는 브라우저에서는 자동 듣기를 건너뛰고, **추천 대답(힌트) 칩**으로 대화를 이어갈 수 있습니다.
- 음성 인식에는 인터넷 연결이 필요합니다(Chrome 음성 인식 서버). 연결이 없으면 추천 대답 칩·직접 입력으로 계속할 수 있습니다.

## 저장 값 (localStorage)

| 키 | 내용 |
| --- | --- |
| `emmaCallChildName_v1` | 아이가 말한 이름 (기본 `채니`) |
| `emmaCallRecentTopics_v1` | 최근 14개 주제 id 목록 (JSON 배열, 최신순). 다음 통화에서 회피 |
| `emmaCallLastGreeting_v1` | 직전 통화의 첫 인사 클립 파일명 (연속 중복 방지) |
| `emmaCallRate_v1` | 말하기 속도 (기본 `0.88`) |
| `emmaCallVoice_v1` | 선택한 Emma 목소리 URI |
| `emmaCallShowKo_v1` | 한국어 뜻 힌트 표시 여부 (`1`/`0`) |

## 검증

`english-call-live-test/run_tests.py` (QuickJS + DOM/타이머/오디오/SpeechRecognition 스텁 하네스)로 검증합니다.

```bash
python3 english-call-live-test/run_tests.py
```

검증 항목(요약):

- 정적 검사: 52개 `.mp3`(기존 34개는 원본과 바이트 동일), 아이콘·manifest·상대 경로, `index.html`이 참조하는 파일, `app.js`가 참조하는 클립·id, manifest `name = 채니 영어전화` / `display = standalone` / 192·512·maskable 아이콘, 초기 화면에서 입력창 숨김 등
- 35가지 주제 랜덤 큐: 연속 통화에서 매번 7~8개 주제 + `day_end` 마무리, 최근 14개 주제와 겹침 0, 34개 주제 모두 등장, 채니 인사 3종 연속 중복 없음
- SpeechRecognition 상태 전이: 전화 걸기(`getUserMedia` 호출) → Emma 클립 재생(speaking) → 클립 종료 후 **자동 listening** → interim 자막 실시간 표시 → final → 반응 `r_*.mp3` + 질문 `q_*.mp3` 재생 → **다시 자동 listening**
- 예외 흐름: `no-speech` → 🎤 탭 재시도, 듣는 중 탭으로 말 끝내기(interim 전송), 자동 start 차단(throw / `not-allowed`) → 탭 유도 후 자동 듣기 복귀, `getUserMedia` 거부 → 칩으로 진행, SR 미지원 브라우저, `onstart` 지연 가드(1.5초), 무음 워치독(13초), 듣는 중 전화 끊기, 이름 없는 첫 통화(`q_greeting.mp3`) → 이름 저장 → `q_start_other.mp3`
