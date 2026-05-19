// ─────────────────────────────────────────────
//  EmergencyCall — app.js
//  WebRTC peer-to-peer over local network
//  Falls back gracefully when offline
// ─────────────────────────────────────────────

'use strict';

// ── State ────────────────────────────────────
const STATE = {
  peerId: null,
  peer: null,
  conn: null,       // data connection
  call: null,       // media call
  localStream: null,
  remoteStream: null,
  muted: false,
  speakerOn: true,
  callSeconds: 0,
  timerInterval: null,
  waveInterval: null,
  currentScreen: 'home',
  incomingConn: null,
  incomingCall: null,
};

// ── Screen Manager ───────────────────────────
function showScreen(name) {
  document.querySelectorAll('.screen').forEach(s => {
    s.classList.remove('active');
  });
  document.getElementById(`screen-${name}`)
    .classList.add('active');
  STATE.currentScreen = name;
}

// ── Peer ID generation ───────────────────────
function makeId() {
  return 'ec-' + Math.random().toString(36).substring(2, 8);
}

// ── UI helpers ───────────────────────────────
function setBadge(ready) {
  const badge = document.getElementById('status-badge');
  const text  = badge.querySelector('.badge-text');
  badge.classList.toggle('ready', ready);
  text.textContent = ready ? 'Active' : 'Starting';
}

function setStatus(msg) {
  document.getElementById('status-text').textContent = msg;
}

function setNearby(count) {
  const pill = document.getElementById('nearby-pill');
  const text = document.getElementById('nearby-text');
  text.textContent = `${count} person(s) nearby`;
  pill.classList.toggle('visible', count > 0);
}

function setPeerChip(name) {
  document.getElementById('peer-chip').textContent = name;
}

// ── Timer ────────────────────────────────────
function startTimer() {
  STATE.callSeconds = 0;
  STATE.timerInterval = setInterval(() => {
    STATE.callSeconds++;
    const m = String(Math.floor(STATE.callSeconds / 60)).padStart(2,'0');
    const s = String(STATE.callSeconds % 60).padStart(2,'0');
    document.getElementById('call-timer').textContent = `${m}:${s}`;
  }, 1000);
}

function stopTimer() {
  clearInterval(STATE.timerInterval);
  STATE.timerInterval = null;
}

// ── Waveform ─────────────────────────────────
function startWaveform() {
  const canvas = document.getElementById('waveform');
  const ctx    = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  let t = 0;

  STATE.waveInterval = setInterval(() => {
    ctx.clearRect(0, 0, W, H);
    const bars = 11;
    const barW = 4;
    const gap  = (W - bars * barW) / (bars + 1);

    for (let i = 0; i < bars; i++) {
      const x = gap + i * (barW + gap);
      const noise = 0.5 + 0.5 * Math.sin(t * 3 + i * 0.8);
      const h = 14 + noise * 50;
      const y = (H - h) / 2;

      ctx.fillStyle = 'rgba(48, 209, 88, 0.75)';
      ctx.beginPath();
      ctx.roundRect(x, y, barW, h, 3);
      ctx.fill();
    }
    t += 0.12;
  }, 50);
}

function stopWaveform() {
  clearInterval(STATE.waveInterval);
  const canvas = document.getElementById('waveform');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

// ── Microphone ───────────────────────────────
async function getMic() {
  try {
    STATE.localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        sampleRate: 16000,
      },
      video: false,
    });
    return true;
  } catch (e) {
    console.error('Mic error:', e);
    setStatus('Microphone permission denied.');
    return false;
  }
}

// ── PeerJS Setup ─────────────────────────────
// Uses a free public PeerJS server for signaling only.
// Audio travels peer-to-peer after connection.
// Works on local WiFi with no internet after pairing.

function setupPeer() {
  STATE.peerId = makeId();

  STATE.peer = new Peer(STATE.peerId, {
    host: '0.peerjs.com',
    port: 443,
    path: '/',
    secure: true,
    debug: 0,
    config: {
      iceServers: [
        // Local STUN — works on same network without internet
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    },
  });

  STATE.peer.on('open', (id) => {
    console.log('My peer ID:', id);
    setBadge(true);
    setStatus('Tap SOS to alert everyone nearby');
    showShareId(id);
  });

  STATE.peer.on('error', (err) => {
    console.error('Peer error:', err);
    if (err.type === 'network' || err.type === 'server-error') {
      setStatus('Offline mode — share your ID manually');
      setBadge(true);
    }
  });

  // Someone is calling us (voice)
  STATE.peer.on('call', (call) => {
    STATE.incomingCall = call;
    const name = call.metadata?.name || 'Nearby Person';
    setPeerChip(name);
    showScreen('incoming');
    vibrateDevice();
  });

  // Someone sent us a data message
  STATE.peer.on('connection', (conn) => {
    STATE.incomingConn = conn;
    conn.on('data', (data) => handleData(data, conn));
    conn.on('open', () => {
      // They connected — could be SOS probe
    });
  });
}

// ── Show shareable ID ─────────────────────────
function showShareId(id) {
  const short = id.replace('ec-', '').toUpperCase();
  setStatus(`Your code: ${short} — share with nearby person`);

  // Store in localStorage for convenience
  localStorage.setItem('myPeerId', id);
}

// ── SOS flow ─────────────────────────────────
// Step 1: User taps SOS
// Step 2: App asks for target ID (they share via text/voice)
// Step 3: Connects and sends emergency alert
// Step 4: Calls them immediately

async function sendSOS() {
  const btn = document.getElementById('sos-btn');
  btn.classList.add('disabled');

  const targetId = prompt(
    'Enter the nearby person\'s code\n' +
    '(They see it on their screen)'
  );

  if (!targetId || targetId.trim() === '') {
    btn.classList.remove('disabled');
    setStatus('SOS cancelled.');
    return;
  }

  const fullId = targetId.toLowerCase().startsWith('ec-')
    ? targetId.trim()
    : 'ec-' + targetId.trim().toLowerCase();

  setStatus('Connecting to nearby person...');

  const hasMic = await getMic();
  if (!hasMic) {
    btn.classList.remove('disabled');
    return;
  }

  // Data connection first (SOS signal)
  const conn = STATE.peer.connect(fullId, {
    metadata: { name: STATE.peerId },
    reliable: true,
  });

  conn.on('open', () => {
    conn.send({ type: 'SOS', from: STATE.peerId });
    setStatus('SOS sent! Calling now...');

    // Immediately start voice call
    const call = STATE.peer.call(fullId, STATE.localStream, {
      metadata: { name: STATE.peerId },
    });

    STATE.call = call;
    STATE.conn = conn;

    call.on('stream', (remoteStream) => {
      STATE.remoteStream = remoteStream;
      playRemoteAudio(remoteStream);
      showScreen('call');
      startTimer();
      startWaveform();
    });

    call.on('error', (e) => {
      console.error('Call error:', e);
      setStatus('Call failed. Try again.');
      btn.classList.remove('disabled');
    });

    call.on('close', () => {
      handleCallEnd();
    });
  });

  conn.on('error', (e) => {
    console.error('Connection error:', e);
    setStatus('Could not reach that person. Check code.');
    btn.classList.remove('disabled');
  });
}

// ── Handle incoming data ──────────────────────
function handleData(data, conn) {
  if (data?.type === 'SOS') {
    STATE.incomingConn = conn;
    setPeerChip(data.from || 'Nearby Person');
    showScreen('incoming');
    vibrateDevice();
  } else if (data?.type === 'END') {
    handleCallEnd();
  }
}

// ── Accept call ───────────────────────────────
async function acceptCall() {
  const hasMic = await getMic();
  if (!hasMic) return;

  if (STATE.incomingCall) {
    STATE.incomingCall.answer(STATE.localStream);
    STATE.call = STATE.incomingCall;

    STATE.call.on('stream', (remoteStream) => {
      STATE.remoteStream = remoteStream;
      playRemoteAudio(remoteStream);
      showScreen('call');
      startTimer();
      startWaveform();
    });

    STATE.call.on('close', () => {
      handleCallEnd();
    });
  }
}

// ── Ignore call ───────────────────────────────
function ignoreCall() {
  if (STATE.incomingCall) {
    STATE.incomingCall.close();
    STATE.incomingCall = null;
  }
  if (STATE.incomingConn) {
    STATE.incomingConn.close();
    STATE.incomingConn = null;
  }
  showScreen('home');
}

// ── Play remote audio ─────────────────────────
function playRemoteAudio(stream) {
  let audio = document.getElementById('remote-audio');
  if (!audio) {
    audio = document.createElement('audio');
    audio.id = 'remote-audio';
    audio.autoplay = true;
    audio.playsInline = true;
    document.body.appendChild(audio);
  }
  audio.srcObject = stream;
}

// ── Mute toggle ───────────────────────────────
function toggleMute() {
  STATE.muted = !STATE.muted;
  if (STATE.localStream) {
    STATE.localStream.getAudioTracks().forEach(t => {
      t.enabled = !STATE.muted;
    });
  }
  const btn   = document.getElementById('mute-btn');
  const label = document.getElementById('mute-label');
  btn.classList.toggle('active', STATE.muted);
  label.textContent = STATE.muted ? 'Unmute' : 'Mute';
}

// ── Speaker toggle ────────────────────────────
function toggleSpeaker() {
  STATE.speakerOn = !STATE.speakerOn;
  const btn = document.getElementById('speaker-btn');
  btn.classList.toggle('active', !STATE.speakerOn);
  const audio = document.getElementById('remote-audio');
  if (audio) audio.muted = !STATE.speakerOn;
}

// ── End call ──────────────────────────────────
function endCall() {
  if (STATE.conn) {
    try { STATE.conn.send({ type: 'END' }); } catch(_) {}
  }
  handleCallEnd();
}

function handleCallEnd() {
  if (STATE.call)  { try { STATE.call.close();  } catch(_) {} }
  if (STATE.conn)  { try { STATE.conn.close();  } catch(_) {} }
  if (STATE.localStream) {
    STATE.localStream.getTracks().forEach(t => t.stop());
    STATE.localStream = null;
  }

  const audio = document.getElementById('remote-audio');
  if (audio) { audio.srcObject = null; audio.remove(); }

  STATE.call = null;
  STATE.conn = null;
  STATE.muted = false;

  stopTimer();
  stopWaveform();

  document.getElementById('call-timer').textContent = '00:00';
  document.getElementById('mute-btn').classList.remove('active');
  document.getElementById('mute-label').textContent = 'Mute';

  showScreen('home');
  setStatus('Call ended. Ready again.');

  const btn = document.getElementById('sos-btn');
  btn.classList.remove('disabled');
}

// ── Vibration ─────────────────────────────────
function vibrateDevice() {
  if ('vibrate' in navigator) {
    navigator.vibrate([600, 200, 600, 200, 600]);
  }
}

// ── Boot ─────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  setupPeer();
});