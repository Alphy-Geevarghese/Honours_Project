/* ═══════════════════════════════════════════════
   Real-Time Phonetic Error Detector — App Logic
   ═══════════════════════════════════════════════ */

(() => {
  'use strict';

  const API_BASE = 'http://localhost:5000';

  // ─── DOM refs ───
  const sidebar       = document.getElementById('sidebar');
  const menuToggle    = document.getElementById('menu-toggle');
  const navItems      = document.querySelectorAll('.nav-item');
  const panelHistory  = document.getElementById('panel-history');
  const panelSettings = document.getElementById('panel-settings');
  const targetText    = document.getElementById('target-text');
  const btnShuffle    = document.getElementById('btn-shuffle');
  const btnEdit       = document.getElementById('btn-edit');
  const recordBtn     = document.getElementById('record-btn');
  const recordLabel   = document.getElementById('record-label');
  const timerEl       = document.getElementById('timer');
  const statusBadge   = document.getElementById('status-badge');
  const phonemeGrid   = document.getElementById('phoneme-grid');
  const detailGrid    = document.getElementById('detail-grid');
  const statAccuracy  = document.getElementById('stat-accuracy');
  const statTotal     = document.getElementById('stat-total');
  const statErrors    = document.getElementById('stat-errors');
  const waveformBg    = document.getElementById('waveform-bg');
  const canvas        = document.getElementById('waveform-canvas');
  const ctx           = canvas.getContext('2d');
  const historyList   = document.getElementById('history-list');
  const loadingOverlay = document.getElementById('loading-overlay');
  
  // New Analytics DOM Refs
  const statGop       = document.getElementById('stat-gop');
  const analyticsPanel= document.getElementById('analytics-panel');
  const resultWaveform= document.getElementById('result-waveform-canvas');
  const resultCtx     = resultWaveform.getContext('2d');
  const accuracyChart = document.getElementById('accuracy-chart');
  let chartInstance   = null;

  // New Practice Mode DOM Refs
  const tabSentence  = document.getElementById('tab-sentence');
  const tabWord      = document.getElementById('tab-word');
  const contentSentence = document.getElementById('content-sentence');
  const contentWord  = document.getElementById('content-word');
  const practiceSelect = document.getElementById('practice-word-select');
  const practiceTranscription = document.getElementById('practice-transcription');

  // ─── State ───
  let currentMode = 'sentence'; // 'sentence' or 'word'
  let isRecording = false;
  let timerInterval = null;
  let seconds = 0;
  let animFrameId = null;
  let mediaStream = null;
  let audioContext = null;
  let scriptNode = null;
  let rawAudioChunks = [];

  // ─── Sample sentences ───
  const sentences = [
    'The quick brown fox jumps over the lazy dog',
    'She sells seashells by the seashore',
    'Peter Piper picked a peck of pickled peppers',
    'How much wood would a woodchuck chuck',
    'Red lorry yellow lorry red lorry yellow lorry',
    'A proper copper coffee pot',
    'Fuzzy Wuzzy was a bear Fuzzy Wuzzy had no hair',
    'Unique New York unique New York you know you need unique New York',
    'The sixth sick sheikhs sixth sheeps sick',
    'Pad kid poured curd pulled cod'
  ];

  // ─── Sidebar navigation ───
  navItems.forEach(item => {
    item.addEventListener('click', e => {
      e.preventDefault();
      navItems.forEach(n => n.classList.remove('active'));
      item.classList.add('active');

      const id = item.id;
      if (id === 'nav-history') {
        panelHistory.style.display = '';
        panelSettings.style.display = 'none';
      } else if (id === 'nav-settings') {
        panelSettings.style.display = '';
        panelHistory.style.display = 'none';
      } else {
        panelHistory.style.display = '';
        panelSettings.style.display = 'none';
      }
    });
  });

  // Mobile toggle
  menuToggle.addEventListener('click', () => sidebar.classList.toggle('open'));

  // Close sidebar on outside click (mobile)
  document.addEventListener('click', e => {
    if (window.innerWidth <= 900 && sidebar.classList.contains('open') &&
        !sidebar.contains(e.target) && !menuToggle.contains(e.target)) {
      sidebar.classList.remove('open');
    }
  });

  // ─── Shuffle / Edit ───
  btnShuffle.addEventListener('click', () => {
    const current = targetText.textContent;
    let next;
    do { next = sentences[Math.floor(Math.random() * sentences.length)]; } while (next === current && sentences.length > 1);
    targetText.style.opacity = '0';
    setTimeout(() => {
      targetText.textContent = next;
      targetText.style.opacity = '1';
    }, 200);
  });

  btnEdit.addEventListener('click', () => {
    const current = targetText.textContent;
    const input = prompt('Edit target sentence:', current);
    if (input && input.trim()) targetText.textContent = input.trim();
  });

  // ─── Practice Mode Logic ───
  tabSentence.addEventListener('click', () => {
    currentMode = 'sentence';
    tabSentence.classList.add('active');
    tabWord.classList.remove('active');
    contentSentence.style.display = '';
    contentWord.style.display = 'none';
  });

  tabWord.addEventListener('click', () => {
    currentMode = 'word';
    tabWord.classList.add('active');
    tabSentence.classList.remove('active');
    contentWord.style.display = '';
    contentSentence.style.display = 'none';
    // Trigger fetch for initially selected word
    fetchPracticeTranscription(practiceSelect.value);
  });

  practiceSelect.addEventListener('change', (e) => {
    fetchPracticeTranscription(e.target.value);
  });

  async function fetchPracticeTranscription(word) {
    practiceTranscription.innerHTML = '<span class="loading-inline">Loading phonemes...</span>';
    try {
      const response = await fetch(`${API_BASE}/api/dictionary?word=${encodeURIComponent(word)}`);
      if (!response.ok) throw new Error('API Error');
      const data = await response.json();
      
      practiceTranscription.innerHTML = '';
      if (!data.phonemes || data.phonemes.length === 0) {
        practiceTranscription.innerHTML = '<span style="color:var(--gray-500);font-size:0.85rem;">Word not found in dictionary</span>';
        return;
      }

      data.phonemes.forEach(ph => {
        const span = document.createElement('span');
        span.className = 'phoneme-badge'; // reuse badge style but in gray/blue
        span.style.background = 'var(--blue-100)';
        span.style.color = 'var(--blue-800)';
        span.style.borderColor = 'var(--blue-200)';
        span.textContent = ph;
        practiceTranscription.appendChild(span);
      });
    } catch (err) {
      console.error('Failed to fetch dictionary', err);
      practiceTranscription.innerHTML = '<span style="color:var(--red-500);font-size:0.85rem;">Failed to load</span>';
    }
  }

  // ─── Waveform visualisation ───
  function resizeCanvas() {
    const rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = rect.width * (window.devicePixelRatio || 1);
    canvas.height = rect.height * (window.devicePixelRatio || 1);
    canvas.style.width = rect.width + 'px';
    canvas.style.height = rect.height + 'px';
    ctx.scale(window.devicePixelRatio || 1, window.devicePixelRatio || 1);
  }
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);

  let wavePhase = 0;
  function drawWave(active) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.clearRect(0, 0, w * 2, h * 2);

    const amplitude = active ? 30 : 8;
    const freq = active ? 0.025 : 0.015;
    const speed = active ? 0.08 : 0.03;
    wavePhase += speed;

    for (let layer = 0; layer < 3; layer++) {
      ctx.beginPath();
      const layerOffset = layer * 0.7;
      const layerAlpha = active ? (0.25 - layer * 0.06) : (0.1 - layer * 0.02);
      const gradient = ctx.createLinearGradient(0, 0, w, 0);

      if (active) {
        gradient.addColorStop(0, `rgba(239,68,68,${layerAlpha})`);
        gradient.addColorStop(0.5, `rgba(239,68,68,${layerAlpha + 0.1})`);
        gradient.addColorStop(1, `rgba(239,68,68,${layerAlpha})`);
      } else {
        gradient.addColorStop(0, `rgba(42,63,158,${layerAlpha})`);
        gradient.addColorStop(0.5, `rgba(74,95,196,${layerAlpha + 0.05})`);
        gradient.addColorStop(1, `rgba(42,63,158,${layerAlpha})`);
      }

      ctx.strokeStyle = gradient;
      ctx.lineWidth = 2;

      for (let x = 0; x <= w; x += 2) {
        const y = h / 2 +
          Math.sin(x * freq + wavePhase + layerOffset) * amplitude *
          Math.sin(x / w * Math.PI);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    animFrameId = requestAnimationFrame(() => drawWave(active));
  }
  drawWave(false);

  // ─── Timer ───
  function startTimer() {
    seconds = 0;
    timerEl.textContent = '00:00';
    timerEl.classList.add('visible');
    timerInterval = setInterval(() => {
      seconds++;
      const m = String(Math.floor(seconds / 60)).padStart(2, '0');
      const s = String(seconds % 60).padStart(2, '0');
      timerEl.textContent = `${m}:${s}`;
    }, 1000);
  }

  function stopTimer() {
    clearInterval(timerInterval);
    timerInterval = null;
  }

  // ═══════════════════════════════════════════════
  // WAV Encoding Utilities
  // ═══════════════════════════════════════════════

  /**
   * Encode raw Float32 PCM samples into a WAV Blob.
   * @param {Float32Array} samples - mono audio samples
   * @param {number} sampleRate
   * @returns {Blob}
   */
  function encodeWAV(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);

    // WAV header
    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(view, 8, 'WAVE');

    // fmt sub-chunk
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);         // sub-chunk size
    view.setUint16(20, 1, true);          // PCM format
    view.setUint16(22, 1, true);          // mono
    view.setUint32(24, sampleRate, true); // sample rate
    view.setUint32(28, sampleRate * 2, true); // byte rate
    view.setUint16(32, 2, true);          // block align
    view.setUint16(34, 16, true);         // bits per sample

    // data sub-chunk
    writeString(view, 36, 'data');
    view.setUint32(40, samples.length * 2, true);

    // Write PCM samples (float → int16)
    let offset = 44;
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      offset += 2;
    }

    return new Blob([view], { type: 'audio/wav' });
  }

  function writeString(view, offset, str) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  /**
   * Downsample Float32Array from srcRate to targetRate.
   */
  function downsample(buffer, srcRate, targetRate) {
    if (srcRate === targetRate) return buffer;
    const ratio = srcRate / targetRate;
    const newLength = Math.round(buffer.length / ratio);
    const result = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
      const idx = Math.round(i * ratio);
      result[i] = buffer[idx];
    }
    return result;
  }

  // ═══════════════════════════════════════════════
  // Microphone Recording (ScriptProcessor for WAV)
  // ═══════════════════════════════════════════════
  recordBtn.addEventListener('click', () => {
    if (!isRecording) {
      startRecording();
    } else {
      stopRecording();
    }
  });

  async function startRecording() {
    try {
      // Request microphone access
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
        }
      });

      audioContext = new (window.AudioContext || window.webkitAudioContext)();
      const source = audioContext.createMediaStreamSource(mediaStream);

      // Use ScriptProcessorNode to capture raw PCM
      const bufferSize = 4096;
      scriptNode = audioContext.createScriptProcessor(bufferSize, 1, 1);
      rawAudioChunks = [];

      scriptNode.onaudioprocess = (e) => {
        const channelData = e.inputBuffer.getChannelData(0);
        rawAudioChunks.push(new Float32Array(channelData));
      };

      source.connect(scriptNode);
      scriptNode.connect(audioContext.destination);

      isRecording = true;

      // UI updates
      recordBtn.classList.add('recording');
      recordLabel.textContent = 'Recording… Tap to stop';
      recordLabel.style.color = 'var(--red-500)';
      statusBadge.className = 'status-badge recording';
      statusBadge.innerHTML = '<span class="status-dot"></span>Recording';
      waveformBg.classList.add('active');

      cancelAnimationFrame(animFrameId);
      drawWave(true);
      startTimer();

    } catch (err) {
      console.error('Microphone access error:', err);
      recordLabel.textContent = 'Microphone access denied';
      recordLabel.style.color = 'var(--red-500)';
      setTimeout(() => {
        recordLabel.textContent = 'Tap to record';
        recordLabel.style.color = 'var(--gray-500)';
      }, 3000);
    }
  }

  function stopRecording() {
    isRecording = false;

    // Stop audio processing
    if (scriptNode) {
      scriptNode.disconnect();
      scriptNode = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach(t => t.stop());
    }

    // UI updates
    recordBtn.classList.remove('recording');
    recordLabel.textContent = 'Processing…';
    recordLabel.style.color = 'var(--gray-500)';
    statusBadge.className = 'status-badge online';
    statusBadge.innerHTML = '<span class="status-dot"></span>Processing';
    waveformBg.classList.remove('active');

    cancelAnimationFrame(animFrameId);
    drawWave(false);
    stopTimer();

    // Show loading overlay
    showLoading(true);

    // Merge raw chunks into a single Float32Array
    const totalLength = rawAudioChunks.reduce((acc, c) => acc + c.length, 0);
    const merged = new Float32Array(totalLength);
    let offset = 0;
    for (const chunk of rawAudioChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    // Downsample to 16kHz and encode as WAV
    const srcRate = audioContext ? audioContext.sampleRate : 44100;
    const downsampled = downsample(merged, srcRate, 16000);
    const wavBlob = encodeWAV(downsampled, 16000);

    // Close audio context
    if (audioContext) {
      audioContext.close();
      audioContext = null;
    }

    // Send to backend
    sendToBackend(wavBlob);
  }

  // ═══════════════════════════════════════════════
  // Send Audio to Backend
  // ═══════════════════════════════════════════════
  async function sendToBackend(audioBlob) {
    // Pick the right target text based on active tab
    const targetTextValue = currentMode === 'sentence' 
      ? targetText.textContent 
      : practiceSelect.value;

    const formData = new FormData();
    formData.append('audio', audioBlob, 'recording.wav');
    formData.append('target_sentence', targetTextValue);

    try {
      const response = await fetch(`${API_BASE}/api/analyze`, {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.error || `Server error: ${response.status}`);
      }

      const data = await response.json();

      if (data.success) {
        showResults(data);
        addHistoryEntry(targetTextValue, data.stats.accuracy);
      } else {
        throw new Error(data.error || 'Unknown error');
      }

    } catch (err) {
      console.error('Backend error:', err);
      showError(err.message);
    } finally {
      showLoading(false);
      recordLabel.textContent = 'Tap to record';
      statusBadge.className = 'status-badge online';
      statusBadge.innerHTML = '<span class="status-dot"></span>Ready';
    }
  }

  // ═══════════════════════════════════════════════
  // Loading & Error UI
  // ═══════════════════════════════════════════════
  function showLoading(show) {
    if (loadingOverlay) {
      loadingOverlay.style.display = show ? 'flex' : 'none';
    }
  }

  function showError(message) {
    phonemeGrid.innerHTML = `
      <div class="phoneme-placeholder error-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="var(--red-400)" stroke-width="1.5" width="48" height="48">
          <circle cx="12" cy="12" r="10"/>
          <line x1="15" y1="9" x2="9" y2="15"/>
          <line x1="9" y1="9" x2="15" y2="15"/>
        </svg>
        <p style="color:var(--red-500);font-weight:500;">${escapeHtml(message)}</p>
        <p style="color:var(--gray-400);font-size:.78rem;">Make sure the backend server is running: <code>python server.py</code></p>
      </div>
    `;
    analyticsPanel.style.display = 'none';
    statAccuracy.textContent = '—';
    statTotal.textContent = '—';
    statErrors.textContent = '—';
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ═══════════════════════════════════════════════
  // Display Phoneme Results from Backend
  // ═══════════════════════════════════════════════
  function showResults(data) {
    const { phonemes, stats } = data;

    // Stats
    statAccuracy.textContent = stats.accuracy + '%';
    statAccuracy.style.color = stats.accuracy >= 85 ? 'var(--green-500)' : stats.accuracy >= 65 ? 'var(--amber-500)' : 'var(--red-500)';
    
    // GOP (default to — if not provided by backend yet)
    const gop = stats.gop_score !== undefined ? stats.gop_score : '—';
    statGop.textContent = gop === '—' ? gop : gop + '%';
    if (gop !== '—') {
      statGop.style.color = gop >= 80 ? 'var(--green-500)' : gop >= 60 ? 'var(--amber-500)' : 'var(--red-500)';
    }

    statTotal.textContent = stats.total;
    statErrors.textContent = stats.errors;
    statErrors.style.color = stats.errors > 0 ? 'var(--red-500)' : 'var(--green-500)';

    // Build phoneme badges
    phonemeGrid.innerHTML = '';
    let lastWord = '';
    phonemes.forEach((p, i) => {
      // Add word separator when the word changes
      if (lastWord && p.word !== lastWord && p.word !== '(extra)') {
        const sep = document.createElement('div');
        sep.className = 'phoneme-separator';
        phonemeGrid.appendChild(sep);
      }
      if (p.word !== '(extra)') lastWord = p.word;

      const badge = document.createElement('span');
      const status = p.match ? 'correct' : 'error';
      badge.className = `phoneme-badge ${status}`;
      badge.textContent = p.target !== '—' ? p.target : p.spoken;
      badge.style.animationDelay = `${i * 40}ms`;

      if (p.match) {
        badge.title = `${p.word}: /${p.target}/ ✓`;
      } else {
        badge.title = `${p.word}: expected /${p.target}/ — heard /${p.spoken}/`;
      }

      phonemeGrid.appendChild(badge);
    });

    // Analytics panel
    analyticsPanel.style.display = '';
    detailGrid.innerHTML = '';
    
    // Group phonemes by word to calculate per-word accuracy
    const wordStats = [];
    let currentWordObj = null;

    phonemes.forEach(p => {
      // Build detailed cards
      const card = document.createElement('div');
      const cardStatus = p.match ? 'correct' : 'error';
      card.className = `detail-card ${cardStatus}`;
      card.innerHTML = `
        <div class="detail-icon ${cardStatus}">/${p.target !== '—' ? p.target : p.spoken}/</div>
        <div class="detail-info">
          <span class="detail-phoneme">"${escapeHtml(p.word)}" — /${p.target}/</span>
          <span class="detail-desc">${p.match ? 'Pronounced correctly' : 'Mispronounced'}</span>
          ${!p.match ? `<span class="detail-expected">Expected /${p.target}/ → heard /${p.spoken}/</span>` : ''}
        </div>
      `;
      detailGrid.appendChild(card);

      // Aggregate for charts
      if (p.word !== '(extra)') {
        if (!currentWordObj || currentWordObj.word !== p.word) {
          if (currentWordObj) wordStats.push(currentWordObj);
          currentWordObj = { word: p.word, total: 0, matches: 0 };
        }
        currentWordObj.total++;
        if (p.match) currentWordObj.matches++;
      }
    });

    if (currentWordObj) wordStats.push(currentWordObj);

    // Draw static waveform
    drawStaticWaveform();

    // Render Chart.js
    renderAccuracyChart(wordStats);

    // Scroll results into view
    document.getElementById('results-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ═══════════════════════════════════════════════
  // Analytics Rendering
  // ═══════════════════════════════════════════════
  function drawStaticWaveform() {
    // Collect all raw PCM data
    const totalLength = rawAudioChunks.reduce((acc, c) => acc + c.length, 0);
    if (totalLength === 0) return;
    
    const merged = new Float32Array(totalLength);
    let offset = 0;
    for (const chunk of rawAudioChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    const width = resultWaveform.width;
    const height = resultWaveform.height;
    resultCtx.clearRect(0, 0, width, height);

    // Downsample for visual rendering to match canvas width
    const step = Math.ceil(merged.length / width);
    const amp = height / 2;

    resultCtx.fillStyle = 'rgba(74, 95, 196, 0.8)';
    resultCtx.beginPath();
    resultCtx.moveTo(0, amp);

    for (let i = 0; i < width; i++) {
      let min = 1.0;
      let max = -1.0;
      for (let j = 0; j < step; j++) {
        const datum = merged[(i * step) + j];
        if (datum < min) min = datum;
        if (datum > max) max = datum;
      }
      
      const yMin = amp + min * amp;
      const yMax = amp + max * amp;
      
      // Draw vertical line for this column
      resultCtx.fillRect(i, yMin, 1, Math.max(1, yMax - yMin));
    }
  }

  function renderAccuracyChart(wordStats) {
    const labels = wordStats.map(w => w.word);
    const data = wordStats.map(w => Math.round((w.matches / w.total) * 100));
    
    // Colors matching theme
    const bgColors = data.map(acc => acc >= 85 ? '#10b981' : acc >= 60 ? '#f59e0b' : '#ef4444');

    if (chartInstance) {
      chartInstance.destroy();
    }

    chartInstance = new Chart(accuracyChart, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [{
          label: 'Phonetic Accuracy (%)',
          data: data,
          backgroundColor: bgColors,
          borderRadius: 4,
          maxBarThickness: 40
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.raw}% accurate`
            }
          }
        },
        scales: {
          y: {
            beginAtZero: true,
            max: 100,
            grid: { color: '#f1f5f9' },
            ticks: { color: '#64748b' }
          },
          x: {
            grid: { display: false },
            ticks: { color: '#475569' }
          }
        }
      }
    });
  }

  // ═══════════════════════════════════════════════
  // History
  // ═══════════════════════════════════════════════
  function addHistoryEntry(sentence, accuracy) {
    // Determine score class
    let scoreClass = 'bad';
    if (accuracy >= 85) scoreClass = 'good';
    else if (accuracy >= 65) scoreClass = 'warning';

    // Truncate sentence for display
    const shortSentence = sentence.length > 28 ? '"' + sentence.substring(0, 25) + '…"' : '"' + sentence + '"';

    const li = document.createElement('li');
    li.className = 'history-item';
    li.innerHTML = `
      <div class="history-meta">
        <span class="history-sentence">${escapeHtml(shortSentence)}</span>
        <span class="history-time">Just now</span>
      </div>
      <div class="history-score ${scoreClass}">${accuracy}%</div>
    `;

    // Prepend to history list
    historyList.insertBefore(li, historyList.firstChild);
  }

  // ─── Initial transition for target text ───
  targetText.style.transition = 'opacity .2s ease';
})();
