import * as THREE from "three";
import { needsAudioGesture, primeSpeechPlayer } from './audio-access.mjs?v=20260915-mobile-audio-1';
import { createWorkerAvatar } from "../model/worker-avatar.js?v=20261006-memo-10";
import { buildShadowFloor } from "../model/environment.js?v=20261005-idle-6";
import { EXTRA_SPEECH } from "../../wide-desk/additional-speech.js?v=20260909-conversation-1";
import { createVisitorRecognition } from "./visitor-recognition.js?v=20261215-name-voice-1";
import { createPersonDetector } from "./person-presence.mjs?v=20261204-camera-motion-1";
import { createArrivalPresence, createSceneSampler } from "./arrival-presence.mjs?v=20261204-camera-motion-1";
import { CAMERA_CONSTRAINTS, createDetectionLoop } from "./face-detection.mjs?v=20260915-auto-region-1";
import { receptionPlan, SHORT_GUIDE_TEXTS } from "./guided-dialogue.mjs?v=20261215-yon-1";
import { nameLine, cancelNameVoice, speakDeviceName } from "./name-voice.js?v=20261215-name-voice-1";
import { createConversation, DIALOGUE_LINES } from "./guided-conversation.js?v=20261215-yon-1";
import { applyLedaSpeechLines, ledaAudioURL } from '../model/leda-voice-profile.mjs?v=20261021-leda-pitch-b-1';

const MODEL_URL = "../blender/tsunagu-reception-actions-20260826.glb?v=20260831-pc-gaze-1";
const MODEL_FRONT_Y = -Math.PI / 2 + 0.03;
const SEATED_Y = -0.3;
const SEATED_Z = -0.08;
// World-space cutoff inside the overlap of the desktop and front panel.
// Keep it fixed while the seated character moves/turns, including crossfades.
const DESK_BODY_CUTOFF_Y = 0.64;
const FACE_LOST_MS = 5000;
const TEST_VISITOR_MS = 180000; // 選択式の受付を最後まで試せるよう3分間。

const MOTIONS = {
  deskWork: {
    clip: "Reception_DeskWork",
    label: "PC作業",
    posture: 0,
    loop: true,
  },
  standUp: {
    clip: "Reception_StandUp",
    label: "立ち上がり",
    posture: 1,
    loop: false,
    postureMotion: true,
  },
  standIdle: {
    clip: "Reception_StandIdle",
    label: "立ち待機",
    posture: 1,
    loop: true,
  },
  bow: {
    clip: "Reception_Bow",
    label: "お辞儀",
    posture: 1,
    loop: false,
  },
  sitDown: {
    clip: "Reception_SitDown",
    label: "座り直し",
    posture: 0,
    loop: false,
    postureMotion: true,
  },
};

const FACE_PART_URLS = {
  eyeLeftOpen: "../../assets/face-parts/eye-left-open.png",
  eyeRightOpen: "../../assets/face-parts/eye-right-open.png",
  eyeLeftHalf: "../../assets/face-parts/eye-left-half.png",
  eyeRightHalf: "../../assets/face-parts/eye-right-half.png",
  eyeLeftClosed: "../../assets/face-parts/eye-left-closed.png",
  eyeRightClosed: "../../assets/face-parts/eye-right-closed.png",
  mouthNeutral: "../../assets/face-parts/mouth-neutral.png",
  mouthHalfOpen: "../../assets/face-parts/mouth-half-open.png",
  mouthWideOpen: "../../assets/face-parts/mouth-wide-open.png",
};

const SPEECH_AUDIO_VERSION = "20261021-leda-pitch-b-1";
const SPEECH_LINES = {
  welcome: {
    text: "いらっしゃいませ。こちらでご用件をお伺いいたします。",
    audio: "../../assets/motion-preview/audio/approach.wav",
  },
  morning: {
    text: "有限会社ビジネスシステム通信、受付AIのつなぐです。恐れ入りますが、お名前とご用件をお聞かせいただけますか？",
    audio: "../../assets/motion-preview/audio/arrival-ohayo.wav",
  },
  visitor: {
    text: "いつもありがとうございます。今日はどのようなご用件でしょうか？",
    audio: "../../assets/motion-preview/audio/known-visitor.wav",
  },
  calling: {
    text: "いつもお疲れさまです。担当者をお呼びしますので、そのまま少々お待ちください。",
    audio: "../../assets/motion-preview/audio/clothing-visitor.wav",
  },
  goodbye: {
    text: "ありがとうございました。どうぞお気をつけてお帰りください。",
    audio: "../../assets/motion-preview/audio/return-to-work.wav",
  },
};

for (const line of EXTRA_SPEECH) SPEECH_LINES[line.key] = line;
Object.assign(SPEECH_LINES, DIALOGUE_LINES);
// Delivery uses a dedicated handover guide; visits collect the addressee.
SPEECH_LINES.calling = DIALOGUE_LINES.chatDelivery;
SPEECH_LINES.visitor = DIALOGUE_LINES.chatGuestRecipient;
// Real employees use their registered name separately. Demos must not invent
// a person's name or automatically begin a visitor intake either.
for (const key of ['employeeGeneric', 'employeeSato', 'employeeTanaka']) {
  SPEECH_LINES[key] = { ...DIALOGUE_LINES.chatRecognizedEmployee, group: 'employee' };
}
for (const key of ['greetingMorningArrival', 'greetingDayArrival', 'greetingEveningArrival']) SPEECH_LINES[key] = DIALOGUE_LINES.chatHello;
for (const key of ["greetingMorning", "greetingDay", "greetingEvening"]) {
  SPEECH_LINES[`${key}Arrival`] = {
    label: `${SPEECH_LINES[key].label}＋受付案内`,
    text: SPEECH_LINES[key].text + SPEECH_LINES.morning.text,
    audio: SPEECH_LINES[key].audio.replace(".wav", "-arrival.wav"),
  };
}

applyLedaSpeechLines(SPEECH_LINES);
for (const [key, text] of Object.entries(SHORT_GUIDE_TEXTS)) {
  const audio = new URL(`./guided-audio/${key}.wav`, import.meta.url).href;
  SPEECH_LINES[key] = { ...SPEECH_LINES[key], text, audio };
}

function timeSpeechKey(hour = new Date().getHours()) {
  return hour >= 5 && hour < 11 ? "greetingMorningArrival"
    : hour >= 11 && hour < 18 ? "greetingDayArrival" : "greetingEveningArrival";
}

const sceneElement = document.querySelector("#scene");
const actionLabel = document.querySelector("#actionLabel");
const controlsElement = document.querySelector("#controls");
const loadingElement = document.querySelector("#loading");
const loadingDetail = document.querySelector("#loadingDetail");
const speechButtonsElement = document.querySelector("#speechButtons");
const speechStatusElement = document.querySelector("#speechStatus");
const cameraViewElement = document.querySelector("#cameraView");
const cameraPreviewElement = document.querySelector("#cameraPreview");
const cameraFaceMarkElement = document.querySelector("#cameraFaceMark");
const cameraStatusElement = document.querySelector("#cameraStatus");
const visitorStatusElement = document.querySelector("#visitorStatus");
const cameraToggleElement = document.querySelector("#cameraToggle");
const visitorTestElement = document.querySelector("#visitorTest");
const employeeDemoToggleElement = document.querySelector("#employeeDemoToggle");
const cameraPanelElement = document.querySelector("#cameraPanel");
const sensorPanelToggleElement = document.querySelector("#sensorPanelToggle");
const stateChipElement = document.querySelector("#stateChip");
const clockTextElement = document.querySelector("#clockText");

const scene = new THREE.Scene();
scene.background = null;

const camera = new THREE.PerspectiveCamera(28, window.innerWidth / window.innerHeight, 0.05, 50);
updateCameraLayout();

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.localClippingEnabled = true;
sceneElement.appendChild(renderer.domElement);

scene.add(new THREE.HemisphereLight(0xfff6ec, 0xeee4dc, 1.75));
const keyLight = new THREE.DirectionalLight(0xfffaf4, 1.3);
keyLight.position.set(-1.2, 2.6, 2.4);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 0.1;
keyLight.shadow.camera.far = 10;
keyLight.shadow.camera.left = -1.5;
keyLight.shadow.camera.right = 1.5;
keyLight.shadow.camera.top = 2.2;
keyLight.shadow.camera.bottom = -0.2;
keyLight.shadow.bias = -0.0004;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xfff4ea, 0.6);
fillLight.position.set(1.6, 1.8, 1.4);
scene.add(fillLight);

buildShadowFloor(scene);

const characterRoot = new THREE.Group();
characterRoot.position.set(0, SEATED_Y, -0.45 + SEATED_Z);
scene.add(characterRoot);

let mixer = null;
let workerAvatar = null;
let clipMap = new Map();
let currentAction = null;
let currentMotionKey = "";
let posture = 0;
let postureTween = null;
let sequenceId = 0;
let faceState = null;
let nextBlinkAt = performance.now() + 2100;
let blinkStartedAt = 0;
let currentSpeechAudio = null;
let speechRequestId = 0;
let speakingMouthTimer = null;
let cameraStream = null;
let cameraDetectionLoop = null;
const personDetector = createPersonDetector();
const arrivalPresence = createArrivalPresence();
const sampleScene = createSceneSampler();
let sensorBehaviorTimer = null;
let faceLastSeenAt = 0;
let testVisitorUntil = 0;
let pendingTestSpeechKey = null;
let currentVisitorSpeechKey = null;
let currentReceptionPlan = null;
let greetingPending = false;
let greetingStartedAt = 0;
let deviceVoiceTimeout = null;
let sensorAttending = false;
let sensorAutomationActive = false;
const speechPlayer = new Audio();
speechPlayer.setAttribute('playsinline', '');
let soundEnabled = !needsAudioGesture();
let blockedSpeechKey = null;
let audioStarting = false;
let audioStartToken = 0;
let audioEnabledOnce = false;
let speechBusy = false;
let lastSpeechAt = Date.now();
let attendLineIndex = 0;
const soundToggle = document.querySelector("#soundToggle");
const audioPrompt = document.createElement('section');
audioPrompt.className = 'audio-start-prompt'; audioPrompt.hidden = soundEnabled;
audioPrompt.setAttribute('aria-label', '音声の開始');
audioPrompt.innerHTML = '<strong>音声を聞くにはタップしてください</strong><button type="button">タップして音声を開始</button><p role="status">端末のメディア音量もご確認ください。マイクの許可は、音声を聞くだけなら不要です。</p>';
document.body.append(audioPrompt);
const audioStartButton = audioPrompt.querySelector('button');
audioStartButton.addEventListener('click', startAudioFromGesture);
const extraSpeechSelect = document.querySelector("#extraSpeechSelect");
const visitorRecognition = createVisitorRecognition({
  video: cameraPreviewElement,
  panel: cameraPanelElement,
  instructionAudioURL: ledaAudioURL,
  onRegistrationChange(open) {
    if (open) {
      conversation.close();
      testVisitorUntil = 0;
      resetSensorCharacter();
      if (mixer) playManualMotion(posture > 0.02 ? "sitDown" : "deskWork");
    }
    arrivalPresence.reset();
  },
  onDelivery: () => triggerVisitorTest("calling"),
});
const conversation = createConversation({
  registeredNames: () => visitorRecognition.registeredNames(),
  available: () => Boolean(mixer) && sensorAttending && isSensorVisitorPresent() && !visitorRecognition.paused,
  onEnableAudio() {
    if (needsAudioGesture() && !soundEnabled) { audioPrompt.hidden = false; return; }
    soundEnabled = true;
    updateSoundToggle();
    conversation.setAudible(true);
    if (sensorAttending && !greetingPending && !conversation.active) beginSensorGreeting();
  },
  onGuideVoice(active) { speechPlayer.volume = active ? 0.18 : 1; },
  onInterrupt() { cancelSpeechSequence(false); sequenceId++; greetingPending = false; },
  onRestart() { return beginSensorGreeting(); },
  onSpeak(key, onFinish, onFailure) { speakLine(key, null, { standForSpeech: true, onFinish, onFailure }); },
});
for (const [name, keys] of [
  ["起動・作業中", EXTRA_SPEECH.filter(line => line.group === "work").map(line => line.key)],
  ["お客様へのご案内", EXTRA_SPEECH.filter(line => line.group === "attend").map(line => line.key)],
  ["時間帯別の受付案内", ["greetingMorningArrival", "greetingDayArrival", "greetingEveningArrival"]],
  ["名前・会社入り", EXTRA_SPEECH.filter(line => line.group === "named").map(line => line.key)],
  ["短い挨拶", EXTRA_SPEECH.filter(line => line.group === "prefix").map(line => line.key)],
]) {
  const group = document.createElement("optgroup");
  group.label = name;
  for (const key of keys) {
    if (!SPEECH_LINES[key]) continue;
    const option = document.createElement("option");
    option.value = key;
    option.textContent = SPEECH_LINES[key].label;
    group.append(option);
  }
  extraSpeechSelect.append(group);
}
document.querySelector("#extraSpeechPlay").addEventListener("click", () => speakLine(extraSpeechSelect.value));
soundToggle.addEventListener("click", () => {
  if (audioStarting) return;
  if (!soundEnabled) { void startAudioFromGesture(); return; }
  audioStartToken++;
  soundEnabled = false;
  audioPrompt.hidden = true;
  cancelSpeechSequence(false);
  sequenceId += 1;
  greetingPending = false;
  updateSoundToggle();
  conversation.setAudible(soundEnabled);
  if (conversation.active) { conversation.speechFinished(); return; }
  speechStatusElement.textContent = "音声停止中";
  if (sensorAutomationActive && !isSensorVisitorPresent()) runSensorSitDown();
  else if (!sensorAttending) returnToDeskAfterStartup();
});
async function startAudioFromGesture() {
  if (audioStarting) return;
  audioStarting = true; audioStartButton.disabled = true;
  const token = ++audioStartToken;
  const retryKey = blockedSpeechKey;
  const firstEnable = !audioEnabledOnce;
  cancelSpeechSequence(false); sequenceId++; greetingPending = false;
  const request = speechRequestId;
  soundEnabled = false; conversation.setAudible(false); updateSoundToggle();
  audioPrompt.querySelector('p').textContent = '音声を準備しています…';
  try {
    // This play() happens in the original tap handler, before the first await.
    const unlocked = await primeSpeechPlayer(speechPlayer);
    if (!unlocked || token !== audioStartToken || request !== speechRequestId || document.hidden) {
      if (token === audioStartToken) audioPrompt.querySelector('p').textContent = '準備を中断しました。もう一度「音声を開始」を押してください。';
      return;
    }
    audioEnabledOnce = true;
    soundEnabled = true; blockedSpeechKey = null; audioPrompt.hidden = true;
    updateSoundToggle(); conversation.setAudible(true);
    if (conversation.active) {
      if (retryKey) speakLine(retryKey, null, { standForSpeech: true });
      else if (firstEnable && currentReceptionPlan) { greetingPending = true; playReceptionGreeting(0); }
      else conversation.speechFinished();
    } else if (sensorAttending && !currentReceptionPlan) beginSensorGreeting();
    else if (sensorAttending) { greetingPending = true; playReceptionGreeting(0); }
    else if (mixer) speakLine('startup');
  } catch {
    if (token !== audioStartToken) return;
    soundEnabled = false; conversation.setAudible(false); updateSoundToggle();
    audioPrompt.hidden = false;
    audioPrompt.querySelector('p').textContent = '音声を開始できませんでした。もう一度タップしてください。音量やBluetoothの出力先もご確認ください。';
  } finally {
    if (token === audioStartToken) { audioStarting = false; audioStartButton.disabled = false; }
  }
}
document.querySelector("#autoSpeech").addEventListener("change", () => { lastSpeechAt = Date.now(); });
sensorPanelToggleElement.addEventListener("click", () => {
  setSensorPanelVisible(cameraPanelElement.hidden);
});
employeeDemoToggleElement.addEventListener("click", () => {
  triggerVisitorTest("employeeSato");
});

updateSoundToggle();
setSensorPanelVisible(true, { persist: false });
updateClock();
window.setInterval(updateClock, 1000);

createWorkerAvatar({scene,camera,renderer}).then((worker) => {
  workerAvatar=worker; mixer=worker;
  clipMap=new Map(Object.entries(MOTIONS).map(([key,motion])=>[motion.clip,{name:motion.clip,duration:worker.durations[key]}]));
  loadingElement.classList.add('is-hidden');
  window.motionPreviewReady=true;
  window.motionPreviewModel='anime-female-worker';
  window.motionPreviewEnvironment='claude-env13-integrated-20261005';
  window.motionPreviewClips=Object.fromEntries(Object.entries(MOTIONS).map(([key,motion])=>[key,{name:motion.clip,duration:worker.durations[key]}]));
  window.__workerAvatar=worker;
  playMotion('deskWork'); setActiveButton('deskWork');
  speakLine('startup',null,{standForSpeech:true,onFinish:returnToDeskAfterStartup});
}).catch(error=>{
  console.error(error); actionLabel.textContent='読み込みできませんでした';
  loadingElement.querySelector('strong').textContent='キャラクターを読み込めませんでした';
  loadingDetail.textContent=error.message;
});

controlsElement.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || !mixer) return;
  if (button.dataset.idleAction) {
    if (conversation.active || sensorAttending || isSensorVisitorPresent() || visitorRecognition.paused) return;
    cancelSpeechSequence(true); sequenceId += 1; playMotion('deskWork');
    workerAvatar.requestIdle(button.dataset.idleAction);
    return;
  }
  cancelSpeechSequence(true);

  if (button.hasAttribute("data-sequence")) {
    runSequence();
    return;
  }

  const motionKey = button.dataset.action;
  if (!MOTIONS[motionKey]) return;
  sequenceId += 1;
  playManualMotion(motionKey);
});

speechButtonsElement.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-speech]");
  if (!button) return;
  speakLine(button.dataset.speech, button);
});

cameraToggleElement.addEventListener("click", () => {
  if (cameraStream) stopCamera();
  else startCamera();
});

visitorTestElement.addEventListener("click", () => triggerVisitorTest());

async function speakLine(speechKey, button = null, { onFinish = null, onFailure = null, keepPose = false, standForSpeech = false } = {}) {
  const line = SPEECH_LINES[speechKey];
  if (!line) return;
  if (!mixer) {
    speechStatusElement.textContent = "キャラクターの読み込み完了後にお試しください";
    return;
  }

  if (speechKey === "startup") {
    standForSpeech = true;
    keepPose = false;
    onFinish ||= returnToDeskAfterStartup;
  }

  cancelSpeechSequence(false);
  conversation.speechStarted(speechKey, line.text);
  speechBusy = true;
  const ownRequest = speechRequestId;
  sequenceId += 1;
  button?.classList.add("is-speaking");
  const workSpeech = line.group === "work";
  speechStatusElement.textContent = line.text;

  if (standForSpeech && posture < 0.98) {
    speechStatusElement.textContent = "立ち上がっています…";
    playMotion("standUp");
    setActiveButton("standUp");
    if (!(await waitForSpeech(getMotionDurationMs("standUp") + 90, ownRequest))) return;
  } else if (!standForSpeech && !keepPose && workSpeech && posture > 0.02) {
    playMotion("sitDown");
    setActiveButton("sitDown");
    if (!(await waitForSpeech(getMotionDurationMs("sitDown") + 90, ownRequest))) return;
  } else if (!keepPose && !workSpeech && posture < 0.98) {
    speechStatusElement.textContent = "立ち上がっています…";
    playMotion("standUp");
    setActiveButton("standUp");
    if (!(await waitForSpeech(getMotionDurationMs("standUp") + 90, ownRequest))) return;
  }

  if (ownRequest !== speechRequestId) return;
  const restingMotion = standForSpeech
    ? "standIdle"
    : keepPose
      ? (posture < 0.5 ? "deskWork" : "standIdle")
      : workSpeech
        ? "deskWork"
        : "standIdle";
  playMotion(restingMotion);
  setActiveButton(restingMotion);
  speechStatusElement.textContent = line.text;

  if (!soundEnabled) {
    speechBusy = false;
    button?.classList.remove("is-speaking");
    speechStatusElement.textContent = "音声停止中です。「音声を開始」を押してください";
    onFinish?.();
    return;
  }
  // Give an answerable prompt a short head start on connecting its microphone.
  await conversation.waitForGuideMicrophone();
  if (ownRequest !== speechRequestId) return;
  const audio = speechPlayer;
  if (line.audio) audio.src = line.audio.startsWith('blob:') ? line.audio : `${line.audio}?v=${SPEECH_AUDIO_VERSION}`;
  audio.preload = "auto";
  audio.volume = 1;
  currentSpeechAudio = audio;

  let finished = false;
  const finish = (failed = false) => {
    if (finished || ownRequest !== speechRequestId) return;
    finished = true;
    clearTimeout(deviceVoiceTimeout);
    conversation.speechFinished();
    button?.classList.remove("is-speaking");
    if (currentSpeechAudio === audio) {
      currentSpeechAudio = null;
      speechBusy = false;
      lastSpeechAt = Date.now();
      stopLipSync();
      playMotion(restingMotion);
      setActiveButton(restingMotion);
    }
    if (!failed || speechKey === "startup") onFinish?.();
    else if (onFailure) onFailure();
    else if (["goodbye", "employeeGoodbye"].includes(speechKey) && sensorAutomationActive && !isSensorVisitorPresent()) runSensorSitDown();
  };
  if (!line.audio && line.spokenText) {
    deviceVoiceTimeout = setTimeout(() => { cancelNameVoice(); finish(true); }, 15000);
    speakDeviceName(line.spokenText, { onstart: startLipSync, onend: () => finish(), onerror: () => finish(true) });
    return;
  }
  audio.onplaying = startLipSync;
  audio.onended = () => finish();
  audio.onerror = () => {
    finish(true);
    speechStatusElement.textContent = "音声を再生できませんでした";
    blockedSpeechKey = speechKey; soundEnabled = false; conversation.setAudible(false); updateSoundToggle();
    audioPrompt.hidden = false;
    audioPrompt.querySelector('p').textContent = '音声を読み込めませんでした。通信を確認して「音声を開始」をお試しください。';
  };

  audio.play().then(() => {
    if (ownRequest === speechRequestId) updateSoundToggle();
  }).catch((error) => {
    if (ownRequest !== speechRequestId) return;
    finish(true);
    if (error.name === "NotAllowedError") {
      soundEnabled = false;
      blockedSpeechKey = speechKey;
      conversation.setAudible(false);
      audioPrompt.hidden = false;
      audioPrompt.querySelector('p').textContent = 'スマホでは最初のタップが必要です。「音声を開始」を押してください。';
      updateSoundToggle();
      speechStatusElement.textContent = "「音声を開始」を押すと声が出ます";
    } else speechStatusElement.textContent = "音声を再生できませんでした。再生ボタンでお試しください。";
  });
}

function cancelSpeechSequence(resetStatus) {
  clearTimeout(deviceVoiceTimeout);
  cancelNameVoice();
  conversation.speechFinished();
  speechRequestId += 1;
  speechBusy = false;
  lastSpeechAt = Date.now();
  speechPlayer.onplaying = null;
  speechPlayer.onended = null;
  speechPlayer.onerror = null;
  if (currentSpeechAudio) {
    currentSpeechAudio.pause();
    currentSpeechAudio.currentTime = 0;
    currentSpeechAudio = null;
  }
  stopLipSync();
  speechButtonsElement.querySelectorAll("button").forEach((button) => button.classList.remove("is-speaking"));
  if (resetStatus) speechStatusElement.textContent = "再生したいセリフを選んでください";
}

function waitForSpeech(milliseconds, ownRequest) {
  return new Promise((resolve) => {
    window.setTimeout(() => resolve(ownRequest === speechRequestId), milliseconds);
  });
}

async function runSequence() {
  if (!mixer) return;
  const ownSequence = ++sequenceId;
  setActiveButton("sequence");

  playMotion("deskWork");
  if (!(await waitFor(2700, ownSequence))) return;
  if (!(await playOneShotAndWait("standUp", ownSequence))) return;

  playMotion("standIdle");
  if (!(await waitFor(850, ownSequence))) return;
  if (!(await playOneShotAndWait("bow", ownSequence))) return;

  playMotion("standIdle");
  if (!(await waitFor(700, ownSequence))) return;
  if (!(await playOneShotAndWait("sitDown", ownSequence))) return;

  playMotion("deskWork");
  setActiveButton("deskWork");
}

function playManualMotion(motionKey) {
  const motion = MOTIONS[motionKey];
  playMotion(motionKey);
  setActiveButton(motionKey);

  if (motion.loop) return;
  const duration = getMotionDurationMs(motionKey);
  const ownSequence = sequenceId;
  window.setTimeout(() => {
    if (ownSequence !== sequenceId || currentMotionKey !== motionKey) return;
    const nextMotion = motionKey === "sitDown" ? "deskWork" : "standIdle";
    playMotion(nextMotion);
    setActiveButton(nextMotion);
  }, duration + 80);
}

async function playOneShotAndWait(motionKey, ownSequence) {
  playMotion(motionKey);
  return waitFor(getMotionDurationMs(motionKey) + 70, ownSequence);
}

function playMotion(motionKey) {
  const motion=MOTIONS[motionKey];
  if(!workerAvatar || !motion) return;
  workerAvatar.play(motionKey); currentMotionKey=motionKey;
  updateStateChip(motionKey); actionLabel.textContent=motion.label;
}

function updateStateChip(motionKey = currentMotionKey) {
  const state = motionKey === "deskWork"
    ? "working"
    : motionKey === "standUp"
      ? "approaching"
      : motionKey === "standIdle"
        ? "attending"
        : "returning";
  const label = {
    working: "作業中",
    approaching: "立ち上がり中",
    attending: "接客中",
    returning: motionKey === "sitDown" ? "着席中" : "お辞儀中",
  }[state];
  stateChipElement.dataset.state = state;
  stateChipElement.textContent = label;
}

function updateClock() {
  clockTextElement.textContent = new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date());
}

function updateSoundToggle() {
  soundToggle.classList.toggle("is-active", soundEnabled);
  const label = soundEnabled ? "音声を停止" : "音声を開始";
  soundToggle.setAttribute("aria-label", label);
  soundToggle.title = label;
}

function setSensorPanelVisible(visible, { persist = true } = {}) {
  cameraPanelElement.hidden = !visible;
  sensorPanelToggleElement.classList.toggle("is-active", visible);
  sensorPanelToggleElement.setAttribute("aria-pressed", visible ? "true" : "false");
  sensorPanelToggleElement.textContent = visible ? "センサーON" : "センサーOFF";
  sensorPanelToggleElement.title = visible ? "来客センサーを隠す" : "来客センサーを表示";
  if (!persist) return;
  try {
    window.localStorage.setItem("tsunagu-preview-sensor-panel", visible ? "visible" : "hidden");
  } catch (error) {
    console.warn("センサーパネルの表示状態を保存できませんでした", error);
  }
}

function setPosture(target, duration = 0) {
  const nextPosture = THREE.MathUtils.clamp(target, 0, 1);
  if (duration <= 0) {
    posture = nextPosture;
    postureTween = null;
    updateCharacterPosition();
    return;
  }

  postureTween = {
    from: posture,
    to: nextPosture,
    startedAt: performance.now(),
    duration: Math.max(250, duration),
  };
}

function updatePosture(now) {
  if (!postureTween) return;
  const raw = THREE.MathUtils.clamp((now - postureTween.startedAt) / postureTween.duration, 0, 1);
  const eased = raw * raw * (3 - 2 * raw);
  posture = THREE.MathUtils.lerp(postureTween.from, postureTween.to, eased);
  updateCharacterPosition();
  if (raw >= 1) postureTween = null;
}

function updateCharacterPosition() {
  characterRoot.position.y = THREE.MathUtils.lerp(SEATED_Y, 0, posture);
  characterRoot.position.z = -0.45 + THREE.MathUtils.lerp(SEATED_Z, 0, posture);
}

function setActiveButton(key) {
  controlsElement.querySelectorAll("button").forEach((button) => {
    const isSequence = key === "sequence" && button.hasAttribute("data-sequence");
    const isMotion = key !== "sequence" && button.dataset.action === key;
    button.classList.toggle("is-active", isSequence || isMotion);
  });
}

function waitFor(milliseconds, ownSequence) {
  return new Promise((resolve) => {
    window.setTimeout(() => resolve(ownSequence === sequenceId), milliseconds);
  });
}

function getMotionDurationMs(motionKey) {
  return (clipMap.get(MOTIONS[motionKey].clip)?.duration || 1) * 1000;
}

function normalizeModel(model) {
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = 1.62 / Math.max(size.y, 0.01);
  model.scale.setScalar(scale);
  model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
  model.rotation.y = MODEL_FRONT_Y;
}

function improveMaterials(model) {
  // This upper-body-only view must never expose legs below/through the desk.
  // Apply only to the character, not the desk, chair, background or face layer.
  const deskBodyClip = new THREE.Plane(new THREE.Vector3(0, 1, 0), -DESK_BODY_CUTOFF_Y);
  model.traverse((node) => {
    if (!node.isMesh) return;
    node.frustumCulled = false;
    node.castShadow = true;
    node.receiveShadow = true;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    materials.forEach((material) => {
      if (!material) return;
      material.side = THREE.FrontSide;
      material.clippingPlanes = [deskBodyClip];
      material.clipShadows = true;
      if ("roughness" in material) material.roughness = Math.min(material.roughness ?? 0.8, 0.86);
      if ("metalness" in material) material.metalness = Math.min(material.metalness ?? 0, 0.2);
      material.needsUpdate = true;
    });
  });
}

function createSimpleDeskSet() {
  const group = new THREE.Group();
  const lightWood = new THREE.MeshStandardMaterial({ color: 0xc5d3cf, roughness: 0.72, metalness: 0.03 });
  const paleTeal = new THREE.MeshStandardMaterial({ color: 0x6f9798, roughness: 0.68, metalness: 0.08 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x334e52, roughness: 0.58, metalness: 0.14 });

  const top = roundedBox(1.72, 0.065, 0.62, 0.035, lightWood);
  top.position.set(0, 0.67, 0.02);
  top.castShadow = true;
  top.receiveShadow = true;
  group.add(top);

  // 受付担当者の脚と足元が見えない、横幅のあるカウンター前板。
  const frontPanel = roundedBox(1.64, 0.64, 0.06, 0.025, lightWood);
  frontPanel.position.set(0, 0.32, 0.31);
  frontPanel.castShadow = true;
  frontPanel.receiveShadow = true;
  group.add(frontPanel);

  const counterAccent = roundedBox(1.52, 0.045, 0.018, 0.012, paleTeal);
  counterAccent.position.set(0, 0.56, 0.346);
  group.add(counterAccent);

  [-0.72, 0.72].forEach((x) => {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.75, 0.055), paleTeal);
    leg.position.set(x, 0.28, 0.02);
    leg.castShadow = true;
    group.add(leg);
  });

  const keyboard = roundedBox(0.56, 0.025, 0.2, 0.018, dark);
  keyboard.position.set(-0.04, 0.724, -0.12);
  keyboard.rotation.x = -0.035;
  group.add(keyboard);

  const mouse = new THREE.Mesh(new THREE.SphereGeometry(0.055, 20, 14), dark);
  mouse.scale.set(0.72, 0.35, 1.05);
  mouse.position.set(0.39, 0.74, -0.1);
  group.add(mouse);

  // 動きを隠さないよう、モニターは小さく左寄せにする。
  const monitorStand = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.03, 0.16, 16), paleTeal);
  monitorStand.position.set(-0.3, 0.81, 0.23);
  group.add(monitorStand);

  const monitor = roundedBox(0.48, 0.28, 0.045, 0.03, dark);
  monitor.position.set(-0.3, 0.98, 0.23);
  monitor.rotation.x = -0.04;
  group.add(monitor);

  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.41, 0.22),
    new THREE.MeshBasicMaterial({ color: 0xbde8e3, transparent: true, opacity: 0.88 }),
  );
  screen.position.set(-0.3, 0.98, 0.205);
  screen.rotation.y = Math.PI;
  group.add(screen);

  const chairBack = roundedBox(0.55, 0.58, 0.095, 0.06, paleTeal);
  chairBack.position.set(0, 0.57, -0.86);
  chairBack.castShadow = true;
  group.add(chairBack);

  const chairSeat = roundedBox(0.56, 0.08, 0.52, 0.04, paleTeal);
  chairSeat.position.set(0, 0.14, -0.63);
  chairSeat.castShadow = true;
  group.add(chairSeat);

  const chairPost = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.048, 0.16, 16), dark);
  chairPost.position.set(0, 0.035, -0.63);
  group.add(chairPost);

  return group;
}

function roundedBox(width, height, depth, radius, material) {
  const shape = new THREE.Shape();
  const x = -width / 2;
  const y = -height / 2;
  shape.moveTo(x + radius, y);
  shape.lineTo(x + width - radius, y);
  shape.quadraticCurveTo(x + width, y, x + width, y + radius);
  shape.lineTo(x + width, y + height - radius);
  shape.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  shape.lineTo(x + radius, y + height);
  shape.quadraticCurveTo(x, y + height, x, y + height - radius);
  shape.lineTo(x, y + radius);
  shape.quadraticCurveTo(x, y, x + radius, y);

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: Math.min(radius * 0.45, 0.012),
    bevelThickness: Math.min(radius * 0.45, 0.012),
  });
  geometry.center();
  return new THREE.Mesh(geometry, material);
}

function createFaceLayer(head) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const context = canvas.getContext("2d");
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  const layer = new THREE.Mesh(
    new THREE.PlaneGeometry(0.118, 0.122),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.FrontSide,
    }),
  );
  // 目と口が額側へ上がって見えないよう、顔全体を少し下へ戻す。
  layer.position.set(0.0041, 0.0655, -0.04);
  layer.rotation.y = Math.PI;
  layer.renderOrder = 50;
  head.add(layer);

  faceState = { context, texture, assets: {}, blink: "open", mouth: "neutral" };
  Promise.all(
    Object.entries(FACE_PART_URLS).map(([key, url]) => loadImage(url).then((image) => [key, image])),
  ).then((entries) => {
    faceState.assets = Object.fromEntries(entries);
    drawFace("open", "neutral");
  }).catch((error) => console.warn("顔パーツの読み込みに失敗しました", error));
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = url;
  });
}

function drawFace(blink, mouth = faceState?.mouth || "neutral") {
  if (!faceState || Object.keys(faceState.assets).length === 0) return;
  faceState.blink = blink;
  faceState.mouth = mouth;
  const { context: ctx, texture, assets } = faceState;
  ctx.clearRect(0, 0, 512, 512);

  const isHalf = blink === "half";
  const isClosed = blink === "closed";
  const eyeY = isClosed ? 204 : isHalf ? 181 : 166;
  const eyeHeight = isClosed ? 55 : isHalf ? 86 : 120;
  const eyeWidth = 147;
  const leftEye = isClosed ? assets.eyeLeftClosed : isHalf ? assets.eyeLeftHalf : assets.eyeLeftOpen;
  const rightEye = isClosed ? assets.eyeRightClosed : isHalf ? assets.eyeRightHalf : assets.eyeRightOpen;
  drawImageContain(ctx, leftEye, 45, eyeY, eyeWidth, eyeHeight);
  drawImageContain(ctx, rightEye, 299, eyeY, eyeWidth, eyeHeight);
  const mouthImage = mouth === "wide"
    ? assets.mouthWideOpen
    : mouth === "half"
      ? assets.mouthHalfOpen
      : assets.mouthNeutral;
  const mouthY = mouth === "neutral" ? 370 : mouth === "wide" ? 354 : 360;
  const mouthHeight = mouth === "neutral" ? 54 : mouth === "wide" ? 76 : 66;
  drawImageContain(ctx, mouthImage, 180, mouthY, 115, mouthHeight);
  texture.needsUpdate = true;
}

function startLipSync() { void workerAvatar?.setSpeech(currentSpeechAudio); }
function stopLipSync() { workerAvatar?.stopSpeech(); }

function drawImageContain(ctx, image, x, y, width, height) {
  if (!image) return;
  const scale = Math.min(width / image.width, height / image.height);
  const drawWidth = image.width * scale;
  const drawHeight = image.height * scale;
  ctx.drawImage(image, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight);
}

function updateBlink(now) {
  if (!faceState || Object.keys(faceState.assets).length === 0) return;
  if (blinkStartedAt === 0 && now >= nextBlinkAt) blinkStartedAt = now;
  if (blinkStartedAt === 0) return;

  const elapsed = now - blinkStartedAt;
  const nextFrame = elapsed < 70 ? "half" : elapsed < 150 ? "closed" : elapsed < 220 ? "half" : "open";
  if (nextFrame !== faceState.blink) drawFace(nextFrame, faceState.mouth);
  if (elapsed >= 230) {
    blinkStartedAt = 0;
    nextBlinkAt = now + 2300 + Math.random() * 2300;
  }
}

// ============================================================
// 来客センサー（高解像度カメラ + 小さな顔も探す顔検出）
// ============================================================

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraStatusElement.textContent = "このブラウザはカメラ非対応";
    cameraToggleElement.disabled = true;
    return;
  }
  if (cameraStream) return;

  let startingStream = null;
  try {
    cameraStatusElement.textContent = "カメラ起動中…";
    const stream = await navigator.mediaDevices.getUserMedia(CAMERA_CONSTRAINTS);
    startingStream = stream;
    cameraStream = stream;
    cameraPreviewElement.srcObject = stream;
    await cameraPreviewElement.play().catch(() => {});
    cameraStatusElement.textContent = "カメラ動作中";
    cameraToggleElement.textContent = "カメラ停止";
    cameraStatusElement.textContent = "顔検出を準備中…";
    await visitorRecognition.prepareDetection();
    if (cameraStream !== stream) return;
    cameraStatusElement.textContent = "カメラ動作中（遠めの顔も検出）";
    startDetectionLoop();
  } catch (error) {
    console.warn("Camera start failed", error);
    if (startingStream && cameraStream !== startingStream) return;
    if (startingStream) stopCamera({ resetCharacter: false });
    cameraStatusElement.textContent = error?.name === "NotAllowedError"
      ? "カメラ許可がありません"
      : startingStream ? "顔検出を準備できません（カメラ開始で再試行）" : "カメラを起動できません";
    cameraToggleElement.textContent = "カメラ開始";
  }
}

function stopCamera({ resetCharacter = true } = {}) {
  conversation.close();
  stopDetectionLoop();
  if (cameraStream) cameraStream.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  cameraPreviewElement.srcObject = null;
  visitorRecognition.reset();
  arrivalPresence.reset();
  testVisitorUntil = 0;
  cameraStatusElement.textContent = "カメラ停止中";
  cameraToggleElement.textContent = "カメラ開始";
  visitorStatusElement.textContent = "来客なし";
  cameraViewElement.classList.remove("is-detecting");
  cameraFaceMarkElement.hidden = true;
  if (resetCharacter) resetSensorCharacter();
}

function startDetectionLoop() {
  stopDetectionLoop();
  cameraDetectionLoop ??= createDetectionLoop({
    ready: () => Boolean(cameraStream && !document.hidden && cameraPreviewElement.readyState >= 2 && cameraPreviewElement.videoWidth),
    detect: async () => {
      const capturedAt = Date.now();
      const frameId = cameraPreviewElement.getVideoPlaybackQuality?.().totalVideoFrames || cameraPreviewElement.currentTime;
      void personDetector.prepare();
      let faces = [], faceError = false;
      try { faces = await visitorRecognition.detectFaces(); } catch { faceError = true; }
      // Compare both detectors on the very same camera image, even on slow PCs.
      const source = faceError ? cameraPreviewElement : visitorRecognition.detectionFrame;
      personDetector.detect(source, visitorRecognition.region);
      return { faces, bodyBoxes: personDetector.boxes, faceError, scene: sampleScene(source), capturedAt, frameId };
    },
    update: ({ faces = [], bodyBoxes = [], faceError = false, scene, capturedAt, frameId } = {}) => {
      if (visitorRecognition.paused) arrivalPresence.reset();
      const confirmed = visitorRecognition.paused ? 0 : arrivalPresence.update({ faces, bodies: bodyBoxes, scene, capturedAt, frameId });
      if (confirmed === null) return;
      const display = confirmed ? arrivalPresence.detections : { faces: [], bodies: [] };
      visitorRecognition.updatePeople(display.bodies.length, display.bodies);
      visitorRecognition.updateFaces(faces, display);
      updateFacePresence(confirmed, Boolean(confirmed && !display.faces.length));
      cameraStatusElement.textContent = `カメラ動作中（${personDetector.status}）${faceError ? '／顔検出を再確認中' : visitorRecognition.diagnostics()}`;
    },
    onError: error => {
      console.warn("Face detection error", error);
      cameraStatusElement.textContent = "顔検出を再確認中…";
    },
  });
  cameraDetectionLoop.start();
}

function stopDetectionLoop() {
  cameraDetectionLoop?.stop();
}

function updateFacePresence(faceCount, bodyOnly = false) {
  const now = Date.now();
  const visible = faceCount > 0;
  if (visible) faceLastSeenAt = now;
  cameraViewElement.classList.toggle("is-detecting", visible || testVisitorUntil > now);
  cameraFaceMarkElement.hidden = !(visible || testVisitorUntil > now);
  visitorStatusElement.textContent = testVisitorUntil > now
    ? currentReceptionPlan?.role === "employee" ? "社員デモ中" : currentReceptionPlan?.role === "delivery" ? "配達受付中" : "来客テスト中"
    : visible
    ? faceCount > 1
      ? `人物らしき反応が${faceCount}件（複数人の可能性）`
      : bodyOnly ? "姿を検知しました" : currentReceptionPlan?.role === "employee" ? "社員の方に対応中" : currentReceptionPlan?.role === "delivery" ? "配達の受付中" : "来訪者を検知しました"
    : sensorAttending
      ? "来客を確認中…"
      : "来客なし";
}

function startSensorBehaviorLoop() {
  if (sensorBehaviorTimer) return;
  sensorBehaviorTimer = window.setInterval(updateSensorBehavior, 250);
}

function updateSensorBehavior() {
  if (!mixer || visitorRecognition.paused) return;
  if (document.hidden) { conversation.close(); return; }
  const now = Date.now();
  conversation.setPresence(isSensorVisitorPresent(now));
  conversation.setAudible(soundEnabled);
  const cameraVisitorPresent = arrivalPresence.present(now);
  // The camera can freeze or stop delivering frames while its stream is still open.
  if (!arrivalPresence.visible(now) && visitorRecognition.clearReceptionDisplay()) {
    updateFacePresence(0);
    if (cameraStream) cameraStatusElement.textContent = `カメラ動作中（${personDetector.status}）${visitorRecognition.diagnostics()}`;
  }
  const testVisitorPresent = testVisitorUntil > now;
  if (testVisitorPresent) {
    faceLastSeenAt = now;
    cameraViewElement.classList.add("is-detecting");
    cameraFaceMarkElement.hidden = false;
  } else if (testVisitorUntil > 0) {
    testVisitorUntil = 0;
    pendingTestSpeechKey = null;
    if (cameraVisitorPresent && sensorAttending) {
      // Once a demo expires, resolve the real camera visitor afresh.
      beginSensorGreeting();
      return;
    }
    if (!cameraVisitorPresent) {
      cameraViewElement.classList.remove("is-detecting");
      cameraFaceMarkElement.hidden = true;
    }
  }

  const visitorPresent = cameraVisitorPresent || testVisitorPresent;
  if (visitorPresent && !sensorAttending) {
    sensorAttending = true;
    beginSensorGreeting();
    return;
  }

  if (!visitorPresent && sensorAttending && now - faceLastSeenAt > FACE_LOST_MS) {
    sensorAttending = false;
    beginSensorReturn();
    return;
  }
  if (visitorPresent && sensorAttending && !currentReceptionPlan && !greetingPending && !speechBusy) { beginSensorGreeting(); return; }
  if (visitorPresent && sensorAttending && currentReceptionPlan && !greetingPending && !speechBusy && !conversation.active && !document.hidden) conversation.beginReception(currentReceptionPlan.role, currentReceptionPlan.identity);
  updateAutomaticSpeech(now);
}

function updateAutomaticSpeech(now) {
  if (!soundEnabled || speechBusy || greetingPending || document.hidden) return;
  // A distant arrival can be identified later in the same visit, not just its first 20 seconds.
  const lateIdentity = recognizedVisitors().find(p => !(currentReceptionPlan?.namedIds || []).includes(p.id || p.name));
  if (sensorAttending && !testVisitorUntil && currentReceptionPlan && lateIdentity?.source === 'face' && conversation.canAnnounceName !== false) {
    announceRecognizedName(lateIdentity);
    return;
  }
  if (conversation.active) return;
  if (!document.querySelector("#autoSpeech").checked) return;
  if (sensorAttending && sensorAutomationActive && isSensorVisitorPresent() && currentMotionKey === "standIdle" && now - lastSpeechAt >= 30000) {
    const keys = currentReceptionPlan?.idle || [];
    if (!keys.length) return;
    speakLine(keys[attendLineIndex++ % keys.length]);
  }
}

function recognizedVisitors() {
  return visitorRecognition.currentAll?.() || [visitorRecognition.current()].filter(p => p?.source === 'face');
}
function recognizedPersonPresent(person) {
  return recognizedVisitors().some(p => (p.id || p.name) === (person.id || person.name));
}
async function announceRecognizedName(person) {
  const ownSequence = sequenceId, previousPlan = currentReceptionPlan;
  let playbackStarted = false;
  greetingPending = true;
  try {
    let line = null;
    try { line = await nameLine(person); } catch (error) { speechStatusElement.textContent = error.message; }
    if (sequenceId !== ownSequence || !sensorAttending || !isSensorVisitorPresent() || visitorRecognition.paused || document.hidden || !recognizedPersonPresent(person) || conversation.canAnnounceName === false) return;
    const namedIds = [...(currentReceptionPlan?.namedIds || []), person.id || person.name];
    if (!currentReceptionPlan.identity) currentReceptionPlan = receptionPlan(person, timeSpeechKey());
    currentReceptionPlan.namedIds = namedIds;
    if (soundEnabled) {
      let followUp = person.role === 'employee' ? 'chatRecognizedEmployee'
        : person.role === 'delivery' ? 'chatRecognizedDelivery' : 'chatRecognizedGuest';
      const nameSequence = sequenceId + (line ? 1 : 0);
      playbackStarted = true;
      const greet = () => {
          if (sequenceId !== nameSequence) return;
          if (!soundEnabled || !sensorAttending || !isSensorVisitorPresent() || visitorRecognition.paused || document.hidden || !recognizedPersonPresent(person)) {
            greetingPending = false; return;
          }
          // Only the first identified visitor may advance the reception. A later
          // companion receives an acknowledgment without changing the current answers.
          if (!previousPlan.identity) followUp = conversation.recognizeVisitor(person) || followUp;
          const followUpSequence = sequenceId + 1;
          const finish = () => { if (sequenceId === followUpSequence) greetingPending = false; };
          speakLine(followUp, null, { onFinish() { finish(); if (!previousPlan.identity) conversation.repeatPrompt(); }, onFailure: finish });
      };
      // Name calling OFF/missing audio must not suppress the role greeting.
      if (!line) greet();
      else {
        SPEECH_LINES.registeredName = line;
        speakLine('registeredName', null, {
          onFinish: greet,
          onFailure() {
            // A device without a suitable voice still gets the Leda greeting.
            if (line.spokenText) return greet();
            if (sequenceId === nameSequence) greetingPending = false;
          },
        });
      }
    } else if (!previousPlan.identity && person.role === 'employee') {
      conversation.recognizeVisitor(person);
    }
  } finally {
    if (!playbackStarted && (sequenceId === ownSequence || currentReceptionPlan === previousPlan)) greetingPending = false;
  }
}

async function beginSensorGreeting() {
  if (!mixer || visitorRecognition.paused || !isSensorVisitorPresent()) return;
  conversation.close();
  cancelSpeechSequence(false);
  const ownSequence = ++sequenceId;
  greetingPending = true;
  sensorAutomationActive = true;
  attendLineIndex = 0;
  greetingStartedAt = Date.now();
  const testGreeting = pendingTestSpeechKey;
  const isTest = testVisitorUntil > Date.now();
  currentReceptionPlan = null;
  currentVisitorSpeechKey = null;
  visitorStatusElement.textContent = "来訪者を確認中…";
  // Stand while identifying; choose the entire conversation before the first word.
  const identityPromise = isTest || visitorRecognition.canIdentify?.() === false ? Promise.resolve(null) : visitorRecognition.identify(6500).catch(() => null);
  let standing = Promise.resolve(true);
  if (posture < 0.98) {
    playMotion("standUp");
    setActiveButton("standUp");
    standing = waitFor(getMotionDurationMs("standUp") + 90, ownSequence);
  }
  function visitorStillHere() {
    if (sequenceId !== ownSequence || !sensorAttending || visitorRecognition.paused) return false;
    if (isSensorVisitorPresent()) return true;
    // A visitor may come back into view before the departure timeout.
    greetingPending = false;
    currentReceptionPlan = null;
    return false;
  }
  const [identity] = await Promise.all([identityPromise, standing]);
  if (!visitorStillHere()) return;
  currentReceptionPlan = receptionPlan(identity, timeSpeechKey(), testGreeting);
  if (currentReceptionPlan.identity) {
    let line;
    try { line = await nameLine(identity); }
    catch (error) {
      // Old registrations without a reading must not break reception or switch voices.
      if (sequenceId === ownSequence) {
        currentReceptionPlan.greeting = currentReceptionPlan.greeting.filter(key => key !== "registeredName");
        speechStatusElement.textContent = error.message;
      }
    }
    if (!visitorStillHere() || conversation.active) return;
    if (identity.id && !recognizedPersonPresent(identity)) {
      currentReceptionPlan = receptionPlan(null, timeSpeechKey());
      line = null;
    }
    SPEECH_LINES.registeredName = line;
    if (line) currentReceptionPlan.greetingPeople = { registeredName: identity };
    // Announce other confirmed faces before the shared greeting and microphone turn.
    const companions = recognizedVisitors().filter(p => (p.id || p.name) !== (identity.id || identity.name));
    let groupIndex = 0;
    for (const person of companions) {
      let companionLine;
      try { companionLine = await nameLine(person); } catch { continue; }
      if (!visitorStillHere() || conversation.active) return;
      if (!recognizedPersonPresent(person)) continue;
      currentReceptionPlan.namedIds.push(person.id || person.name);
      if (!companionLine) continue;
      const key = `registeredNameGroup${groupIndex++}`;
      SPEECH_LINES[key] = companionLine;
      currentReceptionPlan.greetingPeople ||= {};
      currentReceptionPlan.greetingPeople[key] = person;
      const greetingIndex = currentReceptionPlan.greeting.findIndex(k => !k.startsWith('registeredName'));
      currentReceptionPlan.greeting.splice(greetingIndex < 0 ? 0 : greetingIndex,0,key);
    }
  }
  pendingTestSpeechKey = null;
  visitorStatusElement.textContent = currentReceptionPlan.role === "employee" ? "社員へご挨拶中"
    : currentReceptionPlan.role === "delivery" ? "配達の受付中" : "お客さまへご挨拶中";
  playReceptionGreeting(0);
}

function playReceptionGreeting(index) {
  const key = currentReceptionPlan?.greeting[index];
  if (!key) { greetingPending = false; conversation.beginReception(currentReceptionPlan?.role, currentReceptionPlan?.identity); return; }
  if (!conversation.active && !key.startsWith('registeredName')) {
    conversation.beginReception(currentReceptionPlan.role, currentReceptionPlan.identity);
  }
  const person = currentReceptionPlan.greetingPeople?.[key];
  if (person && !recognizedPersonPresent(person)) { playReceptionGreeting(index+1); return; }
  currentVisitorSpeechKey = key;
  const expectedSequence = sequenceId + 1;
  speakLine(key, null, {
    onFinish: () => {
      if (sequenceId !== expectedSequence || !sensorAttending || !isSensorVisitorPresent()) return;
      if (!soundEnabled) { greetingPending = false; return; }
      playReceptionGreeting(index + 1);
    },
    onFailure: () => {
      if (sequenceId !== expectedSequence) return;
      if (key.startsWith("registeredName") && sensorAttending && isSensorVisitorPresent() && soundEnabled) playReceptionGreeting(index + 1);
      else greetingPending = false;
    },
  });
}

function beginSensorReturn() {
  conversation.close();
  if (!mixer || !sensorAutomationActive) return;
  cancelSpeechSequence(false);
  sequenceId += 1;
  greetingPending = false;
  visitorStatusElement.textContent = "お見送り中";
  if (!currentReceptionPlan) { runSensorSitDown(); return; }
  speakLine(currentReceptionPlan.goodbye, null, { onFinish: runSensorSitDown, onFailure: runSensorSitDown });
}

function returnToDeskAfterStartup() {
  if (!mixer || conversation.active || sensorAttending || isSensorVisitorPresent()) return;
  const ownSequence = ++sequenceId;
  playMotion("sitDown");
  setActiveButton("sitDown");
  window.setTimeout(() => {
    if (ownSequence !== sequenceId || sensorAttending || isSensorVisitorPresent()) return;
    playMotion("deskWork");
    setActiveButton("deskWork");
  }, getMotionDurationMs("sitDown") + 100);
}

function runSensorSitDown() {
  if (!mixer) return;
  if (isSensorVisitorPresent()) {
    sensorAttending = true;
    beginSensorGreeting();
    return;
  }

  const ownSequence = ++sequenceId;
  playMotion("bow");
  setActiveButton("bow");
  window.setTimeout(() => {
    if (ownSequence !== sequenceId || isSensorVisitorPresent()) return;
    playMotion("sitDown");
    setActiveButton("sitDown");
    window.setTimeout(() => {
      if (ownSequence !== sequenceId || isSensorVisitorPresent()) return;
      playMotion("deskWork");
      setActiveButton("deskWork");
      sensorAutomationActive = false;
      currentVisitorSpeechKey = null;
      currentReceptionPlan = null;
      greetingPending = false;
      visitorStatusElement.textContent = "来客なし";
      speechStatusElement.textContent = "再生したいセリフを選んでください";
    }, getMotionDurationMs("sitDown") + 100);
  }, getMotionDurationMs("bow") + 250);
}

function resetSensorCharacter() {
  conversation.close();
  const shouldSitDown = sensorAutomationActive && mixer && posture > 0.02;
  sensorAttending = false;
  sensorAutomationActive = false;
  pendingTestSpeechKey = null;
  currentVisitorSpeechKey = null;
  currentReceptionPlan = null;
  greetingPending = false;
  cancelSpeechSequence(false);
  const ownSequence = ++sequenceId;
  if (!shouldSitDown) return;
  playMotion("sitDown");
  setActiveButton("sitDown");
  window.setTimeout(() => {
    if (ownSequence !== sequenceId) return;
    playMotion("deskWork");
    setActiveButton("deskWork");
    speechStatusElement.textContent = "再生したいセリフを選んでください";
  }, getMotionDurationMs("sitDown") + 100);
}

function triggerVisitorTest(speechKey = null) {
  conversation.close();
  const now = Date.now();
  pendingTestSpeechKey = speechKey;
  testVisitorUntil = now + TEST_VISITOR_MS;
  faceLastSeenAt = now;
  visitorStatusElement.textContent = "来客テスト中";
  cameraViewElement.classList.add("is-detecting");
  cameraFaceMarkElement.hidden = false;
  if (sensorAttending) beginSensorGreeting();
  else updateSensorBehavior();
}

function isSensorVisitorPresent(now = Date.now()) {
  return arrivalPresence.present(now) || testVisitorUntil > now;
}

startSensorBehaviorLoop();
startCamera();
window.addEventListener("pagehide", () => stopCamera({ resetCharacter: false }), { once: true });

window.addEventListener("resize", () => {
  updateCameraLayout();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

function updateCameraLayout() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.fov = 28;
  // Leave room for the taller monitor and the desk front, including during greetings.
  const distance = Math.max(3.1, 1.9 / (2 * Math.tan(THREE.MathUtils.degToRad(14)) * camera.aspect));
  camera.position.set(0, 1.2, distance);
  camera.lookAt(0, 1.2, 0);
  camera.setViewOffset(w, h, 0, 0.1 * h, w, h);
  camera.updateProjectionMatrix();
  const backdrop = document.querySelector('#officeBackdrop');
  const scale = Math.max(w / 1672, h * Math.max(0.4 / 0.38, 0.6 / 0.62) / 941);
  backdrop.style.backgroundSize = `${1672 * scale}px ${941 * scale}px`;
  backdrop.style.backgroundPosition = `${(w - 1672 * scale) / 2}px ${0.4 * h - 0.38 * 941 * scale}px`;
}

const clock = new THREE.Clock();
function animate(now) {
  requestAnimationFrame(animate);
  const delta = Math.min(clock.getDelta(), 0.05);
  if (workerAvatar) {
    const allowIdle=currentMotionKey==='deskWork' && !speechBusy && !sensorAttending && !isSensorVisitorPresent()
      && !conversation.active && !visitorRecognition.paused && !document.hidden;
    workerAvatar.update(delta,{allowIdle}); posture=1-workerAvatar.state.sit;
    document.querySelector('#scene').dataset.idleMotion=workerAvatar.idle.kind || 'pc';
    document.querySelector('#scene').dataset.idleWeight=workerAvatar.idle.weight.toFixed(3);
    document.querySelector('#scene').dataset.penGripError=(workerAvatar.idle.gripError || 0).toFixed(4);
    document.querySelector('#scene').dataset.penPhase=workerAvatar.idle.penPhase || 'rest';
    if(currentMotionKey==='deskWork') {
      actionLabel.textContent=workerAvatar.idle.kind==='write'?'メモを書く':workerAvatar.idle.kind==='stretch'?'軽く伸びをする':'PC作業';
    }
  }
  renderer.render(scene, camera);
}
requestAnimationFrame(animate);

window.playMotion = (motionKey) => {
  if (!MOTIONS[motionKey] || !mixer) return false;
  cancelSpeechSequence(true);
  sequenceId += 1;
  playManualMotion(motionKey);
  return true;
};
window.playMotionSequence = () => {
  cancelSpeechSequence(true);
  runSequence();
  return true;
};
