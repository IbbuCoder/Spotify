/* =========================================================================
   demo.js — "demo mode": lets the player run with NO token and NO repo.

   Instead of downloading songs from GitHub, it MAKES short test sounds right
   here in the browser:
     - 3 audio tracks built from simple sine/square/triangle waves, saved as
       WAV files (WAV is the simplest audio format: just a small header
       followed by the raw sound samples).
     - 1 short video track, recorded from an animated <canvas> plus a tone,
       to test the "MP4 with video" path in the Now Playing view.
   Everything else (likes, playlists, queue, caching…) works exactly like the
   real thing, so this is a safe way to check the player before adding music.
   ========================================================================= */
(function () {
  'use strict';

  const SAMPLE_RATE = 22050; // samples per second (lower than CD quality = smaller files)

  // Musical note name -> frequency in Hz. A4 = 440 Hz; each semitone is ×2^(1/12).
  function noteFreq(name) {
    const NOTES = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };
    const m = name.match(/^([A-G])(#?)(\d)$/);
    const semis = NOTES[m[1]] + (m[2] ? 1 : 0) + (Number(m[3]) - 4) * 12;
    return 440 * Math.pow(2, semis / 12);
  }

  // Different "waves" give different sounds. Each takes a phase (0..1) and returns -1..1.
  const WAVES = {
    sine: (p) => Math.sin(2 * Math.PI * p),
    square: (p) => (p < 0.5 ? 0.6 : -0.6),          // quieter, it's harsh
    triangle: (p) => 1 - 4 * Math.abs(p - 0.5),
  };

  // Build the raw sound: play each note in `melody` one after another.
  function renderMelody(melody, wave, noteSeconds) {
    const perNote = Math.floor(SAMPLE_RATE * noteSeconds);
    const samples = new Float32Array(perNote * melody.length);
    melody.forEach((note, i) => {
      const freq = noteFreq(note);
      for (let n = 0; n < perNote; n++) {
        const t = n / SAMPLE_RATE;
        // "Envelope": fade in fast and fade out at the end of each note, so
        // notes don't click when they start/stop.
        const env = Math.min(1, n / 300) * Math.min(1, (perNote - n) / 2000);
        // A quiet note one octave lower makes it sound a bit fuller.
        const v = WAVES[wave]((freq * t) % 1) * 0.7 + WAVES.sine((freq / 2 * t) % 1) * 0.3;
        samples[i * perNote + n] = v * env * 0.5;
      }
    });
    return samples;
  }

  // Wrap raw samples in a WAV file (44-byte header + 16-bit numbers).
  function encodeWav(samples) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeText = (offset, text) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    writeText(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeText(8, 'WAVE');
    writeText(12, 'fmt ');
    view.setUint32(16, 16, true);              // size of this "fmt" section
    view.setUint16(20, 1, true);               // 1 = plain PCM audio
    view.setUint16(22, 1, true);               // 1 channel (mono)
    view.setUint32(24, SAMPLE_RATE, true);
    view.setUint32(28, SAMPLE_RATE * 2, true); // bytes per second
    view.setUint16(32, 2, true);               // bytes per sample
    view.setUint16(34, 16, true);              // bits per sample
    writeText(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, s * 0x7fff, true);
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  // The demo "files". They look just like files from the music/ folder.
  const TRACKS = [
    {
      name: 'Test Tones - Sine Sunrise.wav', wave: 'sine', noteSeconds: 0.5,
      melody: ['C4', 'E4', 'G4', 'C5', 'G4', 'E4', 'C4', 'G3', 'A3', 'C4', 'E4', 'A4', 'E4', 'C4', 'A3', 'E3', 'F3', 'A3', 'C4', 'F4', 'G3', 'B3', 'D4', 'G4'],
    },
    {
      name: 'Demo Band - Square Dance.wav', wave: 'square', noteSeconds: 0.25,
      melody: ['A4', 'A4', 'E5', 'E5', 'F#5', 'F#5', 'E5', 'E5', 'D5', 'D5', 'C#5', 'C#5', 'B4', 'B4', 'A4', 'A4',
        'E5', 'E5', 'D5', 'D5', 'C#5', 'C#5', 'B4', 'B4', 'E5', 'E5', 'D5', 'D5', 'C#5', 'C#5', 'B4', 'B4'],
    },
    {
      // No " - " in this name on purpose: shows as "Unknown Artist".
      name: 'Triangle Lullaby.wav', wave: 'triangle', noteSeconds: 0.6,
      melody: ['G4', 'E4', 'E4', 'F4', 'D4', 'D4', 'C4', 'D4', 'E4', 'F4', 'G4', 'G4', 'G4'],
    },
  ];
  const VIDEO_TRACK = { name: 'Demo Band - Video Test.webm', seconds: 6 };

  // Does this browser have what's needed to record the demo video?
  function canMakeVideo() {
    return typeof MediaRecorder !== 'undefined' &&
      typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
      (window.AudioContext || window.webkitAudioContext);
  }

  // The list of demo "files", same shape as github.listFolder() returns.
  function listFiles() {
    const files = TRACKS.map((t) => ({ name: t.name, path: `demo/${t.name}`, size: 0, sha: `demo-${t.name}` }));
    if (canMakeVideo()) {
      files.push({ name: VIDEO_TRACK.name, path: `demo/${VIDEO_TRACK.name}`, size: 0, sha: `demo-${VIDEO_TRACK.name}` });
    }
    return files;
  }

  // One demo cover image, so you can see a real cover vs. the gradient placeholder.
  function listCovers() {
    return [{ name: 'Test Tones - Sine Sunrise.png', path: 'demo-covers/Test Tones - Sine Sunrise.png', size: 0, sha: 'demo-cover-1' }];
  }

  async function makeCover() {
    const size = 400;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(size / 2, size * 0.7, 10, size / 2, size * 0.7, size);
    g.addColorStop(0, '#ffcf5c');
    g.addColorStop(0.35, '#ff6b4a');
    g.addColorStop(1, '#2b1055');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#fff3c4';
    ctx.beginPath();
    ctx.arc(size / 2, size * 0.72, size * 0.18, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('SINE SUNRISE', size / 2, size * 0.25);
    return new Promise((resolve) => c.toBlob(resolve, 'image/png'));
  }

  // Record a few seconds of an animated canvas + a tone into a video file.
  // This runs in real time, so the first play takes ~6 seconds to "download".
  async function makeVideo(onProgress) {
    const W = 640, H = 360;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const AC = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AC();
    const dest = audioCtx.createMediaStreamDestination();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    gain.gain.value = 0.15;
    osc.type = 'triangle';
    osc.connect(gain).connect(dest);
    // Change the pitch every half second so it's not one boring beep.
    const notes = ['C4', 'E4', 'G4', 'C5', 'G4', 'E4'];
    for (let i = 0; i < VIDEO_TRACK.seconds * 2; i++) {
      osc.frequency.setValueAtTime(noteFreq(notes[i % notes.length]), audioCtx.currentTime + i * 0.5);
    }

    const stream = new MediaStream([
      ...canvas.captureStream(30).getVideoTracks(),
      ...dest.stream.getAudioTracks(),
    ]);
    const types = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };

    const start = performance.now();
    const draw = () => {
      const t = (performance.now() - start) / 1000;
      const hue = (t * 60) % 360;
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, `hsl(${hue} 70% 40%)`);
      g.addColorStop(1, `hsl(${(hue + 120) % 360} 70% 20%)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#1ed760';
      ctx.beginPath();
      ctx.arc(W / 2 + Math.sin(t * 3) * 200, H / 2 + Math.cos(t * 2) * 90, 30, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 40px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('VIDEO TEST', W / 2, 60);
      ctx.font = '24px system-ui, sans-serif';
      ctx.fillText(`${t.toFixed(1)} s`, W / 2, H - 30);
    };
    draw();
    // setInterval rather than requestAnimationFrame: rAF pauses in background tabs.
    const timer = setInterval(() => {
      draw();
      if (onProgress) onProgress(Math.min(1, (performance.now() - start) / 1000 / VIDEO_TRACK.seconds));
    }, 1000 / 30);

    osc.start();
    recorder.start(250);
    await new Promise((r) => setTimeout(r, VIDEO_TRACK.seconds * 1000));
    const done = new Promise((r) => { recorder.onstop = r; });
    recorder.stop();
    await done;
    clearInterval(timer);
    osc.stop();
    stream.getTracks().forEach((tr) => tr.stop());
    audioCtx.close();
    return new Blob(chunks, { type: mimeType.split(';')[0] || 'video/webm' });
  }

  // Same job as github.downloadFile(): give back the bytes of a "file".
  async function getFile(path, { onProgress } = {}) {
    const name = path.split('/').pop();
    if (path.startsWith('demo-covers/')) return makeCover();
    if (name === VIDEO_TRACK.name) return makeVideo(onProgress);
    const track = TRACKS.find((t) => t.name === name);
    if (!track) throw new Error(`Demo file "${name}" doesn't exist.`);
    // Fake a short "download" so the loading indicator is visible in demo mode.
    if (onProgress) {
      for (let i = 1; i <= 4; i++) {
        await new Promise((r) => setTimeout(r, 60));
        onProgress(i / 4);
      }
    }
    return encodeWav(renderMelody(track.melody, track.wave, track.noteSeconds));
  }

  App.demo = { listFiles, listCovers, getFile };
})();
