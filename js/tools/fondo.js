/* ============================================================
   HERRAMIENTA · QUITAR FONDO (fotos infantiles y de pasaporte)
   ------------------------------------------------------------
   1. Segmentación de persona con MediaPipe Selfie Segmentation
      (Google, licencia Apache-2.0), en el navegador, sin servidor.
   2. Refinamiento propio del contorno:
      • filtro guiado (He et al.) con la foto como guía → el borde sigue
        el cabello y la ropa en vez de la máscara gruesa de 256 px;
      • descontaminación de color → elimina el halo del fondo viejo.
   3. Fondo blanco / azul / personalizado, pincel de retoque y deshacer.
   Depende de: PSKit (js/shared.js). El motor se descarga bajo demanda.
   ============================================================ */
(function () {
    'use strict';
    const K = window.PSKit;
    if (!K) return;
    const $ = id => document.getElementById(id);

    const dz = $('fondoDropzone');
    if (!dz) return;

    // Motor de segmentación (paquete npm @mediapipe/selfie_segmentation, servido por jsDelivr).
    // Para uso sin internet: copia los archivos del paquete a assets/vendor/selfie_segmentation/
    // y cambia MP_BASE a 'assets/vendor/selfie_segmentation/'.
    const MP_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1.1675465747/';
    const WORK_MAX = 1600;     // px del lado largo de la foto de trabajo (≈ 13 cm a 300 dpi)
    const UNDO_MAX = 10;

    const input = $('fondoFileInput');
    const previewInner = $('fondoPreviewInner');
    const emptyState = $('fondoEmptyState');
    const statusBox = $('fondoStatus');
    const edge = $('fondoEdge');
    const edgeVal = $('fondoEdgeVal');
    const brushSize = $('fondoBrushSize');
    const brushSizeVal = $('fondoBrushSizeVal');
    const customColor = $('fondoCustomColor');
    const btnUndo = $('btnFondoUndo');
    const btnCompare = $('btnFondoCompare');
    const btnJpg = $('btnFondoJpg');
    const btnPng = $('btnFondoPng');
    const btnToPrint = $('btnFondoToPrint');
    const outButtons = [btnUndo, btnCompare, btnJpg, btnPng, btnToPrint];

    let segmenter = null;
    let segResolve = null;
    let state = null; // { name, w, h, orig:Uint8ClampedArray, gray, mask, alpha, fg, edits, out:ImageData, canvas, view }
    let bgColor = '#ffffff';
    const undoStack = [];

    function setStatus(text, ok) {
        statusBox.style.display = text ? 'block' : 'none';
        statusBox.textContent = text || '';
        statusBox.classList.toggle('accent', !!ok);
    }

    // ---------- Motor ----------
    async function getSegmenter() {
        if (segmenter) return segmenter;
        await K.loadScript(MP_BASE + 'selfie_segmentation.js');
        if (!window.SelfieSegmentation) throw new Error('No cargó el motor de IA.');
        const s = new window.SelfieSegmentation({ locateFile: f => MP_BASE + f });
        s.setOptions({ modelSelection: 0, selfieMode: false });
        s.onResults(r => {
            if (!segResolve) return;
            const m = r.segmentationMask;
            const c = document.createElement('canvas');
            c.width = state.w; c.height = state.h;
            c.getContext('2d').drawImage(m, 0, 0, c.width, c.height);
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            const mask = new Float32Array(c.width * c.height);
            for (let i = 0, j = 0; j < mask.length; i += 4, j++) mask[j] = Math.max(d[i], d[i + 3]) / 255;
            const done = segResolve; segResolve = null;
            done(mask);
        });
        await s.initialize();
        segmenter = s;
        return s;
    }

    async function segment(canvas) {
        const s = await getSegmenter();
        const p = new Promise(res => { segResolve = res; });
        await s.send({ image: canvas });
        return p;
    }

    // ---------- Carga ----------
    // ---------- Modo: persona (IA) o logo/objeto (color sólido) ----------
    const WORK_MAX_LOGO = 3000;   // los logos necesitan más resolución que un retrato
    const mode = () => document.querySelector('input[name="fondoMode"]:checked')?.value || 'person';
    let keyColor = null;          // color de fondo a quitar en modo logo (null = automático)
    let picking = false;          // gotero activo

    async function loadSource(file) {
        const bmp = await K.fileToBitmap(file);
        const max = mode() === 'logo' ? WORK_MAX_LOGO : WORK_MAX;
        const r = Math.min(1, max / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas');
        c.width = Math.round(bmp.width * r); c.height = Math.round(bmp.height * r);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bmp, 0, 0, c.width, c.height);
        bmp.close?.();
        const orig = ctx.getImageData(0, 0, c.width, c.height).data;
        const n = c.width * c.height;
        const gray = new Float32Array(n);
        for (let i = 0, j = 0; j < n; i += 4, j++) gray[j] = (0.299 * orig[i] + 0.587 * orig[i + 1] + 0.114 * orig[i + 2]) / 255;
        state = { file, name: file.name, w: c.width, h: c.height, source: c, orig, gray, edits: new Float32Array(n), force: new Float32Array(n).fill(-1), forceKey: new Uint8Array(n), keys: [null], mode: mode() };
        undoStack.length = 0;
    }

    async function processAll() {
        const n = state.w * state.h;
        if (state.mode === 'logo') {
            K.setLoaderMsg('Quitando el color de fondo…');
            await K.nextFrame();
            removeSolid();
        } else {
            K.setLoaderMsg(segmenter ? 'Separando a la persona del fondo…' : 'Descargando el modelo de IA (solo la primera vez)…');
            await K.nextFrame();
            state.mask = await segment(state.source);
            K.setLoaderMsg('Afinando el contorno…');
            await K.nextFrame();
            refine();
        }
        buildView();
        dz.classList.add('loaded');
        emptyState.style.display = 'none';
        outButtons.forEach(b => { b.disabled = false; });
        btnUndo.disabled = true;
        const keptFrac = state.alpha.reduce((s, v) => s + v, 0) / n;
        if (state.mode === 'logo') {
            setStatus(`Listo · ${state.w} × ${state.h} px · fondo quitado: ${state.keyHex}. Ajusta la tolerancia si quedan restos.`, true);
        } else if (keptFrac < 0.03) {
            setStatus('No se detectó bien a una persona. Usa el pincel «Recuperar» o prueba el modo «Logo u objeto».', false);
        } else {
            setStatus(`Listo · ${state.w} × ${state.h} px. Revisa el borde del cabello y retoca si hace falta.`, true);
        }
    }

    async function openFile(file) {
        K.showLoader('Abriendo imagen…');
        try {
            await loadSource(file);
            await processAll();
        } catch (err) {
            console.error(err);
            setStatus('');
            K.toast('error', /WebGL|webgl/.test(String(err)) ? 'Tu navegador no tiene WebGL activo, necesario para la IA.' : (err.message || 'No se pudo procesar la imagen. Revisa tu conexión a internet.'));
        } finally {
            K.hideLoader();
        }
    }

    K.setupDropzone(dz, input, files => {
        const file = files[0];
        if (!file || !file.type.startsWith('image/')) { K.toast('error', 'Sube una imagen (JPG, PNG o WebP).'); return; }
        keyColor = null;
        openFile(file);
    });

    document.querySelectorAll('input[name="fondoMode"]').forEach(r => r.addEventListener('change', () => {
        updateModeUI();
        // El modo logo trabaja a más resolución: se vuelve a abrir el archivo.
        if (state) openFile(state.file);
    }));
    function updateModeUI() {
        const logo = mode() === 'logo';
        $('fondoPersonOpts').style.display = logo ? 'none' : '';
        $('fondoLogoOpts').style.display = logo ? '' : 'none';
        // En logos lo habitual es fondo transparente.
        const target = document.querySelector(`#fondoSwatches .swatch[data-color="${logo ? 'transparent' : '#ffffff'}"]`);
        if (target) {
            document.querySelectorAll('#fondoSwatches .swatch').forEach(s => s.classList.toggle('active', s === target));
            bgColor = target.dataset.color;
        }
    }

    // ---------- Quitar un fondo de color sólido (logos, firmas, productos) ----------
    // 1) Color de fondo B: mediana de la franja del borde (o el que se tome con el gotero).
    // 2) «Solo el fondo exterior»: relleno desde los bordes → conserva los blancos internos
    //    del logo (el centro de una «O», brillos). Si se desmarca, quita ese color en todo.
    // 3) Alfa por proyección de color en el borde suavizado: I = α·F + (1−α)·B
    //    → α = ⟨I−B, F−B⟩ / |F−B|², con F = color local del logo. Orilla limpia, sin halo.
    function removeSolid() {
        const { w, h, orig } = state;
        const n = w * h;
        let B = keyColor;
        if (!B) {
            const bw = Math.max(2, Math.round(Math.min(w, h) * 0.02));
            const ch = [[], [], []];
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
                if (x >= bw && x < w - bw && y >= bw && y < h - bw) continue;
                const i = (y * w + x) * 4;
                ch[0].push(orig[i]); ch[1].push(orig[i + 1]); ch[2].push(orig[i + 2]);
            }
            B = ch.map(a => { a.sort((p, q) => p - q); return a[a.length >> 1]; });
        }
        state.keyHex = '#' + B.map(v => v.toString(16).padStart(2, '0')).join('');
        const tol = parseInt($('fondoTol').value, 10) || 40;        // distancia RGB
        const lo = tol * 0.5, hi = tol;
        const dist = new Float32Array(n);
        for (let i = 0, j = 0; j < n; i += 4, j++) dist[j] = Math.hypot(orig[i] - B[0], orig[i + 1] - B[1], orig[i + 2] - B[2]);

        // Zona donde se permite quitar: conectada al borde (relleno) o toda la imagen.
        let zone = new Uint8Array(n);
        if (!$('fondoHoles').checked) {
            const stack = new Int32Array(n);
            let sp = 0;
            const push = j => { if (!zone[j] && dist[j] <= hi) { zone[j] = 1; stack[sp++] = j; } };
            for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
            for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
            while (sp) {
                const j = stack[--sp], x = j % w;
                if (x > 0) push(j - 1);
                if (x < w - 1) push(j + 1);
                if (j >= w) push(j - w);
                if (j < n - w) push(j + w);
            }
            // Se amplía 2 px para incluir el borde suavizado (antialias) del logo.
            const zf = new Float32Array(n);
            for (let j = 0; j < n; j++) zf[j] = zone[j];
            const grown = K.boxBlur(zf, w, h, 2);
            for (let j = 0; j < n; j++) zone[j] = grown[j] > 0.001 ? 1 : 0;
        } else {
            zone.fill(1);
        }

        // Color local del logo F (promedio de píxeles claramente distintos del fondo).
        const wF = new Float32Array(n), acc = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
        for (let i = 0, j = 0; j < n; i += 4, j++) {
            const f = dist[j] > hi * 1.5 ? 1 : 0;
            wF[j] = f;
            acc[0][j] = orig[i] * f; acc[1][j] = orig[i + 1] * f; acc[2][j] = orig[i + 2] * f;
        }
        const R = 4;
        const mF = K.boxBlur(wF, w, h, R);
        const fc = acc.map(a => K.boxBlur(a, w, h, R));

        const alpha = new Float32Array(n);
        const fg = new Uint8ClampedArray(n * 4);
        for (let i = 0, j = 0; j < n; i += 4, j++) {
            let a = 1;
            if (zone[j]) {
                if (dist[j] <= lo) a = 0;
                else if (mF[j] > 1e-3) {
                    let num = 0, den = 0;
                    for (let c = 0; c < 3; c++) { const F = fc[c][j] / mF[j], d = F - B[c]; num += (orig[i + c] - B[c]) * d; den += d * d; }
                    a = den > 100 ? Math.min(1, Math.max(0, num / den)) : (dist[j] >= hi ? 1 : (dist[j] - lo) / (hi - lo));
                } else {
                    a = dist[j] >= hi ? 1 : (dist[j] - lo) / (hi - lo);
                }
            }
            alpha[j] = a;
            // Descontaminación exacta: se conoce B, así que F = (I − (1−α)·B) / α.
            if (a > 0.98 || a <= 0) {
                fg[i] = orig[i]; fg[i + 1] = orig[i + 1]; fg[i + 2] = orig[i + 2];
            } else {
                for (let c = 0; c < 3; c++) fg[i + c] = (orig[i + c] - (1 - a) * B[c]) / a;
            }
            fg[i + 3] = 255;
        }
        state.alpha = alpha;
        state.fg = fg;
    }

    let tolTimer = null;
    $('fondoTol').addEventListener('input', () => {
        $('fondoTolVal').textContent = $('fondoTol').value;
        if (!state || state.mode !== 'logo') return;
        clearTimeout(tolTimer);
        tolTimer = setTimeout(() => { removeSolid(); composeAll(); }, 150);
    });
    $('fondoHoles').addEventListener('change', () => {
        if (state && state.mode === 'logo') { removeSolid(); composeAll(); }
    });
    $('btnFondoPick').addEventListener('click', () => {
        if (!state) return;
        picking = !picking;
        $('btnFondoPick').classList.toggle('on', picking);
        K.toast('info', picking ? 'Haz clic en la imagen sobre el color de fondo que quieres quitar.' : 'Gotero desactivado.');
    });
    $('btnFondoAutoKey').addEventListener('click', () => {
        if (!state) return;
        keyColor = null;
        removeSolid(); composeAll();
        setStatus(`Color de fondo automático: ${state.keyHex}.`, true);
    });

    // ---------- Refinamiento ----------
    // Filtro guiado: q = mean(a)·I + mean(b), con a = cov(I,p)/(var(I)+ε), b = mean(p) − a·mean(I).
    function guidedFilter(I, p, w, h, r, eps) {
        const box = x => K.boxBlur(x, w, h, r);
        const n = w * h;
        const Ip = new Float32Array(n), II = new Float32Array(n);
        for (let i = 0; i < n; i++) { Ip[i] = I[i] * p[i]; II[i] = I[i] * I[i]; }
        const mI = box(I), mP = box(p), mIp = box(Ip), mII = box(II);
        const a = new Float32Array(n), b = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const v = mII[i] - mI[i] * mI[i];
            a[i] = (mIp[i] - mI[i] * mP[i]) / (v + eps);
            b[i] = mP[i] - a[i] * mI[i];
        }
        const mA = box(a), mB = box(b);
        const q = new Float32Array(n);
        for (let i = 0; i < n; i++) q[i] = mA[i] * I[i] + mB[i];
        return q;
    }

    function refine() {
        const { w, h, gray, mask, orig } = state;
        const n = w * h;
        const r = Math.max(2, Math.round(Math.min(w, h) / 85));
        const q = guidedFilter(gray, mask, w, h, r, 4e-3);
        // «Borde»: desplaza la rampa de transparencia (izquierda recorta, derecha conserva).
        const e = parseInt(edge.value, 10) || 0;
        const lo = 0.4 - e * 0.025, hi = 0.8 - e * 0.025;
        const ss = (x, l, hgh) => { let t = (x - l) / (hgh - l); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
        let alpha = new Float32Array(n);
        for (let i = 0; i < n; i++) alpha[i] = ss(q[i], lo, hi);

        // Colores locales del fondo viejo (B) y de la persona (F) alrededor del borde,
        // promediando con pesos (1−α)² y α² respectivamente.
        const R = r * 3;
        const wB = new Float32Array(n), wF = new Float32Array(n);
        const accB = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
        const accF = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
        for (let i = 0, j = 0; j < n; i += 4, j++) {
            const b2 = (1 - alpha[j]) * (1 - alpha[j]), f2 = alpha[j] * alpha[j];
            wB[j] = b2; wF[j] = f2;
            for (let c = 0; c < 3; c++) { accB[c][j] = orig[i + c] * b2; accF[c][j] = orig[i + c] * f2; }
        }
        const mB = K.boxBlur(wB, w, h, R), mF = K.boxBlur(wF, w, h, R);
        const bgc = accB.map(ch => K.boxBlur(ch, w, h, R));
        const fgc = accF.map(ch => K.boxBlur(ch, w, h, R));
        const Bc = (c, j) => mB[j] > 1e-4 ? bgc[c][j] / mB[j] : 0;

        // Corrección por color: en la franja del borde, el alfa no puede ser mayor que la
        // proporción que explican los colores (proyección de I entre B y F). Quita el halo
        // claro que queda cuando la máscara se extiende un poco sobre la pared.
        for (let i = 0, j = 0; j < n; i += 4, j++) {
            const al = alpha[j];
            if (al <= 0.01 || al >= 0.99 || mB[j] < 1e-4 || mF[j] < 1e-4) continue;
            let num = 0, den = 0;
            for (let c = 0; c < 3; c++) {
                const B = bgc[c][j] / mB[j], F = fgc[c][j] / mF[j], d = F - B;
                num += (orig[i + c] - B) * d; den += d * d;
            }
            if (den < 650) continue; // fondo y persona de color parecido: no se puede separar por color
            const ac = ss(num / den, 0.05, 0.95);
            alpha[j] = Math.min(al, ac * 0.85 + al * 0.15);
        }
        // Suavizado mínimo (≈1 px) para que el borde no quede dentado.
        alpha = K.boxBlur(alpha, w, h, 1);
        if (Math.min(w, h) >= 900) alpha = K.boxBlur(alpha, w, h, 1);

        // Descontaminación: se resta el color del fondo viejo en los píxeles semitransparentes.
        const fg = new Uint8ClampedArray(n * 4);
        for (let i = 0, j = 0; j < n; i += 4, j++) {
            const al = alpha[j];
            if (al > 0.98 || mB[j] < 1e-4) {
                fg[i] = orig[i]; fg[i + 1] = orig[i + 1]; fg[i + 2] = orig[i + 2];
            } else {
                const a = Math.max(al, 0.05);
                for (let c = 0; c < 3; c++) fg[i + c] = (orig[i + c] - (1 - a) * Bc(c, j)) / a;
            }
            fg[i + 3] = 255;
        }
        state.alpha = alpha;
        state.fg = fg;
    }

    // ---------- Composición ----------
    function hexRgb(hex) {
        const v = parseInt(hex.slice(1), 16);
        return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
    }

    // Alfa final = alfa automático + retoques del pincel (−1 quita, +1 recupera),
    // limitado por las zonas que quitó la varita (force: −1 = sin forzar).
    function finalAlpha(j) {
        let v = state.alpha[j] + state.edits[j];
        v = v < 0 ? 0 : v > 1 ? 1 : v;
        const f = state.force[j];
        return f >= 0 && f < v ? f : v;
    }

    // Color de la persona/logo en el píxel j (canal c) para un alfa a.
    function fgAt(j, c, a) {
        const i = j * 4;
        const k = state.edits[j] > 0 ? Math.min(1, state.edits[j]) : 0;   // «Recuperar» usa el original
        let F = state.fg[i + c] * (1 - k) + state.orig[i + c] * k;
        // Borde de una zona quitada con la varita: se resta el color de esa zona.
        const key = state.forceKey[j];
        if (key && a > 0 && a < 0.98) {
            const B = state.keys[key];
            F = (state.orig[i + c] - (1 - a) * B[c]) / a;
        }
        return F < 0 ? 0 : F > 255 ? 255 : F;
    }

    function composeRect(x0, y0, x1, y1) {
        const { w } = state;
        const out = state.out.data;
        const transparent = bgColor === 'transparent';
        const bgRgb = transparent ? [255, 255, 255] : hexRgb(bgColor);
        for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
                const j = y * w + x, i = j * 4;
                const a = finalAlpha(j);
                for (let c = 0; c < 3; c++) {
                    const F = fgAt(j, c, a);
                    out[i + c] = transparent ? F : F * a + bgRgb[c] * (1 - a);
                }
                out[i + 3] = transparent ? Math.round(a * 255) : 255;
            }
        }
    }

    function composeAll() {
        if (!state.out) state.out = new ImageData(state.w, state.h);
        composeRect(0, 0, state.w, state.h);
        state.canvas.getContext('2d').putImageData(state.out, 0, 0);
        paintView();
    }

    function updateRect(x0, y0, x1, y1) {
        x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(state.w, x1); y1 = Math.min(state.h, y1);
        if (x1 <= x0 || y1 <= y0) return;
        composeRect(x0, y0, x1, y1);
        state.canvas.getContext('2d').putImageData(state.out, 0, 0, x0, y0, x1 - x0, y1 - y0);
        paintView();
    }

    // ---------- Vista con zoom y desplazamiento ----------
    // v.scale: px de pantalla por px de trabajo cuando la imagen cabe completa (zoom 1).
    // v.zoom: 1 a 16. v.ox, v.oy: esquina superior izquierda visible (px de trabajo).
    function buildView() {
        previewInner.innerHTML = '';
        const wrap = document.createElement('div');
        wrap.className = 'fondo-stage';
        const view = document.createElement('canvas');
        view.className = 'fondo-view';
        const maxW = Math.min(820, (previewInner.clientWidth || 800) - 40);
        const maxH = Math.max(380, window.innerHeight - 170);
        const scale = Math.min(maxW / state.w, maxH / state.h, 1);
        view.width = Math.round(state.w * scale);
        view.height = Math.round(state.h * scale);
        const cursor = document.createElement('div');
        cursor.className = 'fondo-cursor';
        const bar = document.createElement('div');
        bar.className = 'fondo-zoombar';
        bar.innerHTML = `<button type="button" data-z="out" title="Alejar">${ico('minus')}</button><span class="fz-val">100%</span>` +
            `<button type="button" data-z="in" title="Acercar">${ico('plus')}</button><button type="button" data-z="fit" title="Ver completa">${ico('maximize')}</button>`;
        wrap.append(view, cursor, bar);
        previewInner.appendChild(wrap);
        const hint = document.createElement('div');
        hint.className = 'tip fondo-hint';
        hint.textContent = 'Rueda del ratón: zoom · Arrastra en modo «Mover» (o con la barra espaciadora / botón central) para desplazarte.';
        previewInner.appendChild(hint);
        state.canvas = document.createElement('canvas');
        state.canvas.width = state.w; state.canvas.height = state.h;
        state.view = { canvas: view, scale, cursor, bar, zoom: 1, ox: 0, oy: 0, showOriginal: false };
        bar.addEventListener('click', e => {
            const z = e.target.closest('button')?.dataset.z;
            if (!z) return;
            const cx = view.width / 2, cy = view.height / 2;
            if (z === 'in') zoomAt(1.6, cx, cy);
            else if (z === 'out') zoomAt(1 / 1.6, cx, cy);
            else { state.view.zoom = 1; state.view.ox = state.view.oy = 0; paintView(); }
        });
        attachBrush();
        composeAll();
    }

    const dispScale = () => state.view.scale * state.view.zoom;

    function clampView() {
        const v = state.view, ds = dispScale();
        const visW = v.canvas.width / ds, visH = v.canvas.height / ds;
        v.ox = Math.max(0, Math.min(state.w - visW, v.ox));
        v.oy = Math.max(0, Math.min(state.h - visH, v.oy));
    }

    // Acerca o aleja manteniendo fijo el punto de la imagen bajo (px, py).
    function zoomAt(factor, px, py) {
        const v = state.view;
        const before = dispScale();
        const wx = v.ox + px / before, wy = v.oy + py / before;
        v.zoom = Math.max(1, Math.min(16, v.zoom * factor));
        const after = dispScale();
        v.ox = wx - px / after; v.oy = wy - py / after;
        clampView();
        paintView();
    }

    let checker = null;
    function paintView() {
        const v = state.view;
        const ctx = v.canvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, v.canvas.width, v.canvas.height);
        if (bgColor === 'transparent' && !v.showOriginal) {
            if (!checker) {
                const t = document.createElement('canvas'); t.width = t.height = 16;
                const tc = t.getContext('2d');
                tc.fillStyle = '#fff'; tc.fillRect(0, 0, 16, 16);
                tc.fillStyle = '#d9d9d9'; tc.fillRect(0, 0, 8, 8); tc.fillRect(8, 8, 8, 8);
                checker = ctx.createPattern(t, 'repeat');
            }
            ctx.fillStyle = checker;
            ctx.fillRect(0, 0, v.canvas.width, v.canvas.height);
        }
        const ds = dispScale();
        // Con mucho zoom se ven los píxeles reales (sin suavizar) para retocar con precisión.
        ctx.imageSmoothingEnabled = ds < 2.5;
        ctx.imageSmoothingQuality = 'high';
        ctx.setTransform(ds, 0, 0, ds, -v.ox * ds, -v.oy * ds);
        ctx.drawImage(v.showOriginal ? state.source : state.canvas, 0, 0);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        const val = v.bar.querySelector('.fz-val');
        if (val) val.textContent = `${Math.round(v.zoom * 100)}%`;
    }

    // ---------- Deshacer por mosaicos (solo guarda la zona tocada) ----------
    const TILE = 64;
    let undoRec = null;
    function undoBegin() {
        undoRec = new Map();
        undoStack.push(undoRec);
        if (undoStack.length > UNDO_MAX) undoStack.shift();
        btnUndo.disabled = false;
    }
    function undoSave(x0, y0, x1, y1) {
        if (!undoRec) return;
        const { w, h } = state;
        const tx0 = Math.max(0, Math.floor(x0 / TILE)), ty0 = Math.max(0, Math.floor(y0 / TILE));
        const tx1 = Math.min(Math.ceil(w / TILE), Math.ceil(x1 / TILE)), ty1 = Math.min(Math.ceil(h / TILE), Math.ceil(y1 / TILE));
        for (let ty = ty0; ty < ty1; ty++) for (let tx = tx0; tx < tx1; tx++) {
            const key = ty * 100000 + tx;
            if (undoRec.has(key)) continue;
            const xs = tx * TILE, ys = ty * TILE, xe = Math.min(w, xs + TILE), ye = Math.min(h, ys + TILE);
            const n = (xe - xs) * (ye - ys);
            const e = new Float32Array(n), f = new Float32Array(n), k = new Uint8Array(n);
            let p = 0;
            for (let y = ys; y < ye; y++) for (let x = xs; x < xe; x++, p++) {
                const j = y * w + x;
                e[p] = state.edits[j]; f[p] = state.force[j]; k[p] = state.forceKey[j];
            }
            undoRec.set(key, { xs, ys, xe, ye, e, f, k });
        }
    }
    btnUndo.addEventListener('click', () => {
        if (!state || !undoStack.length) return;
        const rec = undoStack.pop();
        let minX = state.w, minY = state.h, maxX = 0, maxY = 0;
        rec.forEach(t => {
            let p = 0;
            for (let y = t.ys; y < t.ye; y++) for (let x = t.xs; x < t.xe; x++, p++) {
                const j = y * state.w + x;
                state.edits[j] = t.e[p]; state.force[j] = t.f[p]; state.forceKey[j] = t.k[p];
            }
            minX = Math.min(minX, t.xs); minY = Math.min(minY, t.ys); maxX = Math.max(maxX, t.xe); maxY = Math.max(maxY, t.ye);
        });
        btnUndo.disabled = !undoStack.length;
        updateRect(minX, minY, maxX, maxY);
    });

    // ---------- Pincel, varita y desplazamiento ----------
    const brushMode = () => document.querySelector('input[name="fondoBrush"]:checked')?.value || 'off';
    let spaceDown = false;
    document.addEventListener('keydown', e => { if (e.code === 'Space' && state && document.activeElement?.tagName !== 'INPUT') { spaceDown = true; if (state.view) state.view.canvas.style.cursor = 'grab'; e.preventDefault(); } });
    document.addEventListener('keyup', e => { if (e.code === 'Space') { spaceDown = false; if (state?.view) state.view.canvas.style.cursor = ''; } });

    function attachBrush() {
        const { canvas, cursor } = state.view;
        let painting = false, panning = null, last = null;
        const toWork = ev => {
            const rect = canvas.getBoundingClientRect();
            const px = (ev.clientX - rect.left) * canvas.width / rect.width;
            const py = (ev.clientY - rect.top) * canvas.height / rect.height;
            const ds = dispScale();
            return { x: state.view.ox + px / ds, y: state.view.oy + py / ds, px, py, cssX: ev.clientX - rect.left, cssY: ev.clientY - rect.top };
        };
        const showCursor = p => {
            const mode = brushMode();
            const brush = mode === 'erase' || mode === 'keep';
            cursor.style.display = brush && !spaceDown && !picking ? 'block' : 'none';
            const d = parseInt(brushSize.value, 10) || 30;
            cursor.style.width = cursor.style.height = `${d}px`;
            cursor.style.left = `${p.cssX}px`; cursor.style.top = `${p.cssY}px`;
            cursor.classList.toggle('erase', mode === 'erase');
            canvas.style.cursor = spaceDown || (mode === 'off' && !picking) ? 'grab' : (mode === 'wand' || picking ? 'crosshair' : 'none');
        };
        canvas.addEventListener('wheel', ev => {
            ev.preventDefault();
            const p = toWork(ev);
            zoomAt(ev.deltaY < 0 ? 1.25 : 0.8, p.px, p.py);
        }, { passive: false });
        canvas.addEventListener('pointermove', ev => {
            const p = toWork(ev);
            showCursor(p);
            if (panning) {
                const ds = dispScale();
                state.view.ox = panning.ox - (p.px - panning.px) / ds;
                state.view.oy = panning.oy - (p.py - panning.py) / ds;
                clampView();
                paintView();
                return;
            }
            if (!painting) return;
            stroke(last, p);
            last = p;
        });
        canvas.addEventListener('pointerleave', () => { cursor.style.display = 'none'; });
        canvas.addEventListener('pointerdown', ev => {
            const p = toWork(ev);
            if (picking) {
                const j = (Math.min(state.h - 1, Math.max(0, Math.floor(p.y))) * state.w + Math.min(state.w - 1, Math.max(0, Math.floor(p.x)))) * 4;
                keyColor = [state.orig[j], state.orig[j + 1], state.orig[j + 2]];
                picking = false;
                $('btnFondoPick').classList.remove('on');
                removeSolid(); composeAll();
                setStatus(`Fondo quitado: ${state.keyHex} (tomado con el gotero).`, true);
                return;
            }
            const mode = brushMode();
            ev.preventDefault();
            canvas.setPointerCapture(ev.pointerId);
            // Mover: modo «Ver», barra espaciadora o botón central del ratón.
            if (mode === 'off' || spaceDown || ev.button === 1) {
                panning = { px: p.px, py: p.py, ox: state.view.ox, oy: state.view.oy };
                return;
            }
            if (mode === 'wand') { wandRemove(Math.floor(p.x), Math.floor(p.y)); return; }
            undoBegin();
            painting = true;
            last = p;
            stroke(last, last);
        });
        const stop = () => { painting = false; panning = null; last = null; };
        canvas.addEventListener('pointerup', stop);
        canvas.addEventListener('pointercancel', stop);
    }

    // Pinta un trazo suave entre dos puntos (en px de trabajo). El tamaño del pincel es
    // en px de pantalla: con zoom, el mismo pincel retoca zonas más pequeñas.
    function stroke(a, b) {
        const mode = brushMode();
        if (mode !== 'erase' && mode !== 'keep') return;
        const target = mode === 'erase' ? -1 : 1;
        const radius = Math.max(0.6, (parseInt(brushSize.value, 10) || 30) / 2 / dispScale());
        const { w, h, edits, alpha, force } = state;
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(dist / (radius * 0.35)));
        let minX = w, minY = h, maxX = 0, maxY = 0;
        for (let s = 0; s <= steps; s++) {
            const cx = a.x + (b.x - a.x) * s / steps, cy = a.y + (b.y - a.y) * s / steps;
            const x0 = Math.max(0, Math.floor(cx - radius)), x1 = Math.min(w, Math.ceil(cx + radius));
            const y0 = Math.max(0, Math.floor(cy - radius)), y1 = Math.min(h, Math.ceil(cy + radius));
            undoSave(x0, y0, x1, y1);
            for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
                const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / radius;
                if (d >= 1) continue;
                const strengthAt = d < 0.7 ? 1 : 1 - (d - 0.7) / 0.3; // borde suave
                const j = y * w + x;
                // El retoque lleva el alfa final hacia 0 (quitar) o 1 (recuperar).
                const goal = target < 0 ? -alpha[j] : 1 - alpha[j];
                edits[j] += (goal - edits[j]) * strengthAt;
                if (target > 0 && strengthAt > 0.5) { force[j] = -1; state.forceKey[j] = 0; } // recuperar anula la varita
            }
            minX = Math.min(minX, x0); minY = Math.min(minY, y0); maxX = Math.max(maxX, x1); maxY = Math.max(maxY, y1);
        }
        updateRect(minX, minY, maxX, maxY);
    }

    // Varita mágica: quita la zona conectada del color donde se hace clic (por ejemplo,
    // el triángulo dentro de una «A» o el hueco de una «O»), con borde suavizado y sin halo.
    function wandRemove(sx, sy) {
        const { w, h, orig } = state;
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) return;
        const tol = parseInt($('fondoTol').value, 10) || 40;
        const s = (sy * w + sx) * 4;
        const B = [orig[s], orig[s + 1], orig[s + 2]];
        const n = w * h;
        const dist = j => { const i = j * 4; return Math.hypot(orig[i] - B[0], orig[i + 1] - B[1], orig[i + 2] - B[2]); };
        const region = new Uint8Array(n);
        const stack = new Int32Array(n);
        let sp = 0, minX = sx, minY = sy, maxX = sx, maxY = sy, count = 0;
        region[sy * w + sx] = 1; stack[sp++] = sy * w + sx;
        while (sp) {
            const j = stack[--sp], x = j % w, y = (j / w) | 0;
            count++;
            if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
            const nb = [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, y > 0 ? j - w : -1, y < h - 1 ? j + w : -1];
            for (const q of nb) if (q >= 0 && !region[q] && dist(q) <= tol) { region[q] = 1; stack[sp++] = q; }
        }
        if (count > n * 0.97) { K.toast('info', 'Esa zona es casi toda la imagen: baja la tolerancia.'); return; }
        // Color de este fondo (para corregir el borde) en la paleta de la varita.
        state.keys.push(B);
        const key = Math.min(255, state.keys.length - 1);
        const pad = 3;
        const x0 = Math.max(0, minX - pad), y0 = Math.max(0, minY - pad), x1 = Math.min(w, maxX + pad + 1), y1 = Math.min(h, maxY + pad + 1);
        undoBegin();
        undoSave(x0, y0, x1, y1);
        const bw = x1 - x0, bh = y1 - y0;
        // Anillo de 2 px alrededor de la zona: ahí está el borde suavizado de la letra.
        const zf = new Float32Array(bw * bh);
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) zf[(y - y0) * bw + (x - x0)] = region[y * w + x];
        const grown = K.boxBlur(zf, bw, bh, 2);
        // Color local de la letra/logo (lo que claramente NO es esta zona).
        const wF = new Float32Array(bw * bh), acc = [new Float32Array(bw * bh), new Float32Array(bw * bh), new Float32Array(bw * bh)];
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
            const j = y * w + x, p = (y - y0) * bw + (x - x0), i = j * 4;
            const f = dist(j) > tol * 1.5 ? 1 : 0;
            wF[p] = f; acc[0][p] = orig[i] * f; acc[1][p] = orig[i + 1] * f; acc[2][p] = orig[i + 2] * f;
        }
        const mF = K.boxBlur(wF, bw, bh, 4), fc = acc.map(a => K.boxBlur(a, bw, bh, 4));
        const lo = tol * 0.5;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
            const j = y * w + x, p = (y - y0) * bw + (x - x0), i = j * 4;
            if (grown[p] <= 0.001) continue;
            let a;
            const dj = dist(j);
            if (region[j] && dj <= lo) a = 0;
            else if (mF[p] > 1e-3) {
                let num = 0, den = 0;
                for (let c = 0; c < 3; c++) { const F = fc[c][p] / mF[p], d = F - B[c]; num += (orig[i + c] - B[c]) * d; den += d * d; }
                a = den > 100 ? Math.min(1, Math.max(0, num / den)) : (region[j] ? 0 : 1);
            } else a = region[j] ? 0 : 1;
            if (a >= 0.999) continue;
            const prev = state.force[j];
            if (prev < 0 || a < prev) { state.force[j] = a; state.forceKey[j] = key; }
        }
        updateRect(x0, y0, x1, y1);
        setStatus(`Zona quitada con la varita (${count.toLocaleString('es-MX')} px). Usa «Deshacer» si no era lo que querías.`, true);
    }

    // Mantener presionado para ver la foto original.
    const showOrig = on => { if (state && state.view) { state.view.showOriginal = on; paintView(); } };
    btnCompare.addEventListener('pointerdown', () => showOrig(true));
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => btnCompare.addEventListener(ev, () => showOrig(false)));

    // ---------- Controles ----------
    document.querySelectorAll('#fondoSwatches .swatch').forEach(sw => sw.addEventListener('click', e => {
        if (sw.classList.contains('swatch-custom') && e.target !== customColor) return;
        document.querySelectorAll('#fondoSwatches .swatch').forEach(s => s.classList.toggle('active', s === sw));
        bgColor = sw.dataset.color || customColor.value;
        if (state) composeAll();
    }));
    customColor.addEventListener('input', () => {
        document.querySelectorAll('#fondoSwatches .swatch').forEach(s => s.classList.toggle('active', s.classList.contains('swatch-custom')));
        bgColor = customColor.value;
        if (state) composeAll();
    });
    let edgeTimer = null;
    edge.addEventListener('input', () => {
        edgeVal.textContent = edge.value;
        if (!state) return;
        clearTimeout(edgeTimer);
        edgeTimer = setTimeout(() => { refine(); composeAll(); }, 150);
    });
    brushSize.addEventListener('input', () => { brushSizeVal.textContent = brushSize.value; });

    // ---------- Salidas ----------
    async function jpgBlob() {
        if (bgColor !== 'transparent') return K.canvasToBlob(state.canvas, 'image/jpeg', 0.95);
        // JPG no admite transparencia: se aplana sobre blanco.
        const c = document.createElement('canvas');
        c.width = state.w; c.height = state.h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(state.canvas, 0, 0);
        return K.canvasToBlob(c, 'image/jpeg', 0.95);
    }
    btnJpg.addEventListener('click', async () => {
        if (!state) return;
        K.downloadBlob(await jpgBlob(), `${K.baseName(state.name)}-fondo.jpg`);
    });
    btnPng.addEventListener('click', async () => {
        if (!state) return;
        const c = document.createElement('canvas');
        c.width = state.w; c.height = state.h;
        const img = new ImageData(state.w, state.h);
        const n = state.w * state.h;
        for (let j = 0, i = 0; j < n; j++, i += 4) {
            const a = finalAlpha(j);
            for (let ch = 0; ch < 3; ch++) img.data[i + ch] = fgAt(j, ch, a);
            img.data[i + 3] = Math.round(a * 255);
        }
        c.getContext('2d').putImageData(img, 0, 0);
        K.downloadBlob(await K.canvasToBlob(c, 'image/png'), `${K.baseName(state.name)}-sin-fondo.png`);
    });
    btnToPrint.addEventListener('click', async () => {
        if (!state) return;
        const png = bgColor === 'transparent';
        const blob = png ? await K.canvasToBlob(state.canvas, 'image/png') : await jpgBlob();
        await K.sendToPrint([{ blob, name: `${K.baseName(state.name)}-fondo.${png ? 'png' : 'jpg'}` }]);
    });

    function resetPanel() {
        state = null;
        undoStack.length = 0;
        dz.classList.remove('loaded');
        previewInner.innerHTML = '';
        emptyState.style.display = '';
        previewInner.appendChild(emptyState);
        setStatus('');
        edge.value = 0; edgeVal.textContent = '0';
        outButtons.forEach(b => { b.disabled = true; });
    }
    // Para pruebas automáticas: coordenadas de pantalla de un punto de la imagen.
    window.PSFondo = {
        toScreen(x, y) {
            const v = state.view, r = v.canvas.getBoundingClientRect(), ds = dispScale();
            const k = r.width / v.canvas.width;
            return { x: r.left + (x - v.ox) * ds * k, y: r.top + (y - v.oy) * ds * k, zoom: v.zoom };
        }
    };

    $('btnResetFondoPanel')?.addEventListener('click', () => {
        if (!state) { K.toast('info', 'El panel ya está vacío.'); return; }
        resetPanel();
    });
})();
