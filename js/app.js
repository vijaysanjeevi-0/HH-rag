const THEMES = {
  build: { label: 'Dawn', accent: '#F97316' },
  launch: { label: 'Dusk', accent: '#2DD4BF' }
};

const STATES = { IDLE: 'idle', LISTENING: 'listening', COMPUTING: 'computing', RESOLVED: 'resolved', FAULT: 'fault' };

const PIPELINE_STAGES = [
  { key: 'stt_ms', label: 'STT' },
  { key: 'embed_ms', label: 'Embed' },
  { key: 'retrieve_ms', label: 'Retrieve' },
  { key: 'generate_ms', label: 'Generate' }
];

const MAX_HISTORY = 20;
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;

const $ = (id) => document.getElementById(id);

const els = {
  themeBtns: document.querySelectorAll('[data-theme-btn]'),
  stateDot: $('stateDot'),
  stateLabel: $('stateLabel'),
  providerSelect: $('providerSelect'),
  strategySelect: $('strategySelect'),
  strategyChip: $('strategyChip'),
  answerStrategyChip: $('answerStrategyChip'),
  engineLabel: $('engineLabel'),
  micBtn: $('micBtn'),
  icMic: $('icMic'),
  icStop: $('icStop'),
  pingRing: $('pingRing'),
  stateHint: $('stateHint'),
  uploadBtn: $('uploadBtn'),
  fileInput: $('fileInput'),
  textForm: $('textQueryForm'),
  textInput: $('textInput'),
  textSubmit: $('textSubmit'),
  errorBanner: $('errorBanner'),
  errorMsg: $('errorMsg'),
  transcriptBody: $('transcriptBody'),
  answerBody: $('answerBody'),
  replayChip: $('replayChip'),
  traceBody: $('traceBody'),
  traceStatus: $('traceStatus'),
  statE2E: $('statE2E'),
  statP50: $('statP50'),
  statP70: $('statP70'),
  statP100: $('statP100'),
  statRuns: $('statRuns'),
  statCore: $('statCore'),
  historyLists: [$('historyListTop'), $('historyListInline')],
  histCounts: [$('histCountTop'), $('histCountInline')],
  clearButtons: [$('clearHistoryTop'), $('clearHistoryInline')],
  healthDocs: $('healthDocs'),
  favicon: $('favicon')
};

let theme = 'build';
let sysState = STATES.IDLE;
let errorMsg = null;
let output = { transcript: '', answer: '' };
let latency = 0;
let config = { provider: 'sarvam', strategy: 'hybrid-semantic' };
let latencies = loadStoredLatencies();
let percentiles = computePercentiles(latencies);
let history = loadStoredHistory();
let trace = null;
let selectedTs = null;

let recorder = null;
let mediaStream = null;
const chunks = [];

function percentileOf(sortedValues, p) {
  return sortedValues[Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1)];
}

function computePercentiles(values) {
  if (!values.length) return { p50: undefined, p70: undefined, p100: undefined };
  const sorted = [...values].sort((a, b) => a - b);
  return { p50: percentileOf(sorted, 50), p70: percentileOf(sorted, 70), p100: sorted[sorted.length - 1] };
}

function loadStoredLatencies() {
  try {
    const stored = JSON.parse(localStorage.getItem('rag-latency-history'));
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function loadStoredHistory() {
  try {
    const stored = JSON.parse(localStorage.getItem('rag-query-history'));
    if (!Array.isArray(stored)) return [];
    return stored.filter(
      (h) => h && typeof h === 'object' && typeof h.transcript === 'string' && typeof h.latency === 'number'
    );
  } catch {
    return [];
  }
}

function setFavicon() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${THEMES[theme].accent}" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8c0-2.76-2.46-5-5.5-5S2 5.24 2 8h2l1-1 1 1h4"/><path d="M13 7.14A5.82 5.82 0 0 1 16.5 6c3.04 0 5.5 2.24 5.5 5h-3l-1-1-1 1h-3"/><path d="M5.89 9.71c-2.15 2.15-2.3 5.47-.35 7.43l4.24-4.25.7-.7.71-.71 2.12-2.12c-1.95-1.96-5.27-1.8-7.42.35"/><path d="M11 15.5c.5 2.5-.17 4.5-1 6.5h4c2-5.5-.5-12-1-14"/></svg>`;
  els.favicon.href = 'data:image/svg+xml,' + encodeURIComponent(svg);
}

function setTheme(next) {
  theme = next;
  document.body.dataset.theme = next;
  els.themeBtns.forEach((b) => b.classList.toggle('active', b.dataset.themeBtn === next));
  setFavicon();
}

function setError(msg) {
  errorMsg = msg;
  if (msg) {
    els.errorMsg.textContent = msg;
    els.errorBanner.classList.remove('hidden');
  } else {
    els.errorBanner.classList.add('hidden');
  }
}

function setState(next) {
  sysState = next;
  const accent = `var(--accent)`;
  els.stateLabel.textContent = next;

  els.stateDot.className = 'w-2 h-2 rounded-full';
  if (next === STATES.LISTENING) {
    els.stateDot.style.backgroundColor = accent;
    els.stateDot.classList.add('animate-ping');
  } else if (next === STATES.COMPUTING) {
    els.stateDot.style.backgroundColor = accent;
    els.stateDot.classList.add('animate-pulse');
  } else if (next === STATES.RESOLVED) {
    els.stateDot.style.backgroundColor = accent;
    els.stateDot.style.boxShadow = '0 0 8px rgba(52,211,153,0.8)';
  } else if (next === STATES.FAULT) {
    els.stateDot.style.backgroundColor = '#F43F5E';
    els.stateDot.style.boxShadow = '';
  } else {
    els.stateDot.style.backgroundColor = 'var(--text-muted)';
    els.stateDot.style.boxShadow = '';
  }

  els.stateHint.innerHTML = '';
  if (next === STATES.IDLE) {
    els.stateHint.textContent = 'Click microphone orb to stream voice query';
    els.stateHint.style.color = 'var(--text-muted)';
    els.stateHint.style.fontWeight = '';
  } else if (next === STATES.LISTENING) {
    els.stateHint.textContent = 'Recording speech... Click again to process';
    els.stateHint.style.color = 'var(--accent)';
    els.stateHint.style.fontWeight = '500';
  } else if (next === STATES.COMPUTING) {
    els.stateHint.textContent = 'Executing vector retrieval & synthesis...';
    els.stateHint.style.color = '#fcd34d';
    els.stateHint.style.fontWeight = '500';
  } else if (next === STATES.RESOLVED) {
    els.stateHint.textContent = `Pipeline completed in ${latency}ms`;
    els.stateHint.style.color = 'var(--accent)';
    els.stateHint.style.fontWeight = '500';
  } else if (next === STATES.FAULT) {
    els.stateHint.textContent = 'Capture faulted';
    els.stateHint.style.color = '#fb7185';
    els.stateHint.style.fontWeight = '500';
  }

  const listening = next === STATES.LISTENING;
  els.micBtn.classList.toggle('listening', listening);
  els.icMic.hidden = listening;
  els.icStop.hidden = !listening;
  els.pingRing.classList.toggle('hidden', !listening);

  const busy = listening || next === STATES.COMPUTING;
  els.providerSelect.disabled = busy;
  els.strategySelect.disabled = busy;
  els.uploadBtn.disabled = busy;
  els.textInput.disabled = busy;
  els.micBtn.disabled = next === STATES.COMPUTING;
  updateTextSubmit();

  renderTranscript();
  renderAnswer();
  renderTrace();
}

function viewedRecord() {
  return history.find((h) => h.ts === selectedTs) || null;
}

function activeProvider() {
  const v = viewedRecord();
  return (v && v.provider) || config.provider;
}

function activeStrategy() {
  const v = viewedRecord();
  return (v && v.strategy) || config.strategy;
}

function skeleton(widths, gapClass) {
  return `<div class="${gapClass} w-full animate-pulse">${widths.map((w) => `<div class="sk" style="width:${w}"></div>`).join('')}</div>`;
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function renderTranscript() {
  if (sysState === STATES.COMPUTING) {
    els.transcriptBody.innerHTML = skeleton(['75%', '50%'], 'space-y-2');
    return;
  }
  if (output.transcript) {
    els.transcriptBody.innerHTML = `<span class="animate-rise-in">${esc(output.transcript)}</span>`;
  } else {
    els.transcriptBody.innerHTML = `<span class="italic font-light" style="color:var(--text-muted)">Transcribed voice query will appear here&hellip;</span>`;
  }
}

function renderAnswer() {
  const v = viewedRecord();
  if (sysState === STATES.COMPUTING) {
    els.answerBody.innerHTML = skeleton(['100%', '83%', '66%'], 'space-y-3');
    return;
  }
  if (output.answer) {
    let chips = '';
    if (v && (v.refused || v.fallback)) {
      chips = '<div class="flex items-center gap-1.5 mb-2 flex-wrap">';
      if (v.refused) {
        chips += `<span class="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded" style="background-color:rgba(244,63,94,0.12);color:#FB7185">refused${v.refusalReason ? ` &middot; ${esc(String(v.refusalReason).replace(/_/g, ' '))}` : ''}</span>`;
      }
      if (v.fallback) {
        chips += `<span class="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded" style="background-color:rgba(245,158,11,0.12);color:#F59E0B">${esc(v.fallback)} fallback</span>`;
      }
      chips += '</div>';
    }
    els.answerBody.innerHTML = `<div class="w-full animate-rise-in">${chips}<span>${esc(output.answer)}</span></div>`;
  } else {
    els.answerBody.innerHTML = `<span class="italic font-light" style="color:var(--text-muted)">Synthesized response will appear here&hellip;</span>`;
  }
}

function numOrZero(v) {
  return typeof v === 'number' && isFinite(v) ? v : 0;
}

function coreMsOf(t) {
  return t && typeof t.retrieve_ms === 'number'
    ? numOrZero(t.embed_ms) + numOrZero(t.retrieve_ms) + numOrZero(t.generate_ms)
    : null;
}

function renderTrace() {
  const hasLegs = trace && PIPELINE_STAGES.some((s) => typeof trace[s.key] === 'number');
  if (sysState === STATES.COMPUTING) {
    els.traceStatus.textContent = 'executing\u2026';
    els.traceStatus.style.color = 'var(--text-muted)';
    els.traceStatus.classList.add('animate-pulse');
    els.traceBody.innerHTML = `
      <div>
        <div class="trace-track"><span class="trace-dot"></span></div>
        <div class="flex justify-between mt-2">
          ${PIPELINE_STAGES.map((s) => `<span class="text-[9px] font-mono animate-pulse" style="color:var(--text-muted)">${s.label}</span>`).join('')}
        </div>
      </div>`;
    return;
  }
  els.traceStatus.classList.remove('animate-pulse');
  if (hasLegs) {
    els.traceStatus.textContent = `${trace.total_ms ?? '--'}ms total`;
    els.traceStatus.style.color = 'var(--accent)';
    const legs = PIPELINE_STAGES.map((s) => ({ ...s, ms: typeof trace[s.key] === 'number' ? trace[s.key] : 0 }));
    const sum = legs.reduce((a, l) => a + l.ms, 0) || 1;
    let bar = '<div class="flex items-center w-full">';
    legs.forEach((l, i) => {
      if (i === 0) bar += `<span class="leg-dot" style="background:var(--accent-light)"></span>`;
      bar += `<div class="seg ${l.ms === 0 ? 'zero' : ''}" style="width:${(l.ms / sum) * 100}%;margin-left:${i === 0 ? '0' : '2px'}" title="${l.label}: ${l.ms}ms"></div>`;
      bar += `<span class="leg-dot ${i === legs.length - 1 ? '' : 'opacity-60'}" style="background:${i === legs.length - 1 ? 'var(--accent)' : 'var(--accent-light)'}"></span>`;
    });
    bar += '</div>';
    const legend = `<div class="flex justify-between mt-2 gap-1 flex-wrap">
      ${legs.map((l) => `
        <div class="flex flex-col items-center min-w-[52px]">
          <span class="text-[11px] font-mono font-semibold" style="color:var(--text-main)">${l.ms}<span class="text-[8px]" style="color:var(--text-muted)">ms</span></span>
          <span class="text-[9px] font-mono uppercase tracking-wide" style="color:var(--text-muted)">${l.label}</span>
        </div>`).join('')}
    </div>`;
    els.traceBody.innerHTML = `<div>${bar}${legend}</div>`;
  } else {
    els.traceStatus.textContent = 'per-leg telemetry';
    els.traceStatus.style.color = 'var(--text-muted)';
    els.traceBody.innerHTML = `<span class="italic font-light text-xs" style="color:var(--text-muted)">Run a query to see where the time goes&hellip;</span>`;
  }
}

function popStat(el) {
  el.classList.remove('stat-pop');
  void el.offsetWidth;
  el.classList.add('stat-pop');
}

function updateStats() {
  const e2eVal = latency > 0 ? latency : '--';
  els.statE2E.textContent = e2eVal;
  els.statE2E.style.color = latency > 200 ? '#F59E0B' : 'var(--accent)';
  popStat(els.statE2E);

  els.statP50.textContent = percentiles.p50 || '--';
  els.statP70.textContent = percentiles.p70 || '--';
  els.statP100.textContent = percentiles.p100 || '--';
  els.statRuns.textContent = latencies.length;

  const core = coreMsOf(trace);
  els.statCore.textContent = core !== null ? core : '--';
  els.statCore.style.color = core !== null && core <= 200 ? 'var(--accent)' : '#F59E0B';
  popStat(els.statCore);
}

function historyItemHTML(h, i) {
  const selected = selectedTs === h.ts;
  const chipBg = h.refused ? 'rgba(244, 63, 94, 0.12)' : 'var(--accent-bg)';
  const chipColor = h.refused ? '#FB7185' : h.latency > 200 ? '#F59E0B' : 'var(--accent)';
  const tip = `${[h.provider, h.strategy].filter(Boolean).join(' \u00b7 ') || '-'} | stt ${h.timings?.stt_ms ?? '-'} / embed ${h.timings?.embed_ms ?? '-'} / retrieve ${h.timings?.retrieve_ms ?? '-'} / generate ${h.timings?.generate_ms ?? '-'} / total ${h.timings?.total_ms ?? '-'} ms`;
  return `
    <div data-ts="${h.ts}" title="${esc(tip)}"
         class="animate-row-in rounded-xl px-3 py-2 flex items-start justify-between gap-3 transition-all hover:-translate-y-px cursor-pointer hover:opacity-80"
         style="animation-delay:${Math.min(i * 40, 240)}ms;background-color:${selected ? 'var(--accent-bg)' : 'rgba(0,0,0,0.15)'};border-left:${selected ? '2px solid var(--accent)' : '2px solid transparent'}">
      <div class="min-w-0">
        <div class="text-xs font-medium truncate" style="color:var(--text-main)">${esc(h.transcript || '(unrecognized audio)')}</div>
        <div class="text-[11px] leading-snug clamp2 mt-0.5" style="color:var(--text-muted)">${esc(h.answer)}</div>
      </div>
      <div class="shrink-0 text-right">
        <span class="text-[10px] font-mono px-1.5 py-0.5 rounded" style="background-color:${chipBg};color:${chipColor}">${h.latency}ms</span>
        <div class="text-[9px] font-mono mt-1" style="color:var(--text-muted)">${new Date(h.ts).toLocaleTimeString()}</div>
      </div>
    </div>`;
}

function renderHistory() {
  els.historyLists.forEach((list) => {
    list.innerHTML = history.length
      ? history.map((h, i) => historyItemHTML(h, i)).join('')
      : `<span class="italic font-light text-xs" style="color:var(--text-muted)">Queries asked on this device will be saved here&hellip;</span>`;
    list.querySelectorAll('[data-ts]').forEach((node) => {
      node.addEventListener('click', () => {
        const h = history.find((x) => x.ts === Number(node.dataset.ts));
        if (h) loadTraceFromHistory(h);
      });
    });
  });
  els.histCounts.forEach((c) => (c.textContent = `${history.length}/${MAX_HISTORY}`));
  els.clearButtons.forEach((b) => b.classList.toggle('hidden', history.length === 0));
}

function commitResult(record) {
  output = { transcript: record.transcript, answer: record.answer };
  latency = record.latency;
  trace = record.timings && Object.keys(record.timings).length > 0 ? record.timings : null;
  selectedTs = record.ts;

  latencies.push(record.latency);
  localStorage.setItem('rag-latency-history', JSON.stringify(latencies));
  percentiles = computePercentiles(latencies);

  history = [record, ...history].slice(0, MAX_HISTORY);
  localStorage.setItem('rag-query-history', JSON.stringify(history));

  els.replayChip.classList.remove('hidden');
  els.engineLabel.textContent = `${activeProvider()} engine`;
  els.answerStrategyChip.textContent = activeStrategy();

  renderHistory();
  renderTranscript();
  renderAnswer();
  renderTrace();
  updateStats();
  setState(STATES.RESOLVED);
}

function resetForNewRun() {
  setError(null);
  output = { transcript: '', answer: '' };
  latency = 0;
  trace = null;
  selectedTs = null;
  els.replayChip.classList.add('hidden');
  renderTranscript();
  renderAnswer();
}

async function executePipeline(audioBlob) {
  const t0 = performance.now();
  const payload = new FormData();
  payload.append('file', audioBlob, audioBlob.name || 'query.webm');
  payload.append('stt_provider', config.provider);
  payload.append('chunking_strategy', config.strategy);

  try {
    const res = await fetch('/api/v1/query', { method: 'POST', body: payload });
    if (!res.ok) throw new Error(`Pipeline execution fault: HTTP ${res.status}`);
    const raw = await res.json();
    if (raw && raw.detail) throw new Error(typeof raw.detail === 'string' ? raw.detail : `HTTP ${res.status}`);

    const resp = raw;
    const prof = raw.timings || {};
    const gv = {};
    const transcript = raw.transcript || '';

    commitResult({
      transcript,
      answer: resp.answer || '',
      latency: Math.round(performance.now() - t0),
      provider: config.provider,
      strategy: config.strategy,
      refused: !!resp.refused,
      refusalReason: resp.refusal_reason || null,
      fallback: resp.fallback || null,
      timings: {
        stt_ms: numOrZero(prof.stt_ms),
        embed_ms: 0,
        retrieve_ms: numOrZero(prof.retrieve_ms),
        generate_ms: numOrZero(prof.generate_ms),
        total_ms: numOrZero(prof.total_ms)
      },
      ts: Date.now()
    });
  } catch (err) {
    setError(err.message || 'Network orchestration failed.');
    setState(STATES.FAULT);
  }
}

async function runTextQuery(query) {
  const t0 = performance.now();
  try {
    const payload = new FormData();
    payload.append('text', query);
    payload.append('chunking_strategy', config.strategy);
    const res = await fetch('/api/v1/query', { method: 'POST', body: payload });
    if (!res.ok) throw new Error(`Pipeline execution fault: HTTP ${res.status}`);
    const raw = await res.json();

    const resp = raw;
    const prof = raw.timings || {};
    const gv = {};

    commitResult({
      transcript: query,
      answer: resp.answer || '',
      latency: Math.round(performance.now() - t0),
      provider: null,
      strategy: config.strategy,
      refused: !!resp.refused,
      refusalReason: resp.refusal_reason || null,
      fallback: resp.fallback || null,
      timings: {
        stt_ms: 0,
        embed_ms: 0,
        retrieve_ms: numOrZero(prof.retrieve_ms),
        generate_ms: numOrZero(prof.generate_ms),
        total_ms: numOrZero(prof.total_ms)
      },
      ts: Date.now()
    });
  } catch (err) {
    setError(err.message || 'Network orchestration failed.');
    setState(STATES.FAULT);
  }
}

function cleanupStream() {
  if (mediaStream) {
    mediaStream.getTracks().forEach((track) => track.stop());
    mediaStream = null;
  }
}

async function initializeCapture() {
  try {
    setError(null);
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    mediaStream = stream;
    try {
      recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
    } catch {
      recorder = new MediaRecorder(stream);
    }
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(chunks.splice(0), { type: 'audio/webm' });
      executePipeline(blob);
    };
    chunks.length = 0;
    recorder.start(100);
    resetForNewRun();
    setState(STATES.LISTENING);
  } catch {
    setError('Microphone hardware access denied or unavailable.');
    setState(STATES.FAULT);
  }
}

function haltCapture() {
  if (recorder && recorder.state === 'recording') {
    recorder.stop();
    cleanupStream();
    setState(STATES.COMPUTING);
  }
}

function handleFileSelect(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (file.size === 0) {
    setError('That file appears to be empty.');
    setState(STATES.FAULT);
    return;
  }
  if (file.size > MAX_AUDIO_BYTES) {
    setError(`Audio too large (${(file.size / (1024 * 1024)).toFixed(1)}MB) \u2014 limit is 5MB. Shorter clips transcribe faster.`);
    setState(STATES.FAULT);
    return;
  }
  resetForNewRun();
  setState(STATES.COMPUTING);
  executePipeline(file);
}

function clearHistory() {
  history = [];
  localStorage.removeItem('rag-query-history');
  selectedTs = null;
  els.replayChip.classList.add('hidden');
  renderHistory();
}

function loadTraceFromHistory(h) {
  output = { transcript: h.transcript || '', answer: h.answer || '' };
  latency = typeof h.latency === 'number' ? h.latency : 0;
  trace = h.timings && Object.keys(h.timings).length > 0 ? h.timings : null;
  selectedTs = h.ts;
  setError(null);
  els.replayChip.classList.remove('hidden');
  els.engineLabel.textContent = `${activeProvider()} engine`;
  els.answerStrategyChip.textContent = activeStrategy();
  renderHistory();
  renderTranscript();
  renderAnswer();
  renderTrace();
  updateStats();
  setState(STATES.RESOLVED);
}

function updateTextSubmit() {
  els.textSubmit.disabled = sysState === STATES.LISTENING || sysState === STATES.COMPUTING || els.textInput.value.trim().length === 0;
}

async function fetchHealth() {
  try {
    const res = await fetch('/health');
    const d = await res.json();
    const docs = d.strategies ? Object.values(d.strategies).reduce((a, b) => a + b, 0) : null;
    els.healthDocs.textContent = docs ? `${docs} docs` : `${d.status || 'offline'}`;
  } catch {
    els.healthDocs.textContent = 'backend offline';
  }
}

els.themeBtns.forEach((b) =>
  b.addEventListener('click', () => setTheme(b.dataset.themeBtn))
);

els.micBtn.addEventListener('click', () => {
  if (sysState === STATES.LISTENING) haltCapture();
  else if (sysState !== STATES.COMPUTING) initializeCapture();
});

els.uploadBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', handleFileSelect);

els.providerSelect.addEventListener('change', (e) => {
  config.provider = e.target.value;
  els.engineLabel.textContent = `${config.provider} engine`;
});

els.strategySelect.addEventListener('change', (e) => {
  config.strategy = e.target.value;
  els.strategyChip.textContent = config.strategy;
  els.answerStrategyChip.textContent = config.strategy;
});

els.textInput.addEventListener('input', updateTextSubmit);

els.textForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = els.textInput.value.trim();
  if (!q || sysState === STATES.LISTENING || sysState === STATES.COMPUTING) return;
  resetForNewRun();
  setState(STATES.COMPUTING);
  runTextQuery(q);
  els.textInput.value = '';
  updateTextSubmit();
});

els.clearButtons.forEach((b) => b.addEventListener('click', clearHistory));

setTheme('build');
renderHistory();
updateStats();
setState(STATES.IDLE);
fetchHealth();
