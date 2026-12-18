/* ============================================================
   HERRAMIENTA · ESCÁNER DE DOCUMENTOS (fotos de celular)
   ------------------------------------------------------------
   1. Detecta las 4 esquinas del papel (Otsu + región mayor + casco
      convexo + cuadrilátero de área máxima). Se ajustan a mano con lupa.
   2. Endereza la perspectiva con una homografía (muestreo bilineal).
   3. Acabado: fotocopia B/N (iluminación pareja + umbral adaptativo),
      grises, color limpio u original.
   4. PDF a tamaño real; las INE se acomodan frente y vuelta en una carta.
   Sin librerías externas de visión: todo es JavaScript plano.
   Depende de: PSKit (js/shared.js) y jsPDF (index.html).
   ============================================================ */
(function () {
    'use strict';
    const K = window.PSKit;
    if (!K) return;
    const $ = id => document.getElementById(id);
    const boxBlur = K.boxBlur;

    const dz = $('scanDropzone');
    if (!dz) return;
    const input = $('scanFileInput');
    const listEl = $('scanList');
    const previewInner = $('scanPreviewInner');
    const emptyState = $('scanEmptyState');
    const selSize = $('scanSize');
    const strength = $('scanStrength');
    const strengthVal = $('scanStrengthVal');
    const btnDetect = $('btnScanDetect');
    const btnFull = $('btnScanFull');
    const btnRotate = $('btnScanRotate');
    const btnPdf = $('btnScanPdf');
    const btnJpg = $('btnScanJpg');
    const btnToPrint = $('btnScanToPrint');

    // Tamaños físicos (cm, en vertical). El documento toma la orientación de la foto.
    const SIZES = {
        carta: { w: 21.59, h: 27.94, dpi: 200 },
        oficio: { w: 21.59, h: 35.56, dpi: 200 },
        oficiomx: { w: 21.59, h: 34.04, dpi: 200 },
        a4: { w: 21.0, h: 29.7, dpi: 200 },
        media: { w: 13.97, h: 21.59, dpi: 220 },
        ine: { w: 5.398, h: 8.56, dpi: 350 } // ISO/IEC 7810 ID-1
    };
    const WORK_MAX = 2600;   // px: lado largo de la copia de trabajo de cada foto
    const MAX_FILES = 30;

    // Detección de INE: QR del reverso (jsQR, Apache-2.0) y cara del anverso
    // (MediaPipe Face Detection, Apache-2.0). Se descargan solo si aparece una credencial.
    const JSQR_URL = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
    const FACE_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/face_detection@0.4.1646425229/';
    const CARD_RATIO = 85.6 / 53.98;   // ISO/IEC 7810 ID-1
    const INE_SIDE_LABEL = { front: 'INE · anverso', back: 'INE · reverso' };

    // pages[i] = { file, name, thumbUrl, quad:[{x,y}×4] normalizados (TL,TR,BR,BL), size, detected }
    let pages = [];
    let current = -1;
    let work = null;     // { canvas, w, h } copia de trabajo de la foto actual
    let editor = null;   // { canvas, scale, handles[] }
    let resultCanvas = null;
    let processTimer = null;

    const filterMode = () => document.querySelector('input[name="scanFilter"]:checked')?.value || 'bw';

    // ================= Carga =================
    K.setupDropzone(dz, input, async files => {
        const arr = Array.from(files).filter(f => f.type.startsWith('image/'));
        if (!arr.length) { K.toast('error', 'Sube fotos (JPG, PNG o WebP).'); return; }
        if (pages.length + arr.length > MAX_FILES) { K.toast('error', `Máximo ${MAX_FILES} fotos a la vez.`); return; }
        K.showLoader('Leyendo fotos…');
        try {
            const first = pages.length;
            let ineFound = 0;
            for (let i = 0; i < arr.length; i++) {
                K.setLoaderMsg(`Detectando bordes ${i + 1} de ${arr.length}: ${arr[i].name}`);
                await K.nextFrame();
                const f = arr[i];
                const bmp = await K.fileToBitmap(f);
                const small = drawScaled(bmp, 480);
                const quad = detectQuad(small);
                const thumb = drawScaled(bmp, 140);
                const page = { file: f, name: f.name, thumbUrl: null, quad: quad.points, detected: quad.found, size: selSize.value, side: null, sideManual: false };
                // ¿Tiene forma de credencial? Entonces se confirma con QR o cara y se orienta.
                if (selSize.value === 'ine' || (quad.found && isCardShape(quad.points, small.width, small.height))) {
                    K.setLoaderMsg(`Revisando si es INE ${i + 1} de ${arr.length}…`);
                    const r = await analyzeIne(page.quad, drawScaled(bmp, 1800));
                    if (r.side || selSize.value === 'ine') {
                        page.size = 'ine';
                        page.side = r.side;
                        page.quad = r.quad;
                        if (r.side) ineFound++;
                    }
                }
                bmp.close?.();
                page.thumbUrl = URL.createObjectURL(await K.canvasToBlob(thumb, 'image/jpeg', 0.8));
                pages.push(page);
            }
            dz.classList.add('loaded');
            emptyState.style.display = 'none';
            [btnDetect, btnFull, btnRotate, btnPdf, btnJpg, btnToPrint].forEach(b => { b.disabled = false; });
            renderList();
            await selectPage(first);
            const missed = pages.slice(first).filter(p => !p.detected).length;
            if (ineFound) K.toast('success', `${ineFound} cara(s) de INE detectada(s) y orientada(s): anverso a la izquierda, reverso a la derecha.`);
            K.toast(missed ? 'info' : 'success', missed
                ? `${arr.length} foto(s). En ${missed} no se vio claro el borde: ajusta las esquinas a mano.`
                : `${arr.length} foto(s) listas. Revisa las esquinas y descarga.`);
        } catch (err) {
            console.error(err);
            K.toast('error', 'No se pudo abrir alguna foto.');
        } finally {
            K.hideLoader();
        }
    }, { zip: K.ZIP_ACCEPT.images });

    function drawScaled(src, maxDim) {
        const w = src.width, h = src.height;
        const r = Math.min(1, maxDim / Math.max(w, h));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * r));
        c.height = Math.max(1, Math.round(h * r));
        const ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(src, 0, 0, c.width, c.height);
        return c;
    }

    function renderList() {
        listEl.innerHTML = '';
        pages.forEach((p, i) => {
            const item = document.createElement('div');
            item.className = 'scan-item' + (i === current ? ' active' : '');
            const img = document.createElement('img');
            img.src = p.thumbUrl;
            img.alt = p.name;
            const meta = document.createElement('div');
            meta.className = 'scan-item-meta';
            meta.textContent = `${i + 1}. ${p.name}`;
            const tag = document.createElement('span');
            tag.className = 'scan-item-tag';
            tag.textContent = p.size === 'ine' ? (INE_SIDE_LABEL[p.side] || 'INE · lado sin identificar') : (p.size === 'auto' ? 'Auto' : (SIZES[p.size] ? selSize.querySelector(`option[value="${p.size}"]`).textContent.split('—')[0].trim() : ''));
            const actions = document.createElement('div');
            actions.className = 'scan-item-actions';
            const mk = (txt, title, fn, disabled) => {
                const b = document.createElement('button');
                b.type = 'button'; b.innerHTML = ico(txt); b.title = title; b.disabled = !!disabled;
                b.addEventListener('click', ev => { ev.stopPropagation(); fn(); });
                actions.appendChild(b);
            };
            mk('arrow-up', 'Mover antes', () => movePage(i, -1), i === 0);
            mk('arrow-down', 'Mover después', () => movePage(i, 1), i === pages.length - 1);
            mk('x', 'Quitar', () => removePage(i));
            item.append(img, meta, tag, actions);
            item.addEventListener('click', () => selectPage(i));
            listEl.appendChild(item);
        });
    }

    function movePage(i, d) {
        const j = i + d;
        if (j < 0 || j >= pages.length) return;
        [pages[i], pages[j]] = [pages[j], pages[i]];
        if (current === i) current = j; else if (current === j) current = i;
        renderList();
    }

    function removePage(i) {
        URL.revokeObjectURL(pages[i].thumbUrl);
        pages.splice(i, 1);
        if (!pages.length) { resetPanel(); return; }
        const next = Math.min(i, pages.length - 1);
        current = -1;
        selectPage(next);
    }

    function resetPanel() {
        pages.forEach(p => URL.revokeObjectURL(p.thumbUrl));
        pages = []; current = -1; work = null; editor = null; resultCanvas = null;
        listEl.innerHTML = '';
        dz.classList.remove('loaded');
        previewInner.innerHTML = '';
        emptyState.style.display = '';
        previewInner.appendChild(emptyState);
        [btnDetect, btnFull, btnRotate, btnPdf, btnJpg, btnToPrint].forEach(b => { b.disabled = true; });
    }
    $('btnResetScanPanel')?.addEventListener('click', () => {
        if (!pages.length) { K.toast('info', 'El panel ya está vacío.'); return; }
        if (!confirm('¿Quitar todas las fotos del escáner?')) return;
        resetPanel();
    });

    async function loadWork(page) {
        const bmp = await K.fileToBitmap(page.file);
        const canvas = drawScaled(bmp, WORK_MAX);
        bmp.close?.();
        return { canvas, w: canvas.width, h: canvas.height };
    }

    async function selectPage(i) {
        if (i < 0 || i >= pages.length) return;
        current = i;
        renderList();
        K.showLoader('Abriendo foto…');
        try {
            await K.nextFrame();
            work = await loadWork(pages[i]);
            selSize.value = pages[i].size;
            updateSideControl();
            buildEditor();
            await processCurrent();
        } finally {
            K.hideLoader();
        }
    }

    // ================= Detección de esquinas =================
    function detectQuad(canvas) {
        const w = canvas.width, h = canvas.height;
        const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
        const gray = new Float32Array(w * h);
        for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const blurred = boxBlur(gray, w, h, 2);
        const t = otsu(blurred);
        const inset = { found: false, points: [{ x: 0.04, y: 0.04 }, { x: 0.96, y: 0.04 }, { x: 0.96, y: 0.96 }, { x: 0.04, y: 0.96 }] };
        // Tercer candidato: distancia de color al fondo (mediana de la franja del borde).
        // Separa bien un papel con partes oscuras (encabezado magenta de la INE) de una mesa oscura.
        const border = [[], [], []];
        const bw = Math.max(2, Math.round(Math.min(w, h) * 0.03));
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            if (x >= bw && x < w - bw && y >= bw && y < h - bw) continue;
            const i = (y * w + x) * 4;
            border[0].push(data[i]); border[1].push(data[i + 1]); border[2].push(data[i + 2]);
        }
        const med = border.map(arr => { arr.sort((a, b) => a - b); return arr[arr.length >> 1]; });
        const dist = new Float32Array(w * h);
        for (let i = 0, j = 0; j < dist.length; i += 4, j++) {
            dist[j] = Math.min(255, Math.hypot(data[i] - med[0], data[i + 1] - med[1], data[i + 2] - med[2]));
        }
        const distB = boxBlur(dist, w, h, 2);
        // Umbral del modelo de fondo: lo que se aleje del color de la mesa más que el 95 %
        // de su propia variación (textura de madera, sombras) es papel. Más estable que Otsu
        // cuando el documento tiene zonas oscuras de color.
        const bd = [];
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            if (x >= bw && x < w - bw && y >= bw && y < h - bw) continue;
            bd.push(distB[y * w + x]);
        }
        bd.sort((a, b) => a - b);
        const tD = Math.min(otsu(distB), bd[Math.floor(bd.length * 0.95)] * 1.6 + 12);

        let best = null;
        for (const mode of ['bright', 'dark', 'color']) {
            let bin = new Uint8Array(w * h);
            for (let k = 0; k < bin.length; k++) {
                bin[k] = (mode === 'bright' ? blurred[k] > t : mode === 'dark' ? blurred[k] <= t : distB[k] > tD) ? 1 : 0;
            }
            const bright = mode !== 'dark';
            bin = morph(morph(bin, w, h, 2, false), w, h, 2, true); // apertura: quita ruido
            bin = morph(morph(bin, w, h, 3, true), w, h, 3, false); // cierre: rellena texto
            const comp = largestComponent(bin, w, h);
            if (!comp) continue;
            const frac = comp.area / (w * h);
            if (frac < 0.08 || frac > 0.985) continue;
            const touches = (comp.minX <= 1) + (comp.minY <= 1) + (comp.maxX >= w - 2) + (comp.maxY >= h - 2);
            // El papel no suele tocar los 4 bordes; si lo hace es el fondo.
            const score = frac * (touches >= 4 ? 0.2 : touches === 3 ? 0.6 : 1) * (bright ? 1.15 : 1);
            if (!best || score > best.score) best = { score, comp };
        }
        if (!best) return inset;
        const hull = convexHull(best.comp.edgePoints);
        if (hull.length < 4) return inset;
        const quad = maxAreaQuad(hull);
        const area = Math.abs(polyArea(quad));
        if (area < 0.08 * w * h) return inset;
        return { found: true, points: orderQuad(quad).map(p => ({ x: p.x / w, y: p.y / h })) };
    }

    function otsu(gray) {
        const hist = new Float64Array(256);
        for (let i = 0; i < gray.length; i++) hist[Math.max(0, Math.min(255, gray[i] | 0))]++;
        const total = gray.length;
        let sum = 0;
        for (let i = 0; i < 256; i++) sum += i * hist[i];
        let sumB = 0, wB = 0, best = 0, thr = 127;
        for (let i = 0; i < 256; i++) {
            wB += hist[i];
            if (!wB) continue;
            const wF = total - wB;
            if (!wF) break;
            sumB += i * hist[i];
            const mB = sumB / wB, mF = (sum - sumB) / wF;
            const between = wB * wF * (mB - mF) * (mB - mF);
            if (between > best) { best = between; thr = i; }
        }
        return thr;
    }

    // Erosión/dilatación binaria con caja (r) usando suma por ventana.
    function morph(bin, w, h, r, dilate) {
        const f = new Float32Array(bin.length);
        for (let i = 0; i < bin.length; i++) f[i] = bin[i];
        const m = boxBlur(f, w, h, r);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < out.length; i++) out[i] = dilate ? (m[i] > 0.001 ? 1 : 0) : (m[i] > 0.999 ? 1 : 0);
        return out;
    }

    function largestComponent(bin, w, h) {
        const label = new Int32Array(w * h);
        const stack = new Int32Array(w * h);
        let best = null, id = 0;
        for (let s = 0; s < bin.length; s++) {
            if (!bin[s] || label[s]) continue;
            id++;
            let sp = 0, area = 0, minX = w, minY = h, maxX = 0, maxY = 0;
            stack[sp++] = s; label[s] = id;
            while (sp) {
                const p = stack[--sp];
                const x = p % w, y = (p / w) | 0;
                area++;
                if (x < minX) minX = x; if (x > maxX) maxX = x;
                if (y < minY) minY = y; if (y > maxY) maxY = y;
                if (x > 0 && bin[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
                if (x < w - 1 && bin[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
                if (y > 0 && bin[p - w] && !label[p - w]) { label[p - w] = id; stack[sp++] = p - w; }
                if (y < h - 1 && bin[p + w] && !label[p + w]) { label[p + w] = id; stack[sp++] = p + w; }
            }
            if (!best || area > best.area) best = { id, area, minX, minY, maxX, maxY };
        }
        if (!best) return null;
        // Puntos extremos por renglón y por columna (bastan para el casco convexo).
        const pts = [];
        for (let y = best.minY; y <= best.maxY; y++) {
            let a = -1, b = -1;
            for (let x = best.minX; x <= best.maxX; x++) if (label[y * w + x] === best.id) { if (a < 0) a = x; b = x; }
            if (a >= 0) { pts.push({ x: a, y }); pts.push({ x: b + 1, y }); }
        }
        best.edgePoints = pts;
        return best;
    }

    function convexHull(points) {
        const p = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
        if (p.length < 3) return p;
        const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
        const lower = [], upper = [];
        for (const pt of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop(); lower.push(pt); }
        for (let i = p.length - 1; i >= 0; i--) { const pt = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop(); upper.push(pt); }
        upper.pop(); lower.pop();
        return lower.concat(upper);
    }

    function polyArea(q) {
        let a = 0;
        for (let i = 0; i < q.length; i++) { const j = (i + 1) % q.length; a += q[i].x * q[j].y - q[j].x * q[i].y; }
        return a / 2;
    }

    // Cuadrilátero inscrito de área máxima en el casco: arranca en los extremos
    // (x+y, x−y) y mejora cada vértice por turnos.
    function maxAreaQuad(hull) {
        const pick = f => hull.reduce((b, p) => (f(p) > f(b) ? p : b), hull[0]);
        let q = [pick(p => -(p.x + p.y)), pick(p => p.x - p.y), pick(p => p.x + p.y), pick(p => p.y - p.x)];
        for (let iter = 0; iter < 4; iter++) {
            for (let k = 0; k < 4; k++) {
                let bestP = q[k], bestA = Math.abs(polyArea(q));
                for (const p of hull) {
                    const t = q.slice(); t[k] = p;
                    const a = Math.abs(polyArea(orderQuad(t)));
                    if (a > bestA + 1e-6) { bestA = a; bestP = p; }
                }
                q[k] = bestP;
                q = orderQuad(q);
            }
        }
        return q;
    }

    // Ordena TL, TR, BR, BL por ángulo alrededor del centro.
    function orderQuad(q) {
        const cx = q.reduce((s, p) => s + p.x, 0) / 4, cy = q.reduce((s, p) => s + p.y, 0) / 4;
        const s = q.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
        // atan2 ordena desde −π: [TL, TR, BR, BL] empezando por el de menor x+y.
        let start = 0;
        for (let i = 1; i < 4; i++) if (s[i].x + s[i].y < s[start].x + s[start].y) start = i;
        return [0, 1, 2, 3].map(k => s[(start + k) % 4]);
    }

    // ================= Credenciales INE =================
    function quadDims(q, w, h) {
        const P = q.map(p => ({ x: p.x * w, y: p.y * h }));
        const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
        return { w: (d(P[0], P[1]) + d(P[3], P[2])) / 2, h: (d(P[0], P[3]) + d(P[1], P[2])) / 2 };
    }
    function isCardShape(q, w, h) {
        const d = quadDims(q, w, h);
        const r = Math.max(d.w, d.h) / Math.max(1, Math.min(d.w, d.h));
        return Math.abs(r - CARD_RATIO) / CARD_RATIO < 0.08;
    }
    const rot90 = q => [q[3], q[0], q[1], q[2]];   // gira el resultado 90° horario
    const rot180 = q => [q[2], q[3], q[0], q[1]];

    // Endereza el cuadrilátero (normalizado) a un rectángulo de pxW × pxH.
    function warpNormalized(canvas, q, pxW, pxH) {
        const spec = { pxW, pxH, q: q.map(p => ({ x: p.x * canvas.width, y: p.y * canvas.height })) };
        const img = warp(canvas, spec);
        const c = document.createElement('canvas');
        c.width = pxW; c.height = pxH;
        c.getContext('2d').putImageData(img, 0, 0);
        return c;
    }

    // Recorte de la tarjeta (fracciones 0..1) con margen blanco: jsQR necesita «zona de
    // silencio» alrededor del código y se confunde si hay varios QR en la misma imagen.
    function paddedCrop(canvas, fx, fy, fw, fh, pad = 40) {
        const sx = Math.round(fx * canvas.width), sy = Math.round(fy * canvas.height);
        const sw = Math.round(fw * canvas.width), sh = Math.round(fh * canvas.height);
        const c = document.createElement('canvas');
        c.width = sw + 2 * pad; c.height = sh + 2 * pad;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(canvas, sx, sy, sw, sh, pad, pad, sw, sh);
        return c;
    }

    async function findQR(canvas) {
        try { await K.loadScript(JSQR_URL); } catch (e) { return null; }
        if (typeof window.jsQR !== 'function') return null;
        const zones = [[0, 0, 1, 1], [0, 0, 0.5, 1], [0.5, 0, 0.5, 1], [0, 0, 0.34, 1], [0.33, 0, 0.34, 1], [0.66, 0, 0.34, 1], [0, 0, 1, 0.6], [0, 0.4, 1, 0.6]];
        let code = null;
        for (const z of zones) {
            const c = paddedCrop(canvas, ...z);
            const img = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
            code = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
            if (code) break;
        }
        if (!code) return null;
        // Los patrones de esquina del QR dicen hacia dónde está su «arriba».
        const L = code.location;
        const ang = Math.atan2(L.topRightCorner.y - L.topLeftCorner.y, L.topRightCorner.x - L.topLeftCorner.x) * 180 / Math.PI;
        return { upsideDown: Math.abs(ang) > 135, sideways: Math.abs(ang) > 45 && Math.abs(ang) <= 135, angle: ang };
    }

    let faceDetector = null, faceResolve = null;
    async function getFaceDetector() {
        if (faceDetector) return faceDetector;
        await K.loadScript(FACE_BASE + 'face_detection.js');
        if (!window.FaceDetection) throw new Error('No cargó el detector de rostros.');
        const fd = new window.FaceDetection({ locateFile: f => FACE_BASE + f });
        fd.setOptions({ model: 'full', minDetectionConfidence: 0.5 });
        fd.onResults(r => { const done = faceResolve; faceResolve = null; if (done) done(r.detections || []); });
        await fd.initialize();
        faceDetector = fd;
        return fd;
    }
    async function detectFaces(canvas) {
        try {
            const fd = await getFaceDetector();
            const p = new Promise(res => { faceResolve = res; });
            await fd.send({ image: canvas });
            return await p;
        } catch (e) {
            console.warn('Detección de rostro no disponible:', e);
            return [];
        }
    }
    // Confianza de la mejor cara. Un rostro de cabeza (o la foto fantasma pequeña) a veces
    // también se detecta, pero con menos confianza que el rostro derecho del titular; por
    // eso se COMPARAN las dos posiciones. No se pondera por tamaño: los falsos positivos
    // suelen ser cajas grandes de confianza baja.
    function faceStrength(dets) {
        let best = 0;
        for (const d of dets) {
            const sc = Array.isArray(d.score) ? d.score[0] : (d.score ?? d.V?.[0]?.ga ?? 0.5);
            if (sc > best) best = sc;
        }
        return best;
    }
    function rotate180Canvas(c) {
        const o = document.createElement('canvas');
        o.width = c.width; o.height = c.height;
        const ctx = o.getContext('2d');
        ctx.translate(c.width, c.height); ctx.rotate(Math.PI);
        ctx.drawImage(c, 0, 0);
        return o;
    }

    // Determina el lado de la INE y la gira para que quede como una credencial:
    // horizontal, con la foto y los datos a la izquierda (anverso) o con los QR
    // legibles (reverso). Devuelve { side: 'front'|'back'|null, quad }.
    async function analyzeIne(quad, canvas) {
        let q = quad.slice();
        const d = quadDims(q, canvas.width, canvas.height);
        if (d.h > d.w) q = rot90(q);                         // lado largo horizontal
        const W = 1200, H = Math.round(W / CARD_RATIO);
        const flat = warpNormalized(canvas, q, W, H);
        if (window.PSScanner) window.PSScanner.lastFlat = flat;

        // 1) Reverso: tiene QR (el propio código indica si está de cabeza).
        const qr = await findQR(flat);
        if (qr && !qr.sideways) return { side: 'back', quad: qr.upsideDown ? rot180(q) : q };

        // 2) Anverso: la foto del titular ocupa el ~40 % izquierdo de la credencial.
        //    Hipótesis A (derecha): rostro en la zona izquierda, tal cual.
        //    Hipótesis B (de cabeza): zona derecha girada 180°. Gana la cara más fuerte.
        const dA = await detectFaces(paddedCrop(flat, 0, 0, 0.45, 1, 0));
        const dB = await detectFaces(rotate180Canvas(paddedCrop(flat, 0.55, 0, 0.45, 1, 0)));
        const sA = faceStrength(dA), sB = faceStrength(dB);
        if (sA > 0 || sB > 0) return { side: 'front', quad: sB > sA ? rot180(q) : q };
        // Último intento: la tarjeta completa en ambas posiciones.
        const fA = faceStrength(await detectFaces(flat));
        const fB = faceStrength(await detectFaces(rotate180Canvas(flat)));
        if (fA > 0 || fB > 0) return { side: 'front', quad: fB > fA ? rot180(q) : q };

        return { side: null, quad: q };
    }

    // Ordena las INE en parejas: anverso (izq.) con reverso (der.).
    function pairIne(list) {
        const fronts = list.filter(x => x.page.side === 'front');
        const backs = list.filter(x => x.page.side === 'back');
        const unknown = list.filter(x => !x.page.side);
        const pairs = [];
        const n = Math.max(fronts.length, backs.length);
        for (let i = 0; i < n; i++) pairs.push([fronts[i] || unknown.shift() || null, backs[i] || unknown.shift() || null]);
        while (unknown.length) pairs.push([unknown.shift(), unknown.shift() || null]);
        return pairs.map(p => p.filter(Boolean));
    }

    // ================= Editor de esquinas =================
    function buildEditor() {
        previewInner.innerHTML = '';
        const row = document.createElement('div');
        row.className = 'scan-row';

        const edWrap = document.createElement('div');
        edWrap.className = 'scan-pane';
        const edLabel = document.createElement('div');
        edLabel.className = 'page-label';
        edLabel.textContent = 'Foto · arrastra las esquinas';
        const stage = document.createElement('div');
        stage.className = 'scan-stage';
        const canvas = document.createElement('canvas');
        const maxW = Math.min(620, Math.max(320, (previewInner.clientWidth || 900) / 2 - 30));
        const maxH = Math.max(360, window.innerHeight - 170);
        const scale = Math.min(maxW / work.w, maxH / work.h, 1);
        canvas.width = Math.round(work.w * scale);
        canvas.height = Math.round(work.h * scale);
        stage.appendChild(canvas);
        const loupe = document.createElement('canvas');
        loupe.className = 'scan-loupe';
        loupe.width = 150; loupe.height = 150;
        stage.appendChild(loupe);
        edWrap.append(edLabel, stage);

        const resWrap = document.createElement('div');
        resWrap.className = 'scan-pane';
        const resLabel = document.createElement('div');
        resLabel.className = 'page-label';
        resLabel.id = 'scanResultLabel';
        resLabel.textContent = 'Resultado';
        resultCanvas = document.createElement('canvas');
        resultCanvas.className = 'scan-result';
        resWrap.append(resLabel, resultCanvas);

        row.append(edWrap, resWrap);
        previewInner.appendChild(row);

        editor = { canvas, scale, stage, loupe, handles: [] };
        ['TL', 'TR', 'BR', 'BL'].forEach((name, k) => {
            const hd = document.createElement('div');
            hd.className = 'scan-handle';
            hd.title = `Esquina ${name}`;
            stage.appendChild(hd);
            editor.handles.push(hd);
            attachHandleDrag(hd, k);
        });
        drawEditor();
    }

    function drawEditor() {
        if (!editor) return;
        const { canvas, scale, handles } = editor;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(work.canvas, 0, 0, canvas.width, canvas.height);
        const q = pages[current].quad.map(p => ({ x: p.x * work.w * scale, y: p.y * work.h * scale }));
        // Oscurece lo que queda fuera del documento.
        ctx.save();
        ctx.fillStyle = 'rgba(10,12,25,.45)';
        ctx.beginPath();
        ctx.rect(0, 0, canvas.width, canvas.height);
        ctx.moveTo(q[0].x, q[0].y); for (let i = 3; i >= 0; i--) ctx.lineTo(q[i].x, q[i].y);
        ctx.closePath();
        ctx.fill('evenodd');
        ctx.restore();
        ctx.strokeStyle = '#5b6ef5';
        ctx.lineWidth = 2;
        ctx.beginPath();
        q.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.closePath();
        ctx.stroke();
        handles.forEach((hd, i) => { hd.style.left = `${q[i].x}px`; hd.style.top = `${q[i].y}px`; });
    }

    function attachHandleDrag(hd, k) {
        hd.addEventListener('pointerdown', e => {
            e.preventDefault();
            hd.setPointerCapture(e.pointerId);
            hd.classList.add('dragging');
            const move = ev => {
                const rect = editor.canvas.getBoundingClientRect();
                const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
                const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
                pages[current].quad[k] = { x, y };
                drawEditor();
                drawLoupe(x, y, ev.clientX - rect.left, ev.clientY - rect.top);
            };
            const up = () => {
                hd.classList.remove('dragging');
                editor.loupe.style.display = 'none';
                hd.removeEventListener('pointermove', move);
                hd.removeEventListener('pointerup', up);
                hd.removeEventListener('pointercancel', up);
                scheduleProcess();
            };
            hd.addEventListener('pointermove', move);
            hd.addEventListener('pointerup', up);
            hd.addEventListener('pointercancel', up);
            move(e);
        });
    }

    // Lupa ×4 sobre la foto de trabajo, con mira, para colocar la esquina exacta.
    function drawLoupe(nx, ny, px, py) {
        const L = editor.loupe, ctx = L.getContext('2d');
        const zoom = 4 * editor.scale; // px de lupa por px de trabajo
        const sw = L.width / zoom, sh = L.height / zoom;
        ctx.fillStyle = '#111'; ctx.fillRect(0, 0, L.width, L.height);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(work.canvas, nx * work.w - sw / 2, ny * work.h - sh / 2, sw, sh, 0, 0, L.width, L.height);
        ctx.strokeStyle = '#ff3b5c'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(L.width / 2, 0); ctx.lineTo(L.width / 2, L.height); ctx.moveTo(0, L.height / 2); ctx.lineTo(L.width, L.height / 2); ctx.stroke();
        L.style.display = 'block';
        // La lupa se aleja del dedo/cursor para no taparlo.
        const right = px < editor.canvas.width / 2;
        L.style.left = `${right ? px + 30 : px - 30 - L.width}px`;
        L.style.top = `${Math.max(0, py - L.height - 20)}px`;
    }

    btnDetect.addEventListener('click', () => {
        if (current < 0) return;
        const q = detectQuad(drawScaled(work.canvas, 480));
        pages[current].quad = q.points;
        pages[current].detected = q.found;
        if (pages[current].size === 'ine') {
            analyzeIne(pages[current].quad, work.canvas).then(r => {
                pages[current].quad = r.quad;
                if (!pages[current].sideManual) pages[current].side = r.side;
                updateSideControl(); renderList(); drawEditor(); scheduleProcess();
            });
        }
        drawEditor();
        scheduleProcess();
        K.toast(q.found ? 'success' : 'info', q.found ? 'Bordes detectados.' : 'No se distinguió el papel del fondo: ajusta las esquinas a mano.');
    });
    btnFull.addEventListener('click', () => {
        if (current < 0) return;
        pages[current].quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
        drawEditor();
        scheduleProcess();
    });
    // Girar el resultado 90° = rotar qué esquina es la superior izquierda.
    btnRotate.addEventListener('click', () => {
        if (current < 0) return;
        const q = pages[current].quad;
        pages[current].quad = [q[3], q[0], q[1], q[2]];
        drawEditor();
        scheduleProcess();
    });
    selSize.addEventListener('change', async () => {
        if (current < 0) return;
        const page = pages[current];
        page.size = selSize.value;
        if (page.size === 'ine' && !page.sideManual) {
            K.showLoader('Orientando credencial…');
            try {
                const r = await analyzeIne(page.quad, work.canvas);
                page.quad = r.quad;
                page.side = r.side;
                drawEditor();
            } finally { K.hideLoader(); }
        }
        updateSideControl();
        renderList();
        scheduleProcess();
    });

    // Corrección manual del lado de la INE (si la detección automática no acertó).
    const sideSel = $('scanIneSide');
    function updateSideControl() {
        const field = $('scanIneSideField');
        if (!field) return;
        const page = pages[current];
        field.style.display = page && page.size === 'ine' ? '' : 'none';
        if (page) sideSel.value = page.side || '';
    }
    sideSel?.addEventListener('change', () => {
        if (current < 0) return;
        pages[current].side = sideSel.value || null;
        pages[current].sideManual = true;
        renderList();
    });
    document.querySelectorAll('input[name="scanFilter"]').forEach(r => r.addEventListener('change', () => {
        $('scanStrengthField').style.display = filterMode() === 'none' ? 'none' : '';
        scheduleProcess();
    }));
    strength.addEventListener('input', () => { strengthVal.textContent = strength.value; scheduleProcess(); });

    function scheduleProcess() {
        clearTimeout(processTimer);
        processTimer = setTimeout(processCurrent, 200);
    }

    // ================= Enderezado y acabado =================
    // Medidas de salida (px y cm) según el tamaño elegido y la forma del cuadrilátero.
    function outputSpec(page, srcW, srcH) {
        const q = page.quad.map(p => ({ x: p.x * srcW, y: p.y * srcH }));
        const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
        const estW = (d(q[0], q[1]) + d(q[3], q[2])) / 2;
        const estH = (d(q[0], q[3]) + d(q[1], q[2])) / 2;
        const landscape = estW > estH;
        if (page.size === 'auto' || !SIZES[page.size]) {
            return { pxW: Math.max(1, Math.round(estW)), pxH: Math.max(1, Math.round(estH)), cmW: null, cmH: null, q };
        }
        const s = SIZES[page.size];
        const cmW = landscape ? s.h : s.w, cmH = landscape ? s.w : s.h;
        // Resolución del tamaño elegido, sin inventar más detalle del que trae la foto (×1.5 máx.).
        let dpi = s.dpi;
        const srcDpi = Math.max(estW / (cmW / 2.54), estH / (cmH / 2.54));
        dpi = Math.max(100, Math.min(dpi, srcDpi * 1.5));
        return { pxW: Math.round(cmW / 2.54 * dpi), pxH: Math.round(cmH / 2.54 * dpi), cmW, cmH, q };
    }

    // Homografía que lleva (u,v) del rectángulo de salida a (x,y) en la foto.
    function homography(dst, srcQ) {
        const A = [], b = [];
        for (let i = 0; i < 4; i++) {
            const { x: u, y: v } = dst[i], { x, y } = srcQ[i];
            A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
            A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
        }
        // Eliminación gaussiana con pivoteo parcial.
        for (let c = 0; c < 8; c++) {
            let piv = c;
            for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
            [A[c], A[piv]] = [A[piv], A[c]]; [b[c], b[piv]] = [b[piv], b[c]];
            for (let r = 0; r < 8; r++) {
                if (r === c) continue;
                const f = A[r][c] / A[c][c];
                if (!f) continue;
                for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
                b[r] -= f * b[c];
            }
        }
        return b.map((v, i) => v / A[i][i]);
    }

    function warp(srcCanvas, spec) {
        const sw = srcCanvas.width, sh = srcCanvas.height;
        const sdata = srcCanvas.getContext('2d').getImageData(0, 0, sw, sh).data;
        const W = spec.pxW, H = spec.pxH;
        const hm = homography([{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }], spec.q);
        const out = new ImageData(W, H);
        const o = out.data;
        let k = 0;
        for (let v = 0; v < H; v++) {
            const vv = v + 0.5;
            for (let u = 0; u < W; u++, k += 4) {
                const uu = u + 0.5;
                const den = hm[6] * uu + hm[7] * vv + 1;
                let x = (hm[0] * uu + hm[1] * vv + hm[2]) / den - 0.5;
                let y = (hm[3] * uu + hm[4] * vv + hm[5]) / den - 0.5;
                if (x < 0) x = 0; else if (x > sw - 1.001) x = sw - 1.001;
                if (y < 0) y = 0; else if (y > sh - 1.001) y = sh - 1.001;
                const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
                const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
                const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
                o[k] = sdata[i00] * w00 + sdata[i10] * w10 + sdata[i01] * w01 + sdata[i11] * w11;
                o[k + 1] = sdata[i00 + 1] * w00 + sdata[i10 + 1] * w10 + sdata[i01 + 1] * w01 + sdata[i11 + 1] * w11;
                o[k + 2] = sdata[i00 + 2] * w00 + sdata[i10 + 2] * w10 + sdata[i01 + 2] * w01 + sdata[i11 + 2] * w11;
                o[k + 3] = 255;
            }
        }
        return out;
    }

    // Estima el "blanco del papel" en cada punto: reduce, toma máximos locales
    // (borra el texto), suaviza y vuelve a escalar. Quita sombras e iluminación dispareja.
    function paperWhite(lum, w, h) {
        const f = 8;
        const sw = Math.max(1, Math.ceil(w / f)), sh = Math.max(1, Math.ceil(h / f));
        const small = new Float32Array(sw * sh);
        for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
            let m = 0;
            for (let yy = y * f; yy < Math.min(h, y * f + f); yy++) for (let xx = x * f; xx < Math.min(w, x * f + f); xx++) {
                const v = lum[yy * w + xx]; if (v > m) m = v;
            }
            small[y * sw + x] = m;
        }
        // Máximo local (radio 2 celdas) para cubrir letras gruesas, luego suavizado.
        const mx = new Float32Array(small.length);
        for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
            let m = 0;
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
                const yy = Math.min(sh - 1, Math.max(0, y + dy)), xx = Math.min(sw - 1, Math.max(0, x + dx));
                const v = small[yy * sw + xx]; if (v > m) m = v;
            }
            mx[y * sw + x] = m;
        }
        const sm = boxBlur(boxBlur(mx, sw, sh, 3), sw, sh, 3);
        const out = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
            const gy = Math.min(sh - 1.001, Math.max(0, (y + 0.5) / f - 0.5)), y0 = gy | 0, fy = gy - y0;
            for (let x = 0; x < w; x++) {
                const gx = Math.min(sw - 1.001, Math.max(0, (x + 0.5) / f - 0.5)), x0 = gx | 0, fx = gx - x0;
                const a = sm[y0 * sw + x0], b = sm[y0 * sw + x0 + 1] ?? a, c = sm[(y0 + 1) * sw + x0] ?? a, d = sm[(y0 + 1) * sw + x0 + 1] ?? a;
                out[y * w + x] = Math.max(30, a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy);
            }
        }
        return out;
    }

    function applyFilter(img, mode, s) {
        if (mode === 'none') return img;
        const { width: w, height: h, data: d } = img;
        const n = w * h;
        const lum = new Float32Array(n);
        for (let i = 0, j = 0; j < n; i += 4, j++) lum[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const white = paperWhite(lum, w, h);
        const k = s / 100; // 0..1
        if (mode === 'color') {
            // Blanquea el papel y realza el contraste conservando el color.
            const black = 20 + 60 * k;
            for (let i = 0, j = 0; j < n; i += 4, j++) {
                const g = 255 / white[j];
                for (let c = 0; c < 3; c++) {
                    const v = d[i + c] * g;
                    d[i + c] = Math.max(0, Math.min(255, (v - black) * 255 / (255 - black)));
                }
            }
            return img;
        }
        const norm = new Float32Array(n);
        for (let j = 0; j < n; j++) norm[j] = Math.min(255, lum[j] * 255 / white[j]);
        if (mode === 'gray') {
            const black = 30 + 90 * k;
            for (let i = 0, j = 0; j < n; i += 4, j++) {
                const v = Math.max(0, Math.min(255, (norm[j] - black) * 255 / (255 - black)));
                d[i] = d[i + 1] = d[i + 2] = v;
            }
            return img;
        }
        // Fotocopia B/N: umbral adaptativo sobre la imagen ya emparejada.
        const r = Math.max(6, Math.round(Math.min(w, h) / 45));
        const mean = boxBlur(norm, w, h, r);
        const bias = 0.04 + 0.16 * k;           // más intensidad = trazos más gruesos y oscuros
        const ceiling = 200 + 40 * k;           // nada más claro que esto se vuelve negro
        for (let i = 0, j = 0; j < n; i += 4, j++) {
            const t = Math.min(mean[j] * (1 - bias), ceiling);
            // Rampa corta alrededor del umbral: bordes de letra suaves, sin escalones.
            const v = Math.max(0, Math.min(255, (norm[j] - t + 7) * (255 / 14)));
            d[i] = d[i + 1] = d[i + 2] = v;
        }
        return img;
    }

    // Procesa una página completa y devuelve {canvas, spec}.
    function renderPage(page, srcCanvas) {
        const spec = outputSpec(page, srcCanvas.width, srcCanvas.height);
        // Se reduce la foto a ~1.3× la salida antes de enderezar: evita el «aliasing» del texto.
        const ratio = Math.min(1, 1.3 * Math.max(spec.pxW, spec.pxH) / Math.max(
            Math.hypot(spec.q[0].x - spec.q[2].x, spec.q[0].y - spec.q[2].y),
            Math.hypot(spec.q[1].x - spec.q[3].x, spec.q[1].y - spec.q[3].y)) * 1.0);
        let src = srcCanvas, q = spec.q;
        if (ratio < 0.95) {
            src = drawScaled(srcCanvas, Math.max(srcCanvas.width, srcCanvas.height) * ratio);
            const f = src.width / srcCanvas.width;
            q = spec.q.map(p => ({ x: p.x * f, y: p.y * f }));
        }
        const img = applyFilter(warp(src, { ...spec, q }), filterMode(), parseInt(strength.value, 10) || 0);
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        c.getContext('2d').putImageData(img, 0, 0);
        return { canvas: c, spec };
    }

    let lastResult = null;
    async function processCurrent() {
        if (current < 0 || !work) return;
        const { canvas, spec } = renderPage(pages[current], work.canvas);
        lastResult = { canvas, spec };
        if (!resultCanvas) return;
        const maxW = editor ? editor.canvas.width : 600, maxH = editor ? editor.canvas.height : 700;
        const r = Math.min(maxW / canvas.width, maxH / canvas.height, 1);
        resultCanvas.width = Math.round(canvas.width * r);
        resultCanvas.height = Math.round(canvas.height * r);
        const ctx = resultCanvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(canvas, 0, 0, resultCanvas.width, resultCanvas.height);
        const label = $('scanResultLabel');
        if (label) label.textContent = spec.cmW
            ? `Resultado · ${spec.cmW.toFixed(2)} × ${spec.cmH.toFixed(2)} cm · ${canvas.width} × ${canvas.height} px`
            : `Resultado · ${canvas.width} × ${canvas.height} px (proporción de la foto)`;
    }

    // ================= Salidas =================
    btnJpg.addEventListener('click', async () => {
        if (!lastResult) return;
        const blob = await K.canvasToBlob(lastResult.canvas, 'image/jpeg', 0.92);
        K.downloadBlob(blob, `${K.baseName(pages[current].name)}-escaneado.jpg`);
    });

    // Renderiza todas las páginas INE (en orden) y las devuelve emparejadas.
    async function renderInePairs(onEach) {
        const list = [];
        for (let i = 0; i < pages.length; i++) {
            if (pages[i].size !== 'ine') continue;
            if (onEach) await onEach(i);
            const w = i === current && work ? work : await loadWork(pages[i]);
            list.push({ page: pages[i], index: i, ...renderPage(pages[i], w.canvas) });
        }
        return pairIne(list);
    }

    // Diálogo de credencial: ¿una cara o las dos en la misma hoja?
    function askIneChoice(hasPair, sideLabel, existing) {
        return new Promise(resolve => {
            const m = $('modalIneSend');
            $('ineSendBoth').disabled = !hasPair;
            $('ineSendBothNote').textContent = hasPair ? 'Anverso a la izquierda y reverso a la derecha, como el preset Credencial.' : 'Carga también la otra cara de esta credencial para imprimirlas juntas.';
            $('ineSendOneLabel').textContent = `Solo esta cara (${sideLabel})`;
            $('ineReplaceRow').style.display = existing ? '' : 'none';
            $('ineReplaceCount').textContent = existing;
            $('ineReplace').checked = true;
            const done = val => {
                m.classList.remove('on');
                ['ineSendBoth', 'ineSendOne', 'ineSendCancel'].forEach(id => { $(id).onclick = null; });
                resolve(val && { mode: val, replace: $('ineReplace').checked });
            };
            $('ineSendBoth').onclick = () => done('both');
            $('ineSendOne').onclick = () => done('one');
            $('ineSendCancel').onclick = () => done(null);
            m.onclick = ev => { if (ev.target === m) done(null); };
            m.classList.add('on');
            (hasPair ? $('ineSendBoth') : $('ineSendOne')).focus();
        });
    }

    btnToPrint.addEventListener('click', async () => {
        if (!lastResult) return;
        const page = pages[current];
        if (page.size === 'ine') {
            // Pareja (anverso + reverso) a la que pertenece la cara que se está viendo.
            K.showLoader('Preparando credencial…');
            let pairs;
            try { pairs = await renderInePairs(); } finally { K.hideLoader(); }
            const pair = pairs.find(pr => pr.some(it => it.index === current)) || [];
            const mine = pair.find(it => it.index === current);
            const hasPair = pair.length === 2;
            const sideLabel = page.side === 'back' ? 'reverso' : page.side === 'front' ? 'anverso' : 'credencial';
            const choice = await askIneChoice(hasPair, sideLabel, window.PrintStudio?.count?.() || 0);
            if (!choice) return;
            const chosen = choice.mode === 'both' ? pair : [mine];
            const items = [];
            for (const it of chosen) {
                const label = it.page.side === 'back' ? 'reverso' : 'anverso';
                items.push({ blob: await K.canvasToBlob(it.canvas, 'image/jpeg', 0.93), name: `INE-${label}-${K.baseName(it.page.name)}.jpg` });
            }
            // Formato credencial «Lado a lado»: anverso a la izquierda, reverso a la derecha,
            // 1 copia de cada una, y se abre la impresión directamente.
            await K.sendToPrint(items, { preset: 'credencial', disposition: 'h-side', replace: choice.replace, copies: 1, print: true });
            return;
        }
        const blob = await K.canvasToBlob(lastResult.canvas, 'image/jpeg', 0.92);
        await K.sendToPrint([{ blob, name: `${K.baseName(pages[current].name)}-escaneado.jpg` }]);
    });

    btnPdf.addEventListener('click', async () => {
        if (!pages.length) return;
        if (!window.jspdf) { K.toast('error', 'No cargó jsPDF.'); return; }
        btnPdf.disabled = true;
        K.showLoader('Preparando PDF…');
        try {
            const { jsPDF } = window.jspdf;
            let pdf = null;
            const addPage = (wCm, hCm) => {
                const orient = wCm > hCm ? 'landscape' : 'portrait';
                if (!pdf) pdf = new jsPDF({ orientation: orient, unit: 'cm', format: [wCm, hCm], compress: true });
                else pdf.addPage([wCm, hCm], orient);
            };
            const carta = K.PAPERS.carta;
            // Credenciales: una pareja por hoja carta, a tamaño real, en la misma fila:
            // anverso a la izquierda y reverso a la derecha (como una fotocopia de INE).
            const placeIne = pair => {
                addPage(carta.w, carta.h);
                const cw = 8.56, ch = 5.398, gap = 0.8;
                const x0 = (carta.w - (2 * cw + gap)) / 2, y0 = 3.0;
                pair.forEach(it => {
                    const slot = it.page.side === 'back' ? 1 : (it.page.side === 'front' ? 0 : pair.indexOf(it));
                    const data = it.canvas.toDataURL('image/jpeg', 0.92);
                    pdf.addImage(data, 'JPEG', x0 + slot * (cw + gap), y0, cw, ch, undefined, 'FAST');
                });
            };
            let inesDone = false;
            for (let i = 0; i < pages.length; i++) {
                if (pages[i].size === 'ine') {
                    if (inesDone) continue;
                    inesDone = true;
                    const pairs = await renderInePairs(async k => { K.setLoaderMsg(`Procesando INE ${k + 1} de ${pages.length}…`); await K.nextFrame(); });
                    pairs.forEach(placeIne);
                    continue;
                }
                K.setLoaderMsg(`Procesando ${i + 1} de ${pages.length}: ${pages[i].name}`);
                await K.nextFrame();
                const w = i === current && work ? work : await loadWork(pages[i]);
                const { canvas, spec } = renderPage(pages[i], w.canvas);
                const data = canvas.toDataURL('image/jpeg', 0.9);
                if (spec.cmW) {
                    addPage(spec.cmW, spec.cmH);
                    pdf.addImage(data, 'JPEG', 0, 0, spec.cmW, spec.cmH, undefined, 'FAST');
                } else {
                    // Automático: se encaja en una carta con 5 mm de margen.
                    const land = canvas.width > canvas.height;
                    const pw = land ? carta.h : carta.w, ph = land ? carta.w : carta.h, m = 0.5;
                    const r = Math.min((pw - 2 * m) / canvas.width, (ph - 2 * m) / canvas.height);
                    const dw = canvas.width * r, dh = canvas.height * r;
                    addPage(pw, ph);
                    pdf.addImage(data, 'JPEG', (pw - dw) / 2, (ph - dh) / 2, dw, dh, undefined, 'FAST');
                }
            }
            pdf.save(`escaneo-${K.stamp()}.pdf`);
            K.toast('success', 'PDF listo. Imprime en Tamaño real / 100%.');
        } catch (err) {
            console.error(err);
            K.toast('error', 'No se pudo generar el PDF.');
        } finally {
            K.hideLoader();
            btnPdf.disabled = false;
        }
    });

    // Para pruebas automáticas y depuración.
    window.PSScanner = { detectQuad, homography, orderQuad, analyzeIne, getPages: () => pages };
})();
