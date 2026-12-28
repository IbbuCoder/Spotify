/* =========================================================================
   leveling.js — "Even volume": makes every song about equally loud.

   Two jobs:
     1. measure(blob)      how loud is this song? (in LUFS, the standard unit;
                           -11 is louder than -16)
     2. levelMp3(blob, dB) returns a copy of an MP3 that plays quieter or
                           louder. It does NOT re-compress the song: every
                           little piece ("frame") of an MP3 has a volume number
                           in it, and we just change that number. So the quality
                           stays the same, and it also works on iPhones, which
                           don't let websites change the volume.

   Loud songs are turned down. Quiet songs are left alone, because turning
   them up could make them crackle.
   ========================================================================= */
(function () {
  'use strict';
  const TARGET = -11; // LUFS that loud songs are brought down to

  // How many dB to change a song with this loudness (0 or negative).
  const gainFor = (lufs) => (typeof lufs === 'number' && isFinite(lufs) ? Math.min(0, TARGET - lufs) : 0);

  // ---- 1. Measuring ---------------------------------------------------------
  // A filter that hears like your ears do: less bass, a bit more treble
  // (the "K-weighting" from the ITU BS.1770 loudness standard).
  function biquad(x, b0, b1, b2, a1, a2) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y;
    }
  }
  function kWeight(x, rate) {
    let K = Math.tan(Math.PI * 1681.974450955533 / rate);
    let Q = 0.7071752369554196;
    const Vh = Math.pow(10, 3.999843853973347 / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    biquad(x, (Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
    K = Math.tan(Math.PI * 38.13547087602444 / rate);
    Q = 0.5003270373238773;
    a0 = 1 + K / Q + K * K;
    biquad(x, 1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
  }

  async function measure(blob) {
    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Ctx) return null;
    const rate = 32000; // plenty for loudness, and uses less memory than full quality
    const audio = await new Ctx(1, 1, rate).decodeAudioData(await blob.arrayBuffer());
    const step = Math.round(rate * 0.1);
    const power = new Float64Array(Math.floor(audio.length / step)); // one number per 0.1 s
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const x = audio.getChannelData(c);
      kWeight(x, rate);
      for (let i = 0; i < power.length; i++) {
        let sum = 0;
        for (let j = i * step, end = j + step; j < end; j++) sum += x[j] * x[j];
        power[i] += sum / step;
      }
    }
    // A mono file plays from both speakers, so it counts twice.
    const blocks = [];
    for (let i = 0; i + 4 <= power.length; i++) blocks.push((power[i] + power[i + 1] + power[i + 2] + power[i + 3]) / 4);
    const lufs = (p) => -0.691 + 10 * Math.log10(p);
    const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
    const heard = blocks.filter((p) => lufs(p) > -70); // skip silence
    if (!heard.length) return null;
    const limit = lufs(mean(heard)) - 10;              // and very quiet parts
    return Math.round(lufs(mean(heard.filter((p) => lufs(p) > limit))) * 10) / 10;
  }

  // ---- 2. Changing an MP3's volume --------------------------------------------
  const RATES = [[1, [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]], [2, [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]]];

  async function levelMp3(blob, dB) {
    const steps = Math.round(dB / 1.5); // MP3 volume numbers go in steps of 1.5 dB
    if (!steps) return blob;
    const b = new Uint8Array(await blob.arrayBuffer());
    let pos = 0;
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) pos = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]); // skip song info
    let frames = 0;
    let misses = 0;
    while (pos + 40 < b.length) {
      const v = (b[pos + 1] >> 3) & 3;            // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
      const rateIndex = b[pos + 2] >> 4;
      const hz = [44100, 48000, 32000][(b[pos + 2] >> 2) & 3];
      const isFrame = b[pos] === 0xff && (b[pos + 1] & 0xe6) === 0xe2 && v !== 1 && rateIndex > 0 && rateIndex < 15 && hz;
      if (!isFrame) { // padding between frames, or the tag at the end of the file
        if (++misses > 4096) break;
        pos++;
        continue;
      }
      const mpeg1 = v === 3;
      const kbps = RATES[mpeg1 ? 0 : 1][1][rateIndex];
      const size = Math.floor((mpeg1 ? 144000 : 72000) * kbps / (hz / (mpeg1 ? 1 : v === 2 ? 2 : 4))) + ((b[pos + 2] >> 1) & 1);
      if (!(b[pos + 1] & 1)) return blob; // has a checksum we'd break: leave the song alone
      const mono = (b[pos + 3] >> 6) === 3;
      const channels = mono ? 1 : 2;
      const base = (pos + 4) * 8 + (mpeg1 ? (mono ? 18 : 20) : (mono ? 9 : 10));
      const blockBits = mpeg1 ? 59 : 63;
      for (let g = 0; g < (mpeg1 ? 2 : 1) * channels; g++) {
        const bit = base + g * blockBits + 21;    // where this block's volume number is
        const i = bit >> 3;
        const shift = 8 - (bit & 7);
        const two = (b[i] << 8) | b[i + 1];
        const old = (two >> shift) & 255;
        if (!old) continue;                       // silent block
        const now = Math.max(1, Math.min(255, old + steps));
        const out = (two & ~(255 << shift)) | (now << shift);
        b[i] = out >> 8; b[i + 1] = out & 255;
      }
      frames++;
      misses = 0;
      pos += size;
    }
    return frames > 10 ? new Blob([b], { type: blob.type }) : blob;
  }

  App.leveling = { gainFor, measure, levelMp3 };
})();
