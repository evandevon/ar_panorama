/*
 * FILE GUIDE: js/spots.js  ·  the spots engine (everything placed in the 360 room)
 * Loaded by: index.html (viewer, incl. the author's preview iframe) and make.html (encode/decode/kindOf only).
 * Depends on: A-Frame (AFRAME.THREE), js/sources.js (window.Media). Exposes window.HotSpots(opts) plus
 *   HotSpots.encode / decode / kindOf / guessKind / DEFAULT_W.
 * Spot kinds: video (file, YouTube, Google Drive player, see-through "stacked" MP4, WebM with own alpha), sound,
 *   picture, text, link, 3D model (GLB/GLTF/OBJ/STL), document (PDF via PDF.js, Office/Drive viewers).
 * Two ways spots are drawn: (1) page elements in #spots, moved every frame to their projected position;
 *   (2) WebGL meshes in the A-Frame scene (3D models, see-through videos) with a page-element "frame" over them
 *   for tapping and editing. Masks (js/layers.js) hide visual spots: those go in opts.backLayer.
 * Sections (search for "// ---- <name>"): YouTube API, loaded once · what kind of spot is this? · link format ·
 *   the manager · building · 3D models · documents · playing · screen geometry · pinned corners ·
 *   every frame (after A-Frame draws) · see-through ("stencil") videos · author editing (preview only) ·
 *   starting and sound
 *   Outlines of 3D models and see-through videos hug what's seen: samplePoints() (model vertices) and solidPart()
 *   (the stencil's solid area); setBox() centres the frame on it.
 * Gotchas: the link format (encodeSpot/decodeSpot) must stay backward compatible: never change what an existing
 *   flag letter means. Flags: l s h r d o f x w u e g (+ legacy b) and kind letters a v i k m p (see README).
 *   rebuildKey() lists the settings that need a spot rebuilt when they change.
 *
 * Each spot (decoded):  { src, type, yaw, pitch, w, play, hidden, loop, label, pin, rot, dwell, spin, flat,
 *                         stacked, alpha, noMask, vanish, float, delay }
 *   float      stays in one place on the screen: yaw / pitch are then 0–100 across / down it, w = % of its shorter side
 *   delay      seconds after the viewer starts before it appears (fades in; "as soon as it opens" starts then)
 *   plan       pictures only: a floor plan [x %, y %, turn °]: a you-are-here dot and a cone showing which way the viewer faces
 *   yaw/pitch  where its centre sits, in degrees (yaw: left +, right −; pitch: up +)
 *   w          width in degrees of the view, so it stays the same size in the room
 *   play       tap | look (plays while the crosshair is on it) | start
 *   pin        four corner offsets (pinned onto a wall in perspective); rot = 3D model turn,tilt,roll
 */
(function (global) {
  'use strict';

  const DEFAULT_W = 40;          // degrees
  const roundW = w => w < 10 ? Math.round(w * 10) / 10 : Math.round(w);   // small spots keep a tenth of a degree
  const YT_MIN_PX = 356;         // YouTube's minimum player size is 200px tall → 356px wide at 16:9

  // ------------------------------------------------------------------ YouTube API, loaded once
  let ytPromise = null;
  function loadYouTubeApi() {
    if (ytPromise) return ytPromise;
    ytPromise = new Promise((resolve, reject) => {
      if (global.YT && global.YT.Player) return resolve(global.YT);
      const prev = global.onYouTubeIframeAPIReady;
      global.onYouTubeIframeAPIReady = () => { if (prev) prev(); resolve(global.YT); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => reject(new Error('YouTube couldn’t be reached (it may be blocked on this network).'));
      document.head.appendChild(s);
    });
    return ytPromise;
  }
  const YT_ERRORS = {
    2: 'the YouTube link looks wrong', 5: 'it can’t play in this browser', 100: 'the video was not found or is private',
    101: 'its owner doesn’t allow it on other websites', 150: 'its owner doesn’t allow it on other websites'
  };

  // ------------------------------------------------------------------ what kind of spot is this?
  // File-sharing links don't say what kind of file they are
  const FILE_HOSTS = /(drive\.google\.com\/(file|open|uc)|docs\.google\.com\/uc|1drv\.ms|onedrive\.live\.com|sharepoint\.com|dropbox\.com)/i;

  // What the link (or text) itself suggests: 'video' | 'audio' | 'image' | 'link' | 'text',
  // or '' when it can't tell (e.g. Google Drive links)
  function guessKind(src) {
    src = Media.expand(src);
    if (!src || /^gd:/.test(src)) return '';
    if (/^blob:/i.test(src)) return '';                                // a file made in this browser (the video maker's "try it")
    if (/^#\d{1,4}$/.test(src.trim())) return '';                     // "#3": a link from the class link library (library.js)
    // another tour on this same site: links shorten it to "?p=…" (or "index.html?p=…"), which isn't words to show
    if (/^([\w.\/-]*\.html)?\?[\w%.-]+=\S*$/.test(src)) return 'link';
    if (Media.youTube(src) || Media.looksLikeVideo(src)) return 'video';
    if (Media.looksLikeImage(src)) return 'image';
    if (Media.looksLikeAudio(src)) return 'audio';
    if (Media.looksLikeModel(src)) return 'model';
    if (/^(https?:\/\/|www\.)/i.test(src)) return FILE_HOSTS.test(src) ? '' : 'link';
    if (/^[\w.\/~-]+$/.test(src) && src.includes('/')) return '';   // a file on this site
    if (/^[\w.~-]+\.[a-z0-9]{2,5}$/i.test(src) && Media.looksLikeDoc(src)) return '';   // a document next to the page
    return 'text';                                                    // anything else is words to show
  }
  // The kind it will actually be shown as
  function kindOf(d) {
    const t = d.type || (d.audioOnly ? 'audio' : '');
    const guess = guessKind(d.src);
    if (t === 'link' && !/\s/.test(String(d.src || '').trim())) return 'link';   // the author said it's a link
    if (t && t !== 'text' && /^#\S/.test(String(d.src || '').trim())) return t;   // "#Candle video": a library link by name, of the kind its letter says
    if (t === 'text' || guess === 'text') return 'text';
    if (t === 'link') return 'link';
    if (t === 'doc') return 'doc';                 // a document, shown full screen (always chosen by the author)
    if (Media.youTube(d.src)) return t === 'audio' ? 'audio' : 'video';
    if (guess === 'image') return 'image';
    if (guess === 'audio') return 'audio';
    if (guess === 'model') return 'model';
    if (guess === 'video') return t === 'audio' ? 'audio' : 'video';
    if (guess === 'link') return t || 'link';      // a web page, unless the author says it's really a file
    return t || 'audio';
  }
  // Only ordinary web addresses may be opened from a link spot
  function safeUrl(src) {
    let u = Media.expand(src);
    if (/^www\./i.test(u)) u = 'https://' + u;
    try {
      const url = new URL(u, location.href);
      return /^https?:$/.test(url.protocol) ? url.href : '';
    } catch (e) { return ''; }
  }
  // Text is stored in the link with | % and line breaks escaped
  // Older |-separated links: text was stored with only | % and line breaks escaped
  const unpackOldText = t => t.slice(2).replace(/%0A/gi, '\n').replace(/%7C/gi, '|').replace(/%25/g, '%');
  // Escaping inside a field (new ~-separated links)
  const FIELD_ESC = { '%': '%25', '~': '%7E', '|': '%7C', '!': '%21', '*': '%2A', "'": '%27', '(': '%28', ')': '%29', '\n': '%0A' };
  const escField = v => String(v).replace(/\r?\n/g, '\n').replace(/[%~|!*'()\n]/g, c => FIELD_ESC[c]);
  const unescField = v => String(v).replace(/%(25|7E|7C|21|2A|27|28|29|0A)/gi, (m, h) => h.toUpperCase() === '0A' ? '\n' : String.fromCharCode(parseInt(h, 16)));

  // ------------------------------------------------------------------ link format
  function encodeSpot(s, shorten) {
    // the kind letter is left out only when the link as written (shortened or not) shows the kind by itself
    // a link chosen from the class link library is written as its short reference ("#3") in the tour's link
    const useRef = shorten && s.ref && /^#\S/.test(s.ref) && kindOf(s) !== 'text';
    const kind = kindOf(s), guess = guessKind(useRef ? s.ref : kind === 'text' ? s.src : shorten ? Media.shorten(s.src) : s.src.trim());
    const kindFlag = kind === 'text' || kind === guess || (kind === 'video' && Media.youTube(s.src)) ? ''
      : { audio: 'a', video: 'v', image: 'i', link: 'k', model: 'm', doc: 'p' }[kind];
    const flags = (s.play === 'look' ? 'l' : s.play === 'start' ? 's' : '') + kindFlag +
      (s.hidden ? 'h' : '') + (s.loop ? 'r' : '') + (s.dwell ? 'd' : '') + (s.spin ? 'o' : '') + (s.flat ? 'f' : '') + (s.stacked && kind === 'video' ? 'x' + (s.alpha ? 'w' : '') : '') + (s.noMask ? 'u' : '') + (s.vanish && kind === 'video' && !s.loop ? 'e' : '') + (s.float ? 'g' : '');
    const label = (s.label || '').trim();
    const w = s.w && roundW(s.w) !== DEFAULT_W ? roundW(s.w) : '';
    const src = kind === 'text' ? 't:' + s.src.trim() : useRef ? s.ref.trim() : shorten ? Media.shorten(s.src) : s.src.trim();
    const pin = validPin(s.pin) && !s.float ? s.pin.map(c => c.map(n => Math.round(n)).join(',')).join(',') : '';
    const rot = Array.isArray(s.rot) && s.rot.some(n => Math.round(n)) ? s.rot.map(n => Math.round(n)).join(',') : '';
    const delay = s.delay > 0 ? +(+s.delay).toFixed(1) : '';
    const plan = validPlan(s.plan) && kind === 'image' ? s.plan.map(n => Math.round(n)).join(',') : '';
    const z = clampZ(s.z) || '';                               // layer order among overlapping things (0 = as placed)
    const vol = (kind === 'audio' || kind === 'video') && clampVol(s.vol) !== 100 ? String(clampVol(s.vol)) : '';   // 0–100; full is left out
    const build = kind === 'model' ? encodeBuild(s.build) : '';   // a Tinkercad model that builds itself (or comes apart)
    return [escField(src), Math.round(s.yaw), Math.round(s.pitch), flags, escField(label), w, pin, rot, delay, plan, z, vol, build].join('~').replace(/~+$/, '');
  }
  function decodeSpot(str) {
    str = String(str || '');
    const old = str.includes('|');                    // links made before October 2026
    const parts = old ? str.split('|') : str.split('~').map(unescField);
    if (!parts[0]) return null;
    const flags = parts[3] || '';
    const isText = /^t:/.test(parts[0]);
    return {
      src: isText ? (old ? unpackOldText(parts[0]) : parts[0].slice(2)) : parts[0],
      yaw: Number(parts[1]) || 0,
      pitch: Number(parts[2]) || 0,
      play: flags.includes('l') ? 'look' : flags.includes('s') ? 'start' : 'tap',
      type: isText ? 'text' : flags.includes('p') ? 'doc' : flags.includes('m') ? 'model' : flags.includes('k') ? 'link' : flags.includes('i') ? 'image' : flags.includes('a') ? 'audio' : flags.includes('v') ? 'video' : '',
      dwell: flags.includes('d'),
      hidden: flags.includes('h'),
      loop: flags.includes('r'),
      label: parts[4] || '',
      w: Number(parts[5]) || DEFAULT_W,
      pin: parsePin(parts[6]),
      spin: flags.includes('o'),
      flat: flags.includes('f'),
      stacked: flags.includes('x'),
      noMask: flags.includes('u'),     // masks don't hide this spot (it stays in front of them)
      vanish: flags.includes('e'),     // a video that disappears when it ends (instead of staying on its last frame)
      alpha: flags.includes('x') && flags.includes('w'),       // a WebM with its own transparency (not a stencil MP4)
      float: flags.includes('g'),      // floats on the screen: yaw / pitch are then 0–100 across / down it, w is % of its shorter side
      delay: Math.max(0, Math.min(3600, Number(parts[8]) || 0)),   // seconds after the viewer starts before it appears
      plan: (() => { const n = String(parts[9] || '').split(',').map(Number); return validPlan(n) ? n : null; })(),   // floor plan: you-are-here x, y (%), turn (°)
      rot: (() => { const r = String(parts[7] || '').split(',').map(Number); return r.length === 3 && r.every(Number.isFinite) ? r : [0, 0, 0]; })(),
      z: old ? 0 : clampZ(parts[10]),   // layer order: + in front of overlapping things, − behind them
      vol: old || parts[11] == null || parts[11] === '' ? 100 : clampVol(parts[11]),   // sounds and videos: volume 0–100
      build: old ? null : decodeBuild(parts[12])        // 3D models from Tinkercad's OBJ zip: builds itself / comes apart
    };
  }
  // ---- Builds itself (field 13, added 7 Dec): "<what><style><order>[f][p][,distance×10][,seconds×10]", e.g. "bkl" or "xtof,15,40"
  //   what: b builds itself · x comes apart · r comes apart, then back together
  //   style (from Ev's OBJ Exploder): m layers + outward · r from the middle · v stacked layers · a along its length ·
  //     c sideways · s spiral · t tumble · k from the sky
  //   order: l layer by layer · o one part at a time · a all at once · f the parts fade · p keeps doing it
  //   Never change what these letters mean: printed QR codes depend on them.
  const BUILD_STYLES = { m: 'mixed', r: 'radial', v: 'vertical', a: 'along', c: 'across', s: 'spiral', t: 'tumble', k: 'sky' };
  const BUILD_DIRS = { b: 'in', x: 'out', r: 'both' }, BUILD_ORDERS = { l: 'layer', o: 'seq', a: 'all' };
  const keyOf = (map, v) => Object.keys(map).find(k => map[k] === v);
  function decodeBuild(str) {
    const m = /^([bxr])([mrvacstk])([loa])([fp]*)(?:,(\d*))?(?:,(\d*))?$/.exec(String(str || '').trim());
    if (!m) return null;
    return { dir: BUILD_DIRS[m[1]], style: BUILD_STYLES[m[2]], order: BUILD_ORDERS[m[3]], fade: m[4].includes('f'), repeat: m[4].includes('p'),
      dist: m[5] ? Math.max(0.2, Math.min(5, +m[5] / 10)) : 1, secs: m[6] ? Math.max(0.5, Math.min(20, +m[6] / 10)) : 3 };
  }
  function encodeBuild(b) {
    if (!b || !keyOf(BUILD_DIRS, b.dir)) return '';
    const dist = Math.round((b.dist || 1) * 10), secs = Math.round((b.secs || 3) * 10);
    return (keyOf(BUILD_DIRS, b.dir) + (keyOf(BUILD_STYLES, b.style) || 'k') + (keyOf(BUILD_ORDERS, b.order) || 'l') +
      (b.fade ? 'f' : '') + (b.repeat ? 'p' : '') + ',' + (dist !== 10 ? dist : '') + ',' + (secs !== 30 ? secs : '')).replace(/,+$/, '');
  }
  const validPlan = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
  const Z_MAX = 3;
  const clampVol = v => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 100; };
  const clampZ = v => { const n = Math.round(Number(v) || 0); return Math.max(-Z_MAX, Math.min(Z_MAX, n)); };
  function validPin(p) {
    return Array.isArray(p) && p.length === 4 && p.every(c => Array.isArray(c) && c.length === 2 && c.every(Number.isFinite));
  }
  function parsePin(str) {
    const n = String(str || '').split(',').map(Number);
    if (n.length !== 8 || !n.every(Number.isFinite)) return null;
    return [[n[0], n[1]], [n[2], n[3]], [n[4], n[5]], [n[6], n[7]]];
  }
  // Settings that need the player rebuilt when they change (moving, resizing and relabelling don't)
  const rebuildKey = d => [d.src, kindOf(d), d.play, !!d.hidden, !!d.loop, !!d.dwell, !!d.stacked, !!d.alpha, !!d.noMask, !!d.vanish, !!d.float, kindOf(d) === 'link' ? d.label : ''].join('|');
  // Flat spots in the room are drawn as real flat cards facing the viewer, in the same perspective as the photo, so they
  // stay on the same spot of the photo (and its masks) wherever they are on the screen. Width w degrees = a card whose
  // half-width is tan = (w/2)/FLAT_K: exactly w·(pixels per degree) wide when looked at straight on, on a phone (75°).
  const MIN_W = 1;                  // the smallest a spot can be made: 1° (or 1% of the screen when floating)
  const FLAT_K = 75 / (2 * Math.tan(75 / 2 * Math.PI / 180));
  const MODEL_DIST = 8;            // 3D models sit this far from the viewer (the 360 photo is much further away)
  const BEHIND_DIST = 60;          // …or this far, when they're behind the front layer (a cut-out copy of the photo, nearer than this)
  const baseDist = s => s.behind ? BEHIND_DIST : MODEL_DIST;
  const distOf = s => (!s.float && s.zDist) || baseDist(s);

  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ------------------------------------------------------------------ the manager
  /**
   * opts: { sceneEl, layer, offscreen, editable,
   *         onActivity(nPlaying), onError(index, msg), onNeedTap(text, fix),
   *         onEdit(index, {yaw, pitch, w}), onSelect(index) }
   */
  function HotSpots(opts) {
    const THREE = AFRAME.THREE;
    const tmp = new THREE.Vector3(), fwd = new THREE.Vector3();
    let spots = [];
    let started = false, muted = false, selected = -1, lastTick = 0;

    // Spots behind the front layer go in its own layer, which hides whatever the front layer covers
    const layerOf = s => (s.behind && opts.backLayer) || opts.layer;
    function dirFrom(yaw, pitch) {
      const y = yaw * Math.PI / 180, p = pitch * Math.PI / 180;
      return new THREE.Vector3(-Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p));
    }
    function anglesFrom(v) {
      return { yaw: Math.atan2(-v.x, -v.z) * 180 / Math.PI, pitch: Math.asin(Math.max(-1, Math.min(1, v.y))) * 180 / Math.PI };
    }

    // ---------------------------------------------------------- building
    function set(list) {
      list = list || [];
      const next = [];
      list.forEach((d, i) => {
        if (!d) return;
        const old = spots.find(s => s.index === i && !s.used && s.key === rebuildKey(d));
        if (old) {                                     // same media and settings: just move/resize/relabel
          old.used = true;
          Object.assign(old, { yaw: d.yaw, pitch: d.pitch, w: d.w || DEFAULT_W, label: d.label, dir: dirFrom(d.yaw, d.pitch),
            pin: validPin(d.pin) ? d.pin.map(c => c.slice()) : null, lastW: null,
            rot: Array.isArray(d.rot) ? d.rot.slice() : [0, 0, 0], spin: !!d.spin, delay: d.delay || 0, z: clampZ(d.z), vol: d.vol == null ? 100 : clampVol(d.vol) });
          applyZ(old); applyVolume(old);
          if (old.isModel && !!d.flat !== !!old.flat) { old.flat = !!d.flat; applyLook(old); }
          if (old.isModel && JSON.stringify(d.build || null) !== JSON.stringify(old.build || null)) { old.build = d.build || null; old.buildT0 = 0; old.buildKey = ''; }
          if (old.isImage) setPlan(old, d.plan);
          if (old.labelEl) { old.labelEl.textContent = labelText(old); old.labelEl.hidden = !labelText(old); }
          next.push(old);
        } else {
          next.push(build(d, i));
        }
      });
      spots.forEach(s => { if (!s.used) destroy(s); s.used = false; });
      spots = next;
      spots.forEach(s => { s.used = false; });
      setSelected(selected);
    }

    function labelText(s) {
      if (s.label) return s.label;
      if (s.frame) return '';
      return s.isImage ? 'Picture' : s.isLink ? 'Link' : s.isDoc ? 'Document' : s.showsPicture ? 'Video' : 'Sound';
    }

    function build(def, index) {
      const s = Object.assign({}, def, {
        index: index, key: rebuildKey(def), w: def.w || DEFAULT_W, dir: dirFrom(def.yaw, def.pitch),
        pin: validPin(def.pin) ? def.pin.map(c => c.slice()) : null,
        yt: Media.youTube(def.src), player: null, ready: false, playing: false,
        wantPlay: false, userPaused: false, lookStarted: false
      });
      s.kind = kindOf(def);
      s.isImage = s.kind === 'image';
      s.isText = s.kind === 'text';
      s.isLink = s.kind === 'link';
      s.isModel = s.kind === 'model';
      s.isDoc = s.kind === 'doc';
      // Google Drive won't let other websites play its sounds and videos (since 2024): only its own player can.
      // With this website's Drive key (js/settings.js) they're downloaded whole instead, and play like any other file.
      // Without one, they sit in the room as Google's player, which the viewer taps; nothing can start, stop or loop them.
      s.driveFile = (s.kind === 'audio' || s.kind === 'video') && !Media.youTube(def.src) && /drive\.google\.com|docs\.google\.com\/uc|^gd:/i.test(Media.expand(def.src).trim());
      s.drivePlayer = s.driveFile && !Media.canDownloadDrive(def.src);
      if (s.drivePlayer) { s.hidden = false; s.loop = false; s.play = 'tap'; }
      // A see-through ("stencil") video: picture on top, black-and-white stencil underneath, drawn into the room
      s.isStacked = s.kind === 'video' && !!def.stacked && !Media.youTube(def.src) && !s.drivePlayer;
      if (s.isStacked) { s.hidden = false; s.pin = null; }
      s.ownAlpha = s.isStacked && !!def.alpha;      // or a WebM that's see-through by itself
      s.rot = Array.isArray(def.rot) ? def.rot.slice() : [0, 0, 0];
      s.isStill = s.isImage || s.isText || s.isLink || s.isModel || s.isDoc || s.drivePlayer;   // nothing to play
      s.isVideoFile = !s.yt && s.kind === 'video';
      s.vanish = !!def.vanish && s.kind === 'video' && !def.loop && !s.drivePlayer;   // disappear when it ends
      if (s.isStill) { s.hidden = false; s.loop = false; if (s.play === 'start' || !(s.isImage || s.isModel)) s.play = 'tap'; }
      if (s.isModel) s.pin = null;
      if (s.dwell) {                                            // shown (and played) once the dot has been looked at
        s.hidden = false;
        if (s.play !== 'tap') s.play = 'tap';
      }
      if (s.hidden && s.play === 'tap') s.hidden = false;       // otherwise nothing could ever play it
      s.showsPicture = s.kind !== 'audio' || s.drivePlayer;
      s.inScene = s.showsPicture && !s.hidden;                  // something sitting in the room
      // Masks (drawn by the author) hide the visual spots behind them: pictures, videos, 3D models, text and documents.
      // Controls (sound buttons, links, the dots that reveal things) are never hidden.
      // (unless the author unticked "Hidden by masks" for it)
      s.behind = s.inScene && !s.isLink && !(s.drivePlayer && s.kind === 'audio') && !def.noMask && !def.float;
      if (def.float) s.pin = null;
      s.aspect = s.isImage ? 4 / 3 : s.drivePlayer && s.kind === 'audio' ? 3 : 16 / 9;                    // a picture's real shape arrives when it loads

      const visible = !s.hidden || opts.editable;               // the author still sees hidden spots, faintly
      if (visible && s.isModel) buildModel(s);
      else if (visible && s.isImage) buildImage(s);
      else if (visible && s.isText) buildText(s);
      else if (visible && s.isLink) buildLink(s);
      else if (visible && s.isDoc) buildDoc(s);
      else if (visible && s.drivePlayer) buildDrivePlayer(s);
      else if (visible && s.isStacked) buildStacked(s);
      else if (visible && s.inScene) buildFrame(s);
      else if (visible) buildMarker(s);
      if (s.dwell && s.el) addDwell(s);
      if (s.float && s.el) s.el.classList.add('floating');
      s.z = clampZ(def.z); applyZ(s);
      s.vol = def.vol == null ? 100 : clampVol(def.vol);

      if (s.isStill) return s;
      if (!s.mediaHost) {                                       // sound only / hidden: the player lives off screen
        s.mediaHost = el('div', 'spot-offscreen');
        opts.offscreen.appendChild(s.mediaHost);
      }
      prepare(s);
      if (s.isStacked && s.mesh) attachStacked(s);
      return s;
    }

    // A video in the room, at its own size
    function buildFrame(s) {
      s.el = el('div', 'spot spot-video');
      s.labelEl = el('div', 'spot-cap');
      s.frame = el('div', 'spot-frame');
      s.mediaHost = el('div', 'spot-media');
      s.unmute = el('button', 'spot-unmute', '🔇 Tap for sound');
      s.unmute.hidden = true;
      s.unmute.addEventListener('click', () => unmute(s));
      s.frame.append(s.labelEl, s.mediaHost, s.unmute);
      s.labelEl.textContent = labelText(s);
      s.labelEl.hidden = !labelText(s);

      // YouTube: sit in the room as a small poster at the author's size, then grow into the
      // player (YouTube's minimum is 356×200) while it plays, and shrink back when it stops.
      if (s.yt) {
        s.el.classList.add('yt');
        s.poster = el('button', 'spot-poster',
          '<img alt="" src="https://i.ytimg.com/vi/' + s.yt.id + '/mqdefault.jpg"><span class="spot-play" aria-hidden="true">▶</span>');
        s.poster.setAttribute('aria-label', 'Play video' + (s.label ? ': ' + s.label : ''));
        s.poster.querySelector('img').addEventListener('error', e => {
          if (!/hqdefault/.test(e.target.src)) e.target.src = 'https://i.ytimg.com/vi/' + s.yt.id + '/hqdefault.jpg';
        });
        s.poster.addEventListener('click', () => { s.userPaused = false; play(s); });
        s.frame.appendChild(s.poster);
      }
      if (opts.editable) addEditHandles(s);
      s.el.appendChild(s.frame);
      layerOf(s).appendChild(s.el);
    }

    // Google Drive's own player, in a frame in the room
    function drivePlayerUrl(s) {
      const v = Media.docViewer(s.src);                // Drive files: …/file/d/ID/preview
      return v.url;
    }
    function buildDrivePlayer(s) {
      s.el = el('div', 'spot spot-video spot-drive');
      s.labelEl = el('div', 'spot-cap');
      s.frame = el('div', 'spot-frame');
      // Google's player lays itself out badly in a small window (its top bar pushes things out of view),
      // so it gets a normal-sized window that is then shrunk to fit the spot
      s.driveSize = s.kind === 'audio' ? [480, 160] : [640, 360];
      s.frame.style.aspectRatio = s.driveSize[0] + ' / ' + s.driveSize[1];
      s.mediaHost = el('div', 'spot-media');
      s.labelEl.textContent = s.label || '';
      s.labelEl.hidden = !s.label;
      s.frame.append(s.labelEl, s.mediaHost);
      const f = document.createElement('iframe');
      f.title = (s.label || (s.kind === 'audio' ? 'Sound' : 'Video')) + ' (Google Drive player)';
      f.allow = 'autoplay; fullscreen';
      f.className = 'drive-frame';
      f.style.width = s.driveSize[0] + 'px';
      f.style.height = s.driveSize[1] + 'px';
      s.driveFrame = f;
      // Behind a dot: load it only once revealed (and unload it to stop it when hidden again)
      if (!(s.dwell && !opts.editable)) { f.src = drivePlayerUrl(s); f.dataset.on = '1'; }
      s.mediaHost.appendChild(f);
      if (opts.editable) {
        addEditHandles(s);
        // ▶ Test: let the author click inside Google's player (the drag layer steps aside until clicked again)
        const t = el('button', 'spot-test', '▶ Test');
        t.type = 'button';
        t.title = 'Click into Google’s player to try it; click again to go back to moving it';
        t.addEventListener('pointerdown', e => e.stopPropagation());
        t.addEventListener('click', e => {
          e.stopPropagation();
          const on = s.el.classList.toggle('testing');
          t.textContent = on ? '✓ Done' : '▶ Test';
        });
        s.frame.querySelector('.spot-edit').prepend(t);
      }
      s.el.appendChild(s.frame);
      layerOf(s).appendChild(s.el);
    }

    function expand(s, on) {
      if (!s.poster || !!s.expanded === on) return;
      s.expanded = on;
      clearTimeout(s.collapseT);
      s.frame.classList.add('resizing');                       // animate the grow / shrink
      clearTimeout(s.resizeT);
      s.resizeT = setTimeout(() => s.frame.classList.remove('resizing'), 450);
      s.el.classList.toggle('expanded', on);
    }

    // A picture in the room. PNG, GIF and WebP transparency show through to the room behind.
    function buildImage(s) {
      s.el = el('div', 'spot spot-image' + (s.play === 'look' ? ' on-look' : ''));
      s.frame = el('div', 'spot-frame');
      s.labelEl = el('div', 'spot-cap');
      s.labelEl.textContent = labelText(s);
      s.labelEl.hidden = !labelText(s);
      const img = el('img', 'spot-img');
      img.alt = s.label || 'Picture';
      img.draggable = false;
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('load', () => {
        if (img.naturalWidth && img.naturalHeight) {
          s.aspect = img.naturalWidth / img.naturalHeight;
          s.frame.style.aspectRatio = String(s.aspect);
        }
        s.el.classList.add('loaded');
      });
      img.addEventListener('error', () => opts.onError(s.index, 'This picture couldn’t be loaded. Check the link opens the image itself and is shared as “Anyone with the link”.'), { once: true });
      img.src = Media.resolveMediaUrl(s.src, 'image').url;
      s.img = img;
      s.frame.style.aspectRatio = String(s.aspect);
      s.frame.append(s.labelEl, img);
      setPlan(s, s.plan);
      if (opts.editable) addEditHandles(s);
      else img.addEventListener('click', () => openLightbox(s));
      s.el.appendChild(s.frame);
      layerOf(s).appendChild(s.el);
    }

    // A floor plan: a picture with a "you are here" dot and a cone that turns to show which way the viewer is
    // facing, as wide as the part of the room they can see. plan = [x %, y % on the picture, turn °]: the turn
    // lines the plan up with the photo (0 = the photo's straight-ahead points to the top of the plan).
    let planIds = 0;
    function setPlan(s, plan) {
      s.plan = validPlan(plan) ? plan.slice() : null;
      if (!s.plan) { if (s.planEl) { s.planBox.remove(); s.planEl = s.planBox = null; } return; }
      if (!s.planEl) {
        const id = 'plan-g' + (++planIds);
        s.planEl = el('div', 'spot-plan');
        s.planEl.setAttribute('aria-hidden', 'true');
        s.planEl.innerHTML = '<svg viewBox="-50 -50 100 100"><defs><radialGradient id="' + id + '" cx="0" cy="0" r="48" gradientUnits="userSpaceOnUse">' +
          '<stop offset="0" stop-color="#ee8b5c" stop-opacity=".85"/><stop offset="1" stop-color="#ee8b5c" stop-opacity="0"/></radialGradient></defs>' +
          '<g class="plan-turn"><path class="plan-cone" fill="url(#' + id + ')"/></g>' +
          '<circle class="plan-you" r="5.5"/></svg>';
        s.planTurn = s.planEl.querySelector('.plan-turn');
        s.planCone = s.planEl.querySelector('.plan-cone');
        s.planFov = 0;
        s.planBox = el('div', 'spot-plan-box');                 // keeps the cone inside the picture
        s.planBox.appendChild(s.planEl);
        s.frame.insertBefore(s.planBox, s.labelEl.nextSibling);
      }
      s.planEl.style.left = Math.max(0, Math.min(100, s.plan[0])) + '%';
      s.planEl.style.top = Math.max(0, Math.min(100, s.plan[1])) + '%';
    }
    // every frame: turn the cone, and widen or narrow it to match the view
    function updatePlan(s, viewYaw, fov) {
      if (Math.abs(fov - s.planFov) > 0.5) {
        s.planFov = fov;
        const h = Math.min(160, Math.max(20, fov)) / 2 * Math.PI / 180, R = 48;
        s.planCone.setAttribute('d', 'M0 0 L' + (-Math.sin(h) * R).toFixed(2) + ' ' + (-Math.cos(h) * R).toFixed(2) +
          ' A' + R + ' ' + R + ' 0 0 1 ' + (Math.sin(h) * R).toFixed(2) + ' ' + (-Math.cos(h) * R).toFixed(2) + ' Z');
      }
      s.planTurn.setAttribute('transform', 'rotate(' + (s.plan[2] - viewYaw).toFixed(1) + ')');
    }

    // Tapping a picture shows it full screen, e.g. to read an old letter or poster
    function openLightbox(s) {
      if (s.play === 'look' && !s.el.classList.contains('shown')) return;
      const box = el('div', 'lightbox');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', s.label || 'Picture');
      const big = el('img');
      big.src = s.img.src; big.alt = s.img.alt;
      const close = el('button', 'lightbox-close', '✕');
      close.setAttribute('aria-label', 'Close');
      box.append(big, close);
      if (s.label) box.appendChild(el('p', 'lightbox-cap', esc(s.label)));
      const shut = () => { box.remove(); document.removeEventListener('keydown', onKey); };
      const onKey = e => { if (e.key === 'Escape') shut(); };
      box.addEventListener('click', shut);
      document.addEventListener('keydown', onKey);
      document.body.appendChild(box);
      close.focus();
    }

    // ---------------------------------------------------------- 3D models
    // A real 3D object in the scene (glTF/GLB, OBJ or STL). It sits MODEL_DIST from the viewer in its
    // direction, turned to face them, sized so it spans s.w degrees, and turned by s.rot = [turn, tilt, roll].
    // A see-through box in the page follows it on screen, for tapping (and, for the author, handles).
    // One brightness for every model (the author's slider), so they can be matched to the photo's lighting
    let lights = null, brightness = opts.brightness > 0 ? opts.brightness : 1;
    const HEMI = 1.6, SUN = 1.4;
    function setBrightness(f) {
      brightness = f > 0 ? f : 1;
      if (!lights) return;
      lights[0].setAttribute('light', 'intensity', HEMI * brightness);
      lights[1].setAttribute('light', 'intensity', SUN * brightness);
    }
    function addLights() {
      if (lights) return;
      const hemi = document.createElement('a-entity');
      hemi.setAttribute('light', 'type: hemisphere; color: #ffffff; groundColor: #8a7458; intensity: ' + HEMI * brightness);
      const sun = document.createElement('a-entity');
      lights = [hemi, sun];
      sun.setAttribute('light', 'type: directional; color: #fff6e6; intensity: ' + SUN * brightness);
      sun.setAttribute('position', '1 2 1.5');
      opts.sceneEl.append(hemi, sun);
      // Draco-compressed glTF files need this decoder
      opts.sceneEl.setAttribute('gltf-model', 'dracoDecoderPath: https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
    }

    // Up to ~400 of a model's own points (spread across all its parts), in its holder's space, centred. The box
    // around these on screen hugs the model; the corners of its 3D bounding box stick out well beyond it (the
    // nearest corners look biggest), so the outline used to come out far too large.
    function samplePoints(obj, centre) {
      const meshes = [];
      let total = 0;
      obj.traverse(o => { const p = o.geometry && o.geometry.attributes && o.geometry.attributes.position; if (p && p.count) { meshes.push([o, p]); total += p.count; } });
      if (!total) return null;
      const step = Math.max(1, Math.ceil(total / 400)), out = [], v = new THREE.Vector3();
      meshes.forEach(([o, p]) => {
        for (let i = 0; i < p.count; i += step) {
          v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).sub(centre);
          out.push(v.x, v.y, v.z);
        }
      });
      return new Float32Array(out);
    }

    function buildModel(s) {
      addLights();
      const THREE_ = THREE;
      s.ent = document.createElement('a-entity');        // positioned and facing the viewer
      s.turn = document.createElement('a-entity');       // the author's turn / tilt / roll
      s.fit = document.createElement('a-entity');        // scale and centring
      s.turn.appendChild(s.fit);
      s.ent.appendChild(s.turn);
      opts.sceneEl.appendChild(s.ent);
      // The on-screen box that follows the model
      s.el = el('div', 'spot spot-model' + (s.play === 'look' ? ' on-look' : ''));
      s.frame = el('div', 'spot-frame');
      s.labelEl = el('div', 'spot-cap');
      s.labelEl.textContent = s.label || '';
      s.labelEl.hidden = !s.label;
      s.frame.appendChild(s.labelEl);
      if (opts.editable) {
        addEditHandles(s);
        const rot = el('span', 'spot-handle h-rot', '');
        rot.dataset.corner = 'rot';
        rot.title = 'Drag to turn it (up and down tilts it)';
        s.frame.querySelector('.spot-edit').appendChild(rot);
      } else {
        s.frame.setAttribute('role', 'button');
        s.frame.tabIndex = 0;
        s.frame.setAttribute('aria-label', 'Look at ' + (s.label || '3D model') + ' up close');
        s.frame.addEventListener('click', () => openInspector(s));
        s.frame.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openInspector(s); } });
      }
      s.el.appendChild(s.frame);
      layerOf(s).appendChild(s.el);
      // A Google Drive model is downloaded first (with this website's key, js/settings.js). Its link doesn't say
      // what kind of file it is, so the first bytes do: "glTF" = GLB, "{" = glTF text, an STL's header, or OBJ text.
      if (/drive\.google\.com|docs\.google\.com\/uc|^gd:/i.test(Media.expand(s.src).trim()) && Media.canDownloadDrive(s.src)) loadDriveModel(s);
      else {
        const url = Media.resolveMediaUrl(s.src, 'model').url, full = Media.expand(s.src);
        const known = /\.stl(\?|#|$)/i.test(full) ? 'stl' : /\.obj(\?|#|$)/i.test(full) ? 'obj' : /\.zip(\?|#|$)/i.test(full) ? 'zip'
          : /\.(glb|gltf)(\?|#|$)/i.test(full) ? 'gltf' : '';
        if (known) loadModel(s, url, known);
        // a link that doesn't say what it is (7 Dec): look at the file's first bytes, as for Google Drive, so a Tinkercad
        // zip works too; if the file can't be read here, load it as before (a glTF)
        else fetch(url, { mode: 'cors' }).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
          .then(buf => { const f = modelFormat(buf); loadModel(s, url, f, f === 'gltf' ? undefined : buf); })
          .catch(() => loadModel(s, url, 'gltf'));
      }
    }

    function modelFormat(buf) {
      const b = new Uint8Array(buf, 0, Math.min(buf.byteLength, 512));
      const head = String.fromCharCode.apply(null, b.subarray(0, 4));
      if (head === 'glTF') return 'gltf';
      if (head === 'PK\u0003\u0004') return 'zip';                    // a zip: Tinkercad's OBJ export
      const text = new TextDecoder().decode(b).replace(/^\uFEFF/, '').trimStart();
      if (text[0] === '{') return 'gltf';
      if (buf.byteLength >= 84 && 84 + new DataView(buf).getUint32(80, true) * 50 === buf.byteLength) return 'stl';   // binary STL
      if (/^solid\b/i.test(text)) return 'stl';
      if (/^(#|v |vn |vt |o |g |mtllib |usemtl )/m.test(text)) return 'obj';
      return 'gltf';
    }
    function loadDriveModel(s) {
      const tag = el('div', 'spot-dl');
      tag.setAttribute('role', 'status');
      tag.textContent = 'Downloading…';
      s.el.appendChild(tag);
      const size = n => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
      Media.downloadDrive(s.src, (got, total) => {
        tag.textContent = total ? 'Downloading ' + Math.min(99, Math.floor(got / total * 100)) + '%' : 'Downloading ' + size(got);
      }).then(r => r.blob.arrayBuffer().then(buf => {
        tag.remove();
        if (!s.fit || !s.fit.isConnected) return;               // rebuilt meanwhile
        s.fileBytes = r.size;
        loadModel(s, r.url, modelFormat(buf), buf);
      })).catch(err => { tag.remove(); opts.onError(s.index, err.message); });
    }
    // url: where the file is; format: 'gltf' (GLB or glTF), 'stl' or 'obj'; buf: the file itself, if already downloaded
    function loadModel(s, url, format, buf) {
      const THREE_ = THREE;
      const fail = msg => opts.onError(s.index, msg || 'This 3D model couldn’t be loaded. Use a .glb file in this site’s GitHub repo, on Dropbox' + (Media.driveKey() ? ', or in Google Drive (shared as “Anyone with the link”)' : '') + '. (A .gltf file only works if everything it needs is inside it.)');
      const ready = obj => {
        // Centre it and measure it once, in its holder's own space (not where it happens to be in the room);
        // sizing then happens every frame from s.w
        const parent = obj.parent;
        if (parent) parent.remove(obj);
        obj.updateMatrixWorld(true);
        const box = new THREE_.Box3().setFromObject(obj);
        if (parent) parent.add(obj);
        const size = box.getSize(new THREE_.Vector3()), centre = box.getCenter(new THREE_.Vector3());
        s.hull = samplePoints(obj, centre);         // points on the model itself, for a tight on-screen box
        obj.position.sub(centre);
        s.maxDim = Math.max(size.x, size.y, size.z) || 1;
        s.modelObj = obj;
        s.localBox = new THREE_.Box3().setFromCenterAndSize(new THREE_.Vector3(), size);
        rememberLook(s, obj);
        applyLook(s);
        if (s.el) s.el.classList.add('loaded');
      };
      if (format === 'zip') {
        // Tinkercad's Export → .OBJ: a zip with the .obj (one object per shape) and the .mtl (their colours)
        (buf ? Promise.resolve(buf) : fetch(url, { mode: 'cors' }).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }))
          .then(readZip).then(files => {
            const name = ext => Object.keys(files).find(n => n.toLowerCase().endsWith(ext) && !/(^|\/)__MACOSX\//.test(n));
            const objName = name('.obj');
            if (!objName) throw new Error('no obj');
            const text = f => f ? new TextDecoder().decode(f) : '';
            const model = parseTinkercad(text(files[objName]), text(files[name('.mtl')]));
            if (!model) throw new Error('empty');
            s.parts = model.parts; s.partSize = model.size;
            if (opts.onModel) opts.onModel(s.index, { zip: true, parts: model.parts.length });
            const holder = new THREE_.Group(); holder.add(model.group); holder.updateMatrixWorld(true);
            s.fit.setObject3D('mesh', holder);
            ready(holder);
            if (s.build && s.parts.length < 2) opts.onError(s.index, 'This model is all one piece, so it can’t build itself. In Tinkercad, ungroup it (or use Bundle instead of Group, which keeps the shapes separate), then export as .OBJ again.');
          }).catch(e => fail(/no obj|empty/.test(e && e.message) ? 'This zip has no 3D model in it. In Tinkercad choose Export → .OBJ, and use the zip it gives you.'
            : typeof DecompressionStream === 'undefined' ? 'This browser can’t open zip files. Update it (Safari 16.4 or later, or Chrome).' : undefined));
        return;
      }
      if (opts.onModel) opts.onModel(s.index, { zip: false });       // the maker only offers Builds itself for zips
      if (s.build) opts.onError(s.index, 'Builds itself needs Tinkercad’s .OBJ export (a zip file). In Tinkercad choose Export → .OBJ and use that zip.');
      if (format === 'stl') {
        (buf ? Promise.resolve(buf) : fetch(url, { mode: 'cors' }).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })).then(buf => {
          const geo = parseSTL(buf);
          const mesh = new THREE_.Mesh(geo, new THREE_.MeshStandardMaterial({ color: 0xcdbfa8, roughness: 0.6, metalness: 0.05 }));
          mesh.rotation.x = -Math.PI / 2;                 // 3D-printing files are Z-up; the scene is Y-up
          const holder = new THREE_.Group(); holder.add(mesh); holder.updateMatrixWorld(true);
          s.fit.setObject3D('mesh', holder);
          ready(holder);
        }).catch(() => fail());
      } else if (format === 'obj') {
        s.fit.addEventListener('model-loaded', () => ready(s.fit.getObject3D('mesh')), { once: true });
        s.fit.addEventListener('model-error', () => fail(), { once: true });
        s.fit.setAttribute('obj-model', 'obj: url(' + url + ')');
      } else {
        s.fit.addEventListener('model-loaded', () => ready(s.fit.getObject3D('mesh')), { once: true });
        s.fit.addEventListener('model-error', () => fail(), { once: true });
        s.fit.setAttribute('gltf-model', 'url(' + url + ')');
      }
    }

    // "Bright, flat colours (like Tinkercad)": the author's choice, made while watching the preview.
    // Treats the colours stored in the file as ordinary screen colours and makes every surface matte plastic,
    // which is how Tinkercad itself shows them. Off = the file shown exactly as the glTF standard says.
    // (We keep the file's own values, so it can be switched either way at any time.)
    function rememberLook(s, root) {
      s.looks = [];
      const seen = new Set();
      root.traverse(o => {
        if (!o.isMesh) return;
        const col = o.geometry && o.geometry.getAttribute('color');
        if (col && !seen.has(col)) { seen.add(col); s.looks.push({ col: col, orig: col.array.slice() }); }
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => {
          if (!m || seen.has(m)) return;
          seen.add(m);
          s.looks.push({ mat: m, metalness: m.metalness, roughness: m.roughness, color: m.color ? m.color.clone() : null });
        });
      });
    }
    function applyLook(s) {
      if (!s.looks) return;
      const toLinear = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
      s.looks.forEach(l => {
        if (l.col) {
          const a = l.col.array, w = l.col.itemSize;
          for (let i = 0; i < a.length; i++) a[i] = s.flat && i % w < 3 ? toLinear(l.orig[i]) : l.orig[i];   // never the alpha
          l.col.needsUpdate = true;
        } else {
          const m = l.mat;
          if ('metalness' in m) m.metalness = s.flat ? 0 : l.metalness;
          if ('roughness' in m) m.roughness = s.flat ? 0.75 : l.roughness;
          if (m.color && l.color) { m.color.copy(l.color); if (s.flat) m.color.convertSRGBToLinear(); }
          m.needsUpdate = true;
        }
      });
    }

    // ---- Tinkercad's OBJ zip (7 Dec)
    // A small zip reader: files stored or deflated (what Tinkercad and computers make), using the browser's own
    // DecompressionStream, so there's no library to load. Returns { name: Uint8Array }.
    async function readZip(buf) {
      const dv = new DataView(buf), u8 = new Uint8Array(buf), out = {};
      let e = -1;
      for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65558); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
      if (e < 0) throw new Error('not a zip');
      const count = dv.getUint16(e + 10, true);
      let p = dv.getUint32(e + 16, true);
      for (let n = 0; n < count && dv.getUint32(p, true) === 0x02014b50; n++) {
        const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
        const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
        const local = dv.getUint32(p + 42, true);
        const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
        p += 46 + nameLen + extraLen + commentLen;
        if (!/\.(obj|mtl)$/i.test(name)) continue;                 // only what a Tinkercad model needs
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const data = u8.subarray(start, start + csize);
        if (method === 0) out[name] = data;
        else if (method === 8) out[name] = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      }
      return out;
    }
    // One part per Tinkercad shape (its "o" object), coloured face by face from the .mtl, each turning about its own centre.
    // For the animation each part knows its height layer, where it is from the middle, and a spin of its own
    // (the same sums as Ev's OBJ Exploder, https://evandevon.github.io/obj-exploder/). Tinkercad is Z-up.
    function parseTinkercad(objText, mtlText) {
      const T = THREE, cols = {};
      let cur = null;
      mtlText.split(/\r?\n/).forEach(l => {
        const p = l.trim().split(/\s+/);
        if (p[0] === 'newmtl') cur = p[1];
        else if (p[0] === 'Kd' && cur) cols[cur] = [+p[1], +p[2], +p[3]];
      });
      const V = [], objs = [];
      cur = null;
      const begin = n => { cur = { name: n, mat: null, tris: [], mats: [] }; objs.push(cur); };
      objText.split(/\r?\n/).forEach(l => {
        const p = l.trim().split(/\s+/);
        if (p[0] === 'v') V.push([+p[1], +p[2], +p[3]]);
        else if (p[0] === 'o') begin(p[1] || 'part');
        else if (p[0] === 'usemtl') { if (!cur) begin('part'); cur.mat = p[1]; }
        else if (p[0] === 'f') {
          if (!cur) begin('part');
          const ix = p.slice(1).map(x => { const i = parseInt(x, 10); return i < 0 ? V.length + i : i - 1; });
          for (let k = 1; k < ix.length - 1; k++) { cur.tris.push(ix[0], ix[k], ix[k + 1]); cur.mats.push(cur.mat); }
        }
      });
      const list = objs.filter(o => o.tris.length).map(o => {
        const pos = new Float32Array(o.tris.length * 3);
        o.tris.forEach((vi, j) => { const v = V[vi] || [0, 0, 0]; pos[j * 3] = v[0]; pos[j * 3 + 1] = v[1]; pos[j * 3 + 2] = v[2]; });
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.BufferAttribute(pos, 3));
        g.computeVertexNormals(); g.computeBoundingBox();
        // A Multicolor group in Tinkercad is one object holding several colours (a usemtl for each), so give
        // every face its own colour from the .mtl rather than one colour for the whole part.
        const colOf = m => cols[m] || [0.75, 0.78, 0.8];
        if (new Set(o.mats).size > 1) {
          const c = new Float32Array(pos.length);
          o.mats.forEach((m, t) => { const k = colOf(m); for (let v = 0; v < 3; v++) c.set(k, (t * 3 + v) * 3); });
          g.setAttribute('color', new T.BufferAttribute(c, 3));
          return { geo: g, col: [1, 1, 1], multi: true };
        }
        return { geo: g, col: colOf(o.mats[0]) };
      });
      if (!list.length) return null;
      const all = new T.Box3();
      list.forEach(p => all.union(p.geo.boundingBox));
      const C = all.getCenter(new T.Vector3()), S = all.getSize(new T.Vector3()), size = Math.max(S.x, S.y, S.z) || 1;
      const tol = size * 0.004, levels = [];
      list.map(p => p.geo.boundingBox.min.z).sort((a, b) => a - b).forEach(b => { if (!levels.length || b - levels[levels.length - 1] > tol) levels.push(b); });
      const longX = S.x >= S.y, group = new T.Group();
      group.rotation.x = -Math.PI / 2;                                // Tinkercad is Z-up; the scene is Y-up
      const parts = list.map((p, i) => {
        const c = p.geo.boundingBox.getCenter(new T.Vector3());
        const layer = levels.findIndex(l => Math.abs(l - p.geo.boundingBox.min.z) <= tol);
        p.geo.translate(-c.x, -c.y, -c.z);                            // turn about its own centre
        const mat = new T.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05, flatShading: true, vertexColors: !!p.multi });
        mat.color.setRGB(p.col[0], p.col[1], p.col[2]);               // like a glTF's colours ("Bright, flat colours" shows them as picked)
        const mesh = new T.Mesh(p.geo, mat);
        mesh.position.copy(c);
        group.add(mesh);
        const radial = c.clone().sub(C), flat = new T.Vector3(radial.x, radial.y, 0);
        const r = k => { const x = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
        return { mesh, mat, c, layer, radial, flat,
          spinAxis: new T.Vector3(r(1) - 0.5, r(2) - 0.5, r(3) - 0.5).normalize(), spinAmt: (0.6 + r(4)) * Math.PI,
          along: longX ? new T.Vector3(radial.x, 0, 0) : new T.Vector3(0, radial.y, 0),
          across: longX ? new T.Vector3(0, radial.y, 0) : new T.Vector3(radial.x, 0, 0) };
      });
      const n = levels.length;
      parts.slice().sort((p, q) => q.layer - p.layer || (q.c.x - p.c.x) || (q.c.y - p.c.y))
        .forEach((p, k, seq) => { p.seq = seq.length > 1 ? k / (seq.length - 1) : 0; });
      parts.forEach(p => { p.order = n > 1 ? p.layer / (n - 1) : 0; });
      return { group, parts, size };
    }

    // STL (from Tinkercad, Fusion, 3D-printing sites): binary or text
    function parseSTL(buf) {
      const dv = new DataView(buf);
      const n = buf.byteLength >= 84 ? dv.getUint32(80, true) : 0;
      const pos = [];
      if (84 + n * 50 === buf.byteLength) {
        for (let i = 0; i < n; i++) {
          const o = 84 + i * 50 + 12;
          for (let v = 0; v < 9; v++) pos.push(dv.getFloat32(o + v * 4, true));
        }
      } else {
        const text = new TextDecoder().decode(buf);
        const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
        let m; while ((m = re.exec(text))) pos.push(+m[1], +m[2], +m[3]);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      return geo;
    }

    // Tap a model to turn it over in your hands: drag to rotate, pinch or scroll to zoom
    function openInspector(s) {
      if (!s.modelObj || (s.play === 'look' && !s.el.classList.contains('shown'))) return;
      const box = el('div', 'lightbox inspector');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', (s.label || '3D model') + ', up close');
      const canvas = el('canvas', 'inspector-canvas');
      const close = el('button', 'lightbox-close', '✕');
      close.setAttribute('aria-label', 'Close');
      const tip = el('p', 'lightbox-cap', (s.label ? esc(s.label) + ' · ' : '') + 'Drag to turn it · pinch or scroll to zoom');
      box.append(canvas, close, tip);
      document.body.appendChild(box);

      const renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      const scene = new THREE.Scene();
      scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7458, 1.8 * brightness));
      const sun = new THREE.DirectionalLight(0xfff6e6, 1.6 * brightness); sun.position.set(1, 2, 2); scene.add(sun);
      const holder = new THREE.Group();
      const copy = s.modelObj.clone(true);
      holder.add(copy);
      holder.rotation.order = 'YXZ';
      holder.rotation.set(s.rot[1] * Math.PI / 180, s.rot[0] * Math.PI / 180, s.rot[2] * Math.PI / 180);
      holder.scale.setScalar(1 / s.maxDim);
      scene.add(holder);
      const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
      let dist = 2.2, rx = 0.25, ry = 0, alive = true, fitted = false;
      const resize = () => {
        const w = box.clientWidth, h = box.clientHeight - 60;
        renderer.setSize(w, h, false); canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
        camera.aspect = w / h; camera.updateProjectionMatrix();
        // Start far enough back that the whole thing fits, even on a tall, narrow phone screen
        if (!fitted) { fitted = true; dist = 0.8 / Math.tan(17.5 * Math.PI / 180) / Math.min(1, camera.aspect); }
      };
      resize(); window.addEventListener('resize', resize);
      const tick = () => {
        if (!alive) return;
        camera.position.set(Math.sin(ry) * Math.cos(rx) * dist, Math.sin(rx) * dist, Math.cos(ry) * Math.cos(rx) * dist);
        camera.lookAt(0, 0, 0);
        renderer.render(scene, camera);
        requestAnimationFrame(tick);
      };
      tick();
      const pts = new Map(); let pinch = 0;
      canvas.style.touchAction = 'none';
      canvas.addEventListener('pointerdown', e => { try { canvas.setPointerCapture(e.pointerId); } catch (err) {} pts.set(e.pointerId, [e.clientX, e.clientY]); });
      canvas.addEventListener('pointermove', e => {
        const p = pts.get(e.pointerId); if (!p) return;
        const dx = e.clientX - p[0], dy = e.clientY - p[1];
        pts.set(e.pointerId, [e.clientX, e.clientY]);
        if (pts.size === 2) {
          const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
          if (pinch) dist = Math.max(0.6, Math.min(12, dist * pinch / d));
          pinch = d; return;
        }
        ry -= dx * 0.01; rx = Math.max(-1.4, Math.min(1.4, rx + dy * 0.01));
      });
      const up = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = 0; };
      canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
      canvas.addEventListener('wheel', e => { e.preventDefault(); dist = Math.max(0.6, Math.min(12, dist * (e.deltaY > 0 ? 1.1 : 0.9))); }, { passive: false });
      const onKey = e => {
        if (e.key === 'Escape') shut();
        else if (e.key === 'ArrowLeft') ry -= 0.15; else if (e.key === 'ArrowRight') ry += 0.15;
        else if (e.key === 'ArrowUp') rx = Math.min(1.4, rx + 0.15); else if (e.key === 'ArrowDown') rx = Math.max(-1.4, rx - 0.15);
      };
      const shut = () => {
        alive = false; renderer.dispose(); box.remove();
        window.removeEventListener('resize', resize); document.removeEventListener('keydown', onKey);
      };
      close.addEventListener('click', shut);
      document.addEventListener('keydown', onKey);
      close.focus();
    }

    // Words on a card in the room. Tap to read them full screen.
    function buildText(s) {
      s.el = el('div', 'spot spot-text');
      s.frame = el('div', 'spot-frame');
      s.labelEl = el('div', 'spot-cap');
      s.labelEl.textContent = s.label || '';
      s.labelEl.hidden = !s.label;
      s.body = el('div', 'spot-words');
      s.body.textContent = s.src;
      s.frame.append(s.labelEl, s.body);
      if (opts.editable) addEditHandles(s);
      else {
        s.frame.setAttribute('role', 'button');
        s.frame.tabIndex = 0;
        s.frame.setAttribute('aria-label', (s.label ? s.label + ': ' : '') + s.src);
        const open = () => openReader(s);
        s.frame.addEventListener('click', open);
        s.frame.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      }
      s.el.appendChild(s.frame);
      layerOf(s).appendChild(s.el);
    }

    // ---------------------------------------------------------- documents
    // A card in the room (with a first-page preview for Google files); tap to read it full screen
    const DOC_STYLE = { pdf: ['#b3261e', 'PDF'], word: ['#2b579a', 'Word'], slides: ['#c4501b', 'Slides'], sheet: ['#217346', 'Sheet'], doc: ['#5f6b66', 'Document'] };
    function buildDoc(s) {
      const kind = Media.docKind(s.src), view = Media.docViewer(s.src);
      const [colour, word] = DOC_STYLE[kind];
      s.el = el('div', 'spot spot-doc');
      s.frame = el('div', 'spot-frame');
      const card = el('div', 'doc-card');
      card.style.setProperty('--doc', colour);
      let title = s.label;
      if (!title) {
        const name = Media.expand(s.src).split(/[?#]/)[0].split('/').pop();
        title = /\.[a-z0-9]{2,5}$/i.test(name) ? decodeURIComponent(name) : word;
      }
      card.innerHTML = '<span class="doc-thumb" hidden></span>' +
        '<span class="doc-row"><span class="doc-ico" aria-hidden="true">' + DOC_SVG + '<b></b></span>' +
        '<span class="doc-txt"><span class="doc-title"></span><span class="doc-sub">Tap to open</span></span></span>';
      card.querySelector('.doc-ico b').textContent = kind === 'pdf' ? 'PDF' : word === 'Document' ? '' : word.slice(0, 1);
      if (kind === 'pdf') card.querySelector('.doc-ico b').classList.add('small');
      card.querySelector('.doc-title').textContent = title;
      // Google files: a picture of the first page (an ordinary picture, so no permission needed)
      const gid = (view.url.match(/\/(?:file|document|presentation|spreadsheets)\/d\/([\w-]{10,})/) || [])[1];
      if (gid) {
        const img = new Image();
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.onload = () => { const t = card.querySelector('.doc-thumb'); t.appendChild(img); t.hidden = false; };
        img.src = 'https://drive.google.com/thumbnail?id=' + gid + '&sz=w640';
      }
      s.labelEl = card.querySelector('.doc-title');
      s.docTitle = title;
      s.frame.appendChild(card);
      if (opts.editable) addEditHandles(s);
      else {
        card.setAttribute('role', 'button');
        card.tabIndex = 0;
        card.setAttribute('aria-label', 'Open ' + title + ' (' + word.toLowerCase() + ')');
        card.addEventListener('click', () => openDoc(s));
        card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDoc(s); } });
      }
      s.el.appendChild(s.frame);
      layerOf(s).appendChild(s.el);
    }

    // Full screen: the host's own viewer in a frame, or the built-in PDF reader. Always with a way out to a new tab.
    function openDoc(s) {
      if (s.dwell && !s.revealed && !opts.editable) return;
      const view = Media.docViewer(s.src);
      const box = el('div', 'doc-reader');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-label', s.docTitle || 'Document');
      box.innerHTML = '<div class="doc-bar"><span class="doc-bar-title"></span>' +
        '<span class="doc-zoom" hidden><button type="button" class="doc-btn" data-z="-1" aria-label="Zoom out">−</button>' +
        '<button type="button" class="doc-btn" data-z="1" aria-label="Zoom in">+</button></span>' +
        '<a class="doc-btn doc-out" target="_blank" rel="noopener noreferrer">Open in new tab ↗</a>' +
        '<button type="button" class="doc-btn doc-close" aria-label="Close">✕</button></div>' +
        '<div class="doc-body"><p class="doc-wait">Opening…</p></div>';
      box.querySelector('.doc-bar-title').textContent = s.docTitle || 'Document';
      const out = box.querySelector('.doc-out');
      if (/^https?:\/\//.test(view.open)) out.href = view.open; else out.remove();
      const body = box.querySelector('.doc-body');
      const prevFocus = document.activeElement;
      let alive = true;
      const shut = () => {
        alive = false; box.remove(); document.removeEventListener('keydown', onKey);
        if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true });
      };
      const onKey = e => { if (e.key === 'Escape') shut(); };
      box.querySelector('.doc-close').addEventListener('click', shut);
      document.addEventListener('keydown', onKey);
      document.body.appendChild(box);
      box.querySelector('.doc-close').focus();

      if (view.mode === 'frame') {
        const f = document.createElement('iframe');
        f.className = 'doc-frame';
        f.title = s.docTitle || 'Document';
        f.allow = 'fullscreen';
        f.referrerPolicy = 'no-referrer-when-downgrade';
        f.src = view.url;
        f.addEventListener('load', () => { const w = body.querySelector('.doc-wait'); if (w) w.remove(); });
        body.appendChild(f);
        // A frame can't say when the host refuses to show the file, so offer the way out if it's slow
        setTimeout(() => {
          const w = body.querySelector('.doc-wait');
          if (alive && w) w.textContent = 'Still opening… If nothing appears, use “Open in new tab”.';
        }, 6000);
      } else if (view.mode === 'pdf') {
        renderPdf(view.url, body, box, () => alive).catch(() => {
          if (!alive) return;
          body.innerHTML = '<p class="doc-wait">This PDF couldn’t be opened here. Try “Open in new tab”.</p>';
          opts.onError(s.index, 'This PDF couldn’t be opened. Check the link, or keep the PDF in your GitHub site or Dropbox.');
        });
      } else {
        body.innerHTML = '<p class="doc-wait">Nothing to show.</p>';
      }
    }

    // The built-in PDF reader (PDF.js, loaded only when a PDF is first opened)
    let pdfLib = null;
    function loadPdfLib() {
      if (!pdfLib) {
        const base = new URL('vendor/pdfjs/', document.baseURI).href;
        pdfLib = import(base + 'pdf.min.js').then(lib => {
          lib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
          return lib;
        });
      }
      return pdfLib;
    }
    async function renderPdf(url, body, box, isOpen) {
      const lib = await loadPdfLib();
      const pdf = await lib.getDocument({ url: url }).promise;
      body.innerHTML = '';
      body.classList.add('doc-pages');
      body.tabIndex = 0;                               // so keyboard users can scroll the pages
      body.setAttribute('role', 'region');
      body.setAttribute('aria-label', 'Document pages');
      const zoomBox = box.querySelector('.doc-zoom');
      zoomBox.hidden = false;
      let zoom = 1, drawing = 0;
      const draw = async () => {
        const run = ++drawing;
        const width = Math.min(body.clientWidth - 16, 1000) * zoom;
        body.innerHTML = '';
        for (let n = 1; n <= Math.min(pdf.numPages, 60); n++) {
          if (!isOpen() || run !== drawing) return;
          const page = await pdf.getPage(n);
          const base = page.getViewport({ scale: 1 });
          const scale = width / base.width, dpr = Math.min(2, window.devicePixelRatio || 1);
          const vp = page.getViewport({ scale: scale * dpr });
          const c = document.createElement('canvas');
          c.className = 'doc-page';
          c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
          c.style.width = Math.floor(vp.width / dpr) + 'px';
          c.setAttribute('role', 'img');
          c.setAttribute('aria-label', 'Page ' + n + ' of ' + pdf.numPages);
          body.appendChild(c);
          await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        }
        if (pdf.numPages > 60 && run === drawing) body.appendChild(el('p', 'doc-wait', 'Showing the first 60 pages. Use “Open in new tab” for the rest.'));
      };
      zoomBox.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
        zoom = Math.max(0.6, Math.min(3, zoom * (+b.dataset.z > 0 ? 1.25 : 0.8)));
        draw();
      }));
      await draw();
    }

    // A button that opens a web page in a new tab
    function buildLink(s) {
      s.el = el('div', 'spot spot-link');
      s.frame = el('div', 'spot-frame');
      const href = safeUrl(s.src);
      const a = el('a', 'spot-a');
      let text = s.label;
      if (!text) { try { text = new URL(href).hostname.replace(/^www\./, ''); } catch (e) { text = 'Open link'; } }
      a.innerHTML = '<span class="spot-a-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M22 14a8 8 0 0 1-8 8"/><path d="M18 11v-1a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1"/><path d="M10 9.5V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v10"/><path d="M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg></span><span class="spot-a-text"></span><span class="spot-a-out" aria-hidden="true">↗</span>';
      a.querySelector('.spot-a-text').textContent = text;
      if (href) { a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      else opts.onError(s.index, 'Link spots need a web address starting with https://');
      a.setAttribute('aria-label', text + ' (opens in a new tab)');
      a.draggable = false;
      s.labelEl = a.querySelector('.spot-a-text');
      s.frame.appendChild(a);
      if (opts.editable) { addEditHandles(s); a.addEventListener('click', e => e.preventDefault()); }
      else if (href) {
        // A tap opens the page straight away in a new tab. Phones otherwise treat a press on a link as "show me
        // this link" (a preview with the whole address, or a menu), which isn't what a tour button is for.
        // A drag that starts on the button looks around instead of opening it.
        let down = null;
        a.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
        a.addEventListener('contextmenu', e => e.preventDefault());
        a.addEventListener('click', e => {
          e.preventDefault();
          if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 10) return;
          const w = window.open(href, '_blank');
          if (w) { try { w.opener = null; } catch (er) { /* fine */ } }
          else location.href = href;                       // a browser that blocks new tabs: open it here instead
        });
      }
      s.el.appendChild(s.frame);
      layerOf(s).appendChild(s.el);
    }

    const DOC_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 2h8l5 5v15H6z"/><path d="M14 2v5h5"/></svg>';

    // A small dot that reveals (and starts) the spot once the crosshair has rested on it
    const DWELL_MS = 1500;
    function addDwell(s) {
      s.el.classList.add('dwell');
      s.dwellT = 0;
      const dot = el('button', 'spot-dwell',
        '<svg viewBox="0 0 44 44" aria-hidden="true"><circle class="dw-bg" cx="22" cy="22" r="18"/>' +
        '<circle class="dw-ring" cx="22" cy="22" r="18" pathLength="100"/></svg><span class="dw-core" aria-hidden="true"></span>');
      dot.setAttribute('aria-label', 'Show ' + (s.label || labelText(s) || 'this'));
      dot.addEventListener('click', e => { e.stopPropagation(); reveal(s, 'tap'); });   // tapping works too
      dot.addEventListener('pointerdown', e => { if (opts.editable) e.stopPropagation(); });
      s.dwellRing = dot.querySelector('.dw-ring');
      s.dwellDot = dot;
      if (s.behind && opts.backLayer) {
        // the spot itself can be masked, but its dot is a control: it goes in the top layer, following the spot
        s.dotEl = el('div', 'spot dwell spot-dotonly');
        s.dotEl.appendChild(dot);
        opts.layer.appendChild(s.dotEl);
      } else s.el.appendChild(dot);
    }
    function reveal(s, how) {
      if (s.revealed) return;
      unvanish(s);
      s.revealed = true;
      s.revealedBy = how || 'look';
      s.seen = s.revealedBy === 'look';
      s.awayT = 0;
      s.el.classList.add('revealed');
      if (s.dotEl) s.dotEl.classList.add('revealed');
      if (s.driveFrame && !s.driveFrame.dataset.on) { s.driveFrame.src = drivePlayerUrl(s); s.driveFrame.dataset.on = '1'; }
      if (!s.isStill) { s.userPaused = false; play(s); }
    }
    // Back behind its dot once the viewer has looked away from it (it can be brought back the same way)
    function conceal(s) {
      if (!s.revealed) return;
      s.revealed = false;
      s.el.classList.remove('revealed');
      if (s.dotEl) s.dotEl.classList.remove('revealed');
      s.dwellT = 0; s.awayT = 0;
      if (s.dwellRing) s.dwellRing.style.strokeDashoffset = '100';
      if (s.driveFrame && !opts.editable) { s.driveFrame.src = 'about:blank'; delete s.driveFrame.dataset.on; }   // the only way to stop Google's player
      if (s.playing || s.wantPlay) pause(s);
      s.userPaused = false;
    }
    // Is the crosshair on what the dot revealed? (with a little slack, so it doesn't flicker at the edges)
    function crosshairOn(s, x, y, w, h, angle, slack) {
      if (!s.inScene) return angle < 18;                       // a sound: near its marker
      if (s.quad) return insideQuad(s.quad, w / 2, h / 2, slack);
      if (s.isModel || s.isStacked) {
        return Math.abs(w / 2 - x) < (s.boxW || 40) / 2 + slack && Math.abs(h / 2 - y) < (s.boxH || 40) / 2 + slack;
      }
      const fw = s.yt ? authoredWidth(s) : frameWidth(s);    // a YouTube player grows while playing: use its set size
      const fh = s.frame && s.frame.offsetHeight && !s.yt ? s.frame.offsetHeight : fw / (s.aspect || 16 / 9);
      return Math.abs(w / 2 - x) < fw / 2 + slack && Math.abs(h / 2 - y) < fh / 2 + slack;
    }

    // Full-screen reading view for text spots
    function openReader(s) {
      const box = el('div', 'lightbox reader');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', s.label || 'Text');
      const card = el('div', 'reader-card');
      if (s.label) card.appendChild(el('h2', '', esc(s.label)));
      const p = el('p'); p.textContent = s.src; card.appendChild(p);
      const close = el('button', 'lightbox-close', '✕');
      close.setAttribute('aria-label', 'Close');
      box.append(card, close);
      const shut = () => { box.remove(); document.removeEventListener('keydown', onKey); };
      const onKey = e => { if (e.key === 'Escape') shut(); };
      box.addEventListener('click', shut);
      document.addEventListener('keydown', onKey);
      document.body.appendChild(box);
      close.focus();
    }

    // A speaker (or, for the author, a faint marker for a hidden spot)
    function buildMarker(s) {
      s.el = el('div', 'spot spot-audio' + (s.hidden ? ' ghost' : ''));
      const label = labelText(s) + (s.hidden ? ' (hidden)' : '');
      s.marker = el('button', 'spot-marker',
        '<span class="spot-dot" aria-hidden="true">' + (s.showsPicture ? '▶' : '🔊') + '</span><span class="spot-label"></span>');
      s.labelEl = s.marker.querySelector('.spot-label');
      s.labelEl.textContent = label;
      s.marker.setAttribute('aria-label', 'Play sound: ' + labelText(s));
      s.unmute = el('button', 'spot-unmute small', '🔇 Tap for sound');
      s.unmute.hidden = true;
      s.unmute.addEventListener('click', () => unmute(s));
      s.el.append(s.marker, s.unmute);
      if (opts.editable) makeDraggable(s, s.marker, () => toggle(s));
      else s.marker.addEventListener('click', () => toggle(s));
      layerOf(s).appendChild(s.el);
    }

    function destroy(s) {
      clearTimeout(s.check);
      try { if (s.player && s.player.destroy) s.player.destroy(); } catch (e) {}
      if (s.media) { s.media.pause(); s.media.removeAttribute('src'); s.media.load(); }
      if (s.el) s.el.remove();
      if (s.dotEl) s.dotEl.remove();
      if (s.ent) s.ent.parentNode && s.ent.parentNode.removeChild(s.ent);
      if (s.stkTex) { s.stkTex.dispose(); s.mesh.material.dispose(); s.mesh.geometry.dispose(); }
      dropPic3D(s);
      if (s.mediaHost && s.mediaHost.parentNode === opts.offscreen) s.mediaHost.remove();
      if (s.playing) { s.playing = false; activityChanged(); }
    }

    // Players are made straight away, so a YouTube video shows its own poster and play button
    function prepare(s) {
      if (s.isImage) return;
      if (s.yt) {
        const host = el('div');
        s.mediaHost.appendChild(host);
        loadYouTubeApi().then(YT => {
          if (!host.isConnected) return;
          s.player = new YT.Player(host, {
            width: '100%', height: '100%', videoId: s.yt.id,
            playerVars: Object.assign({ playsinline: 1, rel: 0, controls: 1, start: s.yt.start },
              s.loop ? { loop: 1, playlist: s.yt.id } : {}),
            events: {
              onReady: () => {
                s.ready = true;
                if (muted) s.player.mute();
                applyVolume(s);
                if (s.wantPlay) play(s);
              },
              onStateChange: e => {
                const on = e.data === YT.PlayerState.PLAYING || e.data === YT.PlayerState.BUFFERING;
                if (e.data === YT.PlayerState.ENDED) { s.userPaused = true; vanishNow(s); }
                if (on) s.userPaused = false;
                setPlaying(s, on);
              },
              onError: e => opts.onError(s.index, 'YouTube won’t play this: ' + (YT_ERRORS[e.data] || 'error ' + e.data) + '.')
            }
          });
        }).catch(err => opts.onError(s.index, err.message));
      } else {
        const m = document.createElement(s.isVideoFile && s.inScene ? 'video' : 'audio');
        m.preload = s.inScene ? 'metadata' : 'auto';
        m.setAttribute('playsinline', '');
        m.loop = !!s.loop;
        m.muted = muted;
        if (m.tagName === 'VIDEO') { m.controls = true; m.playsInline = true; }
        if (s.isStacked) { m.crossOrigin = 'anonymous'; m.preload = 'auto'; m.controls = false; }
        if (s.driveFile) loadDrive(s, m);
        else m.src = Media.resolveMediaUrl(s.src, s.isVideoFile ? 'video' : 'audio').url;
        m.addEventListener('play', () => setPlaying(s, true));
        m.addEventListener('pause', () => setPlaying(s, false));
        m.addEventListener('ended', () => { s.userPaused = true; setPlaying(s, false); vanishNow(s); });
        m.addEventListener('error', () => opts.onError(s.index, s.driveFile
          ? 'This file came from Google Drive but couldn’t be played. Check it’s an MP4 video or an MP3 sound.'
          : 'This file couldn’t be loaded. Check the link and that it’s shared as “Anyone with the link”.'), { once: true });
        s.mediaHost.appendChild(m);
        s.media = m;
        applyVolume(s);
        s.ready = !s.driveFile;                                   // a Drive file is ready once it has downloaded
      }
    }

    // A Google Drive sound or video: downloaded whole (with this website's key), then played from that copy.
    // A small label on the spot shows how far the download has got.
    function loadDrive(s, m) {
      const tag = s.el ? el('div', 'spot-dl') : null;
      if (tag) {
        tag.setAttribute('role', 'status');
        tag.textContent = 'Downloading…';
        s.el.appendChild(tag);
        s.el.classList.add('downloading');
      }
      const size = n => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
      const done = () => { if (tag) tag.remove(); if (s.el) s.el.classList.remove('downloading'); };
      Media.downloadDrive(s.src, (got, total) => {
        if (tag) tag.textContent = total ? 'Downloading ' + Math.min(99, Math.floor(got / total * 100)) + '%' : 'Downloading ' + size(got);
      }).then(r => {
        done();
        if (s.media !== m) return;                                // the spot was rebuilt meanwhile
        m.src = r.url;
        s.ready = true;
        if (s.wantPlay) play(s);
      }).catch(err => {
        done();
        if (s.media === m) opts.onError(s.index, err.message);
      });
    }

    // ---------------------------------------------------------- playing
    // A video that disappears when it ends, and comes back when it's played again
    function vanishNow(s) {
      if (!s.vanish) return;
      s.gone = true; s.goneAt = performance.now();
      if (s.el) s.el.classList.add('gone');                    // fades out over a second (style.css .spot.gone)
    }
    const FADE_MS = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1000;
    // a see-through video's picture is in the 3D scene: fade it out the same way (to faint, in the author's preview)
    const goneFade = s => !s.gone ? 1 : Math.max(opts.editable ? 0.35 : 0, 1 - (FADE_MS ? (performance.now() - s.goneAt) / FADE_MS : 1));
    function unvanish(s) {
      if (!s.gone) return;
      s.gone = false;
      if (s.el) s.el.classList.remove('gone');
    }
    function play(s) {
      s.playReq = (s.playReq || 0) + 1;                         // so the first-tap "unlock" knows a real play was asked for
      unvanish(s);
      expand(s, true);
      if (!s.ready) { s.wantPlay = true; return; }
      s.wantPlay = false;
      if (s.media) {
        s.media.play().catch(() => {
          if (!s.media) return;
          s.media.muted = true; s.media.play().catch(() => {}); needTap(s);
        });
        return;
      }
      s.player.playVideo();
      // Phones can block sound that doesn't start from a tap: fall back to muted, with a button for sound
      clearTimeout(s.check);
      s.check = setTimeout(() => {
        const st = s.player.getPlayerState && s.player.getPlayerState();
        if (st === 1 || st === 3 || s.userPaused || (s.play === 'look' && !s.lookStarted)) return;
        s.player.mute(); s.player.playVideo(); needTap(s);
      }, 1800);
    }
    function pause(s) {
      s.wantPlay = false;
      clearTimeout(s.check);
      if (s.media) s.media.pause();
      else if (s.player && s.ready) s.player.pauseVideo();
    }
    function toggle(s) {
      if (s.playing || s.wantPlay) { s.userPaused = true; pause(s); }
      else { s.userPaused = false; play(s); }
    }
    function needTap(s) {
      if (muted) return;
      if (s.unmute) s.unmute.hidden = false;
      if (!s.el) opts.onNeedTap('Tap the screen to turn on the sound', () => unmute(s));
    }
    function unmute(s) {
      if (s.unmute) s.unmute.hidden = true;
      if (s.media) { s.media.muted = muted; s.media.play().catch(() => {}); }
      else if (s.player) { if (!muted) s.player.unMute(); s.player.playVideo(); }
    }
    function setPlaying(s, on) {
      if (s.playing === on) return;
      s.playing = on;
      if (s.el) s.el.classList.toggle('playing', on);
      if (s.testBtn) s.testBtn.textContent = on ? '❚❚ Pause' : '▶ Test';
      if (on) { clearTimeout(s.collapseT); expand(s, true); }
      else if (s.poster) {                                      // shrink back to the poster a moment after stopping
        clearTimeout(s.collapseT);
        s.collapseT = setTimeout(() => { if (!s.playing && !s.wantPlay) expand(s, false); }, 1500);
      }
      activityChanged();
    }
    function activityChanged() {
      spots.forEach(applyVolume);
      opts.onActivity(spots.filter(x => x.playing && x.showsPicture).length);
    }
    // Each sound or video plays at its own volume (0–100, set by the author); nothing is turned down automatically
    function applyVolume(s) {
      const v = (s.vol == null ? 100 : s.vol) / 100;
      if (s.media) {
        s.media.volume = v;
        // iPhones and iPads ignore a video's own volume: there it goes through the browser's sound mixer instead
        if (v < 1 && !volumeWorks()) gainFor(s);
        if (s.gain) s.gain.gain.value = v;
      } else if (s.player && s.ready && s.player.setVolume) s.player.setVolume(Math.round(v * 100));
    }
    let volOk = null, actx = null;
    function volumeWorks() {
      if (volOk === null) { const a = document.createElement('audio'); a.volume = 0.5; volOk = Math.abs(a.volume - 0.5) < 0.01; }
      return volOk;
    }
    // Only for files this page may read (its own site, or a downloaded copy): any other would go silent this way
    function gainFor(s) {
      if (s.gain || !actx || actx.state !== 'running') return;
      const src = s.media.currentSrc || s.media.src || '';
      let same = /^blob:/.test(src);
      try { same = same || new URL(src, location.href).origin === location.origin; } catch (e) {}
      if (!same) return;
      try {
        const node = actx.createMediaElementSource(s.media);
        s.gain = actx.createGain();
        node.connect(s.gain).connect(actx.destination);
      } catch (e) { /* leave it at full volume */ }
    }
    // Called from the first tap (the only time iPhones let a page start its sound mixer)
    function startMixer() {
      if (volumeWorks() || actx) return;
      try { actx = new (window.AudioContext || window.webkitAudioContext)(); actx.resume().then(() => spots.forEach(applyVolume)).catch(() => {}); } catch (e) {}
    }

    // ---------------------------------------------------------- screen geometry
    function pxPerDegree() {
      const camera = opts.sceneEl.camera;
      const own = opts.pxPerDegree && opts.pxPerDegree();       // the author's preview window, if it has one
      if (own) return own;
      return opts.sceneEl.canvas.clientHeight / ((camera && camera.fov) || 75);
    }
    // The size the author chose (a YouTube spot's poster size)
    // Width in degrees of the view: a floating spot's comes from its share of the screen
    const degW = s => s.float ? (s.fP || 0) / pxPerDegree() : s.w;
    function authoredWidth(s) {
      return Math.max(s.isImage ? 24 : 60, degW(s) * pxPerDegree());
    }
    // The size it's shown at right now: a playing YouTube video never goes below YouTube's minimum
    function frameWidth(s) {
      if (s.yt) return s.expanded ? Math.max(YT_MIN_PX, degW(s) * pxPerDegree()) : authoredWidth(s);
      if (s.isText || s.isLink || s.isDoc) return Math.max(60, degW(s) * pxPerDegree());
      if (s.isModel || s.isStacked) return s.boxW || 40;
      return Math.max(s.isImage ? 4 : s.drivePlayer ? 240 : 120, degW(s) * pxPerDegree());
    }
    // Screen point → direction in the room
    function directionAt(sx, sy) {
      const camera = opts.sceneEl.camera, c = opts.sceneEl.canvas;
      const r = c.getBoundingClientRect();
      const v = new THREE.Vector3(((sx - r.left) / r.width) * 2 - 1, -((sy - r.top) / r.height) * 2 + 1, 0.5).unproject(camera);
      const origin = new THREE.Vector3(); camera.getWorldPosition(origin);
      return v.sub(origin).normalize();
    }

    // ---------------------------------------------------------- pinned corners
    const _r = new THREE.Vector3(), _u = new THREE.Vector3(), _cd = new THREE.Vector3();
    const PIN_W = 400;                 // pinned spots are laid out at this width, then warped onto their corners
    const wrap180 = a => ((a % 360) + 540) % 360 - 180;

    // The flat, upright rectangle a spot fills now, as corner offsets in degrees (the starting point for pinning)
    function rectPin(s) {
      const aspect = (s.isText || s.isLink || s.isDoc) && s.frame && s.frame.offsetHeight
        ? s.frame.offsetWidth / s.frame.offsetHeight : s.aspect || 16 / 9;
      const c = anglesFrom(s.dir);
      const hh = s.w / aspect / 2;
      const hw = s.w / 2 / Math.max(0.2, Math.cos(c.pitch * Math.PI / 180));
      return [[hw, hh], [-hw, hh], [-hw, -hh], [hw, -hh]];
    }
    // The CSS transform that maps a W×H box onto four screen points (a projective "corner pin")
    function quadMatrix(W, H, p) {
      const [x0, y0] = p[0], [x1, y1] = p[1], [x2, y2] = p[2], [x3, y3] = p[3];
      const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
      const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
      const den = dx1 * dy2 - dx2 * dy1 || 1e-9;
      const g = (dx3 * dy2 - dx2 * dy3) / den, hh = (dx1 * dy3 - dx3 * dy1) / den;
      const a = x1 - x0 + g * x1, b = x3 - x0 + hh * x3, c = x0;
      const d = y1 - y0 + g * y1, e = y3 - y0 + hh * y3, f = y0;
      const m = [a / W, d / W, 0, g / W, b / H, e / H, 0, hh / H, 0, 0, 1, 0, c, f, 0, 1];
      return 'matrix3d(' + m.map(v => +v.toFixed(8)).join(',') + ')';
    }
    function insideQuad(q, px, py, grow) {
      const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
      const pts = q.map(([x, y]) => {
        const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1;
        return [x + dx / l * grow, y + dy / l * grow];
      });
      let sign = 0;
      for (let i = 0; i < 4; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % 4];
        const cr = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
        if (cr !== 0) { if (sign && Math.sign(cr) !== sign) return false; sign = Math.sign(cr); }
      }
      return true;
    }
    // Author: switch a spot between a flat rectangle and four movable corners
    function pinSpot(i, on) {
      const s = spots.find(x => x.index === i);
      if (!s || !s.frame) return;
      s.pin = on ? (s.pin || rectPin(s)) : null;
      s.lastW = null;
      reportEdit(s);
    }
    function reportEdit(s) {
      if (s.float) {                         // floating: across / down the screen (0–100), and size as % of it
        opts.onEdit(s.index, { yaw: Math.round(s.yaw), pitch: Math.round(s.pitch), w: roundW(s.w), pin: null, z: s.z || 0,
          rot: s.isModel ? s.rot.map(n => Math.round(n)) : undefined });
        return;
      }
      const a = anglesFrom(s.dir);
      s.yaw = a.yaw; s.pitch = a.pitch;
      opts.onEdit(s.index, { yaw: Math.round(a.yaw), pitch: Math.round(a.pitch), w: roundW(s.w), z: s.z || 0,
        pin: s.pin ? s.pin.map(c => c.map(n => Math.round(n))) : null,
        rot: s.isModel ? s.rot.map(n => Math.round(n)) : undefined });
    }

    // ---------------------------------------------------------- floating on the screen
    // A floating spot keeps its place on the screen however the viewer turns. Its across / down (0–100) places it
    // between the screen's edges (0 = against the left or top, 100 = against the right or bottom), so it never hangs
    // off the screen, and its size is a share of the screen's shorter side, so it suits phones and big screens alike.
    // (In the author's preview the "screen" is the phone-sized window, when there is one.)
    const FLOAT_M = 10;                                            // a little room from the edges, in pixels
    function viewRect(w, h) { return (opts.viewRect && opts.viewRect()) || { x: 0, y: 0, w, h }; }
    function floatAspect(s) {
      if (s.isStacked) return s.vAspect || 16 / 9;
      if ((s.isText || s.isLink || s.isDoc) && s.frame && s.frame.offsetHeight) return s.frame.offsetWidth / s.frame.offsetHeight;
      return s.aspect || 16 / 9;
    }
    function floatLayout(s, w, h) {
      const r = viewRect(w, h), short = Math.min(r.w, r.h), asp = floatAspect(s);
      let P = s.frame || s.isModel || s.isStacked ? s.w / 100 * short : 48;           // sounds: just their marker
      P = Math.max(24, Math.min(P, r.w - 2 * FLOAT_M, (r.h - 2 * FLOAT_M) * asp));    // always fits on the screen
      const H = P / asp;
      s.fP = P;
      s.fCx = r.x + FLOAT_M + P / 2 + Math.max(0, Math.min(100, s.yaw)) / 100 * Math.max(0, r.w - 2 * FLOAT_M - P);
      s.fCy = r.y + FLOAT_M + H / 2 + Math.max(0, Math.min(100, s.pitch)) / 100 * Math.max(0, r.h - 2 * FLOAT_M - H);
    }
    // The author dragged it: work out across / down from where its centre now is
    function floatMoveTo(s, clientX, clientY) {
      const c = opts.sceneEl.canvas.getBoundingClientRect(), w = c.width, h = c.height;
      const r = viewRect(w, h), P = s.fP || 48, H = P / floatAspect(s);
      const px = clientX - c.left, py = clientY - c.top;
      const fx = (px - r.x - FLOAT_M - P / 2) / Math.max(1, r.w - 2 * FLOAT_M - P), fy = (py - r.y - FLOAT_M - H / 2) / Math.max(1, r.h - 2 * FLOAT_M - H);
      s.yaw = Math.max(0, Math.min(100, fx * 100)); s.pitch = Math.max(0, Math.min(100, fy * 100));
    }
    // 3D models and see-through videos that float: placed in front of the camera, square on to the screen
    const _fv = new THREE.Vector3(), _fq = new THREE.Quaternion();
    function floatMesh(s, camera, w, h) {
      const D = distOf(s);
      const halfH = D * Math.tan(camera.fov * Math.PI / 360), halfW = halfH * (w / h);
      _fv.set((s.fCx / w * 2 - 1) * halfW, (1 - s.fCy / h * 2) * halfH, -D).applyMatrix4(camera.matrixWorld);
      camera.getWorldQuaternion(_fq);
      return { pos: _fv, quat: _fq, size: s.fP * 2 * halfH / h };   // size: the spot's width, in the scene's units
    }

    // ---------------------------------------------------------- appearing after a delay
    // A spot with a delay stays out of sight until that many seconds after the viewer starts, then fades in
    // (and if it plays "as soon as it opens", it starts then). The author's preview always shows it.
    let startedAt = 0;
    const waiting = s => s.delay > 0 && !opts.editable && !s.appeared;
    function appear(s) {
      s.appeared = true; s.appearAt = performance.now();
      if (s.ent && s.ent.object3D) s.ent.object3D.visible = true;
      if (s.el) { s.el.classList.remove('waiting'); s.el.classList.add('appear'); }
      if (s.dotEl) s.dotEl.classList.remove('waiting');
      if (s.play === 'start' && !s.dwell) play(s);
    }

    // ---------------------------------------------------------- every frame (after A-Frame draws)
    function update() {
      const camera = opts.sceneEl.camera;
      if (!camera || !spots.length) return;
      orderDepths();
      pics3D();
      if (opts.editable) { if (++orderTick % 8 === 0) showOrder(); else placeOrder(); }
      camera.getWorldDirection(fwd);
      const canvas = opts.sceneEl.canvas;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const ppd = pxPerDegree();
      const now = performance.now(), dt = Math.min(100, now - (lastTick || now));
      lastTick = now;
      // floor plans: which way the viewer faces (yaw, left +), and how many degrees across they can see
      const viewYaw = Math.atan2(-fwd.x, -fwd.z) * 180 / Math.PI;
      const vr = viewRect(w, h), viewFov = vr.w / ppd;
      // the centre of the screen on part of the front layer: spots behind it can't be "looked at" there
      const centreHidden = !!(opts.frontAt && opts.frontAt(w / 2, h / 2));

      spots.forEach(s => {
        // the stats panel (viewer.js, &stats=1) can hide kinds of spot, to see which slows things down
        if (debugHide[s.kind] || (debugHide.image && (s.isText || s.isLink || s.isDoc))) {
          if (s.el) s.el.style.visibility = 'hidden';
          if (s.dotEl) s.dotEl.style.visibility = 'hidden';
          if (s.isModel && s.ent && s.ent.object3D) s.ent.object3D.visible = false;   // (put back every frame when shown)
          if (s.mesh) s.mesh.visible = false;
          return;
        }
        // waiting for its delay: out of sight (and not playing) until its time comes
        if (waiting(s)) {
          if (started && now - startedAt >= s.delay * 1000) appear(s);
          else {
            if (s.el) { s.el.classList.add('waiting'); s.el.style.visibility = 'hidden'; }      // hidden from keyboards too
            if (s.dotEl) { s.dotEl.classList.add('waiting'); s.dotEl.style.visibility = 'hidden'; }
            if (s.ent && s.ent.object3D) s.ent.object3D.visible = false;
            return;
          }
        }
        if (s.float) floatLayout(s, w, h);
        if (s.planEl) updatePlan(s, viewYaw, viewFov);
        const angle = s.float ? 0 : fwd.angleTo(s.dir) * 180 / Math.PI;
        let x = 0, y = 0, onScreen = s.float || angle < 85;
        if (s.float) { x = s.fCx; y = s.fCy; }
        else if (onScreen) {
          tmp.copy(s.dir).multiplyScalar(50).project(camera);
          x = (tmp.x + 1) / 2 * w; y = (1 - tmp.y) / 2 * h;
        }

        if (s.isModel && s.ent && s.ent.object3D) {
          placeModel(s, camera, w, h, dt);
          if (s.offView) onScreen = false;       // its box would be distorted out of all proportion: don't show it
        }
        if (s.isStacked && s.mesh) {
          placeStacked(s, camera, w, h);
          if (s.offView) onScreen = false;
        }

        // A dot waiting to be looked at: fill its ring while the crosshair rests on it
        if (s.dwell && !s.revealed) {
          if (started && onScreen && !s.dragging) {
            const near = Math.hypot(w / 2 - x, h / 2 - y) < 30 && !(s.behind && centreHidden);
            s.dwellT = near ? s.dwellT + dt : Math.max(0, s.dwellT - dt * 2);
            if (s.dwellRing) s.dwellRing.style.strokeDashoffset = String(100 - Math.min(100, s.dwellT / DWELL_MS * 100));
            if (s.dwellT >= DWELL_MS) reveal(s, 'look');
          }
        }
        // Revealed: hide it again once the crosshair has moved off it for a moment. (Revealed by a tap and not
        // looked at yet? Then it stays until it's turned out of view.)
        else if (s.dwell && s.revealed && started && !s.dragging) {
          const on = onScreen && crosshairOn(s, x, y, w, h, angle, 24) && !(s.behind && centreHidden);
          if (on) s.seen = true;
          const away = s.seen ? !on : !onScreen || x < 0 || x > w || y < 0 || y > h;
          s.awayT = away ? (s.awayT || 0) + dt : 0;
          if (s.awayT > 700) conceal(s);
        }
        // "Plays when looked at": while the centre of the screen (the crosshair) is on it
        else if (started && s.play === 'look' && !s.dragging) {
          let on, off;
          if (s.inScene && onScreen && s.quad) {                    // pinned: the crosshair inside its four corners
            on = insideQuad(s.quad, w / 2, h / 2, 0);
            off = !insideQuad(s.quad, w / 2, h / 2, 6);
          } else if (s.inScene && onScreen) {
            // Plays while the crosshair is on the spot as the author sized it, and pauses when it leaves that area.
            // (A YouTube player grows bigger than that while it plays, so its bigger size doesn't count.)
            const aw = s.yt ? authoredWidth(s) : frameWidth(s);
            const dx = Math.abs(w / 2 - x), dy = Math.abs(h / 2 - y), slack = Math.max(8, aw * 0.08);
            on = dx < aw / 2 && dy < aw / s.aspect / 2;
            off = dx > aw / 2 + slack || dy > aw / s.aspect / 2 + slack;   // a little slack stops flickering at the edge
          } else if (s.inScene) {
            on = false; off = true;
          } else {
            on = angle < 12; off = angle > 18;                      // sounds: about the size of their marker
          }
          if (s.behind && centreHidden) { on = false; off = true; }
          if (s.isImage || s.isModel) {                                        // pictures fade in while looked at
            if (on) s.el && s.el.classList.add('shown');
            else if (off) s.el && s.el.classList.remove('shown');
          } else if (on && !s.playing && !s.wantPlay && !s.userPaused) { s.lookStarted = true; play(s); }
          else if (off) {
            if (s.playing || s.wantPlay) pause(s);              // however it was started
            s.lookStarted = false; s.userPaused = false;
          }
        }

        if (!s.el) return;
        if (s.dotEl) {
          s.dotEl.style.visibility = onScreen ? 'visible' : 'hidden';
          if (onScreen) s.dotEl.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
        }
        if (!onScreen) { s.el.style.visibility = 'hidden'; return; }
        s.el.style.visibility = 'visible';
        s.el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
        const pinned = s.frame && s.pin && !(s.yt && s.expanded);   // a playing YouTube video goes flat
        s.el.classList.toggle('pinned', !!pinned);
        if (pinned) {
          // Project the four corners and warp the spot onto them
          const c = anglesFrom(s.dir), q = [];
          for (const [dy, dp] of s.pin) {
            const cd = dirFrom(c.yaw + dy, c.pitch + dp);
            if (fwd.dot(cd) < 0.12) { s.el.style.visibility = 'hidden'; s.quad = null; return; }
            tmp.copy(cd).multiplyScalar(50).project(camera);
            q.push([(tmp.x + 1) / 2 * w, (1 - tmp.y) / 2 * h]);
          }
          s.quad = q;
          if (s.lastW !== 'pin') {
            s.frame.style.width = PIN_W + 'px';
            if (s.isText) s.frame.style.fontSize = (PIN_W * 0.075) + 'px';
            if (s.isLink || s.isDoc) s.frame.style.fontSize = (PIN_W * (s.isDoc ? 0.075 : 0.09)) + 'px';
            s.lastW = 'pin';
            s.pinH = 0;
          }
          // Its height decides how it's warped onto its corners, so measure it again whenever its shape can have changed:
          // a picture is only its real shape once it has loaded (measuring it before then stretched tall pictures)
          if (!s.pinH || s.pinAspect !== s.aspect || s.pinText !== s.frame.textContent.length) {
            s.pinH = s.frame.offsetHeight || PIN_W * 9 / 16;
            s.pinAspect = s.aspect; s.pinText = s.frame.textContent.length;
          }
          s.frame.style.transform = quadMatrix(PIN_W, s.pinH, q.map(([px, py]) => [px - x, py - y]));
          if (opts.editable) {          // keep the author's corner tags a usable size however small the warp makes them
            const qw = (Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) + Math.hypot(q[2][0] - q[3][0], q[2][1] - q[3][1])) / 2;
            s.frame.style.setProperty('--hs', Math.min(80, 18 * PIN_W / Math.max(20, qw)).toFixed(1) + 'px');
          }
          return;
        }
        s.quad = null;
        const card = s.frame && !s.float && !s.yt && !s.drivePlayer && !s.isModel && !s.isStacked;   // a flat card in the room
        s.el.classList.toggle('card3d', !!card);
        if (!card && s.frame && s.frame.style.transform) s.frame.style.transform = '';
        if (s.frame) {
          const fw = Math.round(frameWidth(s));
          if (fw !== s.lastW) {
            s.frame.style.width = fw + 'px';
            s.lastW = fw;
            s.cardH = 0;
            if (s.isText) s.frame.style.fontSize = Math.max(9, Math.min(40, fw * 0.075)).toFixed(1) + 'px';
            if (s.isLink || s.isDoc) s.frame.style.fontSize = Math.max(9, Math.min(36, fw * (s.isDoc ? 0.075 : 0.09))).toFixed(1) + 'px';
            if (s.driveFrame) s.driveFrame.style.transform = 'scale(' + (fw / s.driveSize[0]).toFixed(4) + ')';
          }
          if (card) {
            // its four corners, on a flat card facing the viewer (kept level), projected like the photo
            // (measured only when its width or shape changes: measuring every frame would slow phones down)
            if (!s.cardH || s.cardAspect !== s.aspect || s.cardText !== s.frame.textContent.length) {
              s.cardH = s.frame.offsetHeight; s.cardAspect = s.aspect; s.cardText = s.frame.textContent.length;
            }
            const fh = s.cardH || fw / (s.aspect || 1.78);
            const hw = (fw / ppd / 2) / FLAT_K, hh = hw * fh / fw;
            _r.set(-s.dir.z, 0, s.dir.x);
            if (_r.lengthSq() < 1e-8) _r.set(1, 0, 0); else _r.normalize();
            _u.crossVectors(_r, s.dir);
            const q = [];
            for (const [a, b] of [[-1, 1], [1, 1], [1, -1], [-1, -1]]) {
              const cd = _cd.copy(s.dir).addScaledVector(_r, a * hw).addScaledVector(_u, b * hh).normalize();
              if (fwd.dot(cd) < 0.12) { s.el.style.visibility = 'hidden'; return; }
              tmp.copy(cd).multiplyScalar(50).project(camera);
              q.push([(tmp.x + 1) / 2 * w, (1 - tmp.y) / 2 * h]);
            }
            s.quad = q;
            s.frame.style.transform = quadMatrix(fw, fh, q.map(([px, py]) => [px - x, py - y]));
          }
          if (s.isModel || s.isStacked) {
            s.frame.style.height = Math.round(s.boxH || 40) + 'px';
            // centred on what's seen, which can sit off the spot's own point
            s.frame.style.left = (s.boxCx != null ? s.boxCx - x : 0).toFixed(1) + 'px';
            s.frame.style.top = (s.boxCy != null ? s.boxCy - y : 0).toFixed(1) + 'px';
          }
        }
      });
    }

    // ---------------------------------------------------------- Builds itself (Tinkercad OBJ zips, 7 Dec)
    // The parts start apart and come together (or the other way, or both) when the model first shows: when the tour
    // starts, after its delay, when its dot is found, or each time it's looked at. In the author's preview the model
    // stays together (so it can be placed) unless "Try it" asked for a run (testBuild).
    const BUILD_REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const _bz = new THREE.Vector3(0, 0, 1), _bq = new THREE.Quaternion();
    const BUILD_MOVES = {                       // each returns [offset, turn] for a part at t (0 together, 1 apart); g = a layer's lift
      mixed: (p, t, g) => [p.flat.clone().multiplyScalar(t * 0.6).add(new THREE.Vector3(0, 0, p.layer * g * t))],
      radial: (p, t) => [p.radial.clone().multiplyScalar(t * 1.1)],
      vertical: (p, t, g) => [new THREE.Vector3(0, 0, p.layer * g * t)],
      along: (p, t) => [p.along.clone().multiplyScalar(t * 1.2)],
      across: (p, t, g, size) => [p.across.clone().multiplyScalar(t * 2.2).add(new THREE.Vector3(0, 0, p.layer * size * 0.06 * t))],
      spiral: (p, t, g) => {
        const h = p.flat.clone().multiplyScalar(1 + 0.7 * t).applyAxisAngle(_bz, t * Math.PI * 0.6);
        return [h.sub(p.flat).add(new THREE.Vector3(0, 0, p.layer * g * t)), new THREE.Quaternion().setFromAxisAngle(_bz, t * Math.PI * 0.6)];
      },
      tumble: (p, t, g) => [p.radial.clone().multiplyScalar(t * 0.9).add(new THREE.Vector3(0, 0, (p.layer + 1) * g * 0.6 * t)),
        new THREE.Quaternion().setFromAxisAngle(p.spinAxis, p.spinAmt * t)],
      sky: (p, t, g, size) => [new THREE.Vector3(0, 0, size * 1.1 * t)]
    };
    const BUILD_HOLD = 0.4, BUILD_PAUSE = 0.8, BUILD_GAP = 1.2;   // seconds: before it starts, between apart and together, between repeats
    function buildLength(B) { return BUILD_HOLD + B.secs + (B.dir === 'both' ? BUILD_PAUSE + B.secs : 0); }
    function stepBuild(s, visible) {
      const B = s.build;
      let v = 0;                                                       // 0 = together, 1 = apart
      if (B) {
        const live = opts.editable ? !!s.buildTest : visible && started && !waiting(s);
        if (!live) {
          s.buildT0 = 0;
          v = opts.editable ? 0 : B.dir === 'in' ? 1 : 0;
        } else if (BUILD_REDUCED) {
          v = B.dir === 'out' ? 1 : 0;                                // no movement: just how it ends
        } else {
          const now = performance.now();
          if (!s.buildT0) s.buildT0 = now;
          let t = (now - s.buildT0) / 1000;
          const len = buildLength(B), c = x => Math.min(1, Math.max(0, x));
          if (B.repeat && !opts.editable) t %= len + BUILD_GAP;
          else if (opts.editable && t > len + 1) { s.buildTest = 0; s.buildT0 = 0; }
          if (B.dir === 'in') v = 1 - c((t - BUILD_HOLD) / B.secs);
          else if (B.dir === 'out') v = c((t - BUILD_HOLD) / B.secs);
          else v = t < BUILD_HOLD + B.secs + BUILD_PAUSE ? c((t - BUILD_HOLD) / B.secs) : 1 - c((t - BUILD_HOLD - B.secs - BUILD_PAUSE) / B.secs);
        }
      }
      const key = v + '|' + (B ? B.style + B.order + B.dist + B.fade : '');
      if (s.buildKey === key) return;                                // nothing has moved
      s.buildKey = key;
      const order = B ? B.order : 'all', span = order === 'layer' ? 0.4 : order === 'seq' ? 0.8 : 0;
      const move = BUILD_MOVES[B ? B.style : 'sky'] || BUILD_MOVES.sky, size = s.partSize || 1, dist = B ? B.dist : 1;
      s.parts.forEach(p => {
        const k0 = order === 'layer' ? 1 - p.order : order === 'seq' ? p.seq : 0;
        const k = Math.min(1, Math.max(0, (v - k0 * span) / (1 - span)));
        const t = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;   // ease in and out
        const [off, turn] = t ? move(p, t, size * 0.16, size) : [null, null];
        p.mesh.position.copy(p.c);
        if (off) p.mesh.position.add(off.multiplyScalar(dist));
        p.mesh.quaternion.copy(turn || _bq);
        const a = B && B.fade ? 1 - t : 1;                           // fades as it travels; gone once it's fully away
        if (p.mat.transparent !== a < 1) { p.mat.transparent = a < 1; p.mat.needsUpdate = true; }
        p.mat.opacity = a;
        p.mesh.visible = a > 0.01;
      });
    }
    // The author's preview: play the build once ("▶ Try it" on the card)
    function testBuild(i) {
      const s = spots.find(x => x.index === i);
      if (s && s.parts && s.build) { s.buildTest = 1; s.buildT0 = 0; }
    }

    // Put a model in its place, size and turn it, and work out the box it covers on screen
    const _c = new THREE.Vector3(), _d = new THREE.Vector3(), _q = [];
    function placeModel(s, camera, w, h, dt) {
      const o = s.ent.object3D;
      let size;
      if (s.float) {                                                 // floating: in front of the camera, square on
        camera.updateMatrixWorld();
        const f = floatMesh(s, camera, w, h);
        o.position.copy(f.pos); o.quaternion.copy(f.quat); size = f.size;
      } else {
        o.position.copy(s.dir).multiplyScalar(distOf(s));
        o.lookAt(0, o.position.y, 0);                                // face the viewer, staying upright
        size = 2 * distOf(s) * Math.tan((s.w * Math.PI / 180) / 2);
      }
      if (s.spin && !s.dragging) s.rot[0] = (s.rot[0] + dt * 0.02) % 360;   // about 20° a second
      s.turn.object3D.rotation.set(s.rot[1] * Math.PI / 180, s.rot[0] * Math.PI / 180, s.rot[2] * Math.PI / 180, 'YXZ');
      if (s.maxDim) s.fit.object3D.scale.setScalar(size / s.maxDim);
      // hidden until its dot is looked at; or only while looked at
      const show = !(s.dwell && !s.revealed && !opts.editable) && !(s.play === 'look' && !opts.editable && !s.el.classList.contains('shown'));
      o.visible = show && !!s.maxDim;
      if (s.parts) stepBuild(s, o.visible);
      if (!s.localBox) { s.boxW = 0; return; }
      // screen box: project the corners of its (turned, scaled) bounding box
      s.fit.object3D.updateMatrixWorld(true);
      camera.updateMatrixWorld();
      const m = s.fit.object3D.matrixWorld, b = s.localBox;      // the box is in the holder's space
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, off = false;
      for (let i = 0; i < 8; i++) {
        _c.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(m);
        // Corners level with or behind the viewer project to nonsense (huge or flipped): treat it as out of view
        _d.copy(_c).applyMatrix4(camera.matrixWorldInverse);
        if (_d.z > -0.5) off = true;
        _c.project(camera);
        if (Math.abs(_c.x) > 3 || Math.abs(_c.y) > 3) off = true;  // well beyond the screen's edges
        const px = (_c.x + 1) / 2 * w, py = (1 - _c.y) / 2 * h;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
      s.offView = off;
      if (off) return;
      if (s.hull) {                                               // the model's own points: a box that hugs it
        x0 = y0 = 1e9; x1 = y1 = -1e9;
        const H = s.hull;
        for (let i = 0; i < H.length; i += 3) {
          _c.set(H[i], H[i + 1], H[i + 2]).applyMatrix4(m).project(camera);
          const px = (_c.x + 1) / 2 * w, py = (1 - _c.y) / 2 * h;
          if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
        }
      }
      setBox(s, x0, y0, x1, y1, 30);
    }
    // The outline's size, and its centre on screen (it's drawn around what's seen, which isn't always centred on
    // the spot's own point)
    function setBox(s, x0, y0, x1, y1, min) {
      s.boxW = Math.max(min, x1 - x0); s.boxH = Math.max(min, y1 - y0);
      s.boxCx = (x0 + x1) / 2; s.boxCy = (y0 + y1) / 2;
      s.aspect = s.boxW / s.boxH;
    }

    // ---------------------------------------------------------- see-through ("stencil") videos
    // The file is an ordinary MP4 twice as tall as the picture: the picture (on black) on top, and a black-and-white
    // stencil underneath (white = solid, black = see-through, grey = partly). Every phone can play an MP4, and here
    // the two halves are combined as it's drawn, so the room shows through. Made with videomaker.html.
    const STACK_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
    // A WebM with its own transparency is drawn the same way, using its own see-through-ness (alphaMode 1).
    const STACK_FRAG = 'uniform sampler2D map; uniform float opacity, alphaMode; varying vec2 vUv;' +
      'void main() {' +
      '  if (alphaMode > 0.5) { vec4 t = texture2D(map, vUv); gl_FragColor = t * opacity; return; }' +   // premultiplied when loaded
      '  vec3 c = texture2D(map, vec2(vUv.x, 0.5 + vUv.y * 0.5)).rgb;' +      // top half: the picture, on black
      '  float a = texture2D(map, vec2(vUv.x, vUv.y * 0.5)).g * opacity;' +    // bottom half: the stencil
      '  gl_FragColor = vec4(c * opacity, a);' +                             // already "on black", so premultiplied
      '}';
    function buildStacked(s) {
      s.ent = document.createElement('a-entity');
      opts.sceneEl.appendChild(s.ent);
      const mat = new THREE.ShaderMaterial({
        uniforms: { map: { value: null }, opacity: { value: 1 }, alphaMode: { value: s.ownAlpha ? 1 : 0 } },
        vertexShader: STACK_VERT, fragmentShader: STACK_FRAG,
        transparent: true, premultipliedAlpha: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide
      });
      s.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      s.mesh.visible = false;
      const add = () => s.ent.setObject3D('mesh', s.mesh);
      if (s.ent.hasLoaded) add(); else s.ent.addEventListener('loaded', add, { once: true });

      // The see-through box that follows it on screen: for tapping, a play button, and the author's handles
      s.el = el('div', 'spot spot-stacked');
      s.frame = el('div', 'spot-frame');
      s.labelEl = el('div', 'spot-cap');
      s.labelEl.textContent = s.label || '';
      s.labelEl.hidden = !s.label;
      const btn = el('span', 'stk-play', '<span aria-hidden="true">▶</span>');
      s.unmute = el('button', 'spot-unmute', '🔇 Tap for sound');
      s.unmute.hidden = true;
      s.unmute.addEventListener('click', e => { e.stopPropagation(); unmute(s); });
      s.frame.append(s.labelEl, btn, s.unmute);
      if (opts.editable) addEditHandles(s);
      else {
        s.frame.setAttribute('role', 'button');
        s.frame.tabIndex = 0;
        s.frame.setAttribute('aria-label', 'Play or pause ' + (s.label || 'video'));
        s.frame.addEventListener('click', () => toggle(s));
        s.frame.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(s); } });
      }
      s.el.appendChild(s.frame);
      layerOf(s).appendChild(s.el);
    }
    function attachStacked(s) {
      const v = s.media;
      const tex = new THREE.VideoTexture(v);
      tex.colorSpace = THREE.NoColorSpace;          // use the stored colours exactly as they are
      tex.generateMipmaps = false;
      // Premultiply as it's loaded, so smoothing between pixels doesn't pull in the hidden colour of see-through ones (dark fringes)
      if (s.ownAlpha) tex.premultiplyAlpha = true;
      s.stkTex = tex;
      s.mesh.material.uniforms.map.value = tex;
      const ready = () => {
        if (!v.videoWidth) return;
        s.vAspect = s.ownAlpha ? v.videoWidth / v.videoHeight : v.videoWidth / (v.videoHeight / 2);
        s.el.classList.add('loaded');
        if (!s.ownAlpha && v.videoHeight < v.videoWidth * 0.9) {
          opts.onError(s.index, 'This doesn’t look like a see-through video (it should be twice as tall as the picture: the picture on top and its black-and-white stencil underneath). Make one with the See-through Video Maker, or untick “See-through video”.');
        }
      };
      v.addEventListener('loadedmetadata', ready);
      v.addEventListener('loadeddata', () => { if (v.paused && v.currentTime === 0) { try { v.currentTime = 0.01; } catch (e) {} } });
      v.addEventListener('error', () => opts.onError(s.index, s.ownAlpha
        ? 'This WebM couldn’t be played here. iPhones and iPads can’t play see-through WebM videos: for a tour every phone can use, open it in the See-through Video Maker and make a see-through MP4. It also needs to be kept in your GitHub site or Dropbox.'
        : s.driveFile ? 'This see-through video came from Google Drive but couldn’t be played. Check it’s the MP4 made by the See-through Video Maker.'
        : 'This video couldn’t be loaded. See-through videos must be kept in your GitHub site, Dropbox or Google Drive (YouTube can’t be used).'), { once: true });
      // For the author: check the WebM really has transparency in it
      if (s.ownAlpha && opts.editable) v.addEventListener('loadeddata', () => {
        Media.videoHasAlpha(v).then(has => { if (has === false) opts.onError(s.index, 'This WebM doesn’t seem to have any transparency in it, so it will show as a rectangle. If it should be see-through, make it again with the See-through Video Maker (choose “WebM with transparency”).'); });
      }, { once: true });
      if (v.readyState >= 1) ready();
    }
    function placeStacked(s, camera, w, h) {
      const o = s.ent.object3D;
      let width;
      if (s.float) {                                       // floating: in front of the camera, square on to the screen
        camera.updateMatrixWorld();
        const f = floatMesh(s, camera, w, h);
        o.position.copy(f.pos); o.quaternion.copy(f.quat); width = f.size;
      } else {
        o.position.copy(s.dir).multiplyScalar(distOf(s));
        o.lookAt(0, 0, 0);                                 // face the viewer
        width = 2 * distOf(s) * Math.tan((s.w * Math.PI / 180) / 2);
      }
      const height = width / (s.vAspect || 1);
      s.mesh.scale.set(width, height, 1);
      s.mesh.visible = !!s.vAspect && !(s.dwell && !s.revealed && !opts.editable) && goneFade(s) > 0;
      s.mesh.material.uniforms.opacity.value = (opts.editable && s.dwell && !s.revealed ? 0.4
        : s.appearAt ? Math.min(1, (performance.now() - s.appearAt) / 600) : 1) * goneFade(s);   // fading in after its delay; out when it's gone
      if (!s.vAspect) { s.boxW = 0; return; }
      o.updateMatrixWorld(true);
      camera.updateMatrixWorld();
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, off = false;
      // the part of the picture that's actually solid (u left→right, v top→bottom, 0..1), found from the video itself
      const cr = solidPart(s);
      for (let i = 0; i < 4; i++) {
        _c.set((i & 1 ? cr[1] : cr[0]) - 0.5, 0.5 - (i & 2 ? cr[2] : cr[3]), 0).applyMatrix4(s.mesh.matrixWorld);
        _d.copy(_c).applyMatrix4(camera.matrixWorldInverse);
        if (_d.z > -0.5) off = true;
        _c.project(camera);
        if (Math.abs(_c.x) > 3 || Math.abs(_c.y) > 3) off = true;
        const px = (_c.x + 1) / 2 * w, py = (1 - _c.y) / 2 * h;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
      s.offView = off;
      if (off) return;
      setBox(s, x0, y0, x1, y1, 24);
    }
    // A see-through video's solid area: a tiny copy of its stencil (or its own transparency) is checked a few
    // times a second, and the area grows to cover everywhere the person has been, so the outline fits them rather
    // than the whole (mostly empty) picture. Falls back to the whole picture if the video can't be read.
    const FULL = [0, 1, 0, 1];
    let probe = null;
    function solidPart(s) {
      const v = s.media, now = performance.now();
      if (s.solidFail || !v || v.readyState < 2 || !v.videoWidth) return s.solid || FULL;
      if (s.solidAt && now - s.solidAt < (s.solid ? 400 : 150)) return s.solid || FULL;
      s.solidAt = now;
      try {
        probe = probe || document.createElement('canvas');
        const W = 48, H = Math.max(8, Math.min(160, Math.round(W / (s.vAspect || 1))));
        probe.width = W; probe.height = H;
        const c = probe.getContext('2d', { willReadFrequently: true });
        c.clearRect(0, 0, W, H);
        if (s.ownAlpha) c.drawImage(v, 0, 0, W, H);
        else c.drawImage(v, 0, v.videoHeight / 2, v.videoWidth, v.videoHeight / 2, 0, 0, W, H);   // the stencil half
        const d = c.getImageData(0, 0, W, H).data;
        let u0 = W, u1 = -1, v0 = H, v1 = -1;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4, val = s.ownAlpha ? d[i + 3] : d[i];
          if (val > 40) { if (x < u0) u0 = x; if (x > u1) u1 = x; if (y < v0) v0 = y; if (y > v1) v1 = y; }
        }
        if (u1 < 0) return s.solid || FULL;                       // nothing solid in this picture (yet)
        const pad = 1;                                              // a pixel of room all round (soft edges)
        const r = [Math.max(0, (u0 - pad) / W), Math.min(1, (u1 + 1 + pad) / W), Math.max(0, (v0 - pad) / H), Math.min(1, (v1 + 1 + pad) / H)];
        s.solid = s.solid ? [Math.min(s.solid[0], r[0]), Math.max(s.solid[1], r[1]), Math.min(s.solid[2], r[2]), Math.max(s.solid[3], r[3])] : r;
      } catch (e) { s.solidFail = true; }                         // a video from a host that won't share its pictures
      return s.solid || FULL;
    }

    // ---------------------------------------------------------- author editing (preview only)
    function addEditHandles(s) {
      const edit = el('div', 'spot-edit');
      edit.innerHTML = '<button type="button" class="spot-test" title="Play or pause">▶ Test</button>' +
        ['nw', 'ne', 'sw', 'se'].map(c => '<span class="spot-handle h-' + c + '" data-corner="' + c + '"></span>').join('');
      const test = edit.querySelector('.spot-test');
      if (s.isDoc) { test.textContent = '⤢ Open'; test.title = 'Open the document, as viewers will see it'; }
      else if (s.isStill) test.remove();
      test.addEventListener('click', e => { e.stopPropagation(); if (s.isDoc) openDoc(s); else toggle(s); });
      test.addEventListener('pointerdown', e => e.stopPropagation());
      s.frame.appendChild(edit);
      s.testBtn = test;
      s.edit = edit;

      edit.addEventListener('pointerdown', e => {
        e.stopPropagation(); e.preventDefault();
        if (pressOverlap(s, e)) return;
        startEdit(s, e, e.target);
      });
      s.startEdit = (e, at) => startEdit(s, e, at);
    }
    // Overlapping spots in the author's preview: the chosen (selected) spot gets first go wherever it is under the
    // pointer, even if another spot covers it, so it can always be moved and resized. A click that doesn't move
    // picks the next spot down at that point, so a buried spot can be reached by clicking again.
    function spotsAt(x, y) {
      const hits = document.elementsFromPoint(x, y), out = [];
      hits.forEach(h => {
        const t = spots.find(o => o.el && o.el.contains(h) && (o.edit && o.edit.contains(h) || o.marker && o.marker.contains(h)));
        if (t && !out.includes(t)) out.push(t);
      });
      return out;                                                 // top first
    }
    function pressOverlap(s, e) {
      const here = spotsAt(e.clientX, e.clientY);
      const sel = spots.find(o => o.index === selected);
      if (sel && sel !== s && here.includes(sel) && sel.startEdit) {
        const at = document.elementsFromPoint(e.clientX, e.clientY).find(h => sel.el.contains(h)) || sel.el;
        sel.startEdit(e, at);
        return true;
      }
      return false;
    }
    function nextBelow(s, e) {
      const here = spotsAt(e.clientX, e.clientY);
      if (here.length < 2 || s.index !== selected) return false;
      const next = here[(here.indexOf(s) + 1) % here.length];
      if (!next || next === s) return false;
      opts.onSelect(next.index);
      setSelected(next.index);
      return true;
    }
    function startEdit(s, e, at) {
      {
        const wasSelected = s.index === selected;
        opts.onSelect(s.index);
        if (!wasSelected) setSelected(s.index);
        const corner = at && at.dataset && at.dataset.corner;
        const ci = { nw: 0, ne: 1, se: 2, sw: 3 }[corner];
        const rotStart = (s.rot || [0, 0, 0]).slice();
        if ((s.isText || s.isLink || s.isDoc) && s.frame.offsetHeight) s.aspect = s.frame.offsetWidth / s.frame.offsetHeight;
        const r = s.el.getBoundingClientRect();                    // the spot's centre point
        const grab = { dx: e.clientX - r.left, dy: e.clientY - r.top };
        // models and see-through videos: the outline hugs what's seen, so resize in proportion from its centre
        const fr = s.frame.getBoundingClientRect(), fc = [fr.left + fr.width / 2, fr.top + fr.height / 2];
        const reach = ev => Math.max(Math.abs(ev.clientX - fc[0]), Math.abs(ev.clientY - fc[1]) * (s.aspect || 1));
        const reach0 = Math.max(4, reach(e)), w0 = s.w;
        beginDrag(s, s.edit, e, ev => {
          if (corner === 'rot') {
            // Turn handle: sideways turns it, up and down tilts it
            s.rot[0] = (rotStart[0] + (ev.clientX - e.clientX) * 0.6) % 360;
            s.rot[1] = Math.max(-90, Math.min(90, rotStart[1] + (ev.clientY - e.clientY) * 0.4));
          } else if (corner && s.pin) {
            // Pinned: this corner goes exactly where the pointer is
            const a = anglesFrom(directionAt(ev.clientX, ev.clientY)), c = anglesFrom(s.dir);
            s.pin[ci] = [wrap180(a.yaw - c.yaw), a.pitch - c.pitch];
          } else if (corner) {
            // Resize around the centre: width follows whichever direction you pull further
            const top = s.float ? 100 : 140;                                  // floating: % of the screen
            if (s.isModel || s.isStacked) s.w = Math.max(MIN_W, Math.min(top, w0 * reach(ev) / reach0));
            else if (s.float) {
              const c = opts.sceneEl.canvas.getBoundingClientRect(), vr = viewRect(c.width, c.height);
              const half = Math.max(Math.abs(ev.clientX - r.left), Math.abs(ev.clientY - r.top) * s.aspect);
              s.w = Math.max(MIN_W, Math.min(100, half * 2 / Math.min(vr.w, vr.h) * 100));
            } else {
              const half = Math.max(Math.abs(ev.clientX - r.left), Math.abs(ev.clientY - r.top) * s.aspect);
              s.w = Math.max(MIN_W, Math.min(140, (half * 2) / pxPerDegree()));
            }
          } else if (s.float) {
            floatMoveTo(s, ev.clientX - grab.dx, ev.clientY - grab.dy);
          } else {
            s.dir = directionAt(ev.clientX - grab.dx, ev.clientY - grab.dy);
          }
        }, wasSelected && !corner ? () => nextBelow(s, e) : null);
      }
    }

    function makeDraggable(s, handle, onClick) {
      s.startEdit = (e) => handle.dispatchEvent(new PointerEvent('pointerdown', e));
      handle.addEventListener('pointerdown', e => {
        e.stopPropagation(); e.preventDefault();
        if (e.isTrusted && pressOverlap(s, e)) return;
        const wasSelected = s.index === selected;
        opts.onSelect(s.index);
        if (!wasSelected) setSelected(s.index);
        const tap = () => { if (!(wasSelected && nextBelow(s, e))) onClick && onClick(); };
        const r = s.el.getBoundingClientRect();
        const grab = { dx: e.clientX - r.left, dy: e.clientY - r.top };
        beginDrag(s, handle, e, ev => {
          if (s.float) floatMoveTo(s, ev.clientX - grab.dx, ev.clientY - grab.dy);
          else s.dir = directionAt(ev.clientX - grab.dx, ev.clientY - grab.dy);
        }, tap);
      });
    }

    function beginDrag(s, target, e, onMove, onClick) {
      const start = { x: e.clientX, y: e.clientY };
      let moved = false;
      s.dragging = true;
      opts.layer.classList.add('dragging');                         // so videos don't swallow the pointer
      try { target.setPointerCapture(e.pointerId); } catch (err) {}
      const move = ev => {
        if (ev.pointerId !== e.pointerId) return;
        if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) return;
        moved = true;
        onMove(ev);
      };
      const up = ev => {
        if (ev.pointerId !== e.pointerId) return;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        s.dragging = false;
        opts.layer.classList.remove('dragging');
        if (moved) reportEdit(s);
        else if (onClick) onClick();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    }

    // flash: briefly pulse its outline (chosen from the list, so the author can see which one it is)
    // ---------------------------------------------------------- layer order (what's in front where things overlap)
    // Each spot has z (−3…3, 0 = as placed). Pictures, text, links, documents and ordinary videos are page elements,
    // stacked by z-index. 3D models and see-through videos are in the 3D scene, where nearer hides further, so their
    // distance from the viewer is set instead: a spot with a higher z is moved just in front of every overlapping 3D
    // thing with a lower z (keeping how big it looks, as its size grows with its distance), and a lower z just behind.
    // (Page elements always sit in front of the 3D scene: those two can't be reordered.)
    const is3D = s => s.isModel || s.isStacked;
    const SKY_SAFE = 96;
    function applyZ(s) { if (s.el) s.el.style.zIndex = String(10 + (s.z || 0)); }
    // how far it reaches towards or away from the viewer, as a share of its distance (its bounding sphere)
    function depthShare(s, uncapped) {
      if (s.isStacked) return 0.02;
      if (!s.localBox || !s.maxDim) return 0.5;
      const half = s.localBox.getSize(new THREE.Vector3()).length() / 2;
      const share = 2 * Math.tan(Math.min(170, s.w) * Math.PI / 360) * half / s.maxDim;
      return uncapped ? share : Math.min(0.9, share);
    }
    // how far from its centre it reaches across the view, in degrees
    const reachDeg = s => is3D(s) && s.isModel ? Math.atan(depthShare(s)) * 180 / Math.PI + 2 : (s.w / 2) * Math.max(1, 1 / (s.vAspect || s.aspect || 1)) + 2;
    const overlap3D = (a, b) => a.dir.angleTo(b.dir) * 180 / Math.PI < reachDeg(a) + reachDeg(b);
    function orderDepths() {
      // never so far that its back pokes through the 360° photo (radius 100; the compared photo is at 99)
      spots.forEach(s => {
        if (!is3D(s) || s.float) return;
        const farthest = SKY_SAFE / (1 + depthShare(s, true));
        s.zDist = baseDist(s) > farthest ? farthest : 0;
      });
      layer3D();
    }

    // ---------------------------------------------------------- layer order in the 3D scene: drawn in turn
    // 3D things on a higher layer are wholly in front of those on a lower one, wherever they overlap, whatever their
    // distance: each layer is drawn in its own pass, after the depth from the passes before has been cleared. (Placing
    // them at different distances instead let a deep model poke through a flat see-through video.) The masks' cut-out
    // photo is drawn into the depth again at the start of each pass, without colour, so masks still hide what's
    // behind them. With everything on one layer (the usual case), the scene is drawn once, exactly as before.
    // three.js layers: 0 = everything else; 1–7 = z −3…3; 8 = the masks, for the depth-only redraw.
    const MASK_LAYER = 8, zLayer = z => clampZ(z) + 4;
    let zPasses = null;                                      // the layers to draw in turn, lowest first (null: one pass)
    function objectsOf(s) { return [s.ent && s.ent.object3D, s.pic3d].filter(Boolean); }
    function setLayer(s, L) {
      const objs = objectsOf(s);
      let count = 0;
      objs.forEach(o => o.traverse(() => count++));
      const key = L + ':' + count;
      if (s.layerKey === key) return;
      s.layerKey = key;
      objs.forEach(o => o.traverse(n => n.layers.set(L)));
    }
    function layer3D() {
      const list = spots.filter(s => is3D(s) || s.pic3d);
      const zs = [...new Set(list.map(s => clampZ(s.z)))].sort((a, b) => a - b);
      zPasses = zs.length > 1 ? zs.map(zLayer) : null;
      list.forEach(s => setLayer(s, zPasses ? zLayer(s.z) : 0));
      patchRender();
    }
    let patched = false;
    function patchRender() {
      const r = opts.sceneEl.renderer, scene = opts.sceneEl.object3D;
      if (patched || !r) return;
      patched = true;
      const render = r.render.bind(r);
      r.render = function (sc, camera) {
        if (sc !== scene || !zPasses || !camera || !camera.layers) return render(sc, camera);
        const mask = camera.layers.mask, autoClear = r.autoClear, bg = sc.background;
        const fronts = [];
        sc.traverse(n => {
          if (n.userData && n.userData.frontLayer && n.visible) fronts.push(n);
          else if (n.isLight) n.layers.enableAll();          // lights only light the layers they're on
        });
        fronts.forEach(n => n.layers.enable(MASK_LAYER));
        try {
          camera.layers.mask = 1 | (1 << zPasses[0]);       // the photo, the masks, and the lowest layer
          render(sc, camera);
          r.autoClear = false; sc.background = null;
          for (let k = 1; k < zPasses.length; k++) {
            r.clearDepth();
            fronts.forEach(n => { n.material.colorWrite = false; });
            camera.layers.mask = (1 << MASK_LAYER);
            render(sc, camera);                                // the masks, into the depth only
            fronts.forEach(n => { n.material.colorWrite = true; });
            camera.layers.mask = (1 << zPasses[k]);
            render(sc, camera);
          }
        } finally {
          camera.layers.mask = mask; r.autoClear = autoClear; sc.background = bg;
          fronts.forEach(n => { n.material.colorWrite = true; n.layers.disable(MASK_LAYER); });
        }
      };
    }
    // ---------------------------------------------------------- pinned pictures drawn into the 3D scene
    // A pinned picture is normally a page element, so it sits in front of every 3D model. When it's put behind an
    // overlapping 3D model or see-through video (a lower layer: a mat on a tabletop with a model standing on it), it's
    // drawn into the 3D scene instead, as a flat sheet behind them. The sheet lies in a plane square on to the
    // pinned area's centre, with the picture warped onto it exactly as the page version is, so it looks the same.
    // Its page version stays (see-through) for tapping, the author's handles, and its caption.
    const PIC_GRID = 16;
    // (pinned pictures, and pictures standing in the room as flat cards)
    const canPic3D = s => s.isImage && !s.float && !s.plan && !s.no3D;
    function pinGeom(s) {                       // corner directions, centre, how wide; kept until it moves
      const key = s.yaw + ',' + s.pitch + ',' + (s.pin ? s.pin.join(',') : 'card' + s.w + ',' + (s.aspect || 1).toFixed(4));
      if (s.pg && s.pg.key === key) return s.pg;
      let dirs;
      if (s.pin) {
        const a = anglesFrom(s.dir);
        dirs = s.pin.map(([dy, dp]) => dirFrom(a.yaw + dy, a.pitch + dp));
      } else {                                  // the same flat, level card the page version is drawn on
        const hw = (s.w / 2) / FLAT_K, hh = hw / (s.aspect || 1.78);
        const r = new THREE.Vector3(-s.dir.z, 0, s.dir.x);
        if (r.lengthSq() < 1e-8) r.set(1, 0, 0); else r.normalize();
        const u = new THREE.Vector3().crossVectors(r, s.dir);
        dirs = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => s.dir.clone().addScaledVector(r, x * hw).addScaledVector(u, y * hh).normalize());
      }
      const c = dirs.reduce((m, d) => m.add(d), new THREE.Vector3()).normalize();
      const e1 = new THREE.Vector3().crossVectors(c, Math.abs(c.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
      const e2 = new THREE.Vector3().crossVectors(e1, c).normalize();
      const minDot = Math.min(...dirs.map(d => d.dot(c)));
      const radius = Math.max(...dirs.map(d => d.angleTo(c))) * 180 / Math.PI;
      // corners on the plane one unit away (gnomonic), as the homography from the picture's unit square
      const g = dirs.map(d => [d.dot(e1) / d.dot(c), d.dot(e2) / d.dot(c)]);
      s.pg = { key, c, e1, e2, minDot, radius, H: minDot > 0.05 ? squareToQuad(g) : null, built: '' };
      return s.pg;
    }
    function squareToQuad(p) {                  // (u, v) in the unit square, v down → the four corners TL, TR, BR, BL
      const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p;
      const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
      if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) return [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0];
      const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, den = dx1 * dy2 - dx2 * dy1;
      const G = (sx * dy2 - dx2 * sy) / den, Hh = (dx1 * sy - sx * dy1) / den;
      return [x1 - x0 + G * x1, x3 - x0 + Hh * x3, x0, y1 - y0 + G * y1, y3 - y0 + Hh * y3, y0, G, Hh];
    }
    // 3D things this picture is behind: overlapping, on a higher layer
    // (the same test Export merged photosphere uses: HotSpots.angBox / angOverlap)
    function above3D(s) {
      const pz = s.z || 0, a = angularBox(s);
      return spots.filter(t => is3D(t) && !t.float && (t.z || 0) > pz && angOverlap(a, angularBox(t), 0));
    }
    function pics3D() {
      spots.forEach(s => {
        const want = canPic3D(s) && !!s.el && !debugHide.image && above3D(s).length > 0;
        if (!want) { if (s.pic3d) { s.pic3d.visible = false; } if (s.el) s.el.classList.remove('in3d'); return; }
        if (!s.pic3d) { loadPic3D(s); if (!s.pic3d) return; }
        const pg = pinGeom(s);
        if (!pg.H) { s.pic3d.visible = false; s.el.classList.remove('in3d'); return; }
        // as far as needed to be behind them, inside the photo, and on the same side of any masks as the page version
        // far back on its side of the masks (behind 3D things on its own layer; the layer passes do the rest)
        const band = s.behind ? [FRONT_R_SAFE, SKY_SAFE * pg.minDot * 0.97] : [1.5, 18];
        const d = Math.max(band[0], band[1]);
        const key = pg.key + '|' + d.toFixed(2);
        if (pg.built !== key) { setPicGrid(s.pic3d.geometry, pg, d); pg.built = key; }
        const show = s.el.style.visibility === 'visible' || !!s.pin;      // (the page version hides when a corner leaves the screen)
        s.pic3d.visible = show && !waiting(s) && !(s.dwell && !s.revealed && !opts.editable) &&
          !(s.play === 'look' && !opts.editable && !s.el.classList.contains('shown'));
        s.pic3d.material.opacity = opts.editable && s.play === 'look' && !s.el.classList.contains('shown') ? 0.45
          : s.appearAt ? Math.min(1, (performance.now() - s.appearAt) / 600) : 1;
        s.el.classList.toggle('in3d', s.pic3d.visible);
      });
    }
    const FRONT_R_SAFE = 22;                       // just behind the masks' cut-out photo (radius 20)
    function setPicGrid(geo, pg, d) {
      const pos = geo.attributes.position, uv = geo.attributes.uv, [a, b, c, dd, e, f, g, h] = pg.H, P = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        const u = uv.getX(i), v = 1 - uv.getY(i), q = g * u + h * v + 1;
        const x = (a * u + b * v + c) / q, y = (dd * u + e * v + f) / q;
        P.copy(pg.c).addScaledVector(pg.e1, x).addScaledVector(pg.e2, y).multiplyScalar(d);
        pos.setXYZ(i, P.x, P.y, P.z);
      }
      pos.needsUpdate = true;
      geo.computeBoundingSphere();
    }
    function loadPic3D(s) {
      if (s.pic3dLoading) return;
      s.pic3dLoading = true;
      const url = Media.resolveMediaUrl(s.src, 'image').url;
      const done = src => {
        const im = new Image();
        im.crossOrigin = 'anonymous'; im.referrerPolicy = 'no-referrer'; im.decoding = 'async';
        im.onload = () => {
          if (!spots.includes(s)) return;
          const tex = new THREE.Texture(im);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = Math.min(8, opts.sceneEl.renderer ? opts.sceneEl.renderer.capabilities.getMaxAnisotropy() : 1);
          tex.needsUpdate = true;
          const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
          s.pic3d = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, PIC_GRID, PIC_GRID), mat);
          s.pic3d.frustumCulled = false;
          s.pic3d.visible = false;
          opts.sceneEl.object3D.add(s.pic3d);
        };
        im.onerror = () => failed();
        im.src = src;
      };
      const failed = () => {
        if (!s.no3D && Media.driveFileId && Media.driveFileId(s.src) && Media.canDownloadDrive && Media.driveKey && Media.driveKey() && !s.pic3dDrive) {
          s.pic3dDrive = true;                     // a Drive picture that won't share itself: download it with the site's key
          Media.downloadDrive(s.src).then(r => { s.pic3dBlob = URL.createObjectURL(r.blob); done(s.pic3dBlob); }).catch(failed);
          return;
        }
        s.no3D = true;
        if (s.el) s.el.classList.remove('in3d');
        if (opts.editable) opts.onError(s.index, 'This picture’s website doesn’t let it be drawn into the 3D scene, so it can’t go behind a 3D model (it stays in front). Keep the picture in your GitHub site or Google Drive instead.');
      };
      done(url);
    }
    function dropPic3D(s) {
      if (!s.pic3d) return;
      s.pic3d.parent && s.pic3d.parent.remove(s.pic3d);
      s.pic3d.material.map && s.pic3d.material.map.dispose();
      s.pic3d.material.dispose(); s.pic3d.geometry.dispose();
      if (s.pic3dBlob) URL.revokeObjectURL(s.pic3dBlob);
      s.pic3d = null;
    }

    // The author's preview: up / down buttons on the chosen spot when it overlaps something it can be ordered against
    // Where it sits in the room, as a box in degrees (centre yaw / pitch, half-width / half-height): worked out from
    // its place and size, not from the screen, so whether two things overlap doesn't change as the preview zooms
    function angularBox(s) {
      let aspect = s.isModel ? 1 : s.isStacked ? (s.vAspect || 1) : (s.aspect || 1.78);
      if ((s.isText || s.isLink || s.isDoc) && s.frame && s.frame.offsetHeight) aspect = s.frame.offsetWidth / s.frame.offsetHeight;
      return angBox(s, aspect);
    }
    function overlapsOf(s) {
      if (!s || !s.el || !s.frame || s.float) return [];
      const a = angularBox(s);
      return spots.filter(o => {
        if (o === s || !o.frame || o.float || (o.hidden && !o.isStacked) || o.el.classList.contains('waiting')) return false;
        // like with like; and pictures with 3D things (they can be drawn into the 3D scene, behind them)
        if (is3D(o) !== is3D(s) && !(canPic3D(is3D(o) ? s : o))) return false;
        return angOverlap(a, angularBox(o), 0.04);
      });
    }
    // One set of buttons, in the top layer above every spot: inside the spot they'd be covered when it's behind
    // something (exactly when they're needed), and warped along with a pinned spot
    let orderTick = 0, orderBox = null, orderFor = null;
    function orderButtons() {
      if (orderBox) return orderBox;
      orderBox = el('span', 'spot-order');
      orderBox.hidden = true;
      orderBox.innerHTML = '<button type="button" data-z="1" title="Bring in front of what it overlaps" aria-label="Bring in front">▲</button>' +
        '<button type="button" data-z="-1" title="Send behind what it overlaps" aria-label="Send behind">▼</button>';
      orderBox.addEventListener('pointerdown', e => e.stopPropagation());
      orderBox.addEventListener('click', e => { const b = e.target.closest('button'); if (b && orderFor) { e.stopPropagation(); moveZ(orderFor, +b.dataset.z); } });
      opts.layer.appendChild(orderBox);
      return orderBox;
    }
    function showOrder() {
      const box = orderButtons(), s = spots.find(o => o.index === selected);
      const over = s && !s.dragging && s.el && s.el.style.visibility === 'visible' ? overlapsOf(s) : [];   // (off screen: nowhere to put them)
      orderFor = over.length ? s : null;
      box.hidden = !orderFor;
      if (!orderFor) return;
      const top = over.every(o => (o.z || 0) < (s.z || 0)) || (s.z || 0) >= Z_MAX, bottom = over.every(o => (o.z || 0) > (s.z || 0)) || (s.z || 0) <= -Z_MAX;
      box.querySelector('[data-z="1"]').disabled = top;
      box.querySelector('[data-z="-1"]').disabled = bottom;
      placeOrder();
    }
    function placeOrder() {                           // beside the right edge of what's seen of the chosen spot
      if (!orderBox || !orderFor || orderBox.hidden) return;
      const r = orderFor.frame.getBoundingClientRect(), L = opts.layer.getBoundingClientRect();
      const c = opts.sceneEl.canvas, v = viewRect(c.clientWidth, c.clientHeight), BW = 56, BH = 90;
      // beside its right edge; or its left edge when that's off the phone's window; always kept inside the window
      let x = r.right - L.left;
      if (x + BW > v.x + v.w) x = Math.max(v.x + 4, r.left - L.left - BW - 4);
      x = Math.max(v.x + 4, Math.min(v.x + v.w - BW, x));
      const y = Math.max(v.y + BH / 2, Math.min(v.y + v.h - BH / 2, r.top + r.height / 2 - L.top));
      orderBox.style.left = x + 'px';
      orderBox.style.top = y + 'px';
    }
    function moveZ(s, dir) {
      const over = overlapsOf(s), zs = over.map(o => o.z || 0);
      if (!zs.length) return;
      s.z = clampZ(dir > 0 ? Math.max(...zs) + 1 : Math.min(...zs) - 1);
      applyZ(s); orderDepths(); showOrder();
      reportEdit(s);
    }

    // ---------------------------------------------------------- stats (viewer.js, &stats=1)
    const debugHide = {};
    function setDebugHide(kind, on) { debugHide[kind] = !!on; }
    // What each spot costs to draw: triangles (3D models), file sizes, picture sizes, how it's drawn
    function stats() {
      return spots.map(s => {
        let tris = 0;
        if (s.modelObj) s.modelObj.traverse(o => {
          if (o.isMesh && o.geometry) tris += (o.geometry.index ? o.geometry.index.count : (o.geometry.attributes.position || { count: 0 }).count) / 3;
        });
        let bytes = s.fileBytes || 0;
        if (!bytes && s.src) {
          try {
            const url = new URL(Media.resolveMediaUrl(s.src, s.isModel ? 'model' : s.isImage ? 'image' : 'video').url, location.href).href;
            const e = performance.getEntriesByName(url)[0];
            bytes = e ? (e.decodedBodySize || e.encodedBodySize || 0) : 0;
          } catch (err) {}
        }
        const media = s.img || s.media;
        return {
          n: s.index + 1, kind: s.kind, label: s.label || '', src: s.src, behind: !!s.behind,
          how: s.isModel || s.isStacked ? '3D' : s.pin ? 'pinned' : s.float ? 'floating' : s.el && s.el.classList.contains('card3d') ? 'card' : 'flat',
          tris: Math.round(tris), bytes: bytes,
          size: media ? [media.naturalWidth || media.videoWidth || 0, media.naturalHeight || media.videoHeight || 0] : null,
          shown: !!(s.el && s.el.style.visibility === 'visible') || !!(s.ent && s.ent.object3D && s.ent.object3D.visible)
        };
      });
    }

    function setSelected(i, flash) {
      selected = i;
      spots.forEach(s => {
        if (!s.el) return;
        s.el.classList.toggle('selected', s.index === i);
        if (s.index === i && flash) { s.el.classList.remove('flash'); void s.el.offsetWidth; s.el.classList.add('flash'); }
      });
    }
    // The spot a press would act on is outlined while the pointer is over it (the chosen one wins where they overlap),
    // and so is the spot whose card the pointer is over in the list (listHover)
    let hoverSpot = null, listHover = -1, hoverRaf = 0;
    function showHover(t) {
      if (t === hoverSpot) return;
      if (hoverSpot && hoverSpot.el) hoverSpot.el.classList.remove('hover');
      hoverSpot = t;
      if (t && t.el) t.el.classList.add('hover');
    }
    function setHover(i) {
      const wasList = listHover >= 0;
      listHover = i;
      if (i >= 0) showHover(spots.find(o => o.index === i) || null);
      else if (wasList) hoverAt(lastPt);                        // the pointer may already be over a spot here
    }
    let lastPt = null;
    function hoverAt(pt) {
      if (!pt || spots.some(o => o.dragging)) return showHover(null);
      const here = spotsAt(pt[0], pt[1]), sel = spots.find(o => o.index === selected);
      showHover(sel && here.includes(sel) ? sel : here[0] || null);
    }
    if (opts.editable) {
      window.addEventListener('pointermove', e => {
        if (e.pointerType !== 'mouse') return;
        lastPt = [e.clientX, e.clientY];
        if (hoverRaf || listHover >= 0) return;
        hoverRaf = requestAnimationFrame(() => { hoverRaf = 0; if (!spots.some(o => o.dragging)) hoverAt(lastPt); });
      });
      document.documentElement.addEventListener('pointerleave', () => { lastPt = null; if (listHover < 0) showHover(null); });
    }

    // ---------------------------------------------------------- starting and sound
    // Call from inside the viewer's first tap: unlocks sound on phones, starts "as soon as it opens" spots.
    // Call from inside a tap: lets sounds play later on phones (iPhones need an audio element touched during a tap)
    let unlocked = false;
    function unlock() {
      if (unlocked) return;
      unlocked = true;
      startMixer();
      spots.forEach(s => {
        if (s.media && !s.inScene) {
          // Play silently for a moment (that's what lets phones play it later), then stop, unless something really
          // asked it to play meanwhile. (Its own "play" event marks it as playing, so that can't be the test.)
          const m = s.media, req = s.playReq || 0; m.muted = true;
          m.play().then(() => { if ((s.playReq || 0) === req) m.pause(); m.muted = muted; }).catch(() => { m.muted = muted; });
        }
      });
    }
    // Begin: "as soon as it opens" spots play, "when looked at" spots start watching the crosshair
    function start() {
      if (started) return;
      unlock();
      started = true; startedAt = performance.now();
      spots.forEach(s => { if (s.play === 'start' && !waiting(s)) play(s); });
    }
    function setMuted(m) {
      muted = m;
      spots.forEach(s => {
        if (s.media) s.media.muted = m;
        else if (s.player && s.ready) (m ? s.player.mute() : s.player.unMute());
        if (!m && s.unmute) s.unmute.hidden = true;
      });
    }
    function stopAll() { spots.forEach(s => { s.userPaused = true; pause(s); }); }
    // The phone's screen goes off or another app comes up: pause what's playing, and carry on from there when it's back
    function suspend() {
      spots.forEach(s => { if (s.playing || s.wantPlay) { s.suspended = true; pause(s); } });
    }
    function resume() {
      spots.forEach(s => { if (s.suspended) { s.suspended = false; if (!s.userPaused) play(s); } });
    }
    // "Start again" (the viewer's toolbar): everything back to how it was when the tour opened, then started again.
    // Call from inside a tap, so phones let the sound play.
    function restart() {
      spots.forEach(s => {
        s.userPaused = false; s.lookStarted = false; s.suspended = false;
        pause(s);
        if (s.media) { try { s.media.currentTime = 0; } catch (e) {} }
        else if (s.player && s.ready && s.player.seekTo) { try { s.player.seekTo((s.yt && s.yt.start) || 0, true); s.player.pauseVideo(); } catch (e) {} }
        unvanish(s);
        if (s.dwell) { conceal(s); s.dwellT = 0; s.seen = false; }
        if (s.delay > 0) { s.appeared = false; s.appearAt = 0; if (s.el) s.el.classList.remove('appear'); if (s.dotEl) s.dotEl.classList.remove('appear'); }
        if (s.el) s.el.classList.remove('shown');
        s.buildT0 = 0;                                                 // builds itself again
        expand(s, false);
      });
      started = false;
      start();
    }

    return {
      set, update, start, unlock, stopAll, restart, suspend, resume, setMuted, setSelected, setHover, pinSpot, setBrightness, stats, setDebugHide, testBuild,
      get count() { return spots.length; },
      get hasLook() { return spots.some(s => s.play === 'look' || s.dwell); },
      // anything that changes as the tour goes on (plays, appears, is revealed), so "Start again" means something
      get hasMedia() { return spots.some(s => !s.isStill); },
      get canRestart() { return spots.some(s => !s.isStill || s.delay > 0 || s.dwell || s.play === 'look' || s.vanish || s.build); }
    };
  }

  // Where a spot sits in the room, as a box in degrees (centre yaw / pitch, half-width / half-height), from its place
  // and size (aspect = width ÷ height of what's shown; 3D models count as square), and whether two boxes overlap
  // (by more than minShare of the smaller one). Shared by the ▲/▼ buttons, pictures going behind 3D things, and
  // Export merged photosphere, so all three agree.
  function angBox(d, aspect) {
    if (validPin(d.pin) && !d.float) {
      const xs = d.pin.map(c => c[0]), ys = d.pin.map(c => c[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      return { yaw: d.yaw + (x0 + x1) / 2, pitch: d.pitch + (y0 + y1) / 2, hw: (x1 - x0) / 2, hh: (y1 - y0) / 2 };
    }
    const w = d.w || DEFAULT_W;
    return { yaw: d.yaw, pitch: d.pitch, hw: w / 2, hh: w / 2 / (aspect || 1.78) };
  }
  function angOverlap(a, b, minShare) {
    const cos = Math.max(0.2, Math.cos((a.pitch + b.pitch) / 2 * Math.PI / 180));   // yaw degrees shrink towards the poles
    const dyaw = Math.abs(((a.yaw - b.yaw) % 360 + 540) % 360 - 180) * cos;
    const ow = Math.min(a.hw + b.hw - dyaw, 2 * Math.min(a.hw, b.hw)), oh = Math.min(a.hh + b.hh - Math.abs(a.pitch - b.pitch), 2 * Math.min(a.hh, b.hh));
    return ow > 0.3 && oh > 0.3 && ow * oh > (minShare || 0) * Math.min(4 * a.hw * a.hh, 4 * b.hw * b.hh);
  }

  global.HotSpots = HotSpots;
  global.HotSpots.angBox = angBox;
  global.HotSpots.angOverlap = angOverlap;
  global.HotSpots.encode = encodeSpot;
  global.HotSpots.decode = decodeSpot;
  global.HotSpots.DEFAULT_W = DEFAULT_W;
  global.HotSpots.kindOf = kindOf;
  // Export merged photosphere (merge.html): can this spot be painted into the 360 photo itself? Only things that sit
  // still in the room and look the same to everyone: pictures, text cards and 3D models that are always there.
  // → { ok, kind, why } (why: a plain-English reason it can't be)
  global.HotSpots.mergeInfo = function (d) {
    const kind = kindOf(d);
    const no = why => ({ ok: false, kind: kind, why: why });
    if (!d || !String(d.src || '').trim()) return no('It’s empty.');
    if (kind !== 'image' && kind !== 'text' && kind !== 'model') {
      return no({ video: 'Videos need to play', audio: 'Sounds need to play', link: 'Links need tapping', doc: 'Documents need opening' }[kind] + ', so it stays as a spot.');
    }
    if (d.float) return no('It floats on the screen.');
    if (d.dwell) return no('It appears when its dot is looked at.');
    if (d.delay > 0) return no('It appears after a delay.');
    if (d.play === 'look') return no('It only shows while it’s looked at.');
    if (d.plan) return no('It has a floor plan.');
    if (kind === 'model' && d.spin) return no('It spins.');
    if (kind === 'model' && d.build) return no('It builds itself.');
    return { ok: true, kind: kind, why: '' };
  };
  global.HotSpots.guessKind = guessKind;
  global.loadYouTubeApi = loadYouTubeApi;
})(window);
