/* dsp.js · catena di elaborazione portata da main.py
   Lavora su canali Float32Array in [-1, 1]. Nessuna dipendenza dal DOM. */
(function (global) {
  'use strict';

  // ---------- Biquad (RBJ). Con Q = 1/√2 coincide con un Butterworth di 2° ordine ----------
  function biquad(type, f0, sr, q) {
    q = q || Math.SQRT1_2;
    var w = 2 * Math.PI * f0 / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q);
    var b0, b1, b2, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
    if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
    else { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
    return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  }
  function filter(x, k) {
    var y = new Float32Array(x.length), x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (var i = 0; i < x.length; i++) {
      var v = k[0] * x[i] + k[1] * x1 + k[2] * x2 - k[3] * y1 - k[4] * y2;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  }
  function highpass(x, sr, fc) { return filter(x, biquad('hp', fc, sr)); }
  // passa-banda = passa-alto + passa-basso in cascata (equivalente pratico di butter(2, [lo, hi], 'band'))
  function bandpass(x, sr, lo, hi) {
    hi = Math.min(hi, sr * 0.45);
    return filter(filter(x, biquad('hp', lo, sr)), biquad('lp', hi, sr));
  }
  // somma la banda con guadagno gainDb (negativo = attenua, positivo = esalta)
  function bandGain(x, sr, lo, hi, gainDb) {
    var b = bandpass(x, sr, lo, hi), g = Math.pow(10, gainDb / 20) - 1, y = new Float32Array(x.length);
    for (var i = 0; i < x.length; i++) y[i] = x[i] + b[i] * g;
    return y;
  }

  // ---------- FFT radix-2 in place ----------
  function fft(re, im, inv) {
    var n = re.length, i, j = 0, k;
    for (i = 1; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { k = re[i]; re[i] = re[j]; re[j] = k; k = im[i]; im[i] = im[j]; im[j] = k; }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var ang = 2 * Math.PI / len * (inv ? 1 : -1), wr = Math.cos(ang), wi = Math.sin(ang);
      for (i = 0; i < n; i += len) {
        var cr = 1, ci = 0;
        for (j = 0; j < len / 2; j++) {
          var a = i + j, b = a + len / 2;
          var tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          var t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
    if (inv) for (i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  // ---------- Riduzione rumore: spectral gating stazionario (come noisereduce) ----------
  function denoise(x) {
    var N = 2048, H = 512, half = N / 2 + 1;
    var win = new Float32Array(N);
    for (var i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    var frames = Math.max(1, Math.ceil((x.length + N) / H));
    var pad = new Float32Array(frames * H + N); pad.set(x, N / 2);
    var mags = [], specs = [];
    for (var f = 0; f < frames; f++) {
      var re = new Float32Array(N), im = new Float32Array(N), o = f * H;
      for (i = 0; i < N; i++) re[i] = pad[o + i] * win[i];
      fft(re, im, false);
      var m = new Float32Array(half);
      for (i = 0; i < half; i++) m[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
      mags.push(m); specs.push([re, im]);
    }
    // profilo rumore: 15° percentile del modulo per ogni bin
    var thr = new Float32Array(half), col = new Float32Array(frames);
    for (i = 0; i < half; i++) {
      for (f = 0; f < frames; f++) col[f] = mags[f][i];
      var s = Array.prototype.slice.call(col).sort(function (a, b) { return a - b; });
      thr[i] = s[Math.floor(frames * 0.15)] * 2.0 + 1e-9;
    }
    var out = new Float32Array(pad.length), norm = new Float32Array(pad.length);
    var prev = new Float32Array(half);
    for (f = 0; f < frames; f++) {
      re = specs[f][0]; im = specs[f][1];
      for (i = 0; i < half; i++) {
        var r = mags[f][i] / thr[i];
        var g = r >= 1 ? 1 : Math.max(0.1, r * r);       // attenuazione morbida, pavimento -20 dB
        g = 0.6 * g + 0.4 * prev[i]; prev[i] = g;         // smussa nel tempo (meno "musical noise")
        re[i] *= g; im[i] *= g;
        if (i > 0 && i < N / 2) { re[N - i] *= g; im[N - i] *= g; }
      }
      fft(re, im, true);
      o = f * H;
      for (i = 0; i < N; i++) { out[o + i] += re[i] * win[i]; norm[o + i] += win[i] * win[i]; }
    }
    var y = new Float32Array(x.length);
    for (i = 0; i < x.length; i++) { var nn = norm[i + N / 2]; y[i] = nn > 1e-6 ? out[i + N / 2] / nn : 0; }
    return y;
  }

  // ---------- Compressore (parametri di pydub.effects.compress_dynamic_range) ----------
  function compress(chs, sr) {
    var thr = -20, ratio = 4, att = Math.exp(-1 / (0.005 * sr)), rel = Math.exp(-1 / (0.050 * sr));
    var n = chs[0].length, env = 0;
    for (var i = 0; i < n; i++) {
      var p = 0;
      for (var c = 0; c < chs.length; c++) p = Math.max(p, Math.abs(chs[c][i]));
      env = p > env ? att * env + (1 - att) * p : rel * env + (1 - rel) * p;
      var db = 20 * Math.log10(env + 1e-12);
      if (db > thr) {
        var g = Math.pow(10, -(db - thr) * (1 - 1 / ratio) / 20);
        for (c = 0; c < chs.length; c++) chs[c][i] *= g;
      }
    }
  }

  // ---------- Catena completa ----------
  function processChannels(chs, sr, o, onStep) {
    var step = onStep || function () {};
    chs = chs.map(function (c) { return new Float32Array(c); });
    if (o.noise) { step('Riduzione rumore'); chs = chs.map(denoise); }
    if (o.eq) {
      step('Equalizzazione');
      chs = chs.map(function (c) {
        c = highpass(c, sr, 80);
        c = bandGain(c, sr, 200, 400, -3);
        return bandGain(c, sr, 3000, 5000, 3);
      });
    }
    if (o.deess && sr > 16000) {
      step('De-esser');
      chs = chs.map(function (c) {
        var b = bandpass(c, sr, 5000, 8000);
        for (var i = 0; i < c.length; i++) c[i] -= b[i] * 0.4;
        return c;
      });
    }
    if (o.comp) { step('Compressione'); compress(chs, sr); }
    if (o.sat) {
      step('Saturazione');
      chs.forEach(function (c) { for (var i = 0; i < c.length; i++) c[i] = Math.tanh(c[i] * 1.02); });
    }
    if (o.limit) {
      step('Limiter');
      var peak = 0;
      chs.forEach(function (c) { for (var i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i])); });
      if (peak > 0) {
        var k = (30000 / 32768) / peak;
        chs.forEach(function (c) { for (var i = 0; i < c.length; i++) c[i] *= k; });
      }
    }
    return chs;
  }

  // ---------- Encoder WAV PCM 16 bit ----------
  function encodeWav(chs, sr) {
    var nc = chs.length, n = chs[0].length, buf = new ArrayBuffer(44 + n * nc * 2), v = new DataView(buf);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * nc * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, n * nc * 2, true);
    var o = 44;
    for (var i = 0; i < n; i++) for (var c = 0; c < nc; c++) {
      var s = Math.max(-1, Math.min(1, chs[c][i]));
      v.setInt16(o, s < 0 ? s * 32768 : s * 32767, true); o += 2;
    }
    return buf;
  }

  function toInt16(c) {
    var r = new Int16Array(c.length);
    for (var i = 0; i < c.length; i++) { var s = Math.max(-1, Math.min(1, c[i])); r[i] = s < 0 ? s * 32768 : s * 32767; }
    return r;
  }
  // ---------- Encoder MP3 (lamejs) ----------
  function encodeMp3(chs, sr, kbps) {
    var nc = Math.min(2, chs.length), enc = new global.lamejs.Mp3Encoder(nc, sr, kbps || 192), parts = [];
    var L = toInt16(chs[0]), R = nc > 1 ? toInt16(chs[1]) : null, B = 1152;
    for (var i = 0; i < L.length; i += B) {
      var d = nc > 1 ? enc.encodeBuffer(L.subarray(i, i + B), R.subarray(i, i + B)) : enc.encodeBuffer(L.subarray(i, i + B));
      if (d.length) parts.push(new Uint8Array(d));
    }
    var e = enc.flush(); if (e.length) parts.push(new Uint8Array(e));
    return parts;
  }

  global.AudioDSP = { processChannels: processChannels, encodeWav: encodeWav, encodeMp3: encodeMp3 };
})(typeof window !== 'undefined' ? window : globalThis);
