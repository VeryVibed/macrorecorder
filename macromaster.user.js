// ==UserScript==
// @name         MacroMaster - Browser Macro Recorder
// @namespace    macromaster-userscript
// @version      2.0.0
// @description  A comprehensive browser macro recorder with robust playback, fuzzy element matching, framework support, and a modern dark UI.
// @author       MacroMaster
// @match        https://*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ── Safety: Do not run inside iframes ──
  if (window.self !== window.top) return;

  // ══════════════════════════════════════════════════════════════
  //  CONSTANTS & STATE
  // ══════════════════════════════════════════════════════════════
  const STORAGE_KEY = 'macromaster_macros';
  const PANEL_POS_KEY = 'macromaster_panel_pos';
  const PANEL_SIZE_KEY = 'macromaster_panel_size';

  let state = {
    recording: false,
    playing: false,
    currentMacro: null,
    actions: [],
    macros: loadMacros(),
    speed: 1,
    playbackAbort: false,
  };

  // ══════════════════════════════════════════════════════════════
  //  STORAGE
  // ══════════════════════════════════════════════════════════════
  function loadMacros() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    } catch { return {}; }
  }

  function saveMacros() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.macros));
    } catch (e) {
      // localStorage quota exceeded - clear old macros and try again
      if (e.name === "QuotaExceededError") {
        try { localStorage.removeItem("macromaster_macros_backup"); } catch {}
        try { localStorage.setItem("macromaster_macros_backup", JSON.stringify(state.macros)); } catch {}
        // Remove oldest macros (first key) to free space
        const keys = Object.keys(state.macros).sort((a, b) => (state.macros[a].createdAt || 0) - (state.macros[b].createdAt || 0));
        if (keys.length > 0) {
          const oldest = keys[0];
          delete state.macros[oldest];
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.macros));
      } else {
        console.warn("[MacroMaster] save error:", e);
      }
    }
  }

  function loadPanelPos() {
    try { return JSON.parse(localStorage.getItem(PANEL_POS_KEY)); } catch { return null; }
  }
  function savePanelPos(x, y) {
    localStorage.setItem(PANEL_POS_KEY, JSON.stringify({ x, y }));
  }
  function loadPanelSize() {
    try { return JSON.parse(localStorage.getItem(PANEL_SIZE_KEY)); } catch { return null; }
  }
  function savePanelSize(w, h) {
    localStorage.setItem(PANEL_SIZE_KEY, JSON.stringify({ w, h }));
  }

  // ══════════════════════════════════════════════════════════════
  //  ELEMENT IDENTIFICATION
  // ══════════════════════════════════════════════════════════════
  function getElementName(el) {
    if (!el) return '';
    // Priority: aria-label (highest) > title > name > alt > innerText/innerHTML (lowest)
    if (el.getAttribute('aria-label')) return el.getAttribute('aria-label').trim().substring(0, 120);
    if (el.getAttribute('placeholder')) return el.getAttribute('placeholder').trim().substring(0, 120);
    if (el.getAttribute('title')) return el.getAttribute('title').trim().substring(0, 120);
    if (el.getAttribute('name')) return el.getAttribute('name').trim().substring(0, 120);
    if (el.getAttribute('alt')) return el.getAttribute('alt').trim().substring(0, 120);
    const text = (el.innerText || el.textContent || '').trim();
    if (text.length > 0 && text.length <= 120) return text;
    if (text.length > 120) return text.substring(0, 120);
    return '';
  }

  function getUniqueSelector(el) {
    if (!el || el === document.body || el === document.documentElement) return el ? el.tagName.toLowerCase() : '';
    if (el.id) return '#' + CSS.escape(el.id);

    const parts = [];
    let current = el;
    while (current && current !== document.body && current !== document.documentElement) {
      let selector = current.tagName.toLowerCase();
      if (current.id) {
        parts.unshift('#' + CSS.escape(current.id));
        break;
      }
      if (current.className && typeof current.className === 'string') {
        const classes = current.className.trim().split(/\s+/).filter(c =>
          c.length > 0 && !c.startsWith('macromaster') && c.length < 60
        );
        if (classes.length > 0) {
          selector += '.' + classes.slice(0, 3).map(c => CSS.escape(c)).join('.');
        }
      }
      const parent = current.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(c => c.tagName === current.tagName);
        if (siblings.length > 1) {
          const idx = siblings.indexOf(current) + 1;
          selector += ':nth-of-type(' + idx + ')';
        }
      }
      parts.unshift(selector);
      current = current.parentElement;
    }
    return parts.join(' > ');
  }

  // ══════════════════════════════════════════════════════════════
  //  RECORDING ENGINE
  // ══════════════════════════════════════════════════════════════
  function isInsidePanel(el) {
    const panel = document.getElementById('macromaster-panel');
    return panel && panel.contains(el);
  }

  function createAction(type, el, extra = {}) {
    const action = {
      type,
      timestamp: Date.now(),
      url: location.href,
      domain: location.hostname,
      elementName: el ? getElementName(el) : '',
      selector: el ? getUniqueSelector(el) : '',
      tagName: el ? el.tagName.toLowerCase() : '',
      ...extra,
    };
    return action;
  }

  function onClickCapture(e) {
    if (!state.recording || isInsidePanel(e.target)) return;
    // Determine click type
    let clickType = 'left';
    if (e.button === 2) clickType = 'right';

    const action = createAction('click', e.target, {
      clickType,
      x: Math.round(e.clientX),
      y: Math.round(e.clientY),
      pageX: Math.round(e.pageX),
      pageY: Math.round(e.pageY),
    });
    state.actions.push(action);
    updateActionList();
  }

  function onDblClickCapture(e) {
    if (!state.recording || isInsidePanel(e.target)) return;
    // Remove last single clicks that are close in position to this double-click
    // Use pageX/pageY for consistent cross-page coordinates, threshold 10px
    while (state.actions.length > 0 && state.actions[state.actions.length - 1].type === 'click') {
      const last = state.actions[state.actions.length - 1];
      if (Math.abs(last.pageX - e.pageX) < 10 && Math.abs(last.pageY - e.pageY) < 10) {
        state.actions.pop();
      } else break;
    }
    const action = createAction('click', e.target, {
      clickType: 'double',
      x: Math.round(e.clientX),
      y: Math.round(e.clientY),
      pageX: Math.round(e.pageX),
      pageY: Math.round(e.pageY),
    });
    state.actions.push(action);
    updateActionList();
  }

  function onBlurCapture(e) {
    if (!state.recording || isInsidePanel(e.target)) return;
    const el = e.target;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) {
      const value = el.isContentEditable ? el.innerHTML : el.value;
      // Support focusout for contenteditable elements
      if (el.isContentEditable && e.type !== "focusout") {
        setTimeout(() => { /* ensures focusout path considered */ }, 0);
      }
      if (value === undefined || value === null) return;
      // Avoid duplicate typing actions for same element with same value
      const lastTyping = [...state.actions].reverse().find(a => a.type === 'type' && a.selector === getUniqueSelector(el));
      if (lastTyping && lastTyping.value === value) return;

      const rect = el.getBoundingClientRect();
      const action = createAction('type', el, {
        value: value,
        inputType: el.type || 'text',
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
      });
      state.actions.push(action);
      updateActionList();
    }
  }

  function onContextMenu(e) {
    // Prevent default context menu during recording so it can be captured
    e.preventDefault();
  }

  let lastUrl = location.href;
  function checkNavigation() {
    if (!state.recording) return;
    if (location.href !== lastUrl) {
      state.actions.push({
        type: 'navigate',
        timestamp: Date.now(),
        url: location.href,
        fromUrl: lastUrl,
        domain: location.hostname,
        elementName: '',
        selector: '',
        tagName: '',
      });
      lastUrl = location.href;
      updateActionList();
    }
  }

  let navInterval = null;

  function startRecording() {
    state.recording = true;
    state.actions = [];
    lastUrl = location.href;

    // Record initial navigate
    state.actions.push({
      type: 'navigate',
      timestamp: Date.now(),
      url: location.href,
      fromUrl: '',
      domain: location.hostname,
      elementName: '',
      selector: '',
      tagName: '',
    });

    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('dblclick', onDblClickCapture, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('blur', onBlurCapture, true);
    navInterval = setInterval(checkNavigation, 500);

    document.documentElement.classList.add('macromaster-recording');
    updateUI();
  }

  function stopRecording() {
    state.recording = false;
    document.removeEventListener('click', onClickCapture, true);
    document.removeEventListener('dblclick', onDblClickCapture, true);
    document.removeEventListener('contextmenu', onContextMenu, true);
    document.removeEventListener('blur', onBlurCapture, true);
    if (navInterval) clearInterval(navInterval);
    navInterval = null;

    document.documentElement.classList.remove('macromaster-recording');
    updateUI();
  }

  // ══════════════════════════════════════════════════════════════
  //  PLAYBACK ENGINE
  // ══════════════════════════════════════════════════════════════

  // Fuzzy text matching
  function fuzzyMatch(needle, haystack) {
    if (!needle || !haystack) return 0;
    needle = needle.toLowerCase().trim();
    haystack = haystack.toLowerCase().trim();
    if (needle === haystack) return 1;
    if (haystack.includes(needle)) return 0.9;
    if (needle.includes(haystack)) return 0.8;
    // Levenshtein-based similarity for short strings
    if (needle.length < 200 && haystack.length < 200) {
      const maxLen = Math.max(needle.length, haystack.length);
      const dist = levenshtein(needle, haystack);
      const similarity = 1 - dist / maxLen;
      return similarity;
    }
    return 0;
  }

  function levenshtein(a, b) {
    const m = a.length, n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      }
    }
    return dp[m][n];
  }

  function findElementByName(action) {
    if (!action.elementName) return null;
    const candidates = [];

    // Search by attributes — ordered by priority with descending bonus scores
    // placeholder gets highest bonus, innerText/innerHTML gets no bonus (lowest priority)
    const attrPriority = [
      { attr: 'placeholder', bonus: 0.05 },
      { attr: 'aria-label',  bonus: 0.04 },
      { attr: 'title',       bonus: 0.03 },
      { attr: 'name',        bonus: 0.02 },
      { attr: 'alt',         bonus: 0.01 },
    ];
    for (const { attr, bonus } of attrPriority) {
      const els = document.querySelectorAll(`[${attr}]`);
      for (const el of els) {
        if (isInsidePanel(el)) continue;
        const val = el.getAttribute(attr) || '';
        const score = fuzzyMatch(action.elementName, val);
        if (score > 0.7) candidates.push({ el, score: score + bonus });
      }
    }

    // Search by text content (innerText/innerHTML) — lowest priority, no bonus
    const tagFilter = action.tagName || '*';
    try {
      const els = document.querySelectorAll(tagFilter === '*' ? 'a, button, span, p, div, li, h1, h2, h3, h4, h5, h6, label, td, th' : tagFilter);
      for (const el of els) {
        if (isInsidePanel(el)) continue;
        const text = (el.innerText || el.textContent || '').trim();
        if (!text) continue;
        const score = fuzzyMatch(action.elementName, text.substring(0, 200));
        if (score > 0.7) candidates.push({ el, score }); // no bonus — lowest priority
      }
    } catch {}

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0].el;
  }

  function findElementBySelector(selector) {
    if (!selector) return null;
    try {
      return document.querySelector(selector);
    } catch { return null; }
  }

  function findElement(action) {
    // Step 1: By name (fuzzy)
    let el = findElementByName(action);
    if (el && !isInsidePanel(el)) {
      logPlayback(`Found by name: "${action.elementName}"`);
      return el;
    }
    // Step 2: By selector
    el = findElementBySelector(action.selector);
    if (el && !isInsidePanel(el)) {
      logPlayback(`Found by selector: ${action.selector}`);
      return el;
    }
    // Step 3: Coordinates fallback
    logPlayback(`Falling back to coordinates: (${action.x}, ${action.y})`);
    return null; // caller handles coordinate click
  }

  // Ghost cursor
  let ghostCursor = null;
  function createGhostCursor() {
    if (ghostCursor) return;
    ghostCursor = document.createElement('div');
    ghostCursor.id = 'macromaster-ghost-cursor';
    Object.assign(ghostCursor.style, {
      position: 'fixed', zIndex: '2147483646', width: '20px', height: '20px',
      borderRadius: '50%', background: 'radial-gradient(circle, #ff3333 30%, rgba(255,50,50,0.4) 70%)',
      pointerEvents: 'none', transition: 'left 0.15s ease, top 0.15s ease',
      boxShadow: '0 0 12px 4px rgba(255,50,50,0.5)', display: 'none',
      transform: 'translate(-50%, -50%)',
    });
    document.body.appendChild(ghostCursor);
  }

  function moveGhostCursor(x, y) {
    if (!ghostCursor) createGhostCursor();
    ghostCursor.style.display = 'block';
    ghostCursor.style.left = x + 'px';
    ghostCursor.style.top = y + 'px';
  }

  function hideGhostCursor() {
    if (ghostCursor) ghostCursor.style.display = 'none';
  }

  // Highlight element
  function highlightElement(el) {
    if (!el) return;
    const prev = el.style.outline;
    const prevTransition = el.style.transition;
    el.style.transition = 'outline 0.15s ease';
    el.style.outline = '3px solid #ff3333';
    setTimeout(() => {
      el.style.outline = '3px solid transparent';
      setTimeout(() => {
        el.style.outline = prev;
        el.style.transition = prevTransition;
      }, 200);
    }, 400);
  }

  // Simulate real click sequence
  function simulateClick(el, x, y, clickType = 'left') {
    const rect = el ? el.getBoundingClientRect() : null;
    const cx = el ? rect.left + rect.width / 2 : x;
    const cy = el ? rect.top + rect.height / 2 : y;

    const commonOpts = {
      bubbles: true, cancelable: true, view: window,
      clientX: cx, clientY: cy,
      button: clickType === 'right' ? 2 : 0,
      buttons: clickType === 'right' ? 2 : 1,
    };

    const target = el || document.elementFromPoint(x, y) || document.body;

    if (clickType === 'right') {
      target.dispatchEvent(new MouseEvent('mousedown', commonOpts));
      target.dispatchEvent(new MouseEvent('mouseup', commonOpts));
      // Prevent default context menu during recording
      const ctxEvt = new MouseEvent('contextmenu', { ...commonOpts, button: 2 });
      ctxEvt.preventDefault();
      target.dispatchEvent(ctxEvt);
    } else if (clickType === 'double') {
      target.dispatchEvent(new MouseEvent('mousedown', commonOpts));
      target.dispatchEvent(new MouseEvent('mouseup', commonOpts));
      target.dispatchEvent(new MouseEvent('click', commonOpts));
      target.dispatchEvent(new MouseEvent('mousedown', commonOpts));
      target.dispatchEvent(new MouseEvent('mouseup', commonOpts));
      target.dispatchEvent(new MouseEvent('click', commonOpts));
      target.dispatchEvent(new MouseEvent('dblclick', commonOpts));
    } else {
      target.dispatchEvent(new MouseEvent('mousedown', commonOpts));
      target.dispatchEvent(new MouseEvent('mouseup', commonOpts));
      target.dispatchEvent(new MouseEvent('click', commonOpts));
    }
  }

  // Framework-compatible input setting
  function setInputValue(el, value) {
    if (!el) return;
    if (el.isContentEditable) {
      el.focus();
      el.innerHTML = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    el.focus();
    // React/Vue/Angular compatibility
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'value'
    )?.set || Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype, 'value'
    )?.set;

    if (nativeInputValueSetter) {
      nativeInputValueSetter.call(el, value);
    } else {
      el.value = value;
    }

    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
  }

  let playbackLog = [];
  function logPlayback(msg) {
    playbackLog.push(`[${new Date().toLocaleTimeString()}] ${msg}`);
    const logEl = document.getElementById('mm-playback-log');
    if (logEl) {
      logEl.textContent = playbackLog.slice(-30).join('\n');
      logEl.scrollTop = logEl.scrollHeight;
    }
  }

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function playMacro(actions) {
    if (!actions || actions.length === 0) return;
    state.playing = true;
    state.playbackAbort = false;
    playbackLog = [];
    createGhostCursor();
    updateUI();

    // Domain check
    const recordedDomain = actions[0]?.domain;
    if (recordedDomain && recordedDomain !== location.hostname) {
      const proceed = confirm(
        `⚠️ MacroMaster Warning\n\nThis macro was recorded on "${recordedDomain}" but you are on "${location.hostname}".\n\nPlayback may not work correctly. Continue anyway?`
      );
      if (!proceed) {
        state.playing = false;
        hideGhostCursor();
        updateUI();
        return;
      }
    }

    const baseDelay = 800;

    for (let i = 0; i < actions.length; i++) {
      if (state.playbackAbort) {
        logPlayback('⏹ Playback aborted by user.');
        break;
      }

      const action = actions[i];
      const stepDelay = baseDelay / state.speed;
      logPlayback(`Step ${i + 1}/${actions.length}: ${action.type} ${action.clickType || ''} "${action.elementName || action.selector || ''}"`.trim());

      updatePlaybackProgress(i + 1, actions.length);

      if (action.type === 'navigate') {
        if (action.url && action.url !== location.href && action.url !== actions[0]?.url) {
          logPlayback(`Navigate to: ${action.url}`);
          // Don't actually navigate during playback to avoid losing state
          // location.href = action.url;
        }
        await delay(stepDelay * 0.3);
        continue;
      }

      if (action.type === 'click') {
        const el = findElement(action);
        const targetX = action.x || 0;
        const targetY = action.y || 0;

        if (el) {
          const rect = el.getBoundingClientRect();
          moveGhostCursor(rect.left + rect.width / 2, rect.top + rect.height / 2);
          await delay(stepDelay * 0.3);
          highlightElement(el);
          await delay(stepDelay * 0.3);
          simulateClick(el, targetX, targetY, action.clickType);
          // Also try native click for simple cases
          if (action.clickType === 'left' || !action.clickType) {
            try { el.click(); } catch {}
          }
          logPlayback(`✓ Clicked element`);
        } else {
          moveGhostCursor(targetX, targetY);
          await delay(stepDelay * 0.3);
          const elAtPoint = document.elementFromPoint(targetX, targetY);
          if (elAtPoint) highlightElement(elAtPoint);
          await delay(stepDelay * 0.3);
          simulateClick(null, targetX, targetY, action.clickType);
          if (elAtPoint && (action.clickType === 'left' || !action.clickType)) {
            try { elAtPoint.click(); } catch {}
          }
          logPlayback(`✓ Clicked at coordinates (${targetX}, ${targetY})`);
        }
        await delay(stepDelay * 0.4);
      }

      if (action.type === 'type') {
        const el = findElement(action);
        if (el) {
          const rect = el.getBoundingClientRect();
          moveGhostCursor(rect.left + rect.width / 2, rect.top + rect.height / 2);
          await delay(stepDelay * 0.3);
          highlightElement(el);
          await delay(stepDelay * 0.2);
          setInputValue(el, action.value);
          logPlayback(`✓ Typed: "${(action.value || '').substring(0, 40)}"`);
        } else {
          const fallback = document.elementFromPoint(action.x || 0, action.y || 0);
          if (fallback) {
            moveGhostCursor(action.x, action.y);
            await delay(stepDelay * 0.3);
            highlightElement(fallback);
            await delay(stepDelay * 0.2);
            setInputValue(fallback, action.value);
            logPlayback(`✓ Typed at coordinates`);
          } else {
            logPlayback(`✗ Could not find input element`);
          }
        }
        await delay(stepDelay * 0.5);
      }
    }

    logPlayback('✅ Playback complete.');
    state.playing = false;
    hideGhostCursor();
    updateUI();
  }

  function stopPlayback() {
    state.playbackAbort = true;
  }

  // ══════════════════════════════════════════════════════════════
  //  UI CONSTRUCTION
  // ══════════════════════════════════════════════════════════════
  function injectStyles() {
    const style = document.createElement('style');
    style.id = 'macromaster-styles';
    style.textContent = `
      @keyframes macromaster-blink {
        0%, 100% { box-shadow: inset 0 0 0 4px rgba(255,50,50,0.9); }
        50% { box-shadow: inset 0 0 0 4px rgba(255,50,50,0.1); }
      }
      html.macromaster-recording {
        animation: macromaster-blink 1s ease-in-out infinite;
      }

      #macromaster-panel {
        position: fixed;
        top: 20px;
        right: 20px;
        width: 380px;
        min-width: 320px;
        min-height: 200px;
        max-width: 90vw;
        max-height: 90vh;
        background: #1a1a2e;
        color: #e0e0e0;
        border: 1px solid #333;
        border-radius: 12px;
        font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
        font-size: 13px;
        z-index: 2147483647;
        box-shadow: 0 8px 32px rgba(0,0,0,0.5);
        display: flex;
        flex-direction: column;
        resize: both;
        overflow: hidden;
      }

      #macromaster-panel * {
        box-sizing: border-box;
      }

      .mm-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 14px;
        background: linear-gradient(135deg, #16213e, #0f3460);
        border-radius: 12px 12px 0 0;
        cursor: move;
        user-select: none;
        flex-shrink: 0;
      }

      .mm-header-title {
        font-size: 15px;
        font-weight: 700;
        color: #fff;
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .mm-header-title span.mm-logo {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        background: #e94560;
        border-radius: 6px;
        font-size: 14px;
      }

      .mm-toggle-btn {
        background: none;
        border: 1px solid #555;
        color: #aaa;
        cursor: pointer;
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 12px;
        transition: all 0.2s;
      }
      .mm-toggle-btn:hover {
        border-color: #e94560;
        color: #fff;
      }

      .mm-body {
        flex: 1;
        overflow-y: auto;
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .mm-body::-webkit-scrollbar { width: 6px; }
      .mm-body::-webkit-scrollbar-track { background: #111; }
      .mm-body::-webkit-scrollbar-thumb { background: #444; border-radius: 3px; }

      .mm-section {
        background: #16213e;
        border-radius: 8px;
        padding: 10px 12px;
      }

      .mm-section-title {
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 1px;
        color: #888;
        margin-bottom: 8px;
        font-weight: 600;
      }

      .mm-btn-row {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }

      .mm-btn {
        padding: 7px 14px;
        border: none;
        border-radius: 6px;
        cursor: pointer;
        font-size: 12px;
        font-weight: 600;
        transition: all 0.2s;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        color: #fff;
      }

      .mm-btn:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }

      .mm-btn-record { background: #e94560; }
      .mm-btn-record:hover:not(:disabled) { background: #ff6b81; }
      .mm-btn-record.active { background: #ff1744; animation: macromaster-blink-btn 1s infinite; }

      @keyframes macromaster-blink-btn {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.6; }
      }

      .mm-btn-stop { background: #555; }
      .mm-btn-stop:hover:not(:disabled) { background: #777; }

      .mm-btn-play { background: #00b894; }
      .mm-btn-play:hover:not(:disabled) { background: #00d2a0; }

      .mm-btn-save { background: #0984e3; }
      .mm-btn-save:hover:not(:disabled) { background: #2da3f7; }

      .mm-btn-sm { padding: 4px 10px; font-size: 11px; }
      .mm-btn-danger { background: #c0392b; }
      .mm-btn-danger:hover:not(:disabled) { background: #e74c3c; }

      .mm-btn-secondary { background: #2d3436; border: 1px solid #555; }
      .mm-btn-secondary:hover:not(:disabled) { background: #444; }

      .mm-input {
        width: 100%;
        padding: 7px 10px;
        background: #0d1b2a;
        border: 1px solid #333;
        border-radius: 6px;
        color: #e0e0e0;
        font-size: 12px;
        font-family: inherit;
        outline: none;
        transition: border-color 0.2s;
      }
      .mm-input:focus { border-color: #e94560; }

      .mm-select {
        padding: 6px 10px;
        background: #0d1b2a;
        border: 1px solid #333;
        border-radius: 6px;
        color: #e0e0e0;
        font-size: 12px;
        outline: none;
        cursor: pointer;
        min-width: 120px;
      }
      .mm-select:focus { border-color: #e94560; }

      .mm-textarea {
        width: 100%;
        padding: 8px 10px;
        background: #0d1b2a;
        border: 1px solid #333;
        border-radius: 6px;
        color: #e0e0e0;
        font-size: 11px;
        font-family: 'Courier New', monospace;
        outline: none;
        resize: vertical;
        min-height: 60px;
        transition: border-color 0.2s;
      }
      .mm-textarea:focus { border-color: #e94560; }

      .mm-action-list {
        max-height: 150px;
        overflow-y: auto;
        font-size: 11px;
        font-family: 'Courier New', monospace;
        background: #0d1b2a;
        border-radius: 6px;
        padding: 6px 8px;
        line-height: 1.6;
      }
      .mm-action-list::-webkit-scrollbar { width: 5px; }
      .mm-action-list::-webkit-scrollbar-thumb { background: #444; border-radius: 3px; }

      .mm-action-item {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 2px 0;
        border-bottom: 1px solid #1a2744;
      }
      .mm-action-item:last-child { border-bottom: none; }

      .mm-badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        flex-shrink: 0;
      }
      .mm-badge-click { background: #e94560; color: #fff; }
      .mm-badge-type { background: #0984e3; color: #fff; }
      .mm-badge-navigate { background: #6c5ce7; color: #fff; }

      .mm-macro-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 8px;
        background: #0d1b2a;
        border-radius: 6px;
        margin-bottom: 4px;
        transition: background 0.2s;
        cursor: pointer;
      }
      .mm-macro-item:hover { background: #162447; }
      .mm-macro-item.active { border-left: 3px solid #e94560; }

      .mm-speed-control {
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .mm-speed-slider {
        -webkit-appearance: none;
        appearance: none;
        width: 100px;
        height: 4px;
        background: #333;
        border-radius: 2px;
        outline: none;
      }
      .mm-speed-slider::-webkit-slider-thumb {
        -webkit-appearance: none;
        width: 14px;
        height: 14px;
        background: #e94560;
        border-radius: 50%;
        cursor: pointer;
      }

      .mm-progress-bar {
        width: 100%;
        height: 4px;
        background: #333;
        border-radius: 2px;
        overflow: hidden;
        margin-top: 6px;
      }
      .mm-progress-fill {
        height: 100%;
        background: linear-gradient(90deg, #e94560, #0984e3);
        border-radius: 2px;
        transition: width 0.3s;
        width: 0%;
      }

      .mm-status {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        color: #888;
        padding: 4px 0;
      }
      .mm-status-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #555;
        flex-shrink: 0;
      }
      .mm-status-dot.recording { background: #e94560; animation: macromaster-blink-btn 1s infinite; }
      .mm-status-dot.playing { background: #00b894; animation: macromaster-blink-btn 1s infinite; }

      .mm-tabs {
        display: flex;
        gap: 0;
        border-bottom: 1px solid #333;
        margin-bottom: 8px;
      }
      .mm-tab {
        padding: 6px 12px;
        cursor: pointer;
        font-size: 11px;
        font-weight: 600;
        color: #888;
        border-bottom: 2px solid transparent;
        transition: all 0.2s;
        user-select: none;
      }
      .mm-tab:hover { color: #ccc; }
      .mm-tab.active { color: #e94560; border-bottom-color: #e94560; }

      .mm-tab-content { display: none; }
      .mm-tab-content.active { display: block; }

      .mm-label {
        font-size: 11px;
        color: #888;
        margin-bottom: 4px;
        display: block;
      }

      .mm-flex-between {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
    `;
    document.head.appendChild(style);
  }

  function buildPanel() {
    const panel = document.createElement('div');
    panel.id = 'macromaster-panel';

    // Restore position
    const pos = loadPanelPos();
    if (pos) {
      panel.style.left = pos.x + 'px';
      panel.style.top = pos.y + 'px';
      panel.style.right = 'auto';
    }
    const size = loadPanelSize();
    if (size) {
      panel.style.width = size.w + 'px';
      panel.style.height = size.h + 'px';
    }

    panel.innerHTML = `
      <div class="mm-header" id="mm-drag-handle">
        <div class="mm-header-title">
          <span class="mm-logo">⏺</span>
          MacroMaster
        </div>
        <div style="display:flex; gap:6px; align-items:center;">
          <div class="mm-status">
            <div class="mm-status-dot" id="mm-status-dot"></div>
            <span id="mm-status-text">Idle</span>
          </div>
          <button class="mm-toggle-btn" id="mm-minimize-btn" title="Minimize">─</button>
        </div>
      </div>
      <div class="mm-body" id="mm-body">

        <!-- TABS -->
        <div class="mm-tabs">
          <div class="mm-tab active" data-tab="recorder">Recorder</div>
          <div class="mm-tab" data-tab="macros">Macros</div>
          <div class="mm-tab" data-tab="import-export">Import/Export</div>
        </div>

        <!-- TAB: Recorder -->
        <div class="mm-tab-content active" id="mm-tab-recorder">
          <div class="mm-section">
            <div class="mm-section-title">Controls</div>
            <div class="mm-btn-row">
              <button class="mm-btn mm-btn-record" id="mm-btn-record">⏺ Record</button>
              <button class="mm-btn mm-btn-stop" id="mm-btn-stop" disabled>⏹ Stop</button>
              <button class="mm-btn mm-btn-play" id="mm-btn-play" disabled>▶ Play</button>
            </div>
            <div class="mm-progress-bar" id="mm-progress-bar" style="display:none;">
              <div class="mm-progress-fill" id="mm-progress-fill"></div>
            </div>
          </div>

          <div class="mm-section">
            <div class="mm-flex-between" style="margin-bottom:6px;">
              <div class="mm-section-title" style="margin-bottom:0;">Speed</div>
              <span id="mm-speed-label" style="font-size:12px; font-weight:700; color:#e94560;">1.0x</span>
            </div>
            <div class="mm-speed-control">
              <span style="font-size:10px; color:#666;">0.1x</span>
              <input type="range" class="mm-speed-slider" id="mm-speed-slider" min="0.1" max="10" step="0.1" value="1">
              <span style="font-size:10px; color:#666;">10x</span>
            </div>
          </div>

          <div class="mm-section">
            <div class="mm-flex-between">
              <div class="mm-section-title" style="margin-bottom:0;">Recorded Actions <span id="mm-action-count">(0)</span></div>
              <button class="mm-btn mm-btn-sm mm-btn-danger" id="mm-btn-clear" title="Clear actions">✕ Clear</button>
            </div>
            <div class="mm-action-list" id="mm-action-list">
              <div style="color:#555; text-align:center; padding:12px 0;">No actions recorded yet</div>
            </div>
          </div>

          <div class="mm-section">
            <div class="mm-section-title">Save Macro</div>
            <div style="display:flex; gap:6px;">
              <input type="text" class="mm-input" id="mm-macro-name" placeholder="Macro name..." style="flex:1;">
              <button class="mm-btn mm-btn-save mm-btn-sm" id="mm-btn-save">💾 Save</button>
            </div>
          </div>

          <div class="mm-section" id="mm-log-section" style="display:none;">
            <div class="mm-section-title">Playback Log</div>
            <pre class="mm-textarea" id="mm-playback-log" style="min-height:80px; max-height:120px; overflow-y:auto; white-space:pre-wrap; cursor:default;" readonly></pre>
          </div>
        </div>

        <!-- TAB: Macros -->
        <div class="mm-tab-content" id="mm-tab-macros">
          <div class="mm-section">
            <div class="mm-section-title">Saved Macros</div>
            <div id="mm-macro-list">
              <div style="color:#555; text-align:center; padding:12px 0;">No macros saved</div>
            </div>
          </div>
        </div>

        <!-- TAB: Import/Export -->
        <div class="mm-tab-content" id="mm-tab-import-export">
          <div class="mm-section">
            <div class="mm-section-title">Export Macro</div>
            <label class="mm-label">Select macro to export:</label>
            <select class="mm-select" id="mm-export-select" style="width:100%; margin-bottom:8px;">
              <option value="">-- Select --</option>
            </select>
            <button class="mm-btn mm-btn-secondary mm-btn-sm" id="mm-btn-export" style="margin-bottom:8px;">📋 Export to Clipboard</button>
            <textarea class="mm-textarea" id="mm-export-area" placeholder="Macro JSON will appear here..." rows="4" readonly></textarea>
          </div>
          <div class="mm-section">
            <div class="mm-section-title">Import Macro</div>
            <label class="mm-label">Paste macro JSON below:</label>
            <textarea class="mm-textarea" id="mm-import-area" placeholder='Paste JSON here...' rows="4"></textarea>
            <div style="display:flex; gap:6px; margin-top:8px;">
              <input type="text" class="mm-input" id="mm-import-name" placeholder="Macro name..." style="flex:1;">
              <button class="mm-btn mm-btn-save mm-btn-sm" id="mm-btn-import">📥 Import</button>
            </div>
          </div>
        </div>

      </div>
    `;

    document.body.appendChild(panel);

    // ── Drag Logic ──
    const header = document.getElementById('mm-drag-handle');
    let isDragging = false, dragX, dragY;

    header.addEventListener('mousedown', (e) => {
      if (e.target.closest('.mm-toggle-btn') || e.target.closest('.mm-status')) return;
      isDragging = true;
      dragX = e.clientX - panel.offsetLeft;
      dragY = e.clientY - panel.offsetTop;
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      const x = Math.max(0, Math.min(e.clientX - dragX, window.innerWidth - 60));
      const y = Math.max(0, Math.min(e.clientY - dragY, window.innerHeight - 40));
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
      panel.style.right = 'auto';
    });

    document.addEventListener('mouseup', () => {
      if (isDragging) {
        isDragging = false;
        savePanelPos(panel.offsetLeft, panel.offsetTop);
      }
    });

    // Save size on resize
    const resizeObserver = new ResizeObserver(() => {
      savePanelSize(panel.offsetWidth, panel.offsetHeight);
    });
    resizeObserver.observe(panel);

    // ── Minimize ──
    const body = document.getElementById('mm-body');
    const minBtn = document.getElementById('mm-minimize-btn');
    minBtn.addEventListener('click', () => {
      if (body.style.display === 'none') {
        body.style.display = '';
        panel.style.resize = 'both';
        minBtn.textContent = '─';
      } else {
        body.style.display = 'none';
        panel.style.resize = 'none';
        minBtn.textContent = '□';
      }
    });

    // ── Tab Logic ──
    panel.querySelectorAll('.mm-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        panel.querySelectorAll('.mm-tab').forEach(t => t.classList.remove('active'));
        panel.querySelectorAll('.mm-tab-content').forEach(c => c.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById('mm-tab-' + tab.dataset.tab).classList.add('active');
      });
    });

    // ── Button Events ──
    document.getElementById('mm-btn-record').addEventListener('click', () => {
      if (!state.recording) startRecording();
    });

    document.getElementById('mm-btn-stop').addEventListener('click', () => {
      if (state.recording) stopRecording();
      if (state.playing) stopPlayback();
    });

    document.getElementById('mm-btn-play').addEventListener('click', () => {
      if (state.actions.length > 0 && !state.playing) {
        playMacro(state.actions);
      }
    });

    document.getElementById('mm-btn-clear').addEventListener('click', () => {
      state.actions = [];
      updateActionList();
    });

    document.getElementById('mm-btn-save').addEventListener('click', () => {
      const nameInput = document.getElementById('mm-macro-name');
      const name = nameInput.value.trim();
      if (!name) { alert('Please enter a macro name.'); return; }
      if (state.actions.length === 0) { alert('No actions to save.'); return; }
      state.macros[name] = {
        name,
        actions: JSON.parse(JSON.stringify(state.actions)),
        createdAt: new Date().toISOString(),
        domain: location.hostname,
        actionCount: state.actions.length,
      };
      saveMacros();
      nameInput.value = '';
      updateMacroList();
      updateExportSelect();
      alert(`Macro "${name}" saved with ${state.actions.length} actions.`);
    });

    // Speed slider
    const speedSlider = document.getElementById('mm-speed-slider');
    const speedLabel = document.getElementById('mm-speed-label');
    speedSlider.addEventListener('input', () => {
      state.speed = parseFloat(speedSlider.value);
      speedLabel.textContent = state.speed.toFixed(1) + 'x';
    });

    // Export
    document.getElementById('mm-btn-export').addEventListener('click', () => {
      const sel = document.getElementById('mm-export-select').value;
      if (!sel || !state.macros[sel]) { alert('Select a macro first.'); return; }
      const json = JSON.stringify(state.macros[sel], null, 2);
      document.getElementById('mm-export-area').value = json;
      navigator.clipboard.writeText(json).then(() => {
        logPlayback('Macro JSON copied to clipboard!');
      }).catch(() => {});
    });

    // Import
    document.getElementById('mm-btn-import').addEventListener('click', () => {
      const json = document.getElementById('mm-import-area').value.trim();
      const nameInput = document.getElementById('mm-import-name');
      if (!json) { alert('Please paste macro JSON.'); return; }
      try {
        const data = JSON.parse(json);
        const actions = data.actions || data;
        if (!Array.isArray(actions)) throw new Error('Invalid format');
        const name = nameInput.value.trim() || data.name || 'Imported_' + Date.now();
        state.macros[name] = {
          name,
          actions,
          createdAt: data.createdAt || new Date().toISOString(),
          domain: data.domain || 'unknown',
          actionCount: actions.length,
        };
        saveMacros();
        updateMacroList();
        updateExportSelect();
        document.getElementById('mm-import-area').value = '';
        nameInput.value = '';
        alert(`Macro "${name}" imported with ${actions.length} actions.`);
      } catch (e) {
        alert('Invalid JSON: ' + e.message);
      }
    });

    updateMacroList();
    updateExportSelect();
  }

  // ══════════════════════════════════════════════════════════════
  //  UI UPDATE FUNCTIONS
  // ══════════════════════════════════════════════════════════════
  function updateUI() {
    const recordBtn = document.getElementById('mm-btn-record');
    const stopBtn = document.getElementById('mm-btn-stop');
    const playBtn = document.getElementById('mm-btn-play');
    const statusDot = document.getElementById('mm-status-dot');
    const statusText = document.getElementById('mm-status-text');
    const logSection = document.getElementById('mm-log-section');
    const progressBar = document.getElementById('mm-progress-bar');

    if (!recordBtn) return;

    recordBtn.disabled = state.recording || state.playing;
    stopBtn.disabled = !state.recording && !state.playing;
    playBtn.disabled = state.actions.length === 0 || state.recording || state.playing;

    if (state.recording) {
      recordBtn.classList.add('active');
      statusDot.className = 'mm-status-dot recording';
      statusText.textContent = 'Recording...';
    } else if (state.playing) {
      recordBtn.classList.remove('active');
      statusDot.className = 'mm-status-dot playing';
      statusText.textContent = 'Playing...';
      logSection.style.display = '';
      progressBar.style.display = '';
    } else {
      recordBtn.classList.remove('active');
      statusDot.className = 'mm-status-dot';
      statusText.textContent = state.actions.length > 0 ? `${state.actions.length} actions` : 'Idle';
      if (!state.playing) {
        // keep log visible after playback
      }
    }
  }

  function updatePlaybackProgress(current, total) {
    const fill = document.getElementById('mm-progress-fill');
    const bar = document.getElementById('mm-progress-bar');
    if (fill && bar) {
      bar.style.display = '';
      fill.style.width = (current / total * 100) + '%';
    }
  }

  function updateActionList() {
    const list = document.getElementById('mm-action-list');
    const count = document.getElementById('mm-action-count');
    if (!list) return;

    count.textContent = `(${state.actions.length})`;

    if (state.actions.length === 0) {
      list.innerHTML = '<div style="color:#555; text-align:center; padding:12px 0;">No actions recorded yet</div>';
      updateUI();
      return;
    }

    list.innerHTML = state.actions.map((a, i) => {
      let badgeClass = 'mm-badge-' + a.type;
      let icon = a.type === 'click' ? '🖱' : a.type === 'type' ? '⌨' : '🔗';
      let detail = '';

      if (a.type === 'click') {
        const name = a.elementName ? `"${a.elementName.substring(0, 30)}"` : `<${a.tagName || 'el'}>`;
        detail = `${a.clickType || 'left'} → ${name}`;
      } else if (a.type === 'type') {
        detail = `"${(a.value || '').substring(0, 25)}${(a.value || '').length > 25 ? '...' : ''}"`;
      } else if (a.type === 'navigate') {
        try {
          detail = new URL(a.url).pathname.substring(0, 35);
        } catch { detail = a.url?.substring(0, 35) || ''; }
      }

      return `<div class="mm-action-item">
        <span style="color:#555; min-width:20px;">${i + 1}</span>
        <span class="mm-badge ${badgeClass}">${a.type}</span>
        <span style="flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${(a.elementName || a.selector || '').replace(/"/g, '&quot;')}">${icon} ${detail}</span>
      </div>`;
    }).join('');

    list.scrollTop = list.scrollHeight;
    updateUI();
  }

  function updateMacroList() {
    const list = document.getElementById('mm-macro-list');
    if (!list) return;
    const names = Object.keys(state.macros);

    if (names.length === 0) {
      list.innerHTML = '<div style="color:#555; text-align:center; padding:12px 0;">No macros saved</div>';
      return;
    }

    list.innerHTML = names.map(name => {
      const m = state.macros[name];
      const date = m.createdAt ? new Date(m.createdAt).toLocaleDateString() : '';
      return `<div class="mm-macro-item" data-name="${name.replace(/"/g, '&quot;')}">
        <div>
          <div style="font-weight:600; color:#e0e0e0;">${name}</div>
          <div style="font-size:10px; color:#666;">${m.actionCount || (m.actions||[]).length} actions · ${m.domain || ''} · ${date}</div>
        </div>
        <div style="display:flex; gap:4px;">
          <button class="mm-btn mm-btn-sm mm-btn-play mm-macro-load" data-name="${name.replace(/"/g, '&quot;')}" title="Load & Play">▶</button>
          <button class="mm-btn mm-btn-sm mm-btn-secondary mm-macro-load-only" data-name="${name.replace(/"/g, '&quot;')}" title="Load into editor">📂</button>
          <button class="mm-btn mm-btn-sm mm-btn-danger mm-macro-delete" data-name="${name.replace(/"/g, '&quot;')}" title="Delete">✕</button>
        </div>
      </div>`;
    }).join('');

    // Bind events
    list.querySelectorAll('.mm-macro-load').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const name = btn.dataset.name;
        const macro = state.macros[name];
        if (macro && !state.playing) {
          state.actions = JSON.parse(JSON.stringify(macro.actions));
          updateActionList();
          // Switch to recorder tab
          document.querySelector('.mm-tab[data-tab="recorder"]').click();
          playMacro(state.actions);
        }
      });
    });

    list.querySelectorAll('.mm-macro-load-only').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const name = btn.dataset.name;
        const macro = state.macros[name];
        if (macro) {
          state.actions = JSON.parse(JSON.stringify(macro.actions));
          document.getElementById('mm-macro-name').value = name;
          updateActionList();
          document.querySelector('.mm-tab[data-tab="recorder"]').click();
        }
      });
    });

    list.querySelectorAll('.mm-macro-delete').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const name = btn.dataset.name;
        if (confirm(`Delete macro "${name}"?`)) {
          delete state.macros[name];
          saveMacros();
          updateMacroList();
          updateExportSelect();
        }
      });
    });
  }

  function updateExportSelect() {
    const sel = document.getElementById('mm-export-select');
    if (!sel) return;
    const names = Object.keys(state.macros);
    sel.innerHTML = '<option value="">-- Select macro --</option>' +
      names.map(n => `<option value="${n.replace(/"/g, '&quot;')}">${n}</option>`).join('');
  }

  // ══════════════════════════════════════════════════════════════
  //  INITIALIZATION
  // ══════════════════════════════════════════════════════════════
  function init() {
    injectStyles();
    buildPanel();
    updateUI();
    console.log('%c[MacroMaster] Loaded successfully!', 'color: #e94560; font-weight: bold; font-size: 14px;');
  }

  // Wait for DOM
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
