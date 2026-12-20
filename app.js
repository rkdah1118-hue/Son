/* ==========================================================================
   Emma와 영어 전화 — app.js (실시간 음성 통화 웹앱 · english-call-live)
   - 마이크(SpeechRecognition, en-US) 중심의 핸즈프리 전화 주고받기 루프
     · Emma 녹음 클립이 끝나면 자동으로 마이크가 켜지고 → 말하는 동안 자막(interim)
       → 말이 끝나면 Emma 반응 + 다음 질문 클립 → 다시 마이크가 켜지는 반복
   - 원어민 녹음 클립(./q_*.mp3 / ./r_*.mp3) 재생 + SpeechSynthesis 보조
   - 35가지 일상 주제 중 매번 7~8개를 랜덤 편성(최근 14개 주제 회피)
   - 추천 대답 칩은 힌트(보조)로만 유지. 키보드 입력은 통화 중 작은 ⌨️ 버튼으로 선택
   - 외부 네트워크 요청 없음(브라우저 음성 인식 제외). 모든 대화는 기기 안에서 처리
   ========================================================================== */

(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   *  상수 / 저장 키
   * ------------------------------------------------------------------ */

  var RATE_KEY = 'emmaCallRate_v1';
  var VOICE_KEY = 'emmaCallVoice_v1';
  var SHOW_KO_KEY = 'emmaCallShowKo_v1';
  var NAME_KEY = 'emmaCallChildName_v1';
  var RECENT_TOPICS_KEY = 'emmaCallRecentTopics_v1';
  var RECENT_TOPICS_LIMIT = 14;
  var LAST_GREETING_KEY = 'emmaCallLastGreeting_v1';
  /* 모든 음성 클립은 상대 경로(./)로 불러 GitHub Pages 하위 경로(/repo-name/)에서도 깨지지 않는다. */
  var AUDIO_BASE = './';
  var DEFAULT_SETTINGS = {
    rate: 0.88,
    voiceURI: '',
    showKo: true
  };

  var synth = (typeof window !== 'undefined' && window.speechSynthesis) || null;
  var SpeechRecognitionImpl =
    (typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)) || null;

  function clipUrl(name) {
    return AUDIO_BASE + name;
  }

  /* ------------------------------------------------------------------ *
   *  작은 도우미들
   * ------------------------------------------------------------------ */

  function $(sel) {
    return document.querySelector(sel);
  }

  function titleCase(str) {
    return String(str || '')
      .split(' ')
      .map(function (w) {
        return w ? w.charAt(0).toUpperCase() + w.slice(1) : w;
      })
      .join(' ');
  }

  function article(word) {
    var w = String(word || '').toLowerCase();
    if (/^(uni|use|eu|one)/.test(w)) return 'a';
    return /^[aeiou]/.test(w) ? 'an' : 'a';
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function safeGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (_) {
      return false;
    }
  }

  function safeRemove(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (_) {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------------ *
   *  설정 / 상태
   * ------------------------------------------------------------------ */

  function loadSettings() {
    var rateRaw = safeGet(RATE_KEY);
    var rate = rateRaw === null ? DEFAULT_SETTINGS.rate : Number(rateRaw);
    if (!isFinite(rate)) rate = DEFAULT_SETTINGS.rate;
    var voiceRaw = safeGet(VOICE_KEY);
    var showKoRaw = safeGet(SHOW_KO_KEY);
    return {
      rate: Math.min(1.2, Math.max(0.6, Math.round(rate * 100) / 100)),
      voiceURI: voiceRaw === null ? DEFAULT_SETTINGS.voiceURI : String(voiceRaw),
      showKo: showKoRaw === null ? DEFAULT_SETTINGS.showKo : showKoRaw === '1'
    };
  }

  function saveRate() {
    safeSet(RATE_KEY, String(settings.rate));
  }

  function saveVoice() {
    safeSet(VOICE_KEY, settings.voiceURI || '');
  }

  function saveShowKo() {
    safeSet(SHOW_KO_KEY, settings.showKo ? '1' : '0');
  }

  function loadChildName() {
    var n = safeGet(NAME_KEY);
    if (n === null) {
      safeSet(NAME_KEY, '채니');
      return '채니';
    }
    return n ? String(n).slice(0, 20) : '';
  }

  function saveChildName(name) {
    safeSet(NAME_KEY, name);
  }

  var settings = loadSettings();

  var state = {
    inCall: false,
    phase: 'idle',
    stepId: null,
    childName: loadChildName(),
    startedAt: 0,
    timerId: null,
    dialTimer: null,
    turns: 0,
    lastEmma: null,
    lastClips: null,
    statusOverride: '',
    inputOpen: false,
    turnSeq: 0,
    callQueue: [],
    askedTopics: [],
    lastAskedTopics: [],
    lastGreetingClip: '',
    /* 실시간 음성 통화 상태 */
    listening: false,
    micBlocked: false,
    micPermissionAsked: false,
    micPermissionGranted: false,
    autoListenPaused: false,
    lastInterim: '',
    lastInputSource: ''
  };

  var els = {};

  function cacheEls() {
    els.app = $('#app');
    els.callTimer = $('#callTimer');
    els.settingsBtn = $('#settingsBtn');
    els.statusText = $('#statusText');
    els.stage = $('#stage');
    els.avatarWrap = $('#avatarWrap');
    els.childBubble = $('#childBubble');
    els.childLabel = $('#childLabel');
    els.childText = $('#childText');
    els.emmaCard = $('#emmaCard');
    els.repeatBtn = $('#repeatBtn');
    els.emmaEn = $('#emmaEn');
    els.emmaKo = $('#emmaKo');
    els.chipsHead = $('#chipsHead');
    els.chipsTitle = $('#chipsTitle');
    els.chips = $('#chips');
    els.replyPanel = $('#replyPanel');
    els.inputRow = $('#inputRow');
    els.textForm = $('#textForm');
    els.textInput = $('#textInput');
    els.sendBtn = $('#sendBtn');
    els.callControls = $('#callControls');
    els.kbBtn = $('#kbBtn');
    els.kbBtnText = els.kbBtn ? els.kbBtn.querySelector('span') : null;
    els.koBtn = $('#koBtn');
    els.hangupBtn = $('#hangupBtn');
    els.micBtn = $('#micBtn');
    els.micLabel = $('#micLabel');
    els.micWave = $('#micWave');
    els.idleControls = $('#idleControls');
    els.callBtn = $('#callBtn');
    els.callBtnLabel = $('#callBtnLabel');
    els.settingsModal = $('#settingsModal');
    els.closeSettingsBtn = $('#closeSettingsBtn');
    els.voiceSelect = $('#voiceSelect');
    els.rateRange = $('#rateRange');
    els.rateValue = $('#rateValue');
    els.presetBtns = Array.prototype.slice.call(document.querySelectorAll('.preset-btn'));
    els.showKoToggle = $('#showKoToggle');
    els.clearNameBtn = $('#clearNameBtn');
    els.savedNameText = $('#savedNameText');
    els.previewVoiceBtn = $('#previewVoiceBtn');
    els.doneSettingsBtn = $('#doneSettingsBtn');
    els.toast = $('#toast');
  }

  /* ------------------------------------------------------------------ *
   *  대화 사전 (아이 눈높이 일상생활 어휘)
   * ------------------------------------------------------------------ */

  var FOODS = {
    pizza: { emoji: '🍕', ko: '피자' },
    chicken: { emoji: '🍗', ko: '치킨' },
    'fried chicken': { emoji: '🍗', ko: '치킨' },
    hamburger: { emoji: '🍔', ko: '햄버거' },
    burger: { emoji: '🍔', ko: '햄버거' },
    'hot dog': { emoji: '🌭', ko: '핫도그' },
    hotdog: { emoji: '🌭', ko: '핫도그' },
    'ice cream': { emoji: '🍦', ko: '아이스크림' },
    icecream: { emoji: '🍦', ko: '아이스크림' },
    cake: { emoji: '🍰', ko: '케이크' },
    cookie: { emoji: '🍪', ko: '쿠키' },
    chocolate: { emoji: '🍫', ko: '초콜릿' },
    candy: { emoji: '🍬', ko: '사탕' },
    bread: { emoji: '🍞', ko: '빵' },
    toast: { emoji: '🍞', ko: '토스트' },
    egg: { emoji: '🥚', ko: '달걀' },
    milk: { emoji: '🥛', ko: '우유' },
    cereal: { emoji: '🥣', ko: '시리얼' },
    rice: { emoji: '🍚', ko: '밥' },
    soup: { emoji: '🍲', ko: '국' },
    noodle: { emoji: '🍜', ko: '국수' },
    ramen: { emoji: '🍜', ko: '라면' },
    tteokbokki: { emoji: '🌶️', ko: '떡볶이' },
    kimbap: { emoji: '🍙', ko: '김밥' },
    sushi: { emoji: '🍣', ko: '초밥' },
    sandwich: { emoji: '🥪', ko: '샌드위치' },
    fries: { emoji: '🍟', ko: '감자튀김' },
    'french fries': { emoji: '🍟', ko: '감자튀김' },
    pasta: { emoji: '🍝', ko: '파스타' },
    spaghetti: { emoji: '🍝', ko: '스파게티' },
    donut: { emoji: '🍩', ko: '도넛' },
    doughnut: { emoji: '🍩', ko: '도넛' },
    popcorn: { emoji: '🍿', ko: '팝콘' },
    yogurt: { emoji: '🥛', ko: '요거트' },
    cheese: { emoji: '🧀', ko: '치즈' },
    pancake: { emoji: '🥞', ko: '팬케이크' },
    apple: { emoji: '🍎', ko: '사과' },
    banana: { emoji: '🍌', ko: '바나나' },
    grape: { emoji: '🍇', ko: '포도' },
    strawberry: { emoji: '🍓', ko: '딸기' },
    watermelon: { emoji: '🍉', ko: '수박' },
    orange: { emoji: '🍊', ko: '오렌지' },
    mango: { emoji: '🥭', ko: '망고' },
    peach: { emoji: '🍑', ko: '복숭아' },
    pear: { emoji: '🍐', ko: '배' },
    cherry: { emoji: '🍒', ko: '체리' },
    fruit: { emoji: '🍎', ko: '과일' },
    juice: { emoji: '🧃', ko: '주스' },
    water: { emoji: '💧', ko: '물' },
    chips: { emoji: '🍟', ko: '감자칩' },
    chip: { emoji: '🍟', ko: '감자칩' },
    cracker: { emoji: '🍘', ko: '크래커' },
    crackers: { emoji: '🍘', ko: '크래커' },
    snack: { emoji: '🍿', ko: '간식' },
    'rice cake': { emoji: '🍡', ko: '떡' },
    tteok: { emoji: '🍡', ko: '떡' },
    dumpling: { emoji: '🥟', ko: '만두' },
    dumplings: { emoji: '🥟', ko: '만두' },
    curry: { emoji: '🍛', ko: '카레' },
    'fried rice': { emoji: '🍚', ko: '볶음밥' },
    steak: { emoji: '🥩', ko: '스테이크' },
    meat: { emoji: '🥩', ko: '고기' },
    fish: { emoji: '🐟', ko: '생선' },
    'fish bread': { emoji: '🐟', ko: '붕어빵' },
    waffle: { emoji: '🧇', ko: '와플' },
    pudding: { emoji: '🍮', ko: '푸딩' },
    jelly: { emoji: '🍧', ko: '젤리' },
    gummy: { emoji: '🍬', ko: '젤리' },
    'sweet potato': { emoji: '🍠', ko: '고구마' },
    corn: { emoji: '🌽', ko: '옥수수' }
  };

  var ANIMALS = {
    dog: { emoji: '🐶', ko: '강아지' },
    puppy: { emoji: '🐶', ko: '강아지' },
    cat: { emoji: '🐱', ko: '고양이' },
    kitten: { emoji: '🐱', ko: '고양이' },
    kitty: { emoji: '🐱', ko: '고양이' },
    rabbit: { emoji: '🐰', ko: '토끼' },
    bunny: { emoji: '🐰', ko: '토끼' },
    hamster: { emoji: '🐹', ko: '햄스터' },
    bird: { emoji: '🐦', ko: '새' },
    parrot: { emoji: '🦜', ko: '앵무새' },
    chick: { emoji: '🐤', ko: '병아리' },
    duck: { emoji: '🦆', ko: '오리' },
    chicken: { emoji: '🐔', ko: '닭' },
    fish: { emoji: '🐟', ko: '물고기' },
    goldfish: { emoji: '🐠', ko: '금붕어' },
    turtle: { emoji: '🐢', ko: '거북이' },
    dinosaur: { emoji: '🦖', ko: '공룡' },
    dino: { emoji: '🦖', ko: '공룡' },
    lion: { emoji: '🦁', ko: '사자' },
    tiger: { emoji: '🐯', ko: '호랑이' },
    elephant: { emoji: '🐘', ko: '코끼리' },
    monkey: { emoji: '🐵', ko: '원숭이' },
    panda: { emoji: '🐼', ko: '판다' },
    bear: { emoji: '🐻', ko: '곰' },
    koala: { emoji: '🐨', ko: '코알라' },
    penguin: { emoji: '🐧', ko: '펭귄' },
    dolphin: { emoji: '🐬', ko: '돌고래' },
    whale: { emoji: '🐳', ko: '고래' },
    shark: { emoji: '🦈', ko: '상어' },
    horse: { emoji: '🐴', ko: '말' },
    cow: { emoji: '🐮', ko: '소' },
    pig: { emoji: '🐷', ko: '돼지' },
    sheep: { emoji: '🐑', ko: '양' },
    frog: { emoji: '🐸', ko: '개구리' },
    snake: { emoji: '🐍', ko: '뱀' },
    unicorn: { emoji: '🦄', ko: '유니콘' },
    dragon: { emoji: '🐉', ko: '용' },
    fox: { emoji: '🦊', ko: '여우' },
    wolf: { emoji: '🐺', ko: '늑대' },
    owl: { emoji: '🦉', ko: '부엉이' },
    bee: { emoji: '🐝', ko: '꿀벌' },
    butterfly: { emoji: '🦋', ko: '나비' },
    ladybug: { emoji: '🐞', ko: '무당벌레' },
    ant: { emoji: '🐜', ko: '개미' },
    spider: { emoji: '🕷️', ko: '거미' },
    mouse: { emoji: '🐭', ko: '쥐' },
    squirrel: { emoji: '🐿️', ko: '다람쥐' },
    crocodile: { emoji: '🐊', ko: '악어' },
    alligator: { emoji: '🐊', ko: '악어' },
    giraffe: { emoji: '🦒', ko: '기린' },
    zebra: { emoji: '🦓', ko: '얼룩말' },
    kangaroo: { emoji: '🦘', ko: '캥거루' },
    hedgehog: { emoji: '🦔', ko: '고슴도치' },
    octopus: { emoji: '🐙', ko: '문어' },
    crab: { emoji: '🦀', ko: '게' },
    snail: { emoji: '🐌', ko: '달팽이' }
  };

  var COLORS = {
    red: { emoji: '❤️', ko: '빨간색' },
    blue: { emoji: '💙', ko: '파란색' },
    yellow: { emoji: '💛', ko: '노란색' },
    green: { emoji: '💚', ko: '초록색' },
    pink: { emoji: '💗', ko: '분홍색' },
    purple: { emoji: '💜', ko: '보라색' },
    orange: { emoji: '🧡', ko: '주황색' },
    black: { emoji: '🖤', ko: '검은색' },
    white: { emoji: '🤍', ko: '흰색' },
    brown: { emoji: '🤎', ko: '갈색' },
    rainbow: { emoji: '🌈', ko: '무지개색' },
    gold: { emoji: '✨', ko: '금색' },
    silver: { emoji: '🩶', ko: '은색' },
    'sky blue': { emoji: '🩵', ko: '하늘색' },
    'light blue': { emoji: '🩵', ko: '하늘색' },
    navy: { emoji: '💙', ko: '남색' },
    gray: { emoji: '🩶', ko: '회색' },
    grey: { emoji: '🩶', ko: '회색' }
  };

  var PLAYS = {
    soccer: { emoji: '⚽', ko: '축구' },
    football: { emoji: '⚽', ko: '축구' },
    basketball: { emoji: '🏀', ko: '농구' },
    baseball: { emoji: '⚾', ko: '야구' },
    badminton: { emoji: '🏸', ko: '배드민턴' },
    tennis: { emoji: '🎾', ko: '테니스' },
    bike: { emoji: '🚲', ko: '자전거' },
    bicycle: { emoji: '🚲', ko: '자전거' },
    biking: { emoji: '🚲', ko: '자전거' },
    lego: { emoji: '🧱', ko: '레고' },
    legos: { emoji: '🧱', ko: '레고' },
    block: { emoji: '🧱', ko: '블록' },
    blocks: { emoji: '🧱', ko: '블록' },
    puzzle: { emoji: '🧩', ko: '퍼즐' },
    drawing: { emoji: '🎨', ko: '그림 그리기' },
    draw: { emoji: '🎨', ko: '그림 그리기' },
    painting: { emoji: '🎨', ko: '그림 그리기' },
    coloring: { emoji: '🖍️', ko: '색칠하기' },
    art: { emoji: '🎨', ko: '미술' },
    reading: { emoji: '📚', ko: '책 읽기' },
    read: { emoji: '📚', ko: '책 읽기' },
    book: { emoji: '📚', ko: '책 읽기' },
    game: { emoji: '🎮', ko: '게임' },
    'video game': { emoji: '🎮', ko: '게임' },
    'hide and seek': { emoji: '🙈', ko: '숨바꼭질' },
    'hide-and-seek': { emoji: '🙈', ko: '숨바꼭질' },
    tag: { emoji: '🏃', ko: '술래잡기' },
    catch: { emoji: '⚾', ko: '공 던지고 받기' },
    swimming: { emoji: '🏊', ko: '수영' },
    swim: { emoji: '🏊', ko: '수영' },
    dance: { emoji: '💃', ko: '춤추기' },
    dancing: { emoji: '💃', ko: '춤추기' },
    singing: { emoji: '🎤', ko: '노래 부르기' },
    sing: { emoji: '🎤', ko: '노래 부르기' },
    piano: { emoji: '🎹', ko: '피아노' },
    violin: { emoji: '🎻', ko: '바이올린' },
    taekwondo: { emoji: '🥋', ko: '태권도' },
    skating: { emoji: '⛸️', ko: '스케이트' },
    playground: { emoji: '🛝', ko: '놀이터' },
    swing: { emoji: '🛝', ko: '그네' },
    slide: { emoji: '🛝', ko: '미끄럼틀' },
    trampoline: { emoji: '🤸', ko: '트램펄린' },
    'jump rope': { emoji: '🪢', ko: '줄넘기' },
    cooking: { emoji: '🍳', ko: '요리' },
    baking: { emoji: '🧁', ko: '베이킹' },
    robot: { emoji: '🤖', ko: '로봇 놀이' },
    doll: { emoji: '🎎', ko: '인형 놀이' },
    car: { emoji: '🚗', ko: '자동차 놀이' },
    marble: { emoji: '🔵', ko: '구슬치기' },
    marbles: { emoji: '🔵', ko: '구슬치기' }
  };

  var WEATHERS = {
    sunny: { emoji: '☀️', ko: '맑아' },
    sun: { emoji: '☀️', ko: '맑아' },
    sunshine: { emoji: '☀️', ko: '맑아' },
    rainy: { emoji: '🌧️', ko: '비 와' },
    rain: { emoji: '🌧️', ko: '비 와' },
    raining: { emoji: '🌧️', ko: '비 와' },
    cloudy: { emoji: '☁️', ko: '흐려' },
    cloud: { emoji: '☁️', ko: '흐려' },
    clouds: { emoji: '☁️', ko: '흐려' },
    snowy: { emoji: '❄️', ko: '눈 와' },
    snow: { emoji: '❄️', ko: '눈 와' },
    snowing: { emoji: '❄️', ko: '눈 와' },
    windy: { emoji: '🌬️', ko: '바람 불어' },
    wind: { emoji: '🌬️', ko: '바람 불어' },
    hot: { emoji: '🥵', ko: '더워' },
    cold: { emoji: '🥶', ko: '추워' },
    cool: { emoji: '😎', ko: '시원해' },
    warm: { emoji: '🌤️', ko: '따뜻해' },
    foggy: { emoji: '🌫️', ko: '안개가 꼈어' },
    fog: { emoji: '🌫️', ko: '안개가 꼈어' },
    stormy: { emoji: '⛈️', ko: '폭풍이 불어' },
    storm: { emoji: '⛈️', ko: '폭풍이 불어' },
    thunder: { emoji: '⛈️', ko: '천둥이 쳐' },
    rainbow: { emoji: '🌈', ko: '무지개가 떴어' }
  };

  var SUBJECTS = {
    art: { emoji: '🎨', ko: '미술' },
    drawing: { emoji: '🎨', ko: '미술' },
    painting: { emoji: '🎨', ko: '미술' },
    music: { emoji: '🎵', ko: '음악' },
    singing: { emoji: '🎵', ko: '음악' },
    'p.e.': { emoji: '⚽', ko: '체육' },
    pe: { emoji: '⚽', ko: '체육' },
    gym: { emoji: '⚽', ko: '체육' },
    swimming: { emoji: '🏊', ko: '수영' },
    math: { emoji: '🔢', ko: '수학' },
    english: { emoji: '🔤', ko: '영어' },
    korean: { emoji: '📖', ko: '국어' },
    science: { emoji: '🔬', ko: '과학' },
    computer: { emoji: '💻', ko: '컴퓨터' },
    coding: { emoji: '💻', ko: '코딩' },
    reading: { emoji: '📚', ko: '독서' },
    writing: { emoji: '✏️', ko: '쓰기' }
  };

  var TOYS = {
    lego: { emoji: '🧱', ko: '레고' },
    legos: { emoji: '🧱', ko: '레고' },
    block: { emoji: '🧱', ko: '블록' },
    blocks: { emoji: '🧱', ko: '블록' },
    doll: { emoji: '🎎', ko: '인형' },
    dolls: { emoji: '🎎', ko: '인형' },
    robot: { emoji: '🤖', ko: '로봇' },
    robots: { emoji: '🤖', ko: '로봇' },
    'teddy bear': { emoji: '🧸', ko: '곰인형' },
    teddy: { emoji: '🧸', ko: '곰인형' },
    bear: { emoji: '🧸', ko: '곰인형' },
    'stuffed animal': { emoji: '🧸', ko: '봉제인형' },
    plush: { emoji: '🧸', ko: '봉제인형' },
    car: { emoji: '🚗', ko: '자동차' },
    cars: { emoji: '🚗', ko: '자동차' },
    'toy car': { emoji: '🚗', ko: '자동차' },
    train: { emoji: '🚂', ko: '기차' },
    puzzle: { emoji: '🧩', ko: '퍼즐' },
    puzzles: { emoji: '🧩', ko: '퍼즐' },
    ball: { emoji: '⚽', ko: '공' },
    dinosaur: { emoji: '🦖', ko: '공룡' },
    dino: { emoji: '🦖', ko: '공룡' },
    kite: { emoji: '🪁', ko: '연' },
    plane: { emoji: '✈️', ko: '비행기' },
    airplane: { emoji: '✈️', ko: '비행기' },
    slime: { emoji: '🟢', ko: '슬라임' },
    marbles: { emoji: '🔵', ko: '구슬' },
    marble: { emoji: '🔵', ko: '구슬' },
    cards: { emoji: '🃏', ko: '카드' },
    card: { emoji: '🃏', ko: '카드' },
    top: { emoji: '🌀', ko: '팽이' },
    beyblade: { emoji: '🌀', ko: '팽이' }
  };

  var DRINKS = {
    water: { emoji: '💧', ko: '물' },
    milk: { emoji: '🥛', ko: '우유' },
    'chocolate milk': { emoji: '🍫', ko: '초코우유' },
    'banana milk': { emoji: '🍌', ko: '바나나우유' },
    'strawberry milk': { emoji: '🍓', ko: '딸기우유' },
    juice: { emoji: '🧃', ko: '주스' },
    'orange juice': { emoji: '🍊', ko: '오렌지주스' },
    'apple juice': { emoji: '🍎', ko: '사과주스' },
    'grape juice': { emoji: '🍇', ko: '포도주스' },
    'hot chocolate': { emoji: '🍫', ko: '핫초코' },
    cocoa: { emoji: '🍫', ko: '코코아' },
    tea: { emoji: '🍵', ko: '차' },
    'green tea': { emoji: '🍵', ko: '녹차' },
    soda: { emoji: '🥤', ko: '사이다' },
    coke: { emoji: '🥤', ko: '콜라' },
    cola: { emoji: '🥤', ko: '콜라' },
    'soft drink': { emoji: '🥤', ko: '탄산음료' },
    smoothie: { emoji: '🥤', ko: '스무디' },
    yogurt: { emoji: '🥛', ko: '요거트' },
    'yogurt drink': { emoji: '🥛', ko: '요구르트' },
    shake: { emoji: '🥤', ko: '셰이크' },
    milkshake: { emoji: '🥤', ko: '밀크셰이크' }
  };

  var FRUITS = {
    apple: { emoji: '🍎', ko: '사과' },
    banana: { emoji: '🍌', ko: '바나나' },
    grape: { emoji: '🍇', ko: '포도' },
    grapes: { emoji: '🍇', ko: '포도' },
    strawberry: { emoji: '🍓', ko: '딸기' },
    strawberries: { emoji: '🍓', ko: '딸기' },
    watermelon: { emoji: '🍉', ko: '수박' },
    orange: { emoji: '🍊', ko: '오렌지' },
    tangerine: { emoji: '🍊', ko: '귤' },
    mandarin: { emoji: '🍊', ko: '귤' },
    mango: { emoji: '🥭', ko: '망고' },
    peach: { emoji: '🍑', ko: '복숭아' },
    pear: { emoji: '🍐', ko: '배' },
    cherry: { emoji: '🍒', ko: '체리' },
    cherries: { emoji: '🍒', ko: '체리' },
    kiwi: { emoji: '🥝', ko: '키위' },
    pineapple: { emoji: '🍍', ko: '파인애플' },
    melon: { emoji: '🍈', ko: '멜론' },
    blueberry: { emoji: '🫐', ko: '블루베리' },
    blueberries: { emoji: '🫐', ko: '블루베리' },
    lemon: { emoji: '🍋', ko: '레몬' },
    plum: { emoji: '🍑', ko: '자두' },
    fig: { emoji: '🍈', ko: '무화과' },
    persimmon: { emoji: '🍊', ko: '감' },
    fruit: { emoji: '🍎', ko: '과일' }
  };

  var CARTOONS = {
    pokemon: { emoji: '⚡', ko: '포켓몬' },
    pororo: { emoji: '🐧', ko: '뽀로로' },
    frozen: { emoji: '❄️', ko: '겨울왕국' },
    elsa: { emoji: '❄️', ko: '엘사' },
    anna: { emoji: '❄️', ko: '안나' },
    'spider-man': { emoji: '🕷️', ko: '스파이더맨' },
    spiderman: { emoji: '🕷️', ko: '스파이더맨' },
    'spider man': { emoji: '🕷️', ko: '스파이더맨' },
    'peppa pig': { emoji: '🐷', ko: '페파피그' },
    peppa: { emoji: '🐷', ko: '페파피그' },
    bluey: { emoji: '🐶', ko: '블루이' },
    'paw patrol': { emoji: '🐾', ko: '펫트롤' },
    'mickey mouse': { emoji: '🐭', ko: '미키마우스' },
    mickey: { emoji: '🐭', ko: '미키마우스' },
    'tom and jerry': { emoji: '🐱', ko: '톰과 제리' },
    'detective conan': { emoji: '🕵️', ko: '명탐정 코난' },
    conan: { emoji: '🕵️', ko: '명탐정 코난' },
    'crayon shinchan': { emoji: '😆', ko: '짱구' },
    shinchan: { emoji: '😆', ko: '짱구' },
    minion: { emoji: '😆', ko: '미니언' },
    minions: { emoji: '😆', ko: '미니언' },
    'iron man': { emoji: '🦾', ko: '아이언맨' },
    ironman: { emoji: '🦾', ko: '아이언맨' },
    totoro: { emoji: '🌳', ko: '토토로' },
    'dragon ball': { emoji: '🐉', ko: '드래곤볼' },
    sonic: { emoji: '💨', ko: '소닉' },
    'super mario': { emoji: '🍄', ko: '마리오' },
    mario: { emoji: '🍄', ko: '마리오' },
    cocomelon: { emoji: '🍉', ko: '코코멜론' },
    'baby shark': { emoji: '🦈', ko: '아기상어' },
    'frozen 2': { emoji: '❄️', ko: '겨울왕국 2' }
  };

  function dictWordPattern(key) {
    var esc = escapeRegExp(key);
    var alt = '';
    if (/y$/i.test(key)) {
      alt = '|' + escapeRegExp(key.slice(0, -1)) + 'ies';
    }
    return '(?:' + esc + '(?:s|es)?' + alt + ')';
  }

  function compileDict(dict) {
    var keys = Object.keys(dict).sort(function (a, b) {
      return b.length - a.length;
    });
    return keys.map(function (key) {
      var re = new RegExp('(^|[^a-z])' + dictWordPattern(key) + '(?=$|[^a-z])', 'i');
      return { key: key, re: re, emoji: dict[key].emoji, ko: dict[key].ko };
    });
  }

  var FOOD_LIST = compileDict(FOODS);
  var ANIMAL_LIST = compileDict(ANIMALS);
  var COLOR_LIST = compileDict(COLORS);
  var PLAY_LIST = compileDict(PLAYS);
  var WEATHER_LIST = compileDict(WEATHERS);
  var SUBJECT_LIST = compileDict(SUBJECTS);
  var TOY_LIST = compileDict(TOYS);
  var DRINK_LIST = compileDict(DRINKS);
  var FRUIT_LIST = compileDict(FRUITS);
  var CARTOON_LIST = compileDict(CARTOONS);

  function findInDict(text, list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].re.test(text)) return list[i];
    }
    return null;
  }

  var NAME_STOPWORDS = {};
  (
    'i am a an the my name is it its this that and from to of in on at yes no yeah nope ok okay good great fine ' +
    'happy sad tired sleepy hungry angry sick bad very not so boy girl six seven eight five four three two one ' +
    'nine ten eleven twelve years year old korean korea english american student school first grade ' +
    'really just too also but or with for have has had was were are be been do does did can will ' +
    'hello hi hey bye goodbye goodnight morning afternoon evening night thank thanks please sorry excuse ' +
    'what who how why where when huh hmm um uh eh ah oh wow cool nice sweet cute fun love like'
  )
    .split(' ')
    .forEach(function (w) {
      NAME_STOPWORDS[w] = true;
    });

  var FOCUS_STOP = {};
  (
    'a an the my your his her its our their i me you he she it we they am is are was were be been being ' +
    'like likes love loves enjoy enjoys play plays playing want wants have has had really very so too also ' +
    'and or but with to of in on at for from it its this that these those favorite colour color thing things ' +
    'some any much many lot lots of is am just now today okay ok yes no not ' +
    'wearing wear dressed put on'
  )
    .split(' ')
    .forEach(function (w) {
      FOCUS_STOP[w] = true;
    });

  /* ------------------------------------------------------------------ *
   *  이름/핵심어 추출
   * ------------------------------------------------------------------ */

  function extractName(text) {
    var cleaned = String(text || '')
      .replace(/[^a-zA-Z\s']/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (!cleaned) return null;

    var prefixes = [
      /\bmy name is\b/,
      /\bmy name's\b/,
      /\bname is\b/,
      /\bname's\b/,
      /\bi am called\b/,
      /\bcall me\b/,
      /\bthis is\b/,
      /\bi'm\b/,
      /\bi am\b/
    ];

    for (var i = 0; i < prefixes.length; i++) {
      var m = cleaned.match(prefixes[i]);
      if (m) {
        var rest = cleaned.slice(m.index + m[0].length).trim().split(' ').filter(Boolean);
        var picked = [];
        for (var j = 0; j < rest.length; j++) {
          var w = rest[j];
          if (w.length < 2 || w.length > 12) break;
          if (NAME_STOPWORDS[w] || NAME_STOPWORDS[w.replace(/'s$/, '')]) break;
          if (!/^[a-z][a-z'-]*$/.test(w)) break;
          picked.push(w);
          if (picked.length >= 2) break;
        }
        if (picked.length) return titleCase(picked.join(' '));
      }
    }

    var words = cleaned.split(' ').filter(Boolean);
    if (words.length === 1) {
      var only = words[0];
      if (only.length >= 2 && only.length <= 12 && !NAME_STOPWORDS[only] && /^[a-z][a-z'-]*$/.test(only)) {
        return titleCase(only);
      }
    }
    return null;
  }

  function extractFocus(text) {
    var t = String(text || '')
      .toLowerCase()
      .replace(/[^a-z\s'-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!t) return '';
    var prefixes = [
      /^i(?:'m| am)\s+/,
      /^i (?:really )?(?:like|love|enjoy|want|have|play with|play)\s+/,
      /^my favorite (?:\w+ )?(?:is|are)\s+/,
      /^my fav (?:\w+ )?(?:is|are)\s+/,
      /^it'?s\s+/,
      /^it is\s+/,
      /^i think\s+/,
      /^(?:a|an|the|some)\s+/,
      /^(?:well|um|uh|hmm|maybe)\s+/
    ];
    var changed = true;
    var guard = 0;
    while (changed && guard < 6) {
      changed = false;
      guard++;
      for (var i = 0; i < prefixes.length; i++) {
        var next = t.replace(prefixes[i], '');
        if (next !== t) {
          t = next.trim();
          changed = true;
        }
      }
    }
    var words = t
      .split(' ')
      .filter(function (w) {
        return w && !FOCUS_STOP[w] && w.length >= 2;
      });
    if (!words.length) return '';
    var joined = words.slice(0, 2).join(' ');
    if (joined.length > 20) return '';
    return joined;
  }

  function extractBestFriend(text) {
    var cleaned = String(text || '')
      .replace(/[^a-zA-Z\s']/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (!cleaned) return '';
    var firstName = cleaned.match(/^([a-z][a-z'-]{1,13})\s+(?:is|'s)\s+my\s+(?:best\s+)?friend\b/);
    if (firstName && !NAME_STOPWORDS[firstName[1]]) return titleCase(firstName[1]);
    var m = cleaned.match(/\b(?:best friend(?:'s| is| name is)?|friend(?:'s| is)?|with)\s+(.+)$/);
    if (m) {
      var words = m[1]
        .split(' ')
        .filter(Boolean)
        .filter(function (w) {
          return w.length >= 2 && w.length <= 14 && !NAME_STOPWORDS[w] && /^[a-z][a-z'-]*$/.test(w);
        });
      if (words.length) return titleCase(words.slice(0, 2).join(' '));
    }
    var only = cleaned.split(' ').filter(Boolean);
    if (
      only.length === 1 &&
      only[0].length >= 2 &&
      only[0].length <= 14 &&
      !NAME_STOPWORDS[only[0]] &&
      /^[a-z][a-z'-]*$/.test(only[0])
    ) {
      return titleCase(only[0]);
    }
    return '';
  }

  /* ------------------------------------------------------------------ *
   *  로컬 대화 엔진 (멀티턴)
   * ------------------------------------------------------------------ */

  var pickCounters = {};
  function pick(key, arr) {
    var i = (pickCounters[key] || 0) % arr.length;
    pickCounters[key] = i + 1;
    return arr[i];
  }

  /* 대화 응답(다음 주제는 connectCall에서 만든 state.callQueue가 결정) */
  function reply(en, ko) {
    return { reaction: en, reactionKo: ko };
  }

  function line(en, ko) {
    return { en: en, ko: ko };
  }

  var GOODBYE_RE = /\b(bye|bye-bye|goodbye|good-bye|see you|see ya|gotta go|have to go|i go now)\b/i;
  var LOVE_RE = /\b(i love you|love you|i like you)\b/i;
  var ASK_AGAIN_RE = /\b(again|repeat|say that again|pardon|sorry|i don'?t know|i don'?t understand|i dont know|no idea|dunno)\b/i;
  var THANKS_RE = /\b(thank you|thanks|thank u)\b/i;

  function respondToStep(stepId, rawText) {
    var text = (' ' + String(rawText || '').toLowerCase().replace(/\s+/g, ' ').trim() + ' ').trim();
    var name = state.childName;
    var nameTag = name ? ', ' + name : '';

    if (GOODBYE_RE.test(text)) {
      return {
        reaction:
          'Bye-bye' + nameTag + '! You did a great job speaking English today! See you next time! 👋',
        reactionKo:
          (name ? name + '야, ' : '') + '안녕! 오늘 영어로 이야기 정말 잘했어! 다음에 또 만나!',
        end: true
      };
    }

    if (LOVE_RE.test(text)) {
      return {
        reaction: 'Aww! I love you too! You are so sweet! 💗',
        reactionKo: '어머! 나도 정말 사랑해! 너무 착하다!',
        stay: true
      };
    }

    var step = STEPS[stepId] || STEPS.greeting;
    var res = step.respond ? step.respond(text) : null;
    if (res) return praiseReason(res, text);

    var words = text.split(' ').filter(Boolean);
    if (ASK_AGAIN_RE.test(text) || (words.length <= 2 && /\b(what|huh|eh|hm|again)\b/i.test(text))) {
      return {
        reaction: 'No problem! Let me ask you again.',
        reactionKo: '괜찮아! 다시 한번 물어볼게.',
        stay: true
      };
    }
    if (THANKS_RE.test(text)) {
      return {
        reaction: "You're welcome! 😊 Let me ask you again.",
        reactionKo: '천만에! 다시 물어볼게.',
        stay: true
      };
    }
    if (words.length <= 2 && /\b(hello|hi|hey)\b/i.test(text)) {
      return {
        reaction: 'Hello again! 😊 Let me ask you again.',
        reactionKo: '다시 안녕! 😊 다시 물어볼게.',
        stay: true
      };
    }

    if (step.fallback) return praiseReason(step.fallback(text), text);
    return praiseReason({
      reaction: 'Cool! Thank you for telling me!',
      reactionKo: '멋지다! 말해줘서 고마워!',
      stay: true
    }, text);
  }

  /* 이유(because)까지 말해준 완전한 문장을 한 번 더 칭찬해 준다. */
  function praiseReason(res, text) {
    if (!res || res.end) return res;
    if (/\bbecause\b/i.test(text) && res.reaction && res.reaction.indexOf('told me why') === -1) {
      res.reaction = res.reaction + ' I love how you told me why! 😊';
      res.reactionKo = (res.reactionKo || '') + ' 왜 그런지 이유도 말해줘서 정말 멋져!';
    }
    return res;
  }

  var STEPS = {
    greeting: {
      ask: "Hello! Hello! I'm Emma. What's your name?",
      askKo: '안녕! 나는 Emma야. 이름이 뭐야?',
      chips: [
        { en: 'My name is Mina.', ko: '내 이름은 미나야.' },
        { en: 'My name is Jun.', ko: '내 이름은 준이야.' },
        { en: "I don't know.", ko: '잘 모르겠어.' }
      ],
      respond: function (text) {
        var name = extractName(text);
        if (name) {
          state.childName = name;
          saveChildName(name);
          return reply(
            'Nice to meet you, ' + name + '! What a lovely name!',
            '만나서 반가워요, ' + name + '! 정말 예쁜 이름이네요!'
          );
        }
        if (/\b(don'?t know|no idea|nothing|no name)\b/i.test(text)) {
          return reply("That's okay! Nice to meet you!", '괜찮아! 만나서 반가워요!');
        }
        var fb = pick('greet-fb', [
          line('Nice to meet you! I am so happy to talk with you!', '만나서 반가워! 너랑 이야기하게 돼서 정말 기뻐!'),
          line('Nice to meet you! Let us be good friends!', '만나서 반가워! 우리 좋은 친구가 되자!')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    feelings: {
      ask: 'How are you today? Are you happy, good, or sleepy?',
      askKo: '오늘 기분이 어때? 행복해, 좋아, 아니면 졸려?',
      chips: [
        { en: "I'm happy because I can play with my friends today. 😊", ko: '오늘 친구들과 놀 수 있어서 행복해.' },
        { en: "I'm good, thank you! I had a nice morning. 👍", ko: '좋아, 고마워! 아침을 기분 좋게 보냈어.' },
        { en: "I'm a little sleepy because I woke up early. 😴", ko: '일찍 일어나서 조금 졸려.' },
        { en: "I'm hungry because I didn't eat breakfast yet. 🍽️", ko: '아직 아침을 안 먹어서 배고파.' }
      ],
      respond: function (text) {
        if (/\b(sad|unhappy|not happy|bad|cry|crying|angry|mad|upset|not good|not so good)\b/i.test(text)) {
          var sad = pick('feel-sad', [
            line("Oh, I'm sorry to hear that. Sending you a big hug! 🤗", '어머, 그랬구나. 큰 포옹 보내줄게!'),
            line(
              'Oh no, that makes me a little sad too. Tomorrow will be better! 💗',
              '어머, 나도 조금 슬퍼져. 내일은 더 좋을 거야!'
            )
          ]);
          return reply(sad.en, sad.ko);
        }
        if (/\b(sick|hurt|ill|fever|cold|headache|tummy)\b/i.test(text)) {
          var sick = pick('feel-sick', [
            line('Oh no! I hope you feel better soon. 💗', '어머! 빨리 나아야 할 텐데.'),
            line('Oh, poor you! Rest well and feel better soon. 💗', '어머, 속상하겠다! 푹 쉬고 빨리 나으렴.')
          ]);
          return reply(sick.en, sick.ko);
        }
        if (/\b(tired|sleepy|sleep|exhausted)\b/i.test(text)) {
          var sleepy = pick('feel-sleepy', [
            line("Oh, you're sleepy? Let's talk and wake up together! 😊", '졸려? 나랑 이야기하면서 같이 잠을 깨자!'),
            line("You're sleepy? You worked hard today! 💗", '졸려? 오늘 정말 수고 많았어!')
          ]);
          return reply(sleepy.en, sleepy.ko);
        }
        if (/\b(hungry|hungry tummy)\b/i.test(text)) {
          return reply(
            "Hungry? Me too! Let's talk about yummy food! 😋",
            '배고파? 나도! 맛있는 음식 이야기를 해보자!'
          );
        }
        if (/\b(so so|so-so|just okay|okay|ok|meh|fine|not bad|normal)\b/i.test(text)) {
          var ok = pick('feel-ok', [
            line('Okay! That is good to hear!', '그래, 다행이야!'),
            line('Okay! I hope you have a great day!', '그래! 오늘 정말 좋은 하루 보내!')
          ]);
          return reply(ok.en, ok.ko);
        }
        if (/\b(happy|good|great|fine|awesome|wonderful|excited|fantastic|cool|fun|super|best)\b/i.test(text)) {
          var happy = pick('feel-happy', [
            line("Yay! I'm happy too!", '와! 나도 기뻐!'),
            line("That's wonderful! I'm smiling with you!", '정말 다행이야! 나도 웃음이 나!'),
            line("Great! I'm having a happy day too!", '좋아! 나도 오늘 정말 행복해!')
          ]);
          return reply(happy.en, happy.ko);
        }
        if (/\b(years? old|i'?m \d+|i am \d+|i'?m (six|seven|eight))\b/i.test(text)) {
          return reply(
            'Wow, you are growing up so fast! What a great age!',
            '우와, 정말 멋진 나이구나! 쑥쑥 크고 있네!'
          );
        }
        return null;
      },
      fallback: function () {
        var fb = pick('feel-fb', [
          line(
            "Thanks for telling me! I'm always happy to talk with you!",
            '말해줘서 고마워! 너랑 이야기하면 난 항상 즐거워!'
          ),
          line('I see! I hope you have a happy day today!', '그렇구나! 오늘 행복한 하루가 되길 바라!')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    weather: {
      ask: 'How is the weather today? Is it sunny, rainy, or cloudy?',
      askKo: '오늘 날씨 어때? 맑아, 비 와, 아니면 흐려?',
      chips: [
        { en: "It's sunny and warm today! ☀️", ko: '오늘은 맑고 따뜻해!' },
        { en: "It's rainy, so I need my umbrella today. 🌧️", ko: '비가 와서 오늘은 우산이 필요해.' },
        { en: "It's cloudy and cool today. ☁️", ko: '오늘은 흐리고 시원해.' },
        { en: "It's snowy, and the ground is all white! ❄️", ko: '눈이 와서 땅이 온통 하얘!' }
      ],
      respond: function (text) {
        if (/\b(rain|rains|rainy|raining|umbrella)\b/i.test(text)) {
          var r = pick('weather-rain', [
            line("It's rainy? Don't forget your umbrella! ☔", '비가 와? 우산 챙기는 거 잊지 마! ☔'),
            line('Rain, rain, go away! Come again another day! 🌧️', '비야 비야 저리 가! 나중에 다시 오렴! 🌧️')
          ]);
          return reply(r.en, r.ko);
        }
        if (/\b(snow|snows|snowy|snowing|snowman)\b/i.test(text)) {
          var s = pick('weather-snow', [
            line("Wow, it's snowy! Let's make a snowman! ⛄", '우와, 눈이 와! 눈사람 만들자! ⛄'),
            line('Snowy day! So pretty and white! ❄️', '눈 오는 날! 정말 예쁘고 하얗다! ❄️')
          ]);
          return reply(s.en, s.ko);
        }
        if (/\b(wind|winds|windy|kite)\b/i.test(text)) {
          return reply("It's windy! Let's fly a kite! 🪁", '바람이 부네! 연 날리자! 🪁');
        }
        if (/\b(cloud|clouds|cloudy)\b/i.test(text)) {
          var c = pick('weather-cloud', [
            line("It's cloudy! The clouds are so soft and fluffy! ☁️", '흐리구나! 구름이 정말 몽글몽글 부드럽다! ☁️'),
            line('Cloudy today? Maybe the sun is playing hide and seek! ☁️', '오늘은 흐리다고? 해가 숨바꼭질하나 봐! ☁️')
          ]);
          return reply(c.en, c.ko);
        }
        if (/\b(sun|sunny|sunshine|sunlight)\b/i.test(text)) {
          var sun = pick('weather-sun', [
            line("It's sunny! Let's play outside! ☀️", '맑구나! 밖에 나가서 놀자! ☀️'),
            line('Sunny day! The sun is smiling at us! ☀️', '맑은 날! 해가 우리한테 웃어 주네! ☀️')
          ]);
          return reply(sun.en, sun.ko);
        }
        if (/\b(hot|warm)\b/i.test(text)) {
          return reply("It's hot today! Drink lots of water! 🥵", '오늘은 더워! 물을 많이 마셔! 🥵');
        }
        if (/\b(cold|cool|chilly)\b/i.test(text)) {
          return reply("It's cold today! Wear a warm coat! 🥶", '오늘은 추워! 따뜻한 옷을 입어! 🥶');
        }
        var w = findInDict(text, WEATHER_LIST);
        if (w) {
          var g = pick('weather-dict', [
            line(titleCase(w.key) + ' weather! I love hearing about the weather! ' + w.emoji, '오늘은 ' + w.ko + '! 날씨 이야기 들려줘서 고마워! ' + w.emoji),
            line('Ooh, ' + w.key + ' today! ' + w.emoji, '오, 오늘은 ' + w.ko + '! ' + w.emoji)
          ]);
          return reply(g.en, g.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(titleCase(focus) + ' weather! That sounds nice! 🌤️', focus + ' 날씨구나! 좋은 날씨 같아! 🌤️');
        }
        var fb = pick('weather-fb', [
          line('Oh, I see! I hope the weather is nice today! 🌤️', '그렇구나! 오늘 날씨가 좋으면 좋겠다! 🌤️'),
          line('Thanks for telling me about the weather! 🌈', '날씨를 알려줘서 고마워! 🌈')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    breakfast: {
      ask: 'What did you eat for breakfast?',
      askKo: '아침에 뭐 먹었어?',
      chips: [
        { en: 'I ate bread and eggs for breakfast. 🍞', ko: '아침으로 빵이랑 달걀을 먹었어.' },
        { en: 'I had rice and soup in the morning. 🍚', ko: '아침에 밥이랑 국을 먹었어.' },
        { en: 'I ate cereal with milk. 🥣', ko: '우유랑 시리얼을 먹었어.' },
        { en: "I didn't eat anything because I was in a hurry.", ko: '서둘러야 해서 아무것도 못 먹었어.' }
      ],
      respond: function (text) {
        var food = findInDict(text, FOOD_LIST);
        if (food) {
          if (food.key === 'water' || food.key === 'juice' || food.key === 'milk') {
            return reply(
              titleCase(food.key) + ' is good for you! But let us eat something yummy too! 😊',
              food.ko + '은 몸에 좋지! 하지만 맛있는 것도 같이 먹자! 😊'
            );
          }
          var r = pick('breakfast', [
            line(
              'Mmm, ' + food.key + ' for breakfast! That sounds yummy! ' + food.emoji,
              '아침에 ' + food.ko + '?! 정말 맛있겠다! ' + food.emoji
            ),
            line(
              titleCase(food.key) + ' for breakfast! Yum yum! ' + food.emoji,
              '아침에 ' + food.ko + '을 먹었구나! 냠냠! ' + food.emoji
            )
          ]);
          return reply(r.en, r.ko);
        }
        if (/\b(nothing|none|didn'?t|did not|no breakfast|skip|skipped|no food|no)\b/i.test(text)) {
          var none = pick('breakfast-none', [
            line("That's okay! Breakfast helps us grow big and strong! 💪", '괜찮아! 아침밥을 먹으면 쑥쑥 잘 자란단다! 💪'),
            line("That's okay! Maybe next time we can eat something yummy together! 🥪", '괜찮아! 다음에는 맛있는 걸 같이 먹자! 🥪')
          ]);
          return reply(none.en, none.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        var r = focus
          ? line(titleCase(focus) + '! Mmm, that sounds delicious! 😋', focus + '! 냠냠, 정말 맛있겠다! 😋')
          : pick('breakfast-fb', [
              line('Mmm, that sounds delicious! 😋', '냠냠, 정말 맛있겠다! 😋'),
              line('Yum! Breakfast is the best! 🥰', '냠냠! 아침밥은 최고야! 🥰')
            ]);
        return reply(r.en, r.ko);
      }
    },

    lunch: {
      ask: 'What did you eat for lunch today?',
      askKo: '오늘 점심에 뭐 먹었어?',
      chips: [
        { en: 'I ate rice and soup for lunch at school. 🍚', ko: '점심에 학교에서 밥이랑 국을 먹었어.' },
        { en: 'I had pizza and salad for lunch today. 🍕', ko: '오늘 점심으로 피자랑 샐러드를 먹었어.' },
        { en: 'I ate noodles with my friends. 🍜', ko: '친구들과 국수를 먹었어.' },
        { en: 'I ate kimbap and fruit for lunch. 🍙', ko: '점심으로 김밥이랑 과일을 먹었어.' }
      ],
      respond: function (text) {
        if (/\b(school lunch|school meal|lunchbox|bento|school food)\b/i.test(text)) {
          return reply(
            'School lunch! Was it yummy? I hope you ate a lot! 😋',
            '급식이구나! 맛있었어? 많이 먹었으면 좋겠다! 😋'
          );
        }
        var food = findInDict(text, FOOD_LIST);
        if (food) {
          if (food.key === 'water' || food.key === 'juice' || food.key === 'milk') {
            return reply(
              food.ko + ' is good, but did you eat some food too? 😊',
              food.ko + '도 좋지만 밥도 꼭 먹자! 😊'
            );
          }
          var r = pick('lunch', [
            line(
              'Mmm, ' + food.key + ' for lunch! That sounds delicious! ' + food.emoji,
              '점심에 ' + food.ko + '?! 정말 맛있겠다! ' + food.emoji
            ),
            line(
              titleCase(food.key) + ' for lunch! Yum yum! ' + food.emoji,
              '점심에 ' + food.ko + '을 먹었구나! 냠냠! ' + food.emoji
            ),
            line('Ooh, ' + food.key + '! Lunch is the best! ' + food.emoji, '우와, ' + food.ko + '! 점심밥은 정말 최고야! ' + food.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        if (/\b(nothing|none|didn'?t|did not|no lunch|skip|skipped|no food|no)\b/i.test(text)) {
          var none = pick('lunch-none', [
            line("That's okay! But lunch helps you grow big and strong! 💪", '괜찮아! 하지만 점심을 먹어야 쑥쑥 잘 자란단다! 💪'),
            line("Oh, you should eat lunch! Let's eat something yummy next time! 🍱", '어머, 점심은 꼭 먹어야 해! 다음엔 맛있는 걸 먹자! 🍱')
          ]);
          return reply(none.en, none.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' for lunch! Mmm, that sounds delicious! 😋',
            '점심에 ' + focus + '! 냠냠, 정말 맛있겠다! 😋'
          );
        }
        var fb = pick('lunch-fb', [
          line('Mmm, lunch sounds delicious! 😋', '냠냠, 점심 정말 맛있겠다! 😋'),
          line('Yum! I hope lunch was super tasty! 🥰', '냠냠! 점심이 정말 맛있었길 바라! 🥰')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    snack: {
      ask: 'What did you eat for a snack today?',
      askKo: '오늘 간식으로 뭐 먹었어?',
      chips: [
        { en: 'I ate cookies and milk for a snack. 🍪', ko: '간식으로 쿠키랑 우유를 먹었어.' },
        { en: 'I had ice cream after school. 🍦', ko: '학교 끝나고 아이스크림을 먹었어.' },
        { en: 'I ate an apple and some grapes. 🍎', ko: '사과랑 포도를 먹었어.' },
        { en: 'I ate a bowl of fruit for a snack. 🍎', ko: '간식으로 과일 한 접시를 먹었어.' }
      ],
      respond: function (text) {
        var f = findInDict(text, FOOD_LIST);
        if (f) {
          if (f.key === 'fruit') {
            return reply('Fruit! What a healthy snack! Sweet and yummy! 🍎', '과일! 정말 건강한 간식이야! 달콤하고 맛있지! 🍎');
          }
          var r = pick('snack', [
            line('Yummy! ' + titleCase(f.key) + '! Can I have one too? 😋', '냠냠! ' + f.ko + '! 나도 하나 먹어도 될까? 😋'),
            line(titleCase(f.key) + '! What a tasty snack! ' + f.emoji, f.ko + '! 정말 맛있는 간식이구나! ' + f.emoji),
            line('Ooh, ' + f.key + '! Snack time is the best! ' + f.emoji, '우와, ' + f.ko + '! 간식 시간은 정말 최고야! ' + f.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        if (/\b(nothing|none|didn'?t|did not|no snack|skip|skipped|no food|no)\b/i.test(text)) {
          return reply(
            "That's okay! Maybe you can have a yummy snack later! 🍪",
            '괜찮아! 나중에 맛있는 간식 먹을 수 있을 거야! 🍪'
          );
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            'Yummy! ' + titleCase(focus) + '! What a tasty snack! 😋',
            '냠냠! ' + focus + '! 정말 맛있는 간식이구나! 😋'
          );
        }
        var r = pick('snack-fb', [
          line('Yum! Snack time is the best! 😋', '냠냠! 간식 시간은 정말 최고야! 😋'),
          line('That sounds super tasty! 🍪', '정말 맛있겠다! 🍪')
        ]);
        return reply(r.en, r.ko);
      }
    },

    food_fav: {
      ask: 'What is your favorite food?',
      askKo: '제일 좋아하는 음식은 뭐야?',
      chips: [
        { en: 'I like pizza because it is cheesy and delicious. 🍕', ko: '피자를 좋아해. 치즈가 가득하고 맛있어.' },
        { en: 'My favorite food is chicken because it is crispy. 🍗', ko: '제일 좋아하는 음식은 치킨이야. 바삭바삭해.' },
        { en: 'I love ice cream because it is cold and sweet. 🍦', ko: '아이스크림을 좋아해. 차갑고 달콤해.' },
        { en: 'I like tteokbokki because it is a little spicy. 🌶️', ko: '떡볶이를 좋아해. 조금 매워.' }
      ],
      respond: function (text) {
        var food = findInDict(text, FOOD_LIST);
        if (food) {
          var r = pick('food', [
            line(
              'Ooh, ' + food.key + '! I love ' + food.key + ' too! ' + food.emoji,
              '우와, ' + food.ko + '! 나도 ' + food.ko + ' 정말 좋아해! ' + food.emoji
            ),
            line(
              titleCase(food.key) + "! That's my favorite too! High five! ✋",
              food.ko + '! 나도 제일 좋아하는데! 하이파이브! ✋'
            ),
            line('Mmm, ' + food.key + "! Now I'm hungry! " + food.emoji, '냠냠, ' + food.ko + '! 지금 배고파졌어! ' + food.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        if (/\b(vegetable|carrot|broccoli|spinach|tomato|salad|cucumber)\b/i.test(text)) {
          return reply(
            'Veggies are so good for you! Great choice! 🥕',
            '채소는 몸에 정말 좋지! 멋진 선택이야! 🥕'
          );
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + '! Wow, that sounds super delicious! 😋',
            focus + '! 우와, 정말 맛있겠다! 😋'
          );
        }
        var r = pick('food-fb', [
          line('Yum! That sounds super delicious! 😋', '냠냠! 정말 맛있겠다! 😋'),
          line('Mmm! I would love to try that! 🥰', '음! 나도 한번 먹어보고 싶다! 🥰')
        ]);
        return reply(r.en, r.ko);
      }
    },

    fruit: {
      ask: 'What is your favorite fruit?',
      askKo: '제일 좋아하는 과일은 뭐야?',
      chips: [
        { en: 'I like strawberries because they are sweet and red. 🍓', ko: '딸기를 좋아해. 달콤하고 빨개.' },
        { en: 'My favorite fruit is watermelon because it is juicy. 🍉', ko: '제일 좋아하는 과일은 수박이야. 즙이 많아.' },
        { en: 'I love sweet mangoes and peaches. 🥭', ko: '달콤한 망고와 복숭아를 좋아해.' },
        { en: 'I like grapes because they are easy to share. 🍇', ko: '포도를 좋아해. 같이 나눠 먹기 쉬워.' }
      ],
      respond: function (text) {
        var f = findInDict(text, FRUIT_LIST);
        if (f) {
          var r = pick('fruit', [
            line(titleCase(f.key) + "! That's a yummy fruit! " + f.emoji, f.ko + '! 정말 맛있는 과일이야! ' + f.emoji),
            line('Ooh, ' + f.key + '! I love ' + f.key + ' too! ' + f.emoji, '우와, ' + f.ko + '! 나도 ' + f.ko + ' 정말 좋아해! ' + f.emoji),
            line(titleCase(f.key) + '! Sweet and juicy! ' + f.emoji, f.ko + '! 달콤하고 즙이 많은 과일이야! ' + f.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + '! That sounds like a yummy fruit! 🍓',
            focus + '! 정말 맛있는 과일이구나! 🍓'
          );
        }
        var fb = pick('fruit-fb', [
          line('Fruits are so sweet and yummy! 🍎', '과일은 정말 달콤하고 맛있어! 🍎'),
          line('Yum! Fruits make us healthy and strong! 🍉', '냠냠! 과일은 우리를 건강하고 튼튼하게 해줘! 🍉')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    drink: {
      ask: 'What is your favorite drink?',
      askKo: '제일 좋아하는 음료는 뭐야?',
      chips: [
        { en: 'I like milk because it makes my bones strong. 🥛', ko: '우유를 좋아해. 뼈를 튼튼하게 해 줘.' },
        { en: 'My favorite drink is orange juice because it is sweet and fresh. 🧃', ko: '제일 좋아하는 음료는 오렌지주스야. 달콤하고 상큼해.' },
        { en: 'I drink water because it is good for my body. 💧', ko: '물을 마셔. 몸에 좋으니까.' },
        { en: 'I love warm hot chocolate on cold days. 🍫', ko: '추운 날에는 따뜻한 핫초코가 좋아.' }
      ],
      respond: function (text) {
        var d = findInDict(text, DRINK_LIST);
        if (d) {
          if (d.key === 'water') {
            return reply('Water! Water is the best drink for your body! 💧', '물! 물은 몸에 제일 좋은 음료야! 💧');
          }
          if (d.key === 'milk') {
            return reply('Milk! Milk makes your bones strong! 🥛', '우유! 우유를 마시면 뼈가 튼튼해져! 🥛');
          }
          if (/juice/.test(d.key)) {
            var j = pick('drink-juice', [
              line(titleCase(d.key) + '! Sweet and yummy! 🧃', d.ko + '! 달콤하고 맛있지! 🧃'),
              line('Ooh, ' + d.key + '! I love ' + d.key + ' too! 🧃', '우와, ' + d.ko + '! 나도 ' + d.ko + ' 정말 좋아해! 🧃')
            ]);
            return reply(j.en, j.ko);
          }
          if (/^(soda|coke|cola|soft drink)$/.test(d.key)) {
            return reply(
              titleCase(d.key) + ' is sweet, but water is better for you! Drink water too! 😊',
              d.ko + '도 맛있지만 물이 더 좋아! 물도 많이 마셔! 😊'
            );
          }
          if (/tea|chocolate|cocoa/.test(d.key)) {
            return reply('Warm ' + d.key + '! That sounds so cozy! ☕', '따뜻한 ' + d.ko + '! 정말 포근하겠다! ☕');
          }
          return reply(titleCase(d.key) + '! That sounds yummy! ' + d.emoji, d.ko + '! 정말 맛있겠다! ' + d.emoji);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + '! That sounds like a yummy drink! 🥤',
            focus + '! 정말 맛있는 음료구나! 🥤'
          );
        }
        var fb = pick('drink-fb', [
          line('Yum! I am thirsty now! 🥤', '냠냠! 나도 목마르다! 🥤'),
          line('Drinks are so refreshing! 💧', '음료는 정말 시원하고 좋아! 💧')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    school_like: {
      ask: 'How was school today?',
      askKo: '오늘 학교 어땠어?',
      chips: [
        { en: 'It was fun because I played with my friends at school. 🎒', ko: '학교에서 친구들이랑 놀아서 재미있었어.' },
        { en: 'It was good. My teacher said I did a great job! 😊', ko: '좋았어. 선생님이 정말 잘했다고 하셨어!' },
        { en: 'It was a little hard because I had a lot of homework. 😥', ko: '숙제가 많아서 조금 힘들었어.' },
        { en: 'It was boring because we practiced the same thing again. 😴', ko: '같은 걸 또 연습해서 지루했어.' }
      ],
      respond: function (text) {
        if (/\b(no|not|hard|boring|sad|tired|bad|difficult|hate|don'?t like|didn'?t|bored)\b/i.test(text)) {
          var no = pick('school-no', [
            line(
              "That's okay! You are doing your best, and I'm proud of you! 💗",
              '괜찮아! 넌 최선을 다하고 있어, 내가 자랑스러워! 💗'
            ),
            line(
              "That's okay! Learning new things is not always easy. I'm proud of you! 💗",
              '괜찮아! 새로운 걸 배우는 건 가끔 어렵단다. 그래도 정말 대견해! 💗'
            ),
            line(
              "Oh, it was a hard day? Sending you a big hug! Tomorrow will be better! 🤗",
              '어머, 힘든 하루였구나? 큰 포옹 보내줄게! 내일은 더 좋을 거야! 🤗'
            )
          ]);
          return reply(no.en, no.ko);
        }
        if (/\b(yes|yeah|yep|fun|good|great|awesome|happy|best|love|like)\b/i.test(text)) {
          var yes = pick('school-yes', [
            line(
              'Yay! School was fun? That makes me so happy! 🎒',
              '와! 학교가 재미있었구나? 나도 정말 기뻐! 🎒'
            ),
            line('Awesome! I love hearing that school was great! 💗', '멋지다! 학교가 좋았다니 정말 기쁘다! 💗'),
            line('School is so fun! Learning new things is awesome! 🎒', '학교는 정말 재미있지! 새로운 걸 배우는 건 멋진 일이야! 🎒')
          ]);
          return reply(yes.en, yes.ko);
        }
        return null;
      },
      fallback: function () {
        var fb = pick('school-fb', [
          line(
            'Thank you for telling me! School is a great place to learn and play!',
            '말해줘서 고마워! 학교는 배우고 노는 좋은 곳이란다!'
          ),
          line('I see! Every day at school is a new adventure!', '그렇구나! 학교에서의 하루하루는 새로운 모험이야!')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    school_subject: {
      ask: 'What is your favorite class at school?',
      askKo: '학교에서 제일 좋아하는 수업은 뭐야?',
      chips: [
        { en: 'My favorite class is art because I love drawing. 🎨', ko: '제일 좋아하는 수업은 미술이야. 그림 그리는 걸 좋아해.' },
        { en: 'I like P.E. because we run and play games outside. ⚽', ko: '체육을 좋아해. 밖에서 뛰고 게임을 해.' },
        { en: 'Music is my favorite because I like singing songs. 🎵', ko: '음악이 제일 좋아. 노래 부르는 걸 좋아해.' },
        { en: 'I love math because numbers are fun to play with. 🔢', ko: '수학을 좋아해. 숫자랑 노는 게 재미있어.' }
      ],
      respond: function (text) {
        var s = findInDict(text, SUBJECT_LIST);
        if (s) {
          var key = String(s.key).toLowerCase();
          if (key === 'art' || key === 'drawing') {
            return reply(
              'Art class! You can draw and paint pretty pictures! 🎨',
              '미술 시간! 예쁜 그림을 그리고 색칠할 수 있어! 🎨'
            );
          }
          if (key === 'music' || key === 'singing' || key === 'dance') {
            return reply('Music class! Let us sing a song together! 🎵', '음악 시간! 같이 노래 불러 보자! 🎵');
          }
          if (key === 'p.e.' || key === 'pe' || key === 'gym' || key === 'swimming') {
            return reply('P.E. class! Run, jump, and play! So fun! ⚽', '체육 시간! 뛰고, 뛰어오르고, 놀 수 있어! 정말 신나! ⚽');
          }
          if (key === 'math') {
            return reply('Math! Numbers are so much fun! 🔢', '수학! 숫자랑 노는 건 정말 재미있어! 🔢');
          }
          if (key === 'english') {
            return reply('English! Wow, you are learning English with me! 🔤', '영어! 우와, 너는 나랑 같이 영어를 배우고 있구나! 🔤');
          }
          if (key === 'science') {
            return reply('Science! You can learn cool things about the world! 🔬', '과학! 세상의 신기한 것들을 배울 수 있어! 🔬');
          }
          if (key === 'korean') {
            return reply('Korean class! You are so good at Korean! 🔤', '국어 시간! 너는 한국어를 정말 잘하잖아! 🔤');
          }
          if (key === 'computer' || key === 'coding') {
            return reply('Computer class! Computers are so cool! 💻', '컴퓨터 시간! 컴퓨터는 정말 신기하고 멋져! 💻');
          }
          var r = pick('subject', [
            line(titleCase(s.key) + ' class! That sounds so fun! ' + s.emoji, s.ko + ' 시간! 정말 재미있겠다! ' + s.emoji),
            line('Ooh, ' + s.key + ' class! I like ' + s.key + ' too! ' + s.emoji, '우와, ' + s.ko + ' 시간! 나도 ' + s.ko + ' 좋아해! ' + s.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' class! That sounds so fun! 🏫',
            focus + ' 수업! 정말 재미있겠다! 🏫'
          );
        }
        var fb = pick('subject-fb', [
          line('All classes are fun and special! 🏫', '모든 수업은 재미있고 특별해! 🏫'),
          line('I like learning new things at school! 📚', '나는 학교에서 새로운 걸 배우는 게 좋아! 📚')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    friend: {
      ask: 'Who is your best friend?',
      askKo: '제일 친한 친구는 누구야?',
      chips: [
        { en: 'Mina is my best friend, and we play together every day. 💗', ko: '미나는 내 제일 친한 친구야. 매일 같이 놀아.' },
        { en: 'Jun is my best friend because he is always kind to me. 💗', ko: '준이는 내 제일 친한 친구야. 항상 친절하게 해 줘.' },
        { en: 'I have many friends, and we like playing together at school. 💗', ko: '친구가 정말 많아. 학교에서 같이 노는 걸 좋아해.' },
        { en: 'Mina is my best friend. We always play together. 💗', ko: '미나는 내 제일 친한 친구야. 우리는 항상 같이 놀아.' }
      ],
      respond: function (text) {
        if (/\b(many|lots|a lot|everyone|all)\b/i.test(text)) {
          return reply(
            "Wow, you have many friends! That's wonderful! 💗",
            '와, 친구가 정말 많구나! 정말 멋지다! 💗'
          );
        }
        if (/\b(no one|nobody|no friends|none|no)\b/i.test(text)) {
          return reply(
            "That's okay! I can be your friend too! I really like talking with you! 💗",
            '괜찮아! 나도 네 친구가 되어 줄게! 너랑 이야기하는 거 정말 좋아! 💗'
          );
        }
        var nm = extractBestFriend(text);
        if (nm) {
          var r = pick('friend', [
            line(nm + '! What a lovely name! You two must be great friends! 💗', nm + '! 정말 예쁜 이름이구나! 둘이 정말 친한가 봐! 💗'),
            line('Aww, ' + nm + '! Best friends are the best! 💗', '어머, ' + nm + '! 친한 친구는 정말 최고야! 💗'),
            line(nm + '! I want to be friends with ' + nm + ' too! 😊', nm + '! 나도 ' + nm + '랑 친구가 되고 싶다! 😊')
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            'Ooh, ' + titleCase(focus) + '! Good friends are the best! 💗',
            '오, ' + focus + '! 좋은 친구는 정말 최고야! 💗'
          );
        }
        var fb = pick('friend-fb', [
          line('Aww, friends are so special! 💗', '어머, 친구는 정말 소중해! 💗'),
          line('That is so nice! I hope you two have fun together! 😊', '정말 좋다! 둘이 같이 재미있게 놀면 좋겠어! 😊')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    play: {
      ask: 'What do you like to do after school?',
      askKo: '학교 끝나고 뭐 하고 노는 걸 좋아해?',
      chips: [
        { en: 'I like playing soccer with my friends after school. ⚽', ko: '학교 끝나고 친구들이랑 축구하는 걸 좋아해.' },
        { en: 'I like drawing pictures of animals after school. 🎨', ko: '학교 끝나고 동물 그림 그리는 걸 좋아해.' },
        { en: 'I like building things with Legos. 🧱', ko: '레고로 뭔가 만드는 걸 좋아해.' },
        { en: 'I like reading books because they are fun. 📚', ko: '책 읽는 걸 좋아해. 정말 재미있어.' }
      ],
      respond: function (text) {
        var p = findInDict(text, PLAY_LIST);
        if (p) {
          var r = pick('play', [
            line(titleCase(p.key) + '! That sounds so much fun! ' + p.emoji, p.ko + '! 정말 재미있겠다! ' + p.emoji),
            line('Ooh, you like ' + p.key + '! Me too! ' + p.emoji, '우와, ' + p.ko + '를 좋아하는구나! 나도 좋아해! ' + p.emoji),
            line(
              titleCase(p.key) + '! Awesome! Can we play together next time? 😄',
              p.ko + '! 멋지다! 다음에 같이 놀 수 있을까? 😄'
            )
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + '! That sounds so much fun! 🎉',
            focus + '! 정말 재미있겠다! 🎉'
          );
        }
        var r = pick('play-fb', [
          line('That sounds like so much fun! 🎉', '정말 재미있겠다! 🎉'),
          line('Wow, playing is the best! 😄', '와, 노는 건 정말 최고야! 😄')
        ]);
        return reply(r.en, r.ko);
      }
    },

    toy: {
      ask: 'What is your favorite toy?',
      askKo: '제일 좋아하는 장난감은 뭐야?',
      chips: [
        { en: 'I like building with my Legos. 🧱', ko: '레고로 만드는 걸 좋아해.' },
        { en: 'My favorite toy is my doll because she is cute. 🎎', ko: '제일 좋아하는 장난감은 내 인형이야. 귀여워.' },
        { en: 'I love my robot because it can walk and talk. 🤖', ko: '내 로봇을 좋아해. 걷고 말할 수 있어.' },
        { en: 'My teddy bear is soft and I hug it every night. 🧸', ko: '내 곰인형은 부드럽고 매일 밤 안고 자.' }
      ],
      respond: function (text) {
        var t = findInDict(text, TOY_LIST);
        if (t) {
          var key = String(t.key).toLowerCase();
          if (key === 'lego' || key === 'legos' || key === 'blocks' || key === 'block') {
            return reply(
              'Legos! You can build so many cool things! 🧱',
              '레고! 정말 멋진 걸 많이 만들 수 있지! 🧱'
            );
          }
          if (key === 'doll' || key === 'dolls') {
            return reply('A doll! I love playing with dolls too! 🎎', '인형! 나도 인형 놀이 정말 좋아해! 🎎');
          }
          if (key === 'robot' || key === 'robots') {
            return reply('A robot! Beep boop! Robots are so cool! 🤖', '로봇! 삐리비~ 로봇은 정말 멋져! 🤖');
          }
          if (key === 'teddy bear' || key === 'teddy' || key === 'bear') {
            return reply('A teddy bear! So soft and cuddly! 🧸', '곰인형! 정말 부드럽고 안고 싶다! 🧸');
          }
          var r = pick('toy', [
            line(titleCase(t.key) + '! That sounds like a super fun toy! ' + t.emoji, t.ko + '! 정말 재미있는 장난감이구나! ' + t.emoji),
            line('Ooh, ' + t.key + '! I want to play with it too! ' + t.emoji, '우와, ' + t.ko + '! 나도 같이 갖고 놀고 싶다! ' + t.emoji),
            line(titleCase(t.key) + '! What a cool toy! ' + t.emoji, t.ko + '! 정말 멋진 장난감이야! ' + t.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + '! That sounds like a super fun toy! 🧸',
            focus + '! 정말 재미있는 장난감이구나! 🧸'
          );
        }
        var fb = pick('toy-fb', [
          line('Toys are so much fun! 🧸', '장난감은 정말 재미있어! 🧸'),
          line('I love playing with toys too! 🎎', '나도 장난감 갖고 노는 거 정말 좋아해! 🎎')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    animals: {
      ask: 'What is your favorite animal?',
      askKo: '제일 좋아하는 동물은 뭐야?',
      chips: [
        { en: 'I like dogs because they are friendly and cute. 🐶', ko: '강아지를 좋아해. 다정하고 귀엽거든.' },
        { en: 'My favorite animal is a cat because it is soft. 🐱', ko: '제일 좋아하는 동물은 고양이야. 부드러워.' },
        { en: 'I love dinosaurs because they are big and cool. 🦖', ko: '공룡을 좋아해. 크고 멋있어.' },
        { en: 'I like rabbits because they hop so fast. 🐰', ko: '토끼를 좋아해. 아주 빨리 뛰어.' }
      ],
      respond: function (text) {
        var a = findInDict(text, ANIMAL_LIST);
        if (a) {
          var r = pick('animal', [
            line(
              'A' + (article(a.key) === 'an' ? 'n' : '') + ' ' + a.key + '! How cute! ' + a.emoji,
              a.ko + '! 정말 귀엽다! ' + a.emoji
            ),
            line(titleCase(a.key) + '! What a lovely animal! ' + a.emoji, a.ko + '! 정말 사랑스러운 동물이야! ' + a.emoji),
            line('Aww, ' + article(a.key) + ' ' + a.key + '! I want to hug it! ' + a.emoji, '어머, ' + a.ko + '! 안아주고 싶다! ' + a.emoji),
            line('Oh, ' + a.key + '! I like it too! ' + a.emoji, '아, ' + a.ko + '! 나도 좋아해! ' + a.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + '! What a cool animal! 🐾',
            focus + '! 정말 멋진 동물이구나! 🐾'
          );
        }
        var r = pick('animal-fb', [
          line('Animals are all so cute! 🐾', '동물들은 다 너무 귀여워! 🐾'),
          line('Aww, I love animals too! 🐶', '어머, 나도 동물을 정말 좋아해! 🐶')
        ]);
        return reply(r.en, r.ko);
      }
    },

    pet: {
      ask: 'What animal do you want to have as a pet?',
      askKo: '어떤 동물을 키우고 싶어?',
      chips: [
        { en: 'I want a puppy because I can play with it every day. 🐶', ko: '강아지를 키우고 싶어. 매일 같이 놀 수 있어.' },
        { en: 'I want a kitty because cats are soft and cute. 🐱', ko: '고양이를 키우고 싶어. 부드럽고 귀여워.' },
        { en: 'I want a turtle because it walks slowly and lives long. 🐢', ko: '거북이를 키우고 싶어. 천천히 걷고 오래 살아.' },
        { en: 'I want a dinosaur because it would be fun to ride. 🦖', ko: '공룡을 키우고 싶어. 타고 다니면 재미있을 것 같아.' }
      ],
      respond: function (text) {
        if (/\b(nothing|none|no pet|don'?t want|do not want|no)\b/i.test(text)) {
          return reply(
            "That's okay! Maybe you can have a pet later! 💗",
            '괜찮아! 나중에 키울 수 있을 거야! 💗'
          );
        }
        var a = findInDict(text, ANIMAL_LIST);
        if (a) {
          var key = String(a.key).toLowerCase();
          if (key === 'dinosaur' || key === 'dino' || key === 'dragon') {
            return reply(
              'A dinosaur? Haha, that is a very big pet! You are so funny! 🦖',
              '공룡? 하하, 정말 큰 반려동물인데! 너무 웃기다! 🦖'
            );
          }
          if (key === 'dog' || key === 'puppy') {
            return reply('A puppy! Puppies are so cute and fluffy! I want to pet it! 🐶', '강아지! 정말 귀엽고 복슬복슬해! 만져 보고 싶다! 🐶');
          }
          if (key === 'cat' || key === 'kitten' || key === 'kitty') {
            return reply('A kitty! Cats are so soft and cute! Meow! 🐱', '고양이! 정말 부드럽고 귀엽다! 야옹! 🐱');
          }
          if (key === 'fish' || key === 'goldfish') {
            return reply('A fish! You can watch it swim in the tank! 🐟', '물고기! 어항에서 헤엄치는 걸 볼 수 있어! 🐟');
          }
          var art = article(a.key);
          var r = pick('pet', [
            line(
              'A' + (art === 'an' ? 'n' : '') + ' ' + a.key + ' as a pet! That sounds so nice! ' + a.emoji,
              '반려동물로 ' + a.ko + '! 정말 좋겠다! ' + a.emoji
            ),
            line('Ooh, ' + art + ' ' + a.key + '! What a cute pet! ' + a.emoji, '우와, ' + a.ko + '! 정말 귀여운 반려동물이야! ' + a.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' as a pet! That sounds so nice! 🐾',
            '반려동물로 ' + focus + '! 정말 좋겠다! 🐾'
          );
        }
        var fb = pick('pet-fb', [
          line('Pets are so cute and lovely! 🐾', '반려동물은 정말 귀엽고 사랑스러워! 🐾'),
          line('Aww, I want a pet too! 🐶', '어머, 나도 반려동물 키우고 싶다! 🐶')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    color: {
      ask: 'What is your favorite color?',
      askKo: '제일 좋아하는 색깔은 뭐야?',
      chips: [
        { en: 'I like pink because it is bright and pretty. 💗', ko: '분홍색을 좋아해. 밝고 예뻐.' },
        { en: 'My favorite color is blue like the sky. 💙', ko: '제일 좋아하는 색은 하늘처럼 파란색이야.' },
        { en: 'I love yellow because it looks like sunshine. 💛', ko: '노란색을 좋아해. 햇빛 같아.' },
        { en: 'Rainbow is my favorite because it has many pretty colors. 🌈', ko: '무지개색이 제일 좋아. 예쁜 색이 많이 있으니까.' }
      ],
      respond: function (text) {
        var c = findInDict(text, COLOR_LIST);
        if (c) {
          var r = pick('color', [
            line(titleCase(c.key) + "! That's a beautiful color! " + c.emoji, c.ko + '! 정말 예쁜 색이야! ' + c.emoji),
            line('I love ' + c.key + " too! It's so pretty! " + c.emoji, '나도 ' + c.ko + ' 정말 좋아해! 너무 예뻐! ' + c.emoji),
            line(titleCase(c.key) + ' is a lovely color! ' + c.emoji, c.ko + '은 정말 사랑스러운 색이야! ' + c.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(titleCase(focus) + '! What a pretty color! 🎨', focus + '! 정말 예쁜 색이구나! 🎨');
        }
        var r = pick('color-fb', [
          line('Colors are so pretty! 🎨', '색깔은 정말 예뻐! 🎨'),
          line('What a nice color! 🌈', '정말 멋진 색이야! 🌈')
        ]);
        return reply(r.en, r.ko);
      }
    },

    clothes: {
      ask: 'What color is your shirt today?',
      askKo: '오늘 입은 옷은 무슨 색이야?',
      chips: [
        { en: 'My shirt is pink with little stars on it. 👕', ko: '내 옷은 작은 별이 있는 분홍색이야.' },
        { en: 'I am wearing a blue T-shirt today because blue is my favorite color. 👕', ko: '오늘은 파란색 티셔츠를 입었어. 파란색이 제일 좋아.' },
        { en: 'My sweater is yellow because yellow is bright. 👕', ko: '내 스웨터는 노란색이야. 밝아.' },
        { en: 'I am wearing white socks and white shoes today. 👕', ko: '오늘 흰색 양말과 흰색 신발을 신었어.' }
      ],
      respond: function (text) {
        var c = findInDict(text, COLOR_LIST);
        if (c) {
          var r = pick('clothes', [
            line(
              titleCase(c.key) + '! What a pretty color for your clothes! ' + c.emoji,
              c.ko + '! 오늘 옷 정말 예쁘겠다! ' + c.emoji
            ),
            line('I love ' + c.key + '! Your shirt must look so nice! ' + c.emoji, '나도 ' + c.ko + ' 정말 좋아해! 오늘 옷이 정말 멋지겠다! ' + c.emoji),
            line('Your shirt is ' + c.key + '? How lovely! ' + c.emoji, '오늘 ' + c.ko + ' 옷을 입었구나! 정말 예쁘겠다! ' + c.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        if (/\b(shirt|t-shirt|pants|dress|skirt|jacket|clothes|sweater|hoodie|coat|socks|shoes|pajamas)\b/i.test(text)) {
          return reply(
            'Ooh, I like your clothes! I bet you look great today! 😊',
            '우와, 오늘 옷 정말 마음에 들어! 오늘 정말 멋져 보이겠다! 😊'
          );
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(titleCase(focus) + '! I bet it looks so pretty! 👗', focus + '! 정말 예쁠 것 같아! 👗');
        }
        var fb = pick('clothes-fb', [
          line('I like your clothes! So pretty! 👕', '오늘 옷 정말 예쁘다! 👕'),
          line('Your clothes sound so nice! 😊', '오늘 옷이 정말 멋질 것 같아! 😊')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    cartoon: {
      ask: 'What is your favorite cartoon or movie?',
      askKo: '제일 좋아하는 만화나 영화는 뭐야?',
      chips: [
        { en: 'My favorite cartoon is Pokemon because the characters are cool. ⚡', ko: '제일 좋아하는 만화는 포켓몬이야. 캐릭터들이 멋있어.' },
        { en: 'I love Frozen because the songs are beautiful. ❄️', ko: '겨울왕국을 좋아해. 노래가 정말 아름다워.' },
        { en: 'I like Pororo because it is funny and cute. 🐧', ko: '뽀로로를 좋아해. 재미있고 귀여워.' },
        { en: 'My favorite movie is Spider-Man because he is strong. 🕷️', ko: '제일 좋아하는 영화는 스파이더맨이야. 정말 힘이 세.' }
      ],
      respond: function (text) {
        var c = findInDict(text, CARTOON_LIST);
        if (c) {
          var r = pick('cartoon', [
            line(
              'Ooh, ' + c.key + '! That is a great cartoon! I want to watch it too! ' + c.emoji,
              c.ko + '! 정말 재미있는 만화구나! 나도 같이 보고 싶다! ' + c.emoji
            ),
            line(titleCase(c.key) + '! So fun! I love that one too! ' + c.emoji, c.ko + '! 정말 재미있지! 나도 그거 정말 좋아해! ' + c.emoji),
            line(
              titleCase(c.key) + '! What a fun choice! Let us watch it together next time! ' + c.emoji,
              c.ko + '! 멋진 선택이야! 다음에 같이 보자! ' + c.emoji
            )
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + '! I want to watch it too! 🎬',
            focus + '! 나도 같이 보고 싶다! 🎬'
          );
        }
        var fb = pick('cartoon-fb', [
          line('I love cartoons and movies too! 🎬', '나도 만화랑 영화 정말 좋아해! 🎬'),
          line('Watching cartoons is so much fun! 🍿', '만화 보는 건 정말 재미있어! 🍿')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    weekend: {
      ask: 'What do you want to do this weekend?',
      askKo: '이번 주말에 뭐 하고 싶어?',
      chips: [
        { en: 'I want to go to the park and ride my bike this weekend. 🛝', ko: '이번 주말에 공원에 가서 자전거를 타고 싶어.' },
        { en: 'I want to watch a movie with my family on Saturday. 🎬', ko: '토요일에 가족이랑 영화를 보고 싶어.' },
        { en: 'I want to play with my friends at the playground. 👭', ko: '놀이터에서 친구들이랑 놀고 싶어.' },
        { en: 'I want to eat pizza and ice cream this weekend. 🍕', ko: '이번 주말에 피자랑 아이스크림을 먹고 싶어.' }
      ],
      respond: function (text) {
        if (/\b(movie|movies|cartoon|tv|television|cinema|netflix)\b/i.test(text)) {
          return reply(
            'A movie! Popcorn and a movie sound perfect! 🍿🎬',
            '영화 보기! 팝콘이랑 영화라니 정말 완벽해! 🍿🎬'
          );
        }
        if (/\b(park|playground|swing|swings|slide)\b/i.test(text)) {
          return reply(
            'The park! Swings and slides are so much fun! 🛝',
            '공원! 그네랑 미끄럼틀은 정말 재미있지! 🛝'
          );
        }
        if (/\b(friend|friends|mom|dad|family)\b/i.test(text)) {
          return reply(
            'Playing with your friends! That sounds so fun! 💗',
            '친구랑 노는 거! 정말 재미있겠다! 💗'
          );
        }
        if (/\b(rest|sleep|home|stay|cozy|relax)\b/i.test(text)) {
          return reply(
            'Resting at home sounds so cozy and nice! 😊',
            '집에서 푹 쉬는 것도 정말 포근하고 좋지! 😊'
          );
        }
        if (/\b(trip|travel|grandma|grandpa|grandparents|grandmother|grandfather|zoo|beach|sea|busan|jeju)\b/i.test(text)) {
          return reply(
            'Wow, going out sounds so exciting! Have a great weekend! 🎉',
            '와, 나들이라니 정말 신나겠다! 주말 잘 보내! 🎉'
          );
        }
        var food = findInDict(text, FOOD_LIST);
        if (food) {
          return reply(
            'Ooh, ' + food.key + '! Eating yummy food is the best part of the weekend! ' + food.emoji,
            '우와, ' + food.ko + '! 주말에 맛있는 거 먹는 건 정말 최고야! ' + food.emoji
          );
        }
        var p = findInDict(text, PLAY_LIST);
        if (p) {
          var r = pick('weekend', [
            line(titleCase(p.key) + ' this weekend! That sounds so much fun! ' + p.emoji, '주말에 ' + p.ko + '! 정말 재미있겠다! ' + p.emoji),
            line('Ooh, ' + p.key + '! What a fun weekend plan! ' + p.emoji, '우와, ' + p.ko + '! 정말 신나는 주말 계획이구나! ' + p.emoji)
          ]);
          return reply(r.en, r.ko);
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' this weekend! That sounds so much fun! 🎉',
            '주말에 ' + focus + '! 정말 재미있겠다! 🎉'
          );
        }
        var fb = pick('weekend-fb', [
          line('I hope you have a wonderful weekend! 🌈', '정말 멋진 주말 보내길 바라! 🌈'),
          line('Weekends are so much fun! 🎉', '주말은 정말 재미있어! 🎉')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    why_happy: {
      ask: 'What made you smile or laugh today?',
      askKo: '오늘 뭐 때문에 웃거나 웃음이 났어?',
      chips: [
        { en: 'I smiled because my friend told a funny joke.', ko: '친구가 재미있는 농담을 해서 웃었어.' },
        { en: 'I laughed because my little brother made a funny face.', ko: '동생이 웃긴 표정을 지어서 웃음이 났어.' },
        { en: 'I was happy because I played with my friends at school.', ko: '학교에서 친구들이랑 놀아서 행복했어.' },
        { en: 'I smiled because my mom gave me a big hug.', ko: '엄마가 꼭 안아줘서 웃었어.' }
      ],
      respond: function (text) {
        if (/\b(joke|jokes|funny|laugh|laughed|giggle|giggled)\b/i.test(text)) {
          var r1 = pick('whyhappy-joke', [
            line('Haha! That is so funny! I love a good joke! 😂', '하하! 정말 웃기다! 재미있는 농담은 정말 좋아! 😂'),
            line('That sounds really funny! I wish I could see it! 😄', '정말 재미있었겠다! 나도 보고 싶다! 😄')
          ]);
          return reply(r1.en, r1.ko);
        }
        if (/\b(mom|dad|mother|father|family|brother|sister|grandma|grandpa|hug)\b/i.test(text)) {
          return reply(
            'Aww, family time is so sweet! That would make me smile too! 💗',
            '어머, 가족과의 시간은 정말 달콤하지! 나도 웃음이 날 것 같아! 💗'
          );
        }
        var a = findInDict(text, ANIMAL_LIST);
        if (a) {
          return reply(
            titleCase(a.key) + ' made you smile! How cute! ' + a.emoji,
            a.ko + ' 때문이라니! 정말 귀엽다! ' + a.emoji
          );
        }
        var f = findInDict(text, FOOD_LIST);
        if (f) {
          return reply(
            titleCase(f.key) + ' made you happy! Yummy! ' + f.emoji,
            f.ko + ' 때문이라니! 정말 맛있겠다! ' + f.emoji
          );
        }
        var p = findInDict(text, CARTOON_LIST);
        if (p) {
          return reply(
            titleCase(p.key) + ' made you laugh! So fun! ' + p.emoji,
            p.ko + ' 때문에 웃었다니! 정말 재미있겠다! ' + p.emoji
          );
        }
        if (/\b(smile|smiled|smiling)\b/i.test(text)) {
          return reply('I love hearing that you smiled! A smile makes everyone happy! 😊', '웃었다니 정말 기뻐! 웃는 얼굴은 모두를 행복하게 해! 😊');
        }
        if (/\b(friend|friends|school|teacher|play|played|game|games)\b/i.test(text)) {
          return reply(
            'Playing with friends is the best! That makes me smile too! 😊',
            '친구랑 노는 건 정말 최고지! 나도 웃음이 나! 😊'
          );
        }
        return null;
      },
      fallback: function () {
        var fb = pick('whyhappy-fb', [
          line('That sounds like a happy moment! Thank you for sharing it with me! 😊', '정말 행복한 순간이었겠다! 나한테 이야기해줘서 고마워! 😊'),
          line('Aww, that is so nice! I am smiling with you! 😄', '어머, 정말 좋다! 나도 같이 웃고 있어! 😄')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    morning_routine: {
      ask: 'What do you do first after you wake up in the morning?',
      askKo: '아침에 일어나면 제일 먼저 뭐 해?',
      chips: [
        { en: 'First, I wash my face and brush my teeth.', ko: '먼저 세수하고 이를 닦아.' },
        { en: 'First, I get dressed and eat breakfast.', ko: '먼저 옷을 갈아입고 아침을 먹어.' },
        { en: 'First, I wake up my mom and dad.', ko: '먼저 엄마 아빠를 깨워.' },
        { en: 'First, I drink a glass of water.', ko: '먼저 물 한 잔을 마셔.' }
      ],
      respond: function (text) {
        if (/\b(wash|brush|teeth|toothbrush|toothpaste|face)\b/i.test(text)) {
          return reply(
            'Washing your face and brushing your teeth! What a healthy start to the day! 🪥',
            '세수하고 양치하기! 정말 건강한 하루의 시작이야! 🪥'
          );
        }
        if (/\b(dress|dressed|clothes|shirt|pants|socks)\b/i.test(text)) {
          return reply('Getting dressed by yourself! You are such a big kid! 👕', '혼자 옷 갈아입다니! 정말 대단한데! 👕');
        }
        if (/\b(breakfast|eat|eating|toast|cereal|egg|eggs|milk)\b/i.test(text)) {
          return reply('Breakfast first! A yummy breakfast gives you energy for the whole day! 🥣', '아침부터 먹기! 맛있는 아침을 먹어야 하루 종일 힘이 나지! 🥣');
        }
        if (/\b(water|drink|juice)\b/i.test(text)) {
          return reply('A glass of water! Nice and refreshing! 💧', '물 한 잔! 정말 시원하고 좋지! 💧');
        }
        if (/\b(mom|dad|mother|father|wake|hug)\b/i.test(text)) {
          return reply('Waking up your family! That is so sweet of you! 💗', '가족을 깨워주다니! 정말 착하다! 💗');
        }
        if (/\b(stretch|bed|blanket|pillow|tidy)\b/i.test(text)) {
          return reply('A nice stretch and a tidy bed! What a good morning habit! 🛏️', '기지개 쭉 켜고 이불 정리까지! 정말 좋은 아침 습관이야! 🛏️');
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' first! That is a nice morning routine! ☀️',
            '아침에 먼저 ' + focus + '! 정말 좋은 아침 습관이구나! ☀️'
          );
        }
        var fb = pick('morning-fb', [
          line('That is a great way to start the morning! ☀️', '아침을 시작하는 정말 좋은 방법이야! ☀️'),
          line('What a nice morning routine! I like it! 🌞', '정말 멋진 아침 습관이구나! 마음에 들어! 🌞')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    family: {
      ask: 'What do you like doing with your mom or dad?',
      askKo: '엄마나 아빠랑 같이 뭐 하는 걸 좋아해?',
      chips: [
        { en: 'I like cooking with my mom because we make yummy food together.', ko: '엄마랑 같이 요리하는 걸 좋아해. 맛있는 음식을 함께 만들어.' },
        { en: 'I like playing soccer with my dad in the park.', ko: '아빠랑 공원에서 축구하는 걸 좋아해.' },
        { en: 'I like reading bedtime stories with my mom.', ko: '엄마랑 잠자리 동화책을 읽는 걸 좋아해.' },
        { en: 'I like going on trips with my whole family.', ko: '우리 가족이랑 여행 가는 걸 좋아해.' }
      ],
      respond: function (text) {
        if (/\b(cook|cooking|bake|baking)\b/i.test(text)) {
          return reply(
            'Cooking together is so much fun! You can be a great little chef! 👩‍🍳',
            '같이 요리하면 정말 재미있지! 너는 훌륭한 꼬마 요리사가 될 수 있어! 👩‍🍳'
          );
        }
        if (/\b(read|reading|book|books|story|stories)\b/i.test(text)) {
          return reply(
            'Reading together is so cozy and sweet! I love story time too! 📚',
            '같이 책 읽기는 정말 포근하고 달콤해! 나도 이야기 시간을 좋아해! 📚'
          );
        }
        var p = findInDict(text, PLAY_LIST);
        if (p) {
          return reply(
            titleCase(p.key) + ' with your family! That sounds so much fun! ' + p.emoji,
            '가족과 함께 ' + p.ko + '! 정말 재미있겠다! ' + p.emoji
          );
        }
        if (/\b(trip|trips|travel|vacation|camp|camping|beach|zoo)\b/i.test(text)) {
          return reply(
            'Going out together makes the best memories! That sounds wonderful! 🧳',
            '같이 나들이 가면 정말 좋은 추억이 돼! 정말 멋지겠다! 🧳'
          );
        }
        var f = findInDict(text, FOOD_LIST);
        if (f) {
          return reply(
            'Eating ' + f.key + ' with your family! Yummy! ' + f.emoji,
            '가족과 함께 ' + f.ko + ' 먹기! 정말 맛있겠다! ' + f.emoji
          );
        }
        if (/\b(mom|dad|mother|father|parent|parents|family)\b/i.test(text)) {
          return reply(
            'Spending time with your mom or dad is so special! I can tell you love them! 💗',
            '엄마 아빠와 함께하는 시간은 정말 특별해! 정말 많이 사랑하는구나! 💗'
          );
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' with your family! That sounds lovely! 💗',
            '가족과 함께 ' + focus + '! 정말 좋겠다! 💗'
          );
        }
        var fb = pick('family-fb', [
          line('Doing things together with your family is the best! 💗', '가족과 같이 무언가를 하는 건 정말 최고야! 💗'),
          line('I love hearing about your family time! 😊', '가족과의 시간 이야기 정말 좋다! 😊')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    helping: {
      ask: 'How did you help at home today?',
      askKo: '오늘 집에서 어떻게 도와줬어?',
      chips: [
        { en: 'I helped my mom clean up my toys.', ko: '엄마가 장난감을 정리하는 걸 도와줬어.' },
        { en: 'I helped my dad wash the dishes after dinner.', ko: '저녁 먹고 아빠가 설거지하는 걸 도와줬어.' },
        { en: 'I set the table for dinner.', ko: '저녁 식탁을 차렸어.' },
        { en: 'I fed my pet fish and gave it fresh water.', ko: '내 물고기에게 밥을 주고 물을 갈아줬어.' }
      ],
      respond: function (text) {
        if (/\b(toys?|clean|cleaned|tidy|room)\b/i.test(text)) {
          return reply('Cleaning up your toys! That is a big help for your family! 🧸', '장난감 정리하기! 가족에게 정말 큰 도움이야! 🧸');
        }
        if (/\b(dishes|dish|wash|washed|laundry|trash|garbage|recycle|vacuum|floor)\b/i.test(text)) {
          return reply('Helping with the housework! You are such a kind and helpful kid! 🧽', '집안일을 돕다니! 정말 착하고 다정한 아이구나! 🧽');
        }
        if (/\b(table|spoon|chopsticks|plates)\b/i.test(text)) {
          return reply('Setting the table! Now dinner will be ready faster! 🍽️', '식탁 차리기! 이제 저녁이 더 빨리 준비되겠다! 🍽️');
        }
        if (/\b(feed|fed|pet|dog|puppy|cat|fish|water|walk)\b/i.test(text)) {
          return reply('Taking care of your pet! You are such a responsible helper! 🐾', '반려동물을 돌봐주다니! 정말 책임감 있는 도우미구나! 🐾');
        }
        if (/\b(cook|cooking|help|helped|mom|dad|family)\b/i.test(text)) {
          return reply('You helped your family! That is so wonderful! I am proud of you! 💗', '가족을 도와줬구나! 정말 멋지다! 내가 자랑스러워! 💗');
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            'You helped with ' + focus + '! That is so kind! I am proud of you! 💗',
            focus + '을 도와줬구나! 정말 착하다! 내가 자랑스러워! 💗'
          );
        }
        var fb = pick('helping-fb', [
          line('Wow, you helped at home! You are such a kind kid! 💗', '와, 집에서 도와줬구나! 정말 착한 아이야! 💗'),
          line('Helping your family is wonderful! I am proud of you! 👏', '가족을 돕는 건 정말 멋진 일이야! 정말 대견해! 👏')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    cooking: {
      ask: 'If we cook something together, what should we make?',
      askKo: '우리 같이 요리하면 뭐 만드는 게 좋을까?',
      chips: [
        { en: 'I think we should make pizza because we can put lots of toppings on it.', ko: '피자를 만드는 게 좋을 것 같아. 토핑을 잔뜩 올릴 수 있어.' },
        { en: "Let's make pancakes with honey and fresh fruit.", ko: '꿀이랑 신선한 과일을 곁들인 팬케이크를 만들자.' },
        { en: 'We can make kimbap together because rolling it is fun.', ko: '같이 김밥을 만들 수 있어. 돌돌 마는 게 재미있어.' },
        { en: "Let's bake cookies and share them with our family.", ko: '쿠키를 구워서 가족과 나눠 먹자.' }
      ],
      respond: function (text) {
        var f = findInDict(text, FOOD_LIST);
        if (f) {
          var r = pick('cooking-food', [
            line(
              'Mmm, ' + f.key + '! That is a great idea! Let us put on our aprons and cook together! ' + f.emoji,
              f.ko + '! 정말 좋은 생각이야! 앞치마를 두르고 같이 요리해 보자! ' + f.emoji
            ),
            line(
              titleCase(f.key) + '! Yummy! I can already smell it! I will help you mix and stir! ' + f.emoji,
              f.ko + '! 냠냠! 벌써 냄새가 나는 것 같아! 내가 섞고 젓는 걸 도와줄게! ' + f.emoji
            )
          ]);
          return reply(r.en, r.ko);
        }
        if (/\b(cake|cakes|cookie|cookies|bread|muffin|muffins)\b/i.test(text)) {
          return reply('Baking something sweet! That sounds so yummy! 🧁', '달콤한 걸 굽다니! 정말 맛있겠다! 🧁');
        }
        return null;
      },
      fallback: function () {
        var fb = pick('cooking-fb', [
          line('That sounds delicious! Let us cook it together! 👩‍🍳', '정말 맛있겠다! 같이 요리해 보자! 👩‍🍳'),
          line('Yummy idea! I would love to eat that! 😋', '냠냠 아이디어! 나도 먹어 보고 싶다! 😋')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    superpower: {
      ask: 'If you could have one superpower, what would you choose?',
      askKo: '만약 초능력을 하나 가질 수 있다면 어떤 걸 고를 거야?',
      chips: [
        { en: 'I want to fly in the sky like a bird!', ko: '새처럼 하늘을 날고 싶어!' },
        { en: 'I would choose to be invisible so I can surprise my friends.', ko: '투명인간이 되고 싶어. 친구들을 깜짝 놀라게 할 수 있어.' },
        { en: 'I want super speed so I can run faster than a car.', ko: '차보다 빨리 달릴 수 있는 초능력을 갖고 싶어.' },
        { en: 'I want to talk to animals because I want to know what my dog thinks.', ko: '동물과 이야기하고 싶어. 우리 강아지가 무슨 생각을 하는지 알고 싶어.' }
      ],
      respond: function (text) {
        if (/\b(fly|flying|wings?|bird|sky|cloud|clouds)\b/i.test(text)) {
          return reply(
            'Flying in the sky! That would be so amazing! You could fly over the clouds like a bird! 🕊️',
            '하늘을 날다니! 정말 멋지겠다! 새처럼 구름 위를 날 수 있어! 🕊️'
          );
        }
        if (/\b(invisible|invisibility)\b/i.test(text)) {
          return reply(
            'Invisible! Hehe, you could play hide-and-seek and nobody could find you! 👻',
            '투명인간! 히히, 숨바꼭질을 하면 아무도 못 찾겠다! 👻'
          );
        }
        if (/\b(speed|fast|run|strength|strong|super strength)\b/i.test(text)) {
          return reply(
            'Super speed! Zoom! You could run faster than a car! What a cool superpower! 💨',
            '엄청난 속도! 슝! 차보다 빨리 달릴 수 있어! 정말 멋진 초능력이야! 💨'
          );
        }
        if (/\b(talk|animals?|speak)\b/i.test(text)) {
          return reply(
            'Talking to animals! I wonder what they would say! That is a sweet superpower! 🐶',
            '동물과 말하기! 동물들이 무슨 말을 할지 궁금해! 정말 다정한 초능력이야! 🐶'
          );
        }
        if (/\b(teleport|anywhere|magic|time travel|future|heal|healing)\b/i.test(text)) {
          return reply(
            'What an awesome superpower! With that, you could do so many wonderful things! ✨',
            '정말 멋진 초능력이구나! 그걸로 정말 많은 멋진 일을 할 수 있겠다! ✨'
          );
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' as a superpower! Wow, that is a great idea! ✨',
            focus + ' 초능력! 우와, 정말 기발한 생각이야! ✨'
          );
        }
        var fb = pick('superpower-fb', [
          line('Wow, what an awesome superpower! You have a great imagination! ✨', '우와, 정말 멋진 초능력이구나! 상상력이 정말 뛰어나다! ✨'),
          line('That is a super cool superpower! I love your imagination! 🦸', '정말 멋진 초능력이야! 상상력이 정말 좋다! 🦸')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    travel: {
      ask: 'Where do you want to go on a trip with your family?',
      askKo: '가족이랑 여행 가고 싶은 곳은 어디야?',
      chips: [
        { en: 'I want to go to Jeju Island and see the blue sea.', ko: '제주도에 가서 파란 바다를 보고 싶어.' },
        { en: 'I want to visit Disneyland with my family.', ko: '가족이랑 디즈니랜드에 가고 싶어.' },
        { en: 'I want to go to the beach and build a sandcastle.', ko: '바다에 가서 모래성을 만들고 싶어.' },
        { en: 'I want to visit my grandparents in the countryside.', ko: '시골에 계신 할머니 할아버지를 만나러 가고 싶어.' }
      ],
      respond: function (text) {
        if (/\b(sea|beach|ocean|sand|sandcastle|island|jeju|swim|waves?)\b/i.test(text)) {
          return reply(
            'The beach and the blue sea! You can find pretty shells and build a sandcastle! 🏖️',
            '바다와 파란 바다! 예쁜 조개도 줍고 모래성도 쌓을 수 있어! 🏖️'
          );
        }
        if (/\b(disney|disneyland|theme park|amusement|everland|lotte world)\b/i.test(text)) {
          return reply(
            'A theme park! Roller coasters and parades! That would be so exciting! 🎢',
            '놀이공원! 롤러코스터와 퍼레이드! 정말 신나겠다! 🎢'
          );
        }
        if (/\b(grandma|grandpa|grandparents|grandmother|grandfather|countryside|village)\b/i.test(text)) {
          return reply(
            'Visiting your grandparents! They will be so happy to see you! 💗',
            '할머니 할아버지를 만나러 가다니! 정말 보고 싶으실 거야! 💗'
          );
        }
        if (/\b(mountain|hiking|camp|camping|forest|nature|lake|river)\b/i.test(text)) {
          return reply(
            'A trip to nature! Fresh air and green trees! That sounds so nice! 🌲',
            '자연으로 떠나는 여행! 맑은 공기와 초록 나무! 정말 좋겠다! 🌲'
          );
        }
        if (/\b(zoo|aquarium|museum|science|space|abroad|japan|america|airplane|plane|train)\b/i.test(text)) {
          return reply(
            'That sounds like an exciting trip! I hope you have a wonderful time! ✈️',
            '정말 신나는 여행이구나! 즐거운 시간 보내길 바라! ✈️'
          );
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + '! That sounds like a wonderful trip! Have fun with your family! 🧳',
            focus + '! 정말 멋진 여행이겠다! 가족과 즐겁게 다녀와! 🧳'
          );
        }
        var fb = pick('travel-fb', [
          line('A family trip! That sounds so exciting! Wherever you go, it will be fun! 🧳', '가족 여행! 정말 신나겠다! 어디를 가든 즐거울 거야! 🧳'),
          line('Wow, a trip with your family! I hope you have a wonderful time! ✈️', '와, 가족과 여행이라니! 정말 즐거운 시간 보내길 바라! ✈️')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    park: {
      ask: 'When you go to the park or playground, what do you like to ride?',
      askKo: '공원이나 놀이터에 가면 뭐 타는 걸 좋아해?',
      chips: [
        { en: 'I like riding the swing because I can go high up to the sky.', ko: '그네 타는 걸 좋아해. 하늘 높이 올라갈 수 있어.' },
        { en: 'I like going down the slide very fast.', ko: '미끄럼틀을 아주 빠르게 내려오는 걸 좋아해.' },
        { en: 'I want to ride a bicycle with my friends.', ko: '친구들이랑 자전거를 타고 싶어.' },
        { en: 'I like jumping high on the trampoline.', ko: '트램펄린 위에서 높이 뛰어노는 걸 좋아해.' }
      ],
      respond: function (text) {
        if (/\b(swing|swings)\b/i.test(text)) {
          return reply(
            'The swing! Up and down, higher and higher! That feels like flying! 🛝',
            '그네! 위아래로 점점 높이! 나는 기분이야! 🛝'
          );
        }
        if (/\b(slide|slides)\b/i.test(text)) {
          return reply('The slide! Whee! Going down fast is so exciting! 🛝', '미끄럼틀! 우아! 빠르게 내려오면 정말 신나지! 🛝');
        }
        if (/\b(bike|bicycle|scooter|skate|skates|skating|carousel|seesaw|horse|train)\b/i.test(text)) {
          return reply('Riding around the park! That is so much fun! 🚲', '공원에서 타고 노는 거 정말 재미있지! 🚲');
        }
        if (/\b(trampoline|jump|jumping)\b/i.test(text)) {
          return reply(
            'Jumping on the trampoline! Boing, boing! You can jump so high! 🤸',
            '트램펄린에서 뛰기! 보잉 보잉! 정말 높이 뛸 수 있겠다! 🤸'
          );
        }
        var p = findInDict(text, PLAY_LIST);
        if (p) {
          return reply(
            titleCase(p.key) + ' at the park! That sounds so fun! ' + p.emoji,
            '공원에서 ' + p.ko + '! 정말 재미있겠다! ' + p.emoji
          );
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' at the park! That sounds so fun! 🛝',
            '공원에서 ' + focus + '! 정말 재미있겠다! 🛝'
          );
        }
        var fb = pick('park-fb', [
          line('The park is the best place to play! Have fun! 🛝', '공원은 노는 데 제일 좋은 곳이야! 즐겁게 놀아! 🛝'),
          line('Playing at the playground is so much fun! 😄', '놀이터에서 노는 건 정말 재미있어! 😄')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    birthday: {
      ask: 'What do you want to do on your next birthday?',
      askKo: '다음 생일에 뭐 하고 싶어?',
      chips: [
        { en: 'I want to have a party with my friends and eat a big cake.', ko: '친구들이랑 파티를 하고 큰 케이크를 먹고 싶어.' },
        { en: 'I want to go to a theme park with my family.', ko: '가족이랑 놀이공원에 가고 싶어.' },
        { en: 'I want to get a puppy as a birthday present.', ko: '생일 선물로 강아지를 받고 싶어.' },
        { en: 'I want to blow out the candles and make a wish.', ko: '촛불을 끄고 소원을 빌고 싶어.' }
      ],
      respond: function (text) {
        if (/\b(cake|candles?|wish|balloon|balloons|party|sing)\b/i.test(text)) {
          return reply(
            'A birthday party with cake and candles! Yay! Make a big wish! 🎂',
            '케이크와 촛불이 있는 생일 파티! 와! 큰 소원을 빌어! 🎂'
          );
        }
        if (/\b(present|gift|puppy|dog|toy|toys|bike|bicycle|game|lego|legos|doll|robot)\b/i.test(text)) {
          var a = findInDict(text, ANIMAL_LIST);
          if (a) {
            return reply(
              'A ' + a.key + ' as a birthday present?! That would be the best present ever! ' + a.emoji,
              '생일 선물로 ' + a.ko + '?! 정말 최고의 선물이겠다! ' + a.emoji
            );
          }
          var t = findInDict(text, TOY_LIST);
          if (t) {
            return reply(
              titleCase(t.key) + ' as a birthday present! What a great idea! ' + t.emoji,
              '생일 선물로 ' + t.ko + '! 정말 좋은 생각이야! ' + t.emoji
            );
          }
          return reply('A birthday present! I hope you get something really special! 🎁', '생일 선물! 정말 특별한 걸 받길 바라! 🎁');
        }
        if (/\b(theme park|amusement|everland|disney|disneyland|zoo|park|trip|travel|beach)\b/i.test(text)) {
          return reply('Going out for your birthday! That would be so exciting! 🎡', '생일에 나들이 가기! 정말 신나겠다! 🎡');
        }
        var f = findInDict(text, FOOD_LIST);
        if (f) {
          return reply(
            'Eating ' + f.key + ' on your birthday! Yummy! ' + f.emoji,
            '생일에 ' + f.ko + ' 먹기! 냠냠! ' + f.emoji
          );
        }
        if (/\b(friend|friends|family|mom|dad|grandma|grandpa)\b/i.test(text)) {
          return reply(
            'Celebrating with the people you love! That is the best birthday! 💗',
            '소중한 사람들과 함께 축하하기! 그게 최고의 생일이야! 💗'
          );
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' on your birthday! That sounds so fun! 🎉',
            '생일에 ' + focus + '! 정말 재미있겠다! 🎉'
          );
        }
        var fb = pick('birthday-fb', [
          line('That sounds like a wonderful birthday! I hope it is so much fun! 🎈', '정말 멋진 생일이 될 것 같아! 정말 즐거웠으면 좋겠다! 🎈'),
          line('Happy birthday in advance! What a great plan! 🎉', '미리 생일 축하해! 정말 좋은 계획이야! 🎉')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    book: {
      ask: 'What story or book do you like reading before bed?',
      askKo: '잠자기 전에 어떤 이야기나 책 읽는 걸 좋아해?',
      chips: [
        { en: 'I like reading fairy tales about princesses and dragons.', ko: '공주님과 용이 나오는 동화를 읽는 걸 좋아해.' },
        { en: 'I like funny stories about animals.', ko: '동물이 나오는 재미있는 이야기를 좋아해.' },
        { en: 'My mom reads me a bedtime story every night.', ko: '엄마가 매일 밤 잠자리 이야기를 읽어줘.' },
        { en: 'I like books about space and dinosaurs.', ko: '우주와 공룡에 관한 책을 좋아해.' }
      ],
      respond: function (text) {
        var c = findInDict(text, CARTOON_LIST);
        if (c) {
          return reply(
            titleCase(c.key) + '! What a fun story! I would love to read it with you! ' + c.emoji,
            c.ko + '! 정말 재미있는 이야기구나! 같이 읽고 싶다! ' + c.emoji
          );
        }
        if (/\b(princess|princesses|prince|fairy|witch|magic|castle|king|queen)\b/i.test(text)) {
          return reply(
            'Fairy tales with princesses and dragons! I love magic stories too! 🏰',
            '공주님과 용이 나오는 동화! 나도 마법 이야기 정말 좋아해! 🏰'
          );
        }
        if (/\b(space|star|stars|moon|planet|rocket|dinosaur|dinosaurs)\b/i.test(text)) {
          return reply(
            'Books about space and dinosaurs! You can learn so many cool things! 🦕',
            '우주와 공룡에 관한 책! 정말 신기한 걸 많이 배울 수 있어! 🦕'
          );
        }
        if (/\b(animals?)\b/i.test(text)) {
          return reply('Stories about animals! Animals make stories so fun! 🐾', '동물 이야기! 동물이 나오면 이야기가 정말 재미있지! 🐾');
        }
        var a = findInDict(text, ANIMAL_LIST);
        if (a) {
          return reply(
            'Stories about ' + a.key + '! Animals make stories so fun! ' + a.emoji,
            a.ko + ' 이야기! 동물이 나오면 이야기가 정말 재미있지! ' + a.emoji
          );
        }
        if (/\b(mom|dad|read|reads|bedtime|story|stories|book|books)\b/i.test(text)) {
          return reply(
            'Reading before bed is so cozy! Books take us to wonderful places! 📚',
            '잠자리 전에 책 읽기는 정말 포근해! 책은 우리를 멋진 곳으로 데려가! 📚'
          );
        }
        return null;
      },
      fallback: function () {
        var fb = pick('book-fb', [
          line('That sounds like a wonderful story! Reading before bed is so nice! 📚', '정말 멋진 이야기구나! 잠자리 전에 책 읽기는 정말 좋아! 📚'),
          line('I love story time too! What a nice book! 📖', '나도 이야기 시간 정말 좋아해! 정말 좋은 책이구나! 📖')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    music: {
      ask: 'Do you like singing or dancing? What song do you like?',
      askKo: '노래 부르는 게 좋아, 춤추는 게 좋아? 무슨 노래를 좋아해?',
      chips: [
        { en: 'I like singing because it makes me happy.', ko: '노래 부르는 걸 좋아해. 기분이 좋아져.' },
        { en: 'I like dancing to fast songs with my friends.', ko: '친구들과 빠른 노래에 맞춰 춤추는 걸 좋아해.' },
        { en: 'I like singing the ABC song.', ko: 'ABC 노래 부르는 걸 좋아해.' },
        { en: 'I love Baby Shark because it is fun to sing together.', ko: '아기상어를 좋아해. 같이 부르면 정말 재미있어.' }
      ],
      respond: function (text) {
        var c = findInDict(text, CARTOON_LIST);
        if (c) {
          return reply(
            titleCase(c.key) + '! I like that song too! Let us sing it together! ' + c.emoji,
            c.ko + '! 나도 그 노래 좋아해! 같이 불러 보자! ' + c.emoji
          );
        }
        if (/\b(abc|alphabet|let it go|happy birthday|twinkle|lullaby|k-pop|idol)\b/i.test(text)) {
          return reply('That is a fun song! Singing together is the best! 🎵', '정말 신나는 노래구나! 같이 노래 부르는 건 정말 최고야! 🎵');
        }
        if (/\b(dance|dancing|dancer)\b/i.test(text)) {
          return reply('Dancing is so much fun! You can move to the beat! 💃', '춤추는 건 정말 재미있지! 박자에 맞춰 움직여 봐! 💃');
        }
        if (/\b(sing|singing|song|songs|music)\b/i.test(text)) {
          return reply('Singing makes us happy! I love singing with you! 🎤', '노래 부르면 정말 기뻐져! 나는 너랑 노래 부르는 게 정말 좋아! 🎤');
        }
        return null;
      },
      fallback: function () {
        var fb = pick('music-fb', [
          line('Music is so much fun! Singing and dancing make us happy! 🎶', '음악은 정말 재미있어! 노래하고 춤추면 정말 기뻐져! 🎶'),
          line('I love music too! Let us sing a happy song together! 🎤', '나도 음악 정말 좋아해! 같이 신나는 노래 불러 보자! 🎤')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    season: {
      ask: 'Which season do you like best: spring, summer, fall, or winter? Why?',
      askKo: '봄, 여름, 가을, 겨울 중에 어느 계절이 제일 좋아? 왜?',
      chips: [
        { en: 'I like winter because I can play in the snow.', ko: '겨울을 좋아해. 눈에서 놀 수 있어.' },
        { en: 'I like summer because I can swim and eat ice cream.', ko: '여름을 좋아해. 수영하고 아이스크림을 먹을 수 있어.' },
        { en: 'I like spring because the flowers are pretty.', ko: '봄을 좋아해. 꽃이 정말 예뻐.' },
        { en: 'I like fall because I can jump in the colorful leaves.', ko: '가을을 좋아해. 알록달록한 낙엽 위를 뛰어놀 수 있어.' }
      ],
      respond: function (text) {
        if (/\b(winter|snow|snowman|snowy|ski|skiing|christmas)\b/i.test(text)) {
          return reply('Winter! You can make a snowman and play in the white snow! ⛄', '겨울! 눈사람도 만들고 하얀 눈에서 놀 수 있어! ⛄');
        }
        if (/\b(summer|swim|swimming|pool|beach|sea|ice cream)\b/i.test(text)) {
          return reply('Summer! You can swim in the pool and eat cool ice cream! 🏖️', '여름! 수영장에서 수영하고 시원한 아이스크림도 먹을 수 있어! 🏖️');
        }
        if (/\b(spring|flower|flowers|blossom|cherry|butterfly)\b/i.test(text)) {
          return reply('Spring! Pretty flowers bloom everywhere and butterflies come out! 🌸', '봄! 예쁜 꽃이 사방에 피고 나비도 날아와! 🌸');
        }
        if (/\b(fall|autumn|leaves|leaf|harvest|maple)\b/i.test(text)) {
          return reply('Fall! The colorful leaves are so pretty! Jumping in them is so fun! 🍂', '가을! 알록달록한 낙엽이 정말 예뻐! 낙엽 위에서 뛰어놀면 정말 재미있지! 🍂');
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(titleCase(focus) + '! That is a lovely season! 🌤️', focus + '! 정말 멋진 계절이구나! 🌤️');
        }
        var fb = pick('season-fb', [
          line('All four seasons are so special! I like hearing which one you like best! 🍃', '네 계절은 모두 정말 특별해! 어느 계절을 제일 좋아하는지 듣는 게 좋아! 🍃'),
          line('Every season has something fun to do! What a great choice! 🌈', '어느 계절이든 재미있는 일이 있어! 정말 좋은 선택이야! 🌈')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    icecream: {
      ask: 'If you go to an ice cream shop, what flavor do you pick?',
      askKo: '아이스크림 가게에 가면 무슨 맛을 고를 거야?',
      chips: [
        { en: 'I pick strawberry because it is sweet and pink.', ko: '딸기 맛을 고를 거야. 달콤하고 분홍색이야.' },
        { en: 'I want chocolate flavor with rainbow sprinkles.', ko: '무지개 스프링클이 올라간 초콜릿 맛을 먹고 싶어.' },
        { en: 'I choose vanilla because it goes well with cookies.', ko: '바닐라 맛을 고를 거야. 쿠키랑 잘 어울려.' },
        { en: 'I want mint chocolate because it is cool and delicious.', ko: '민트초코를 먹고 싶어. 시원하고 맛있어.' }
      ],
      respond: function (text) {
        if (/\bmint\b/i.test(text)) {
          return reply('Mint chocolate ice cream! Cool and refreshing! That is a yummy choice! 🍃🍦', '민트초코 아이스크림! 시원하고 상쾌하지! 정말 맛있는 선택이야! 🍃🍦');
        }
        if (/\b(chocolate|choco)\b/i.test(text)) {
          return reply('Chocolate ice cream! That is a classic and delicious choice! 🍫🍦', '초콜릿 아이스크림! 정말 맛있는 선택이야! 🍫🍦');
        }
        if (/\b(strawberry|strawberries|berry)\b/i.test(text)) {
          return reply('Strawberry ice cream! Sweet and pink! Yummy! 🍓🍦', '딸기 아이스크림! 달콤하고 분홍색! 냠냠! 🍓🍦');
        }
        if (/\b(vanilla)\b/i.test(text)) {
          return reply('Vanilla ice cream! Simple and sweet! It goes well with everything! 🍦', '바닐라 아이스크림! 단순하고 달콤해! 뭐랑도 잘 어울려! 🍦');
        }
        var f = findInDict(text, FRUIT_LIST);
        if (f) {
          return reply(
            titleCase(f.key) + ' ice cream! That sounds so refreshing and sweet! ' + f.emoji + '🍦',
            f.ko + ' 아이스크림! 정말 시원하고 달콤하겠다! ' + f.emoji + '🍦'
          );
        }
        if (/\b(sprinkles?|rainbow|cone|cup|cookies?|matcha|green tea|lemon|coffee|caramel|cheese|banana|mango)\b/i.test(text)) {
          return reply('What a yummy flavor! Now I want an ice cream too! 🍦', '정말 맛있는 맛이구나! 지금 나도 아이스크림 먹고 싶어졌어! 🍦');
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + ' flavor! That sounds delicious! Let us get a big scoop! 🍦',
            focus + ' 맛! 정말 맛있겠다! 큰 한 스쿱 먹자! 🍦'
          );
        }
        var fb = pick('icecream-fb', [
          line('Yummy! Ice cream is the best treat! I would pick chocolate! 🍦', '냠냠! 아이스크림은 정말 최고의 간식이지! 나는 초콜릿을 고를 거야! 🍦'),
          line('That sounds so sweet and cold! I want a scoop too! 🍧', '정말 달콤하고 시원하겠다! 나도 한 스쿱 먹고 싶다! 🍧')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    dream_job: {
      ask: 'What do you want to be when you grow up?',
      askKo: '커서 뭐가 되고 싶어?',
      chips: [
        { en: 'I want to be a doctor because I want to help sick people.', ko: '의사가 되고 싶어. 아픈 사람들을 도와주고 싶어.' },
        { en: 'I want to be a teacher because I like teaching my friends.', ko: '선생님이 되고 싶어. 친구들을 가르치는 걸 좋아해.' },
        { en: 'I want to be a scientist and discover new things.', ko: '과학자가 되어 새로운 걸 발견하고 싶어.' },
        { en: 'I want to be a soccer player and play in big games.', ko: '축구 선수가 되어 큰 경기에서 뛰고 싶어.' }
      ],
      respond: function (text) {
        if (/\b(doctor|doctors|nurse|dentist|vet|veterinarian)\b/i.test(text)) {
          return reply('A doctor! You want to help sick people! What a kind and wonderful dream! 🩺', '의사! 아픈 사람을 도와주고 싶다니! 정말 착하고 멋진 꿈이야! 🩺');
        }
        if (/\b(teacher|teachers|professor|principal)\b/i.test(text)) {
          return reply('A teacher! You could teach so many kids fun things! What a great dream! 🍎', '선생님! 많은 아이들에게 재미있는 걸 가르칠 수 있겠다! 정말 멋진 꿈이야! 🍎');
        }
        if (/\b(scientist|engineer|inventor|researcher|astronaut|space)\b/i.test(text)) {
          return reply('A scientist! You can discover amazing new things! That is so cool! 🔬', '과학자! 정말 신기한 새로운 걸 발견할 수 있어! 정말 멋지다! 🔬');
        }
        if (/\b(soccer|football|baseball|basketball|player|athlete|swimmer)\b/i.test(text)) {
          return reply('A sports player! You can play in big games and score goals! Go go go! ⚽', '운동선수! 큰 경기에서 뛰고 골도 넣을 수 있어! 힘내! ⚽');
        }
        if (/\b(police|police officer|firefighter|fire fighter|pilot|driver|captain|soldier)\b/i.test(text)) {
          return reply('What a brave job! You want to help and protect people! I am proud of you! 🚒', '정말 용감한 직업이야! 사람들을 돕고 지키고 싶다니! 정말 대견해! 🚒');
        }
        if (/\b(singer|dancer|artist|painter|writer|author|musician|pianist|actor|designer)\b/i.test(text)) {
          return reply('An artist! You can make beautiful things and make people happy! 🎨', '예술가! 예쁜 것을 만들고 사람들을 행복하게 할 수 있어! 🎨');
        }
        if (/\b(chef|cook|baker|restaurant)\b/i.test(text)) {
          return reply('A chef! You can cook yummy food for everyone! That is a delicious dream! 👨‍🍳', '요리사! 모두에게 맛있는 음식을 만들어 줄 수 있겠다! 정말 근사한 꿈이야! 👨‍🍳');
        }
        if (/\b(game|gamer|programmer|developer|coder|youtuber|streamer|robot)\b/i.test(text)) {
          return reply('Computers and games! You could make fun games for everyone! What a cool dream! 💻', '컴퓨터와 게임! 모두가 재미있게 놀 게임을 만들 수 있겠다! 정말 멋진 꿈이야! 💻');
        }
        if (/\b(mom|dad|parent|job|work)\b/i.test(text)) {
          return reply('That is a wonderful dream! I believe you can do it! 💗', '정말 멋진 꿈이야! 너는 꼭 해낼 수 있을 거라고 믿어! 💗');
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply('A ' + focus + '! What a wonderful dream! I believe you can do it! 🌟', focus + '! 정말 멋진 꿈이야! 너는 꼭 해낼 수 있어! 🌟');
        }
        var fb = pick('dreamjob-fb', [
          line('What a wonderful dream! I believe you can be anything you want! 🌟', '정말 멋진 꿈이야! 너는 원하는 어떤 것이든 될 수 있어! 🌟'),
          line('I love your dream! Dream big and work hard! You can do it! 💪', '꿈이 정말 멋지다! 크게 꿈꾸고 열심히 하면 꼭 이룰 수 있어! 💪')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    magic_wish: {
      ask: 'If a magic fairy gives you one wish, what will you wish for?',
      askKo: '마법 요정이 소원을 하나 들어준다면 뭐라고 빌 거야?',
      chips: [
        { en: 'I wish for a big robot that can play with me.', ko: '나랑 같이 놀아줄 큰 로봇을 갖게 해 달라고 빌 거야.' },
        { en: 'I wish my family and friends stay healthy and happy.', ko: '가족과 친구들이 건강하고 행복하게 지내길 빌 거야.' },
        { en: 'I wish I could fly everywhere in the world.', ko: '세상 어디든 날아다닐 수 있게 해 달라고 빌 거야.' },
        { en: 'I wish for a mountain of ice cream to share with my friends.', ko: '친구들과 나눠 먹을 아이스크림 산을 갖고 싶어.' }
      ],
      respond: function (text) {
        if (/\b(fly|flying|wings?|sky|world)\b/i.test(text)) {
          return reply(
            'A wish to fly all around the world! How exciting! I hope it comes true! 🌍✨',
            '세상 곳곳을 날아다니는 소원! 정말 신나겠다! 소원이 이루어지길 바라! 🌍✨'
          );
        }
        if (/\b(healthy|health|happy|happiness|family)\b/i.test(text)) {
          return reply(
            'That is the kindest wish! I wish your family and friends stay healthy and happy too! 💗',
            '정말 착한 소원이야! 나도 가족과 친구들이 건강하고 행복하길 빌게! 💗'
          );
        }
        var f = findInDict(text, FOOD_LIST);
        if (f) {
          return reply(
            'A mountain of ' + f.key + '! Haha, that would be so yummy! I hope your wish comes true! ' + f.emoji,
            '산처럼 많은 ' + f.ko + '! 하하, 정말 맛있겠다! 소원이 이루어지길 바라! ' + f.emoji
          );
        }
        var t = findInDict(text, TOY_LIST);
        if (t) {
          return reply(
            'A ' + t.key + '! What a fun wish! I hope the magic fairy gives it to you! ' + t.emoji,
            t.ko + '! 정말 재미있는 소원이야! 마법 요정이 들어주길 바라! ' + t.emoji
          );
        }
        var a = findInDict(text, ANIMAL_LIST);
        if (a) {
          return reply(
            'A ' + a.key + '! That is a sweet wish! I hope it comes true! ' + a.emoji,
            a.ko + '! 정말 다정한 소원이야! 이루어지길 바라! ' + a.emoji
          );
        }
        if (/\b(money|gold|toys?|game|game|bike|bicycle|house|castle|car|cars)\b/i.test(text)) {
          return reply('What a fun wish! I hope the magic fairy makes it come true! ✨', '정말 재미있는 소원이야! 마법 요정이 꼭 이루어주길 바라! ✨');
        }
        return null;
      },
      fallback: function (text) {
        var focus = extractFocus(text);
        if (focus) {
          return reply(
            titleCase(focus) + '! What a wonderful wish! I hope the magic fairy makes it come true! ✨',
            focus + '! 정말 멋진 소원이야! 마법 요정이 꼭 이루어주길 바라! ✨'
          );
        }
        var fb = pick('magicwish-fb', [
          line('What a magical wish! I hope the fairy makes it come true! ✨', '정말 마법 같은 소원이야! 요정이 꼭 이루어주길 바라! ✨'),
          line('That is a wonderful wish! Keep dreaming big! 🌟', '정말 멋진 소원이야! 계속 크게 꿈꿔! 🌟')
        ]);
        return reply(fb.en, fb.ko);
      }
    },

    day_end: {
      ask: 'What are you going to do after this call?',
      askKo: '이 전화 끝나고 뭐 할 거야?',
      chips: [
        { en: "I'm going to play with my toys after this call. 🧸", ko: '이 전화 끝나고 장난감 갖고 놀 거야.' },
        { en: "I'm going to eat dinner with my family. 🍽️", ko: '가족이랑 저녁을 먹을 거야.' },
        { en: "I'm going to read a book before bed. 📚", ko: '자기 전에 책을 읽을 거야.' },
        { en: "I'm going to sleep because I'm very tired. 😴", ko: '너무 피곤해서 잘 거야.' }
      ],
      respond: function (text) {
        if (/\b(what|huh|again|pardon|don'?t know|don'?t understand|no idea|dunno)\b/i.test(text)) {
          return null;
        }
        if (/\b(read|book|books|study|homework)\b/i.test(text)) {
          return {
            reaction:
              'Reading books is wonderful! You did a great job speaking English today! Bye-bye! 👋💗',
            reactionKo: '책 읽기는 정말 좋은 거야! 오늘 영어로 이야기 정말 잘했어! 안녕! 👋💗',
            end: true
          };
        }
        if (/\b(sleep|sleepy|bed|night|nap)\b/i.test(text)) {
          return {
            reaction:
              'Sleep tight and sweet dreams! You did a great job speaking English today! Bye-bye! 👋💗',
            reactionKo: '푹 자고 좋은 꿈 꿔! 오늘 영어로 이야기 정말 잘했어! 안녕! 👋💗',
            end: true
          };
        }
        if (/\b(eat|dinner|snack|food|lunch|breakfast|yummy)\b/i.test(text)) {
          return {
            reaction:
              'Yummy! Eat lots of delicious food! You did a great job speaking English today! Bye-bye! 👋💗',
            reactionKo: '냠냠! 맛있는 거 많이 먹어! 오늘 영어로 이야기 정말 잘했어! 안녕! 👋💗',
            end: true
          };
        }
        if (/\b(play|game|games|tv|cartoon|movie|toy|toys|draw|drawing|legos?)\b/i.test(text)) {
          return {
            reaction:
              "That sounds so fun! Have a great time! You did a great job speaking English today! Bye-bye! 👋💗",
            reactionKo: '정말 재미있겠다! 즐거운 시간 보내! 오늘 영어로 이야기 정말 잘했어! 안녕! 👋💗',
            end: true
          };
        }
        return {
          reaction:
            "That sounds nice! Thank you for talking with me today! You did a great job speaking English! Bye-bye! 👋💗",
          reactionKo: '좋겠다! 오늘 나랑 이야기해줘서 고마워! 영어 정말 잘했어! 안녕! 👋💗',
          end: true
        };
      },
      fallback: function () {
        return {
          reaction:
            "That sounds nice! Thank you for talking with me today! You did a great job speaking English! Bye-bye! 👋💗",
          reactionKo: '좋겠다! 오늘 나랑 이야기해줘서 고마워! 영어 정말 잘했어! 안녕! 👋💗',
          end: true
        };
      }
    }
  };
  /* ------------------------------------------------------------------ *
   *  음성 합성 (TTS)
   * ------------------------------------------------------------------ */

  var voices = [];
  var speakToken = 0;
  var speechWatchdog = null;
  var testSkipSpeech = false;

  var VOICE_PREFERRED = [
    'samantha',
    'google us english',
    'aria',
    'jenny',
    'zira',
    'emma',
    'ava',
    'allison',
    'susan',
    'karen',
    'moira',
    'tessa',
    'victoria',
    'google uk english female'
  ];

  function scoreVoice(v) {
    var score = 0;
    var lang = String(v.lang || '').toLowerCase().replace('_', '-');
    var name = String(v.name || '').toLowerCase();
    if (lang === 'en-us') score += 100;
    else if (lang.indexOf('en') === 0) score += 50;
    var idx = -1;
    for (var i = 0; i < VOICE_PREFERRED.length; i++) {
      if (name.indexOf(VOICE_PREFERRED[i]) !== -1) {
        idx = i;
        break;
      }
    }
    if (idx !== -1) score += 64 - idx * 3;
    if (v.localService) score += 18;
    if (name.indexOf('female') !== -1 || name.indexOf('woman') !== -1) score += 8;
    if (name.indexOf('male') !== -1 && name.indexOf('female') === -1) score -= 25;
    return score;
  }

  function refreshVoices() {
    if (!synth || typeof synth.getVoices !== 'function') {
      populateVoiceSelect();
      return;
    }
    var all = [];
    try {
      all = synth.getVoices() || [];
    } catch (_) {
      all = [];
    }
    voices = all
      .filter(function (v) {
        return /^en([-_]|$)/i.test(String(v.lang || ''));
      })
      .sort(function (a, b) {
        return scoreVoice(b) - scoreVoice(a);
      });
    populateVoiceSelect();
  }

  function populateVoiceSelect() {
    if (!els.voiceSelect) return;
    var current = settings.voiceURI;
    els.voiceSelect.innerHTML = '';
    var autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = voices.length ? '자동 추천 (미국식 목소리 우선)' : '자동 추천 (사용 가능한 영어 음성 없음)';
    els.voiceSelect.appendChild(autoOpt);
    voices.forEach(function (v) {
      var opt = document.createElement('option');
      opt.value = v.voiceURI || v.name;
      opt.textContent = v.name + ' (' + v.lang + ')';
      els.voiceSelect.appendChild(opt);
    });
    if (current) {
      var exists = voices.some(function (v) {
        return (v.voiceURI || v.name) === current;
      });
      els.voiceSelect.value = exists ? current : '';
    } else {
      els.voiceSelect.value = '';
    }
  }

  function getVoice() {
    if (!voices.length) return null;
    if (settings.voiceURI) {
      for (var i = 0; i < voices.length; i++) {
        if ((voices[i].voiceURI || voices[i].name) === settings.voiceURI) return voices[i];
      }
    }
    return voices[0] || null;
  }

  var emmaAudio = typeof Audio !== 'undefined' ? new Audio() : null;

  function pickReactionClip(stepId, reactionText) {
    var t = String(reactionText || '').toLowerCase();
    if (/sorry|hug|better soon|feel better|sleepy|that's okay|not always|proud of you|i see|rest well|don't worry|feel sad/.test(t)) {
      return 'r_gentle.mp3';
    }
    if (stepId === 'weather') {
      return 'r_weather.mp3';
    }
    if (stepId === 'friend') {
      return 'r_friend.mp3';
    }
    if (stepId === 'pet' || stepId === 'clothes') {
      return 'r_sweet.mp3';
    }
    if (stepId === 'superpower' || stepId === 'magic_wish' || stepId === 'dream_job') {
      return 'r_wow.mp3';
    }
    if (stepId === 'book' || stepId === 'season' || stepId === 'icecream') {
      return 'r_dream.mp3';
    }
    if (
      stepId === 'cooking' ||
      stepId === 'helping' ||
      stepId === 'music' ||
      stepId === 'park' ||
      stepId === 'birthday' ||
      stepId === 'travel' ||
      stepId === 'morning_routine' ||
      stepId === 'family'
    ) {
      return 'r_cool.mp3';
    }
    if (
      stepId === 'breakfast' ||
      stepId === 'lunch' ||
      stepId === 'snack' ||
      stepId === 'food_fav' ||
      stepId === 'fruit' ||
      stepId === 'drink'
    ) {
      return 'r_yummy.mp3';
    }
    if (
      stepId === 'school_like' ||
      stepId === 'school_subject' ||
      stepId === 'play' ||
      stepId === 'toy' ||
      stepId === 'cartoon' ||
      stepId === 'weekend'
    ) {
      return 'r_fun.mp3';
    }
    if (stepId === 'animals' || stepId === 'color') {
      return 'r_cute.mp3';
    }
    if (stepId === 'day_end') {
      return 'r_bye.mp3';
    }
    return 'r_happy.mp3';
  }

  function cancelSpeech() {
    speakToken++;
    if (speechWatchdog) {
      clearTimeout(speechWatchdog);
      speechWatchdog = null;
    }
    if (emmaAudio) {
      try {
        emmaAudio.onended = null;
        emmaAudio.onerror = null;
        emmaAudio.pause();
        emmaAudio.currentTime = 0;
      } catch (_) {
        /* ignore */
      }
    }
    if (synth) {
      try {
        synth.cancel();
      } catch (_) {
        /* ignore */
      }
    }
  }

  function speakWithSynth(text, token, finish) {
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined' || !text) {
      speechWatchdog = setTimeout(
        function () {
          finish(false);
        },
        500 + Math.min(2600, text.length * 20)
      );
      return;
    }

    var utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US';
    var v = getVoice();
    if (v) utter.voice = v;
    utter.rate = settings.rate;
    utter.pitch = 1.06;
    utter.volume = 1;
    utter.onend = function () {
      finish(true);
    };
    utter.onerror = function () {
      finish(false);
    };

    var words = text.trim().split(/\s+/).length;
    var est = Math.max(2000, (words / (2.5 * settings.rate)) * 1000 + 2000);
    speechWatchdog = setTimeout(function () {
      finish(false);
    }, est);

    try {
      setTimeout(function () {
        if (token !== speakToken) return;
        try {
          if (synth.paused) synth.resume();
          synth.speak(utter);
        } catch (_) {
          finish(false);
        }
      }, 60);
    } catch (_) {
      finish(false);
    }
  }

  function speakLine(text, onDone, clips) {
    cancelSpeech();
    var token = speakToken;
    var finished = false;
    setPhase('speaking');

    function finish(natural) {
      if (finished || token !== speakToken) return;
      finished = true;
      if (speechWatchdog) {
        clearTimeout(speechWatchdog);
        speechWatchdog = null;
      }
      if (typeof onDone === 'function') onDone(natural);
    }

    if (testSkipSpeech) {
      speechWatchdog = setTimeout(function () {
        finish(false);
      }, 20);
      return;
    }

    if (emmaAudio && clips && clips.length) {
      var idx = 0;
      var playNext = function () {
        if (finished || token !== speakToken) return;
        if (idx >= clips.length) {
          finish(true);
          return;
        }
        var clip = clips[idx++];
        if (speechWatchdog) clearTimeout(speechWatchdog);
        speechWatchdog = setTimeout(function () {
          finish(false);
        }, 16000);
        try {
          emmaAudio.onended = function () {
            playNext();
          };
          emmaAudio.onerror = function () {
            speakWithSynth(text, token, finish);
          };
          emmaAudio.src = clipUrl(clip);
          emmaAudio.muted = false;
          emmaAudio.playbackRate = settings.rate;
          emmaAudio.volume = 1;
          var p = emmaAudio.play();
          if (p && typeof p.catch === 'function') {
            p.catch(function () {
              speakWithSynth(text, token, finish);
            });
          }
        } catch (_) {
          speakWithSynth(text, token, finish);
        }
      };
      playNext();
      return;
    }

    speakWithSynth(text, token, finish);
  }

  /* ------------------------------------------------------------------ *
   *  음성 인식 (SpeechRecognition · en-US) — 핸즈프리 자동 듣기
   *  Emma 클립이 끝나면 onEmmaFinished → maybeAutoListen → startListening
   *  말하는 동안 interim 자막 → final 결과 → handleChildText → Emma 반응/다음 질문
   * ------------------------------------------------------------------ */

  var recognition = null;
  var listenToken = 0;
  var listenWatchdog = null;
  var manualStop = false;
  var srStarts = 0;
  var LISTEN_WATCHDOG_MS = 13000;
  var START_GUARD_MS = 1500;

  function clearListenWatchdog() {
    if (listenWatchdog) {
      clearTimeout(listenWatchdog);
      listenWatchdog = null;
    }
  }

  function micAvailable() {
    return !!SpeechRecognitionImpl && !state.micBlocked;
  }

  function stopListening() {
    listenToken++;
    clearListenWatchdog();
    state.listening = false;
    state.lastInterim = '';
    manualStop = false;
    var rec = recognition;
    recognition = null;
    if (rec) {
      try {
        rec.onstart = null;
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        rec.abort();
      } catch (_) {
        /* ignore */
      }
    }
  }

  function startListening(manual) {
    if (!SpeechRecognitionImpl) return false;
    if (!state.inCall) return false;
    if (state.phase !== 'yourTurn' && state.phase !== 'listening') return false;
    if (state.micBlocked && !manual) return false;
    if (manual) state.micBlocked = false;

    stopListening();
    var token = ++listenToken;
    var gotFinal = false;
    manualStop = false;
    var rec;

    try {
      rec = new SpeechRecognitionImpl();
    } catch (_) {
      return false;
    }

    recognition = rec;
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 3;

    rec.onstart = function () {
      if (token !== listenToken) return;
      state.listening = true;
      state.autoListenPaused = false;
      clearListenWatchdog();
      setPhase('listening');
      showChildBubble('…', true);
      listenWatchdog = setTimeout(function () {
        if (token !== listenToken) return;
        if (state.phase !== 'listening') return;
        handleNoSpeech(false);
      }, LISTEN_WATCHDOG_MS);
    };

    rec.onresult = function (event) {
      if (token !== listenToken) return;
      var interim = '';
      var finalText = '';
      var results = event && event.results ? event.results : [];
      var start = typeof event.resultIndex === 'number' ? event.resultIndex : 0;
      for (var i = start; i < results.length; i++) {
        var result = results[i];
        var t = result && result[0] ? result[0].transcript : '';
        if (result && result.isFinal) finalText += t;
        else interim += t;
      }
      if (interim.trim()) {
        state.lastInterim = interim.trim();
        if (!finalText.trim()) showChildBubble(state.lastInterim, true);
      }
      if (finalText.trim()) {
        gotFinal = true;
        clearListenWatchdog();
        handleChildText(finalText.trim(), 'voice');
      }
    };

    rec.onerror = function (event) {
      if (token !== listenToken) return;
      var err = event && event.error ? event.error : 'unknown';
      if (err === 'aborted') return;
      clearListenWatchdog();
      if (err === 'no-speech') {
        handleNoSpeech(manual);
        return;
      }
      stopListening();
      hideChildInterim();
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        if (manual) {
          state.micBlocked = true;
          toast('마이크 권한이 필요해요. 주소창의 자물쇠/ⓘ → 마이크를 허용으로 바꾼 뒤 🎤 버튼을 눌러 주세요.');
          if (state.inCall) setPhase('yourTurn', { status: '추천 대답을 눌러도 돼요! 👇' });
        } else {
          state.autoListenPaused = true;
          toast('자동 듣기가 잠시 막혔어요. 큰 🎤 버튼을 한 번 누르면 바로 말할 수 있어요!');
          if (state.inCall) setPhase('yourTurn', { status: '🎤 버튼을 눌러 말해요!' });
        }
        return;
      }
      if (err === 'language-not-supported') {
        state.micBlocked = true;
        toast('이 브라우저는 영어 음성 인식을 지원하지 않아요. 추천 대답을 눌러 대화해요.');
        if (state.inCall) setPhase('yourTurn', { status: '추천 대답을 눌러도 돼요! 👇' });
        return;
      }
      if (err === 'network') {
        toast('음성 인식에는 인터넷 연결이 필요해요. 추천 대답을 눌러도 돼요.');
        if (state.inCall) setPhase('yourTurn', { status: '🎤 버튼을 다시 눌러보거나 추천 대답을 눌러요' });
        return;
      }
      if (err === 'audio-capture') {
        state.micBlocked = true;
        toast('마이크를 찾을 수 없어요. 추천 대답을 눌러도 돼요.');
        if (state.inCall) setPhase('yourTurn', { status: '추천 대답을 눌러도 돼요! 👇' });
        return;
      }
      if (state.inCall && (state.phase === 'listening' || state.phase === 'yourTurn')) {
        setPhase('yourTurn', { status: '🎤 버튼을 눌러 다시 말해볼까요?' });
      }
    };

    rec.onend = function () {
      if (token !== listenToken) return;
      state.listening = false;
      clearListenWatchdog();
      if (gotFinal) return;
      if (manualStop && state.lastInterim) {
        handleChildText(state.lastInterim, 'voice');
        return;
      }
      if (state.inCall && state.phase === 'listening') {
        handleNoSpeech(manual);
      }
    };

    try {
      rec.start();
      srStarts++;
    } catch (_) {
      if (recognition === rec) recognition = null;
      state.listening = false;
      clearListenWatchdog();
      if (state.inCall && state.phase === 'yourTurn') {
        if (manual) {
          toast('마이크를 바로 켜지 못했어요. 잠시 뒤 🎤 버튼을 다시 눌러 주세요.');
        } else {
          state.autoListenPaused = true;
        }
      }
      return false;
    }

    /* start()가 성공했는데 onstart가 오지 않는 경우(자동 시작 무시)를 감지 */
    listenWatchdog = setTimeout(function () {
      if (token !== listenToken) return;
      if (state.listening || state.phase !== 'yourTurn') return;
      stopListening();
      if (manual) {
        toast('마이크를 켜는 데 시간이 걸려요. 다시 🎤 버튼을 눌러 주세요.');
        if (state.inCall) updateControls();
      } else {
        state.autoListenPaused = true;
        if (state.inCall) setPhase('yourTurn', { status: '🎤 버튼을 눌러 말해요!' });
      }
    }, START_GUARD_MS);
    return true;
  }

  function handleNoSpeech(manual) {
    if (!state.inCall) {
      stopListening();
      return;
    }
    if (state.phase === 'ended' || state.phase === 'speaking' || state.phase === 'dialing') return;
    stopListening();
    hideChildInterim();
    if (state.phase === 'listening' || state.phase === 'yourTurn') {
      var msg = manual
        ? '못 들었어요. 다시 🎤 버튼을 눌러 말해볼까요?'
        : '잘 못 들었어요! 🎤 버튼을 눌러 다시 말해볼까요?';
      setPhase('yourTurn', { status: msg });
      if (!manual) toast('잘 못 들었어요. 큰 🎤 버튼을 한 번 눌러 다시 말해요!');
    }
  }

  function maybeAutoListen() {
    if (!state.inCall || state.phase !== 'yourTurn') return false;
    if (!micAvailable()) return false;
    if (state.autoListenPaused) return false;
    var ok = startListening(false);
    if (!ok) {
      state.autoListenPaused = true;
      if (state.inCall && state.phase === 'yourTurn') {
        setPhase('yourTurn', { status: micAvailable() ? '🎤 버튼을 눌러 말해요!' : '추천 대답을 눌러도 돼요! 👇' });
      }
      return false;
    }
    return true;
  }

  function onMicTap() {
    if (!state.inCall) return;
    if (!SpeechRecognitionImpl) {
      toast('이 브라우저는 마이크 음성 인식을 지원하지 않아요. Chrome 앱에서 열어 주세요.');
      return;
    }
    if (state.phase === 'speaking' || state.phase === 'dialing' || state.phase === 'ended') return;
    if (state.phase === 'listening') {
      /* 듣는 중에 다시 누르면 말을 마치고 지금까지 알아들은 내용을 보낸다 */
      manualStop = true;
      clearListenWatchdog();
      var token = listenToken;
      var rec = recognition;
      if (rec) {
        try {
          rec.stop();
        } catch (_) {
          /* ignore */
        }
      }
      listenWatchdog = setTimeout(function () {
        if (token !== listenToken) return;
        if (state.phase === 'listening') handleNoSpeech(true);
      }, 1500);
      return;
    }
    /* yourTurn: 자동 듣기가 막혔거나 못 들었을 때 한 번 탭으로 바로 다시 듣기 */
    state.micBlocked = false;
    state.autoListenPaused = false;
    var started = startListening(true);
    if (!started) toast('마이크를 켜지 못했어요. 잠시 뒤 다시 눌러 주세요.');
  }

  function requestMicPermission() {
    if (state.micPermissionGranted) return;
    var md = typeof navigator !== 'undefined' && navigator.mediaDevices;
    if (!md || typeof md.getUserMedia !== 'function') {
      state.micBlocked = true;
      updateControls();
      return;
    }
    state.micPermissionAsked = true;
    var p;
    try {
      p = md.getUserMedia({ audio: true });
    } catch (_) {
      state.micBlocked = true;
      updateControls();
      return;
    }
    if (!p || typeof p.then !== 'function') return;
    p.then(function (stream) {
      try {
        if (stream && typeof stream.getTracks === 'function') {
          stream.getTracks().forEach(function (track) {
            try {
              track.stop();
            } catch (_) {
              /* ignore */
            }
          });
        }
      } catch (_) {
        /* ignore */
      }
      state.micPermissionGranted = true;
      state.micBlocked = false;
      state.autoListenPaused = false;
      updateControls();
    }).catch(function () {
      state.micBlocked = true;
      state.autoListenPaused = true;
      if (state.inCall) {
        toast('마이크 권한이 꺼져 있어요. 주소창의 자물쇠/ⓘ → 마이크를 허용으로 바꾸면 말로 대화할 수 있어요.');
      }
      updateControls();
    });
  }

  /* ------------------------------------------------------------------ *
   *  UI 렌더링
   * ------------------------------------------------------------------ */

  var STATUS_TEXT = {
    idle: '전화를 걸어보세요',
    dialing: '전화 연결 중…',
    speaking: 'Emma가 말하고 있어요',
    yourTurn: '🎤 버튼을 눌러 말해요!',
    listening: '듣고 있어요… 영어로 말해 보세요!',
    ended: '통화가 끝났어요'
  };

  function updateStatus() {
    if (!els.statusText) return;
    var text = state.statusOverride || STATUS_TEXT[state.phase] || '';
    if (state.phase === 'yourTurn' && !state.statusOverride) {
      text = micAvailable() ? '🎤 버튼을 눌러 말해요!' : '추천 대답을 눌러도 돼요! 👇';
    }
    els.statusText.textContent = text;
  }

  function updateControls() {
    if (!els.callControls) return;
    var inCall = state.inCall;
    els.callControls.hidden = !inCall;
    els.idleControls.hidden = inCall;
    els.callBtnLabel.textContent = state.phase === 'ended' ? '다시 전화 걸기' : '전화 걸기';

    if (els.inputRow) els.inputRow.hidden = !(inCall && state.inputOpen);
    document.body.dataset.inputOpen = state.inputOpen ? 'true' : 'false';
    if (els.kbBtn) {
      els.kbBtn.hidden = !inCall;
      els.kbBtn.setAttribute('aria-pressed', String(state.inputOpen));
      els.kbBtn.setAttribute('aria-label', state.inputOpen ? '직접 입력 닫기' : '직접 입력 열기');
    }
    if (els.kbBtnText) els.kbBtnText.textContent = state.inputOpen ? '입력 닫기' : '직접 입력';
    els.koBtn.setAttribute('aria-pressed', String(settings.showKo));
    document.body.dataset.ko = settings.showKo ? 'show' : 'hide';

    var avail = micAvailable();
    var listening = state.phase === 'listening';
    var yourTurn = state.phase === 'yourTurn';
    var waiting = state.phase === 'speaking' || state.phase === 'dialing';
    if (els.micBtn) {
      els.micBtn.classList.toggle('is-listening', listening);
      els.micBtn.classList.toggle('is-prompt', yourTurn && avail);
      els.micBtn.classList.toggle('is-unavailable', !avail);
      els.micBtn.classList.toggle('is-waiting', waiting);
      els.micBtn.disabled = waiting || state.phase === 'ended';
      els.micBtn.setAttribute('aria-pressed', String(listening));
      els.micBtn.setAttribute(
        'aria-label',
        listening
          ? '듣기 끝내고 말한 내용 전하기'
          : yourTurn
          ? avail
            ? '마이크로 말하기'
            : '마이크를 사용할 수 없어요'
          : 'Emma가 말을 마치면 누를 수 있어요'
      );
    }
    if (els.micLabel) {
      if (listening) els.micLabel.textContent = '듣는 중… (탭하면 끝내기)';
      else if (yourTurn) els.micLabel.textContent = avail ? '🎤 말하기' : '마이크 꺼짐';
      else if (state.phase === 'dialing') els.micLabel.textContent = '연결 중…';
      else if (state.phase === 'speaking') els.micLabel.textContent = 'Emma 말하는 중…';
      else els.micLabel.textContent = '🎤 말하기';
    }
    document.body.dataset.mic = listening ? 'listening' : yourTurn ? (avail ? 'ready' : 'off') : state.phase;

    if (els.repeatBtn) {
      els.repeatBtn.disabled = state.phase === 'dialing' || !inCall;
    }
  }

  function setPhase(phase, opts) {
    state.phase = phase;
    state.statusOverride = (opts && opts.status) || '';
    document.body.dataset.phase = phase;
    updateStatus();
    updateControls();
  }

  function showEmmaLine(en, ko) {
    els.emmaEn.textContent = en;
    if (ko) {
      els.emmaKo.textContent = ko;
      els.emmaKo.hidden = false;
    } else {
      els.emmaKo.textContent = '';
      els.emmaKo.hidden = true;
    }
    state.lastEmma = { en: en, ko: ko || '' };
    els.emmaCard.classList.remove('pop');
    // reflow to restart animation
    void els.emmaCard.offsetWidth;
    els.emmaCard.classList.add('pop');
  }

  function showChildBubble(text, interim) {
    if (!text) {
      els.childBubble.hidden = true;
      return;
    }
    els.childBubble.hidden = false;
    els.childBubble.classList.toggle('interim', !!interim);
    els.childLabel.textContent = interim ? '듣는 중' : '나';
    els.childText.textContent = text;
  }

  function hideChildInterim() {
    if (!els.childBubble.hidden && els.childBubble.classList.contains('interim')) {
      els.childBubble.hidden = true;
      els.childBubble.classList.remove('interim');
    }
  }

  function hideChildBubble() {
    els.childBubble.hidden = true;
    els.childBubble.classList.remove('interim');
  }

  function renderChipsList(list) {
    els.chips.innerHTML = '';
    if (!list || !list.length) {
      els.chipsHead.hidden = true;
      return;
    }
    els.chipsHead.hidden = false;
    list.forEach(function (c, i) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.textContent = c.en;
      if (c.ko) btn.title = c.ko;
      btn.style.animationDelay = i * 45 + 'ms';
      btn.addEventListener('click', function () {
        if (!state.inCall) return;
        if (state.phase !== 'yourTurn' && state.phase !== 'listening') return;
        handleChildText(c.en, 'chip');
      });
      els.chips.appendChild(btn);
    });
  }

  function renderChips(stepId) {
    var step = STEPS[stepId];
    if (!step) {
      renderChipsList([]);
      return;
    }
    renderChipsList(step.chips || []);
  }

  function clearChips() {
    els.chips.innerHTML = '';
    els.chipsHead.hidden = true;
  }

  var toastTimer = null;
  function toast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.classList.remove('show');
    }, 3600);
  }

  /* ------------------------------------------------------------------ *
   *  타이머 / 효과음
   * ------------------------------------------------------------------ */

  function formatDuration(totalSec) {
    var sec = Math.max(0, Math.floor(totalSec || 0));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    if (h > 0) {
      return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    }
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function updateTimer() {
    if (!state.inCall || !state.startedAt) return;
    var sec = Math.floor((Date.now() - state.startedAt) / 1000);
    els.callTimer.textContent = formatDuration(sec);
  }

  var audioCtx = null;
  function getAudioCtx() {
    try {
      if (!audioCtx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        audioCtx = new AC();
      }
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        var resumed = audioCtx.resume();
        if (resumed && typeof resumed.catch === 'function') resumed.catch(function () {});
      }
      return audioCtx;
    } catch (_) {
      return null;
    }
  }

  function tone(freq, start, dur, vol) {
    var ctx = getAudioCtx();
    if (!ctx) return;
    try {
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      var t0 = ctx.currentTime + start;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(vol || 0.05, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    } catch (_) {
      /* ignore */
    }
  }

  function playDialTone() {
    tone(660, 0, 0.13, 0.045);
    tone(660, 0.2, 0.13, 0.045);
  }

  function playHangupTone() {
    tone(440, 0, 0.1, 0.035);
    tone(330, 0.13, 0.18, 0.035);
  }

  /* iOS Safari 등에서 사용자 제스처 안에서 음성 합성을 미리 깨워 두기 위한 무음 발화 */
  function primeSpeech() {
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
    try {
      var u = new SpeechSynthesisUtterance(' ');
      u.lang = 'en-US';
      u.volume = 0;
      u.rate = 2;
      synth.speak(u);
    } catch (_) {
      /* ignore */
    }
  }

  function primeAudio() {
    if (!emmaAudio) return;
    try {
      emmaAudio.muted = true;
      emmaAudio.src = clipUrl('q_chaeni_start.mp3');
      var p = emmaAudio.play();
      if (p && typeof p.then === 'function') {
        p.then(function () {
          emmaAudio.pause();
          emmaAudio.currentTime = 0;
          emmaAudio.muted = false;
        }).catch(function () {
          emmaAudio.muted = false;
        });
      } else {
        emmaAudio.pause();
        emmaAudio.currentTime = 0;
        emmaAudio.muted = false;
      }
    } catch (_) {
      emmaAudio.muted = false;
    }
  }

  /* ------------------------------------------------------------------ *
   *  통화 흐름 — 35가지 일상 주제 랜덤 편성 + 최근 14개 주제 회피
   * ------------------------------------------------------------------ */

  /* 마지막 마무리(day_end)를 뺀 34가지 주제. 매 통화마다 이 중 6~7개 + day_end = 7~8개를 뽑는다. */
  var TOPIC_POOL = [
    'feelings',
    'weather',
    'breakfast',
    'lunch',
    'snack',
    'food_fav',
    'fruit',
    'drink',
    'school_like',
    'school_subject',
    'friend',
    'play',
    'toy',
    'animals',
    'pet',
    'color',
    'clothes',
    'cartoon',
    'weekend',
    'why_happy',
    'morning_routine',
    'family',
    'helping',
    'cooking',
    'superpower',
    'travel',
    'park',
    'birthday',
    'book',
    'music',
    'season',
    'icecream',
    'dream_job',
    'magic_wish'
  ];

  var CHAENI_GREETINGS = [
    {
      clip: 'q_chaeni_start.mp3',
      en: "Hi, Chaeni! It's Emma! I'm so happy to talk with you again!",
      ko: '안녕, 채니! 나 Emma야! 또 이야기하게 돼서 정말 반가워!'
    },
    {
      clip: 'q_chaeni_start_2.mp3',
      en: "Hi, Chaeni! It's Emma! I missed you so much! Let's have fun talking today!",
      ko: '안녕, 채니! 나 Emma야! 너무 보고 싶었어! 오늘도 즐겁게 이야기하자!'
    },
    {
      clip: 'q_chaeni_start_3.mp3',
      en: "Hello, Chaeni! It's your friend Emma! Yay, you called me! Let's talk!",
      ko: '안녕, 채니! 네 친구 Emma야! 와, 전화해 줬구나! 이야기해 보자!'
    }
  ];

  var OTHER_GREETING = {
    clip: 'q_start_other.mp3',
    en: "Hi, {name}! It's Emma! I'm so happy to talk with you again!",
    ko: '안녕, {name}! 나 Emma야! 또 이야기하게 돼서 정말 반가워!'
  };

  function shuffleList(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function loadRecentTopics() {
    try {
      var raw = safeGet(RECENT_TOPICS_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr
        .filter(function (id) {
          return typeof id === 'string' && TOPIC_POOL.indexOf(id) !== -1;
        })
        .slice(-RECENT_TOPICS_LIMIT);
    } catch (_) {
      return [];
    }
  }

  function saveRecentTopics(list) {
    safeSet(RECENT_TOPICS_KEY, JSON.stringify(list));
  }

  /* 지난 통화들의 최근 주제(최대 14개)를 오래된 순서대로 합치고, 같은 주제는 가장 최근 것만 남긴다. */
  function mergeRecentTopics(prev, asked) {
    var out = [];
    (prev || []).concat(asked || []).forEach(function (id) {
      if (TOPIC_POOL.indexOf(id) === -1) return;
      var k = out.indexOf(id);
      if (k !== -1) out.splice(k, 1);
      out.push(id);
    });
    if (out.length > RECENT_TOPICS_LIMIT) out = out.slice(-RECENT_TOPICS_LIMIT);
    return out;
  }

  /* 직전 통화에 나오지 않은 주제를 먼저 뽑고, 부족할 때만 최근 주제로 채운다. */
  function buildCallQueue() {
    var recent = loadRecentTopics();
    var fresh = [];
    var seen = [];
    TOPIC_POOL.forEach(function (id) {
      if (recent.indexOf(id) === -1) fresh.push(id);
      else seen.push(id);
    });
    shuffleList(fresh);
    shuffleList(seen);
    var want = 6 + (Math.random() < 0.5 ? 0 : 1);
    var picked = fresh.slice(0, want);
    if (picked.length < want) {
      picked = picked.concat(seen.slice(0, want - picked.length));
    }
    shuffleList(picked);
    picked.push('day_end');
    return picked;
  }

  function takeNextTopic() {
    while (state.callQueue && state.callQueue.length) {
      var id = state.callQueue.shift();
      if (STEPS[id]) return id;
    }
    return '';
  }

  function markAsked(stepId) {
    if (!stepId || stepId === 'greeting') return;
    if (state.askedTopics.indexOf(stepId) === -1) state.askedTopics.push(stepId);
  }

  function clipsForStep(stepId, prefixClips) {
    var arr = (prefixClips || []).slice();
    var q = 'q_' + stepId + '.mp3';
    if (stepId !== 'greeting' || !arr.length) {
      if (arr.indexOf(q) === -1) arr.push(q);
    }
    return arr;
  }

  function pickChaeniGreeting() {
    var lastClip = safeGet(LAST_GREETING_KEY) || state.lastGreetingClip || '';
    var options = CHAENI_GREETINGS.filter(function (g) {
      return g.clip !== lastClip;
    });
    if (!options.length) options = CHAENI_GREETINGS.slice();
    var g = options[Math.floor(Math.random() * options.length)];
    state.lastGreetingClip = g.clip;
    safeSet(LAST_GREETING_KEY, g.clip);
    return g;
  }

  function otherGreeting() {
    return {
      clip: OTHER_GREETING.clip,
      en: OTHER_GREETING.en.replace('{name}', state.childName),
      ko: OTHER_GREETING.ko.replace('{name}', state.childName)
    };
  }

  function startCall() {
    if (state.inCall) return;
    getAudioCtx();
    stopListening();
    cancelSpeech();
    /* 사용자 탭(제스처) 안에서 <audio>와 마이크 권한을 함께 풀어 둔다 */
    primeSpeech();
    primeAudio();
    if (SpeechRecognitionImpl) requestMicPermission();

    state.inCall = true;
    state.turns = 0;
    state.startedAt = 0;
    state.inputOpen = false;
    state.autoListenPaused = false;
    state.lastInterim = '';
    state.lastInputSource = '';
    state.turnSeq++;
    state.callQueue = [];
    state.askedTopics = [];
    hideChildBubble();
    clearChips();
    els.callTimer.textContent = '00:00';
    els.callTimer.classList.remove('is-live');
    els.repeatBtn.hidden = true;
    showEmmaLine('연결 중이에요…', 'Emma에게 전화를 거는 중이에요. 잠시만 기다려 주세요!');
    setPhase('dialing');
    playDialTone();

    state.dialTimer = setTimeout(function () {
      state.dialTimer = null;
      if (!state.inCall) return;
      connectCall();
    }, 1300);
  }

  function connectCall() {
    state.startedAt = Date.now();
    els.callTimer.classList.add('is-live');
    if (state.timerId) clearInterval(state.timerId);
    state.timerId = setInterval(updateTimer, 250);
    updateTimer();

    state.callQueue = buildCallQueue();
    state.askedTopics = [];

    if (state.childName) {
      var firstId = takeNextTopic() || 'day_end';
      var isChaeni = state.childName === '채니' || /^chaeni$/i.test(state.childName);
      var greet = isChaeni ? pickChaeniGreeting() : otherGreeting();
      beginStep(firstId, {
        en: greet.en,
        ko: greet.ko,
        clips: [greet.clip]
      });
    } else {
      beginStep('greeting', { en: '', ko: '', clips: ['q_greeting.mp3'] });
    }
  }

  function beginStep(stepId, prefix) {
    var step = STEPS[stepId];
    if (!step) return;
    state.stepId = stepId;
    markAsked(stepId);
    var token = ++state.turnSeq;
    var en = prefix && prefix.en ? prefix.en + ' ' + step.ask : step.ask;
    var ko = prefix && prefix.ko ? prefix.ko + ' ' + step.askKo : step.askKo;
    var clips = clipsForStep(stepId, prefix && prefix.clips);
    state.lastClips = clips;
    showEmmaLine(en, ko);
    clearChips();
    els.repeatBtn.hidden = false;
    speakLine(
      en,
      function () {
        if (token !== state.turnSeq) return;
        onEmmaFinished(stepId);
      },
      clips
    );
  }

  function onEmmaFinished(stepId) {
    if (!state.inCall) return;
    setPhase('yourTurn');
    renderChips(stepId);
    /* Emma가 말을 마치면 바로 마이크를 켜서 말로 대답할 수 있게 한다 */
    maybeAutoListen();
  }

  function handleChildText(rawText, source) {
    var text = String(rawText || '').replace(/\s+/g, ' ').trim();
    if (!text || !state.inCall) return;
    if (state.phase === 'speaking' || state.phase === 'dialing' || state.phase === 'ended') {
      return;
    }
    stopListening();
    hideChildInterim();
    cancelSpeech();
    state.turnSeq++;
    state.turns++;
    state.lastInputSource = source || 'text';
    state.statusOverride = '';
    showChildBubble(text);
    clearChips();
    if (els.textInput) els.textInput.value = '';
    respondLocally(text);
  }

  function respondLocally(text) {
    var res = respondToStep(state.stepId, text);
    if (!res) return;
    var step = STEPS[state.stepId] || STEPS.greeting;

    if (res.end) {
      var endClips = ['r_bye.mp3'];
      state.lastClips = endClips;
      showEmmaLine(res.reaction, res.reactionKo);
      els.repeatBtn.hidden = false;
      var endToken = ++state.turnSeq;
      speakLine(
        res.reaction,
        function () {
          if (endToken !== state.turnSeq) return;
          if (state.inCall) endCall('complete');
        },
        endClips
      );
      return;
    }

    if (res.stay) {
      var stayEn = res.reaction + ' ' + step.ask;
      var stayKo = res.reactionKo + ' ' + step.askKo;
      var stayClips = [pickReactionClip(state.stepId, res.reaction), 'q_' + state.stepId + '.mp3'];
      state.lastClips = stayClips;
      showEmmaLine(stayEn, stayKo);
      els.repeatBtn.hidden = false;
      var stayToken = ++state.turnSeq;
      speakLine(
        stayEn,
        function () {
          if (stayToken !== state.turnSeq) return;
          onEmmaFinished(state.stepId);
        },
        stayClips
      );
      return;
    }

    var nextId = takeNextTopic();
    if (nextId) {
      var nextStep = STEPS[nextId];
      var en = res.reaction + ' ' + nextStep.ask;
      var ko = res.reactionKo + ' ' + nextStep.askKo;
      var nextClips = [pickReactionClip(state.stepId, res.reaction), 'q_' + nextId + '.mp3'];
      state.stepId = nextId;
      markAsked(nextId);
      state.lastClips = nextClips;
      showEmmaLine(en, ko);
      els.repeatBtn.hidden = false;
      var token = ++state.turnSeq;
      speakLine(
        en,
        function () {
          if (token !== state.turnSeq) return;
          onEmmaFinished(nextId);
        },
        nextClips
      );
      return;
    }

    /* 대기열에 남은 주제가 없을 때: 부드럽게 마무리하고 통화 종료 */
    var wrapEn =
      res.reaction + ' Thank you for talking with me today! You did a great job speaking English! Bye-bye! 👋';
    var wrapKo = res.reactionKo + ' 오늘 나랑 이야기해줘서 고마워! 영어 정말 잘했어! 안녕! 👋';
    var wrapClips = [pickReactionClip(state.stepId, res.reaction), 'r_bye.mp3'];
    state.lastClips = wrapClips;
    showEmmaLine(wrapEn, wrapKo);
    els.repeatBtn.hidden = false;
    var wrapToken = ++state.turnSeq;
    speakLine(
      wrapEn,
      function () {
        if (wrapToken !== state.turnSeq) return;
        if (state.inCall) endCall('complete');
      },
      wrapClips
    );
  }

  function repeatLast() {
    if (!state.inCall) return;
    if (state.phase === 'dialing') return;
    if (!state.lastEmma || !state.lastEmma.en) return;
    if (!STEPS[state.stepId]) return;
    stopListening();
    var stepId = state.stepId;
    var token = ++state.turnSeq;
    speakLine(
      state.lastEmma.en,
      function () {
        if (token !== state.turnSeq) return;
        onEmmaFinished(stepId);
      },
      state.lastClips
    );
  }

  function endCall(reason) {
    var wasInCall = state.inCall;
    var hadStarted = !!state.startedAt;
    var durationSec = hadStarted ? Math.floor((Date.now() - state.startedAt) / 1000) : 0;
    var turns = state.turns;

    if (state.askedTopics && state.askedTopics.length) {
      state.lastAskedTopics = state.askedTopics.slice();
      saveRecentTopics(mergeRecentTopics(loadRecentTopics(), state.askedTopics));
    }
    state.askedTopics = [];
    state.callQueue = [];

    state.inCall = false;
    state.turnSeq++;
    state.startedAt = 0;
    stopListening();
    hideChildInterim();
    state.autoListenPaused = false;
    state.lastInterim = '';
    if (state.dialTimer) {
      clearTimeout(state.dialTimer);
      state.dialTimer = null;
    }
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
    cancelSpeech();
    clearChips();
    els.callTimer.classList.remove('is-live');
    if (wasInCall && reason === 'hangup') playHangupTone();

    var mins = Math.floor(durationSec / 60);
    var secs = durationSec % 60;
    var durText = mins > 0 ? mins + '분 ' + secs + '초' : secs + '초';
    var namePrefix = state.childName ? state.childName + ', ' : '';
    var enLine = 'Great job today! See you next time! 👋';
    var koLine;
    if (turns > 0) {
      koLine = namePrefix + durText + ' 동안 Emma와 영어로 ' + turns + '번 이야기했어요. 정말 잘했어요! 👏';
    } else {
      koLine = wasInCall ? '다음에 또 이야기해요!' : '전화를 걸어 Emma와 이야기해 보세요!';
    }

    els.repeatBtn.hidden = true;
    showEmmaLine(enLine, koLine);
    els.callTimer.textContent = hadStarted ? formatDuration(durationSec) : '00:00';
    setPhase('ended');
  }

  /* ------------------------------------------------------------------ *
   *  설정 UI / 모달
   * ------------------------------------------------------------------ */

  function syncSettingsUI() {
    if (!els.rateRange) return;
    els.rateRange.value = String(settings.rate);
    els.rateValue.textContent = Number(settings.rate).toFixed(2) + 'x';
    els.presetBtns.forEach(function (b) {
      var r = Number(b.getAttribute('data-rate'));
      b.classList.toggle('active', Math.abs(r - settings.rate) < 0.011);
    });
    els.showKoToggle.checked = settings.showKo;
    els.savedNameText.textContent = state.childName
      ? '저장된 이름: ' + state.childName + ' (다음 전화 때 이름으로 불러줘요)'
      : '아직 저장된 이름이 없어요.';
    document.body.dataset.ko = settings.showKo ? 'show' : 'hide';
    els.koBtn.setAttribute('aria-pressed', String(settings.showKo));
  }

  function openSettings() {
    populateVoiceSelect();
    syncSettingsUI();
    els.settingsModal.hidden = false;
    setTimeout(function () {
      els.closeSettingsBtn.focus();
    }, 30);
  }

  function closeSettings() {
    els.settingsModal.hidden = true;
  }

  function setRate(value, persist) {
    var r = Number(value);
    if (!isFinite(r)) return;
    settings.rate = Math.min(1.2, Math.max(0.6, Math.round(r * 100) / 100));
    if (persist) saveRate();
    syncSettingsUI();
  }

  function previewVoice() {
    if (state.inCall && (state.phase === 'speaking' || state.phase === 'dialing')) {
      toast('Emma가 말하는 중이에요. 잠시 후에 미리 들어보세요.');
      return;
    }
    var prevPhase = state.phase;
    stopListening();
    var g = CHAENI_GREETINGS[Math.floor(Math.random() * CHAENI_GREETINGS.length)];
    speakLine(
      g.en,
      function () {
        if (!state.inCall) {
          setPhase(prevPhase === 'dialing' || prevPhase === 'listening' ? 'idle' : prevPhase);
        } else if (prevPhase === 'yourTurn' || prevPhase === 'listening') {
          onEmmaFinished(state.stepId);
        } else {
          setPhase(prevPhase);
        }
      },
      [g.clip]
    );
  }

  /* ------------------------------------------------------------------ *
   *  이벤트 연결
   * ------------------------------------------------------------------ */

  function bindEvents() {
    els.callBtn.addEventListener('click', function () {
      if (state.inCall) return;
      startCall();
    });

    els.hangupBtn.addEventListener('click', function () {
      endCall('hangup');
    });

    els.repeatBtn.addEventListener('click', function () {
      repeatLast();
    });

    if (els.micBtn) {
      els.micBtn.addEventListener('click', function () {
        onMicTap();
      });
    }

    els.kbBtn.addEventListener('click', function () {
      if (!state.inCall) return;
      state.inputOpen = !state.inputOpen;
      updateControls();
      if (state.inputOpen) {
        setTimeout(function () {
          els.textInput.focus();
          if (els.replyPanel && els.replyPanel.scrollHeight > els.replyPanel.clientHeight) {
            els.replyPanel.scrollTop = els.replyPanel.scrollHeight;
          }
        }, 30);
      } else {
        els.textInput.blur();
      }
    });

    els.koBtn.addEventListener('click', function () {
      settings.showKo = !settings.showKo;
      saveShowKo();
      syncSettingsUI();
      updateControls();
    });

    els.textForm.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!state.inCall) return;
      var text = els.textInput.value.trim();
      if (!text) return;
      if (state.phase !== 'yourTurn' && state.phase !== 'listening') return;
      handleChildText(text, 'text');
    });

    els.settingsBtn.addEventListener('click', openSettings);
    els.closeSettingsBtn.addEventListener('click', closeSettings);
    els.doneSettingsBtn.addEventListener('click', closeSettings);

    els.settingsModal.addEventListener('click', function (e) {
      if (e.target === els.settingsModal) closeSettings();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !els.settingsModal.hidden) closeSettings();
    });

    els.voiceSelect.addEventListener('change', function () {
      settings.voiceURI = els.voiceSelect.value || '';
      saveVoice();
    });

    els.rateRange.addEventListener('input', function () {
      setRate(els.rateRange.value, false);
    });

    els.rateRange.addEventListener('change', function () {
      saveRate();
    });

    els.presetBtns.forEach(function (b) {
      b.addEventListener('click', function () {
        setRate(b.getAttribute('data-rate'), true);
      });
    });

    els.showKoToggle.addEventListener('change', function () {
      settings.showKo = !!els.showKoToggle.checked;
      saveShowKo();
      syncSettingsUI();
      updateControls();
    });

    els.clearNameBtn.addEventListener('click', function () {
      state.childName = '';
      safeSet(NAME_KEY, '');
      syncSettingsUI();
      toast('저장된 이름을 지웠어요.');
    });

    els.previewVoiceBtn.addEventListener('click', previewVoice);

    if (synth) {
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', refreshVoices);
      } else {
        synth.onvoiceschanged = refreshVoices;
      }
    }
  }

  /* ------------------------------------------------------------------ *
   *  초기화
   * ------------------------------------------------------------------ */

  function init() {
    cacheEls();
    syncSettingsUI();
    bindEvents();
    els.callTimer.textContent = '00:00';
    els.emmaEn.textContent = '전화 버튼을 누르면 Emma가 영어로 말을 걸어요!';
    els.emmaKo.textContent = '전화가 연결되면 Emma가 말을 마친 뒤 마이크가 저절로 켜져요. 🎤';
    els.emmaKo.hidden = false;
    setPhase('idle');

    refreshVoices();
    if (synth) {
      setTimeout(refreshVoices, 500);
      setTimeout(refreshVoices, 1600);
    }

    document.documentElement.dataset.appReady = 'true';
  }

  /* 테스트/디버그용 최소 핸들(화면에는 영향 없음) */
  window.EmmaCall = {
    getState: function () {
      return {
        inCall: state.inCall,
        phase: state.phase,
        stepId: state.stepId,
        childName: state.childName,
        turns: state.turns,
        inputOpen: state.inputOpen,
        hasSynth: !!synth,
        hasAudioContext: !!(window.AudioContext || window.webkitAudioContext),
        voiceCount: voices.length,
        settings: {
          rate: settings.rate,
          showKo: settings.showKo,
          voiceURI: settings.voiceURI
        },
        lastEmma: state.lastEmma,
        lastClips: state.lastClips,
        callQueue: state.callQueue ? state.callQueue.slice() : [],
        askedTopics: state.askedTopics ? state.askedTopics.slice() : [],
        lastAskedTopics: state.lastAskedTopics ? state.lastAskedTopics.slice() : [],
        recentTopics: loadRecentTopics(),
        lastGreetingClip: state.lastGreetingClip,
        listening: !!state.listening,
        hasSR: !!SpeechRecognitionImpl,
        micBlocked: !!state.micBlocked,
        micPermissionAsked: !!state.micPermissionAsked,
        micPermissionGranted: !!state.micPermissionGranted,
        autoListenPaused: !!state.autoListenPaused,
        lastInputSource: state.lastInputSource,
        statusText: els.statusText ? els.statusText.textContent : '',
        micLabel: els.micLabel ? els.micLabel.textContent : '',
        micClass: els.micBtn ? els.micBtn.className : '',
        childBubble: {
          hidden: !!(els.childBubble && els.childBubble.hidden),
          interim: !!(els.childBubble && els.childBubble.classList.contains('interim')),
          label: els.childLabel ? els.childLabel.textContent : '',
          text: els.childText ? els.childText.textContent : ''
        },
        audioSrc: emmaAudio ? emmaAudio.src : '',
        chipsCount: els.chips ? els.chips.children.length : 0,
        srStarts: srStarts
      };
    },
    startCall: startCall,
    endCall: endCall,
    submitText: function (text) {
      handleChildText(text, 'manual');
    },
    micTap: onMicTap,
    startListening: function (manual) {
      return startListening(!!manual);
    },
    stopListening: stopListening,
    maybeAutoListen: maybeAutoListen,
    requestMicPermission: requestMicPermission,
    repeat: repeatLast,
    respondPreview: respondToStep,
    pickReactionClip: pickReactionClip,
    setSkipSpeech: function (v) {
      testSkipSpeech = !!v;
    },
    getChips: function () {
      return Array.prototype.map.call(els.chips.querySelectorAll('.chip'), function (b) {
        return b.textContent;
      });
    },
    getSteps: function () {
      return Object.keys(STEPS).map(function (id) {
        var s = STEPS[id];
        return { id: id, ask: s.ask, askKo: s.askKo, chips: s.chips || [] };
      });
    },
    getTopicPool: function () {
      return TOPIC_POOL.slice();
    },
    getGreetingClips: function () {
      return CHAENI_GREETINGS.map(function (g) {
        return g.clip;
      });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
