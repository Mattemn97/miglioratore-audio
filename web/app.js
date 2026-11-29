'use strict';
const noop = () => {};
const log = window.MFLog || { debug: noop, info: noop, warn: noop, error: noop };
const $ = (id) => document.getElementById(id);
const MP3_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

const tracks = [];
let ctx = null;
let busy = false;
const getCtx = () => (ctx = ctx || new (window.AudioContext || window.webkitAudioContext)());
const pause = () => new Promise((r) => setTimeout(r, 0));
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const stem = (n) => n.replace(/\.[^.]+$/, '');

function options() {
  return {
    noise: $('optNoise').checked, eq: $('optEq').checked, deess: $('optDeess').checked,
    comp: $('optComp').checked, sat: $('optSat').checked, limit: $('optLimit').checked,
  };
}

function setStatus(t) { $('status').textContent = t; }
function setProgress(p) { $('progressBar').style.width = `${Math.round(p * 100)}%`; }
function refreshButtons() {
  $('btnRun').disabled = busy || !tracks.some((t) => t.buffer);
  $('btnZip').disabled = busy || !tracks.some((t) => t.out);
  $('btnClear').disabled = busy || !tracks.length;
}

function render() {
  const list = $('list');
  if (!tracks.length) {
    list.innerHTML = '<p class="muted small">Le tracce caricate compariranno qui, con il player prima/dopo.</p>';
    return;
  }
  list.innerHTML = '';
  tracks.forEach((t, i) => {
    const el = document.createElement('article');
    el.className = 'track mf-anim';
    el.style.setProperty('--i', i);
    const info = t.error ? `<span class="err-text">${esc(t.error)}</span>`
      : t.buffer ? `${fmtTime(t.buffer.duration)} · ${t.buffer.numberOfChannels} can. · ${t.buffer.sampleRate} Hz` : 'Decodifica…';
    el.innerHTML = `
      <div class="track-head">
        <strong class="name">${esc(t.file.name)}</strong>
        <span class="mf-pill">${t.out ? '<i class="fa-solid fa-check"></i> elaborato' : t.state || 'in attesa'}</span>
      </div>
      <p class="muted small mono no-margin">${info}</p>
      <div class="players">
        <div><span class="mf-label">Prima</span><audio controls preload="none" src="${t.srcUrl}"></audio></div>
        <div><span class="mf-label">Dopo</span>${t.out ? `<audio controls preload="none" src="${t.out.url}"></audio>` : '<p class="muted small no-margin">—</p>'}</div>
      </div>
      ${t.out ? `<a class="mf-btn mf-btn-sm" href="${t.out.url}" download="${esc(t.out.name)}"><i class="fa-solid fa-download"></i> ${esc(t.out.name)}</a>` : ''}`;
    list.appendChild(el);
  });
}

async function addFiles(files) {
  const audio = [...files].filter((f) => f.type.startsWith('audio/') || /\.(wav|mp3|flac|ogg|m4a)$/i.test(f.name));
  if (!audio.length) { setStatus('Nessun file audio compatibile.'); return; }
  for (const file of audio) {
    const t = { file, srcUrl: URL.createObjectURL(file), buffer: null, out: null };
    tracks.push(t);
    render();
    try {
      t.buffer = await getCtx().decodeAudioData(await file.arrayBuffer());
      log.info('decode', file.name, { sr: t.buffer.sampleRate, ch: t.buffer.numberOfChannels });
    } catch (e) {
      t.error = 'Formato non supportato da questo browser';
      log.warn('decode', `fallita: ${file.name}`, e);
    }
  }
  render();
  setStatus(`${tracks.length} file caricati.`);
  refreshButtons();
}

async function runAll() {
  busy = true; refreshButtons();
  const o = options(), fmt = $('format').value, todo = tracks.filter((t) => t.buffer);
  let ok = 0;
  for (let n = 0; n < todo.length; n++) {
    const t = todo[n], b = t.buffer;
    try {
      const chs = [];
      for (let c = 0; c < b.numberOfChannels; c++) chs.push(b.getChannelData(c));
      const steps = Object.values(o).filter(Boolean).length || 1;
      let done = 0;
      t.state = 'in elaborazione'; render();
      await pause();
      const out = AudioDSP.processChannels(chs, b.sampleRate, o, (s) => {
        setStatus(`${n + 1}/${todo.length} · ${t.file.name} · ${s}…`);
        setProgress((n + done++ / steps) / todo.length);
      });
      let blob, name;
      if (fmt === 'mp3' && window.lamejs && MP3_RATES.includes(b.sampleRate)) {
        blob = new Blob(AudioDSP.encodeMp3(out, b.sampleRate, 192), { type: 'audio/mpeg' });
        name = `${stem(t.file.name)}_edit.mp3`;
      } else {
        if (fmt === 'mp3') log.warn('mp3', 'frequenza non supportata o lamejs assente, uso WAV');
        blob = new Blob([AudioDSP.encodeWav(out, b.sampleRate)], { type: 'audio/wav' });
        name = `${stem(t.file.name)}_edit.wav`;
      }
      if (t.out) URL.revokeObjectURL(t.out.url);
      t.out = { blob, name, url: URL.createObjectURL(blob) };
      t.state = null; ok++;
    } catch (e) {
      t.state = 'errore';
      log.error('process', t.file.name, e);
    }
    setProgress((n + 1) / todo.length);
    render();
    await pause();
  }
  setStatus(`Completato: ${ok}/${todo.length} tracce elaborate.`);
  busy = false; refreshButtons();
}

async function downloadZip() {
  if (!window.JSZip) { setStatus('JSZip non disponibile.'); return; }
  const zip = new JSZip();
  tracks.filter((t) => t.out).forEach((t) => zip.file(t.out.name, t.out.blob));
  setStatus('Creazione ZIP…');
  const blob = await zip.generateAsync({ type: 'blob' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'audio_migliorati.zip';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  setStatus('ZIP scaricato.');
}

$('fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
const drop = $('drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));
$('btnRun').addEventListener('click', runAll);
$('btnZip').addEventListener('click', downloadZip);
$('btnClear').addEventListener('click', () => {
  tracks.forEach((t) => { URL.revokeObjectURL(t.srcUrl); if (t.out) URL.revokeObjectURL(t.out.url); });
  tracks.length = 0; render(); setProgress(0); setStatus('Nessun file caricato.'); refreshButtons();
});
