/* ============================================================
   HERRAMIENTA · COPIAS DE UN PDF POR HOJA (tarjetas, gafetes, invitaciones)
   ------------------------------------------------------------
   • El PDF de salida inserta la página ORIGINAL como vector (pdf-lib):
     textos y logos se mantienen nítidos, no se rasterizan.
   • La medida de cada pieza sale del TrimBox del PDF (tamaño de corte
     real, ignora el sangrado de Canva/Illustrator); se puede cambiar.
   • Elige sola la orientación de la hoja y si conviene girar las piezas.
   • Frente y vuelta con espejo para impresión a doble cara.
   Depende de: PSKit (js/shared.js), pdf-lib y pdf.js (index.html).
   ============================================================ */
(function () {
    'use strict';
    const K = window.PSKit;
    if (!K) return;
    const $ = id => document.getElementById(id);
    const EPS = 1e-6;

    const dz = $('nupDropzone');
    const input = $('nupFileInput');
    const previewInner = $('nupPreviewInner');
    const emptyState = $('nupEmptyState');
    const sourceInfo = $('nupSourceInfo');
    const info = $('nupInfo');
    const selFront = $('nupPageFront');
    const selBack = $('nupPageBack');
    const chkDuplex = $('nupDuplex');
    const duplexFields = $('nupDuplexFields');
    const selFlip = $('nupFlip');
    const inW = $('nupW');
    const inH = $('nupH');
    const lockBtn = $('nupLock');
    const btnReal = $('nupRealSize');
    const selPaper = $('nupPaper');
    const chkRotate = $('nupAllowRotate');
    const inMargin = $('nupMargin');
    const inGap = $('nupGap');
    const chkMarks = $('nupMarks');
    const chkBorder = $('nupBorder');
    const chkBleed = $('nupBleed');
    const inSheets = $('nupSheets');
    const btnPdf = $('btnNupPdf');
    const btnOpen = $('btnNupOpen');
    if (!dz) return;

    // Estado del archivo cargado.
    // pages[i] = { wCm, hCm (orientados, tamaño de corte), rotate (0/90/180/270) }
    let src = null; // { kind:'pdf'|'image', name, bytes?, pdfjs?, pages:[], bitmap?, mime? }
    let lockAspect = true;
    let orientMode = 'auto';
    const thumbCache = new Map(); // índice de página → canvas de vista previa

    function resetPanel() {
        src = null;
        thumbCache.clear();
        dz.classList.remove('loaded');
        previewInner.innerHTML = '';
        emptyState.style.display = '';
        previewInner.appendChild(emptyState);
        sourceInfo.style.display = 'none';
        selFront.innerHTML = ''; selBack.innerHTML = '';
        chkDuplex.checked = false;
        duplexFields.style.display = 'none';
        inW.value = ''; inH.value = '';
        btnPdf.disabled = true; btnOpen.disabled = true;
        info.className = 'viability idle';
        info.textContent = 'Sube un PDF o imagen para calcular';
    }
    $('btnResetNupPanel')?.addEventListener('click', () => {
        if (!src) { K.toast('info', 'El panel ya está en sus valores predeterminados.'); return; }
        if (!confirm('¿Limpiar el panel de copias?')) return;
        resetPanel();
    });

    // ---------- Carga ----------
    K.setupDropzone(dz, input, async files => {
        const file = files[0];
        if (!file) return;
        const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
        const isImg = file.type.startsWith('image/');
        if (!isPdf && !isImg) { K.toast('error', 'Sube un PDF o una imagen (JPG/PNG).'); return; }
        if (file.size > 80 * 1024 * 1024) { K.toast('error', 'Archivo demasiado grande (máx. 80 MB).'); return; }
        K.showLoader('Leyendo diseño…');
        try {
            thumbCache.clear();
            src = isPdf ? await loadPdf(file) : await loadImage(file);
            fillPageSelects();
            applyRealSize();
            dz.classList.add('loaded');
            emptyState.style.display = 'none';
            sourceInfo.style.display = 'block';
            const p = src.pages[0];
            sourceInfo.innerHTML = `<b>${K.esc(src.name)}</b><br>` + (src.kind === 'pdf'
                ? `${src.pages.length} página(s) · tamaño de corte ${p.wCm.toFixed(2)} × ${p.hCm.toFixed(2)} cm` +
                  (p.bleed > 0.5 ? ` · sangrado ${(p.bleed / K.MM_TO_PT).toFixed(1)} mm` : '')
                : `${src.bitmap.width} × ${src.bitmap.height} px · se toma a 300 DPI = ${p.wCm.toFixed(2)} × ${p.hCm.toFixed(2)} cm`);
            btnPdf.disabled = false; btnOpen.disabled = false;
            await render();
            K.toast('success', 'Diseño cargado. Ajusta la medida y descarga el PDF.');
        } catch (err) {
            console.error(err);
            K.toast('error', err.message || 'No se pudo abrir el archivo.');
        } finally {
            K.hideLoader();
        }
    }, { zip: K.ZIP_ACCEPT.pdfImages });

    async function loadPdf(file) {
        if (!window.PDFLib) throw new Error('No cargó pdf-lib (revisa tu conexión).');
        const bytes = new Uint8Array(await file.arrayBuffer());
        const doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
        const pages = doc.getPages().map(pg => {
            const box = pg.getTrimBox(); // por defecto CropBox → MediaBox
            const media = pg.getMediaBox();
            const rotate = ((pg.getRotation().angle % 360) + 360) % 360;
            const wCm = box.width / K.CM_TO_PT;
            const hCm = box.height / K.CM_TO_PT;
            const swap = rotate === 90 || rotate === 270;
            // Sangrado disponible (pt): lo mínimo que sobra de la hoja alrededor del corte.
            const bleed = Math.max(0, Math.min(box.x - media.x, box.y - media.y,
                (media.x + media.width) - (box.x + box.width), (media.y + media.height) - (box.y + box.height)));
            return { wCm: swap ? hCm : wCm, hCm: swap ? wCm : hCm, rotate, box, bleed };
        });
        let pdfjs = null;
        if (window.pdfjsLib) {
            try { pdfjs = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise; } catch (e) { pdfjs = null; }
        }
        return { kind: 'pdf', name: file.name, bytes, pages, pdfjs };
    }

    async function loadImage(file) {
        const bitmap = await K.fileToBitmap(file);
        const dpi = 300;
        return {
            kind: 'image', name: file.name, file, bitmap, mime: file.type,
            pages: [{ wCm: bitmap.width / dpi * 2.54, hCm: bitmap.height / dpi * 2.54, rotate: 0 }]
        };
    }

    function fillPageSelects() {
        [selFront, selBack].forEach((sel, k) => {
            sel.innerHTML = '';
            src.pages.forEach((p, i) => {
                const o = document.createElement('option');
                o.value = String(i);
                o.textContent = `Página ${i + 1} · ${p.wCm.toFixed(1)} × ${p.hCm.toFixed(1)} cm`;
                sel.appendChild(o);
            });
            sel.value = String(Math.min(k, src.pages.length - 1));
        });
        chkDuplex.disabled = false;
        chkDuplex.checked = src.pages.length >= 2 && chkDuplex.checked;
        duplexFields.style.display = chkDuplex.checked ? '' : 'none';
    }

    function frontPage() { return src.pages[parseInt(selFront.value, 10) || 0]; }

    // Sangrado que se conserva (pt del PDF original): lo que traiga el archivo, sin pasar
    // de la mitad del espacio entre piezas ni del margen, para no invadir la pieza vecina.
    function bleedUse(p) {
        if (!chkBleed.checked || !p.bleed) return 0;
        const gapMm = Math.max(0, parseFloat(inGap.value) || 0);
        const marginMm = Math.max(0, parseFloat(inMargin.value) || 0);
        const limitMm = Math.min(gapMm / 2, marginMm);
        // La escala pieza/diseño se aplica después; aquí se limita en mm del diseño (≈ 1:1).
        const scale = (parseFloat(inW.value) || p.wCm) / p.wCm;
        return Math.max(0, Math.min(p.bleed, limitMm * K.MM_TO_PT / scale));
    }

    function applyRealSize() {
        const p = frontPage();
        inW.value = +p.wCm.toFixed(2);
        inH.value = +p.hCm.toFixed(2);
    }

    // ---------- Controles ----------
    lockBtn.addEventListener('click', () => {
        lockAspect = !lockAspect;
        lockBtn.classList.toggle('on', lockAspect);
        lockBtn.innerHTML = ico(lockAspect ? 'lock' : 'lock-open');
    });
    inW.addEventListener('input', () => {
        if (lockAspect && src) { const p = frontPage(); inH.value = +(parseFloat(inW.value) * p.hCm / p.wCm || 0).toFixed(2); }
        scheduleRender();
    });
    inH.addEventListener('input', () => {
        if (lockAspect && src) { const p = frontPage(); inW.value = +(parseFloat(inH.value) * p.wCm / p.hCm || 0).toFixed(2); }
        scheduleRender();
    });
    btnReal.addEventListener('click', () => { if (src) { applyRealSize(); scheduleRender(); } });
    selFront.addEventListener('change', () => { if (src) { applyRealSize(); scheduleRender(); } });
    selBack.addEventListener('change', scheduleRender);
    chkDuplex.addEventListener('change', () => {
        if (chkDuplex.checked && src && src.pages.length < 2) {
            chkDuplex.checked = false;
            K.toast('info', 'Para frente y vuelta el PDF debe tener al menos 2 páginas.');
        }
        duplexFields.style.display = chkDuplex.checked ? '' : 'none';
        scheduleRender();
    });
    document.querySelectorAll('#nupOrientTabs .layout-tab').forEach(tab => tab.addEventListener('click', () => {
        orientMode = tab.dataset.o;
        document.querySelectorAll('#nupOrientTabs .layout-tab').forEach(t => t.classList.toggle('active', t === tab));
        scheduleRender();
    }));
    [selPaper, chkRotate, inMargin, inGap, chkMarks, chkBorder, chkBleed, inSheets, selFlip].forEach(el => {
        el.addEventListener('input', scheduleRender);
        el.addEventListener('change', scheduleRender);
    });
    document.querySelectorAll('input[name="nupFit"]').forEach(r => r.addEventListener('change', scheduleRender));
    const fitMode = () => document.querySelector('input[name="nupFit"]:checked')?.value || 'contain';

    let renderTimer = null;
    function scheduleRender() {
        if (!src) return;
        clearTimeout(renderTimer);
        renderTimer = setTimeout(render, 180);
    }

    // ---------- Cálculo de la hoja ----------
    // Prueba orientación de hoja × giro de pieza y se queda con la que acomoda más.
    function computeLayout() {
        const W = parseFloat(inW.value), H = parseFloat(inH.value);
        if (!(W > 0) || !(H > 0)) return { error: 'Escribe la medida de la pieza.' };
        const margin = Math.max(0, parseFloat(inMargin.value) || 0) / 10;
        const gap = Math.max(0, parseFloat(inGap.value) || 0) / 10;
        const orients = orientMode === 'auto' ? ['portrait', 'landscape'] : [orientMode];
        const rots = chkRotate.checked && Math.abs(W - H) > 0.01 ? [false, true] : [false];
        let best = null;
        orients.forEach(o => rots.forEach(rot => {
            const sheet = K.paperDims(selPaper.value, o);
            const pw = rot ? H : W, ph = rot ? W : H;
            const uw = sheet.w - 2 * margin, uh = sheet.h - 2 * margin;
            const cols = uw > 0 ? Math.floor((uw + gap) / (pw + gap) + EPS) : 0;
            const rows = uh > 0 ? Math.floor((uh + gap) / (ph + gap) + EPS) : 0;
            const n = cols * rows;
            // Desempate: sin girar y en vertical.
            const score = n * 10 - (rot ? 2 : 0) - (o === 'landscape' ? 1 : 0);
            if (!best || score > best.score) best = { score, n, cols, rows, pw, ph, rot, orientation: o, sheet, margin, gap };
        }));
        if (!best || best.n === 0) {
            const sheet = K.paperDims(selPaper.value, 'portrait');
            return { error: `La pieza no cabe: área útil máx. ${(sheet.w - 2 * margin).toFixed(1)} × ${(sheet.h - 2 * margin).toFixed(1)} cm.` };
        }
        const gridW = best.cols * best.pw + (best.cols - 1) * best.gap;
        const gridH = best.rows * best.ph + (best.rows - 1) * best.gap;
        const x0 = (best.sheet.w - gridW) / 2, y0 = (best.sheet.h - gridH) / 2;
        best.slots = [];
        for (let r = 0; r < best.rows; r++) {
            for (let c = 0; c < best.cols; c++) {
                best.slots.push({ x: x0 + c * (best.pw + best.gap), y: y0 + r * (best.ph + best.gap), w: best.pw, h: best.ph });
            }
        }
        best.W = W; best.H = H;
        return best;
    }

    // Posiciones del reverso, en espejo según cómo se voltea la hoja.
    function mirrorSlots(slots, sheet) {
        return selFlip.value === 'calendar'
            ? slots.map(s => ({ ...s, y: sheet.h - s.y - s.h }))
            : slots.map(s => ({ ...s, x: sheet.w - s.x - s.w }));
    }

    function sheetPlan(L) {
        const sheets = Math.max(1, Math.min(500, parseInt(inSheets.value, 10) || 1));
        const duplex = chkDuplex.checked && src.pages.length >= 2;
        const plan = [];
        for (let i = 0; i < sheets; i++) {
            plan.push({ side: 'front', page: parseInt(selFront.value, 10) || 0, slots: L.slots });
            if (duplex) plan.push({ side: 'back', page: parseInt(selBack.value, 10) || 0, slots: mirrorSlots(L.slots, L.sheet) });
        }
        return { plan, sheets, duplex };
    }

    // ---------- Vista previa ----------
    async function pageCanvas(index) {
        if (thumbCache.has(index)) return thumbCache.get(index);
        const p = src.pages[index];
        const target = 700; // px del lado largo
        const c = document.createElement('canvas');
        if (src.kind === 'image') {
            const r = Math.min(1, target / Math.max(src.bitmap.width, src.bitmap.height));
            c.width = Math.round(src.bitmap.width * r); c.height = Math.round(src.bitmap.height * r);
            c.getContext('2d').drawImage(src.bitmap, 0, 0, c.width, c.height);
        } else if (src.pdfjs) {
            const page = await src.pdfjs.getPage(index + 1);
            const base = page.getViewport({ scale: 1 });
            const scale = target / Math.max(base.width, base.height);
            const vp = page.getViewport({ scale });
            const full = document.createElement('canvas');
            full.width = Math.round(vp.width); full.height = Math.round(vp.height);
            const fctx = full.getContext('2d');
            fctx.fillStyle = '#fff'; fctx.fillRect(0, 0, full.width, full.height);
            await page.render({ canvasContext: fctx, viewport: vp }).promise;
            // Recorta al tamaño de corte (TrimBox) cuando la página no está girada.
            const view = page.view; // CropBox [x1,y1,x2,y2]
            if (p.rotate === 0 && p.box && (Math.abs(p.box.width - (view[2] - view[0])) > 0.5 || Math.abs(p.box.height - (view[3] - view[1])) > 0.5)) {
                const sx = (p.box.x - view[0]) * scale, sy = (view[3] - (p.box.y + p.box.height)) * scale;
                c.width = Math.max(1, Math.round(p.box.width * scale)); c.height = Math.max(1, Math.round(p.box.height * scale));
                c.getContext('2d').drawImage(full, sx, sy, c.width, c.height, 0, 0, c.width, c.height);
            } else {
                c.width = full.width; c.height = full.height;
                c.getContext('2d').drawImage(full, 0, 0);
            }
        } else {
            c.width = 300; c.height = Math.round(300 * p.hCm / p.wCm);
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#eef'; ctx.fillRect(0, 0, c.width, c.height);
            ctx.fillStyle = '#556'; ctx.font = '16px sans-serif'; ctx.fillText('PDF', 12, 28);
        }
        thumbCache.set(index, c);
        return c;
    }

    // Dibuja una pieza (canvas) en su casilla, con giro y ajuste.
    function drawPiece(ctx, img, slot, rot, fit, pxPerCm) {
        const bx = slot.x * pxPerCm, by = slot.y * pxPerCm, bw = slot.w * pxPerCm, bh = slot.h * pxPerCm;
        const dispW = rot ? img.height : img.width, dispH = rot ? img.width : img.height;
        let dw = bw, dh = bh;
        if (fit !== 'fill') {
            const s = fit === 'cover' ? Math.max(bw / dispW, bh / dispH) : Math.min(bw / dispW, bh / dispH);
            dw = dispW * s; dh = dispH * s;
        }
        ctx.save();
        ctx.beginPath(); ctx.rect(bx, by, bw, bh); ctx.clip();
        ctx.translate(bx + bw / 2, by + bh / 2);
        if (rot) ctx.rotate(Math.PI / 2);
        const rw = rot ? dh : dw, rh = rot ? dw : dh;
        ctx.drawImage(img, -rw / 2, -rh / 2, rw, rh);
        ctx.restore();
    }

    async function drawSheet(L, item) {
        const pxPerCm = 34; // ≈ 86 dpi en pantalla
        const c = document.createElement('canvas');
        c.width = Math.round(L.sheet.w * pxPerCm); c.height = Math.round(L.sheet.h * pxPerCm);
        c.className = 'nup-sheet';
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        const img = await pageCanvas(item.page);
        item.slots.forEach(s => drawPiece(ctx, img, s, L.rot, sameAspect(L) ? 'fill' : fitMode(), pxPerCm));
        ctx.lineWidth = 1;
        if (chkBorder.checked) {
            ctx.strokeStyle = 'rgba(0,0,0,.45)';
            item.slots.forEach(s => ctx.strokeRect(s.x * pxPerCm, s.y * pxPerCm, s.w * pxPerCm, s.h * pxPerCm));
        }
        if (chkMarks.checked) {
            ctx.strokeStyle = '#000';
            K.cropMarks(item.slots, L.sheet).forEach(m => {
                ctx.beginPath(); ctx.moveTo(m.x1 * pxPerCm, m.y1 * pxPerCm); ctx.lineTo(m.x2 * pxPerCm, m.y2 * pxPerCm); ctx.stroke();
            });
        }
        return c;
    }

    // Si la pieza conserva la proporción del diseño (±0.5 %), se dibuja exacta sin ajuste.
    function sameAspect(L) {
        const p = frontPage();
        return Math.abs(L.W / L.H - p.wCm / p.hCm) / (p.wCm / p.hCm) < 0.005;
    }

    async function render() {
        if (!src) return;
        const L = computeLayout();
        if (L.error) {
            info.className = 'viability bad';
            info.textContent = '' + L.error;
            btnPdf.disabled = true; btnOpen.disabled = true;
            return;
        }
        const { plan, sheets, duplex } = sheetPlan(L);
        info.className = 'viability ok';
        info.textContent = `${L.cols} × ${L.rows} = ${L.n} por hoja · ${sheets} hoja(s) = ${L.n * sheets} piezas` +
            ` · hoja ${L.orientation === 'portrait' ? 'vertical' : 'horizontal'}${L.rot ? ' · piezas giradas' : ''}${duplex ? ' · frente y vuelta' : ''}`;
        btnPdf.disabled = false; btnOpen.disabled = false;

        previewInner.innerHTML = '';
        const row = document.createElement('div');
        row.className = 'nup-sheets';
        const shown = duplex ? plan.slice(0, 2) : plan.slice(0, 1);
        for (const item of shown) {
            const wrap = document.createElement('div');
            wrap.className = 'nup-sheet-wrap';
            const label = document.createElement('div');
            label.className = 'page-label';
            label.textContent = duplex ? (item.side === 'front' ? 'Frente (hoja impar)' : 'Vuelta (hoja par, en espejo)') : `Hoja 1 de ${sheets} · todas iguales`;
            wrap.appendChild(label);
            wrap.appendChild(await drawSheet(L, item));
            row.appendChild(wrap);
        }
        previewInner.appendChild(row);
        if (!sameAspect(L)) {
            const tip = document.createElement('div');
            tip.className = 'tip';
            tip.textContent = `La medida no tiene la proporción del diseño: se aplica «${fitMode() === 'cover' ? 'Rellenar (recorta)' : 'Encajar (deja blanco)'}».`;
            previewInner.appendChild(tip);
        }
    }

    // ---------- Exportar PDF vectorial ----------
    async function buildPdf() {
        const L = computeLayout();
        if (L.error) throw new Error(L.error);
        const { plan } = sheetPlan(L);
        const { PDFDocument, rgb, degrees, pushGraphicsState, popGraphicsState, rectangle, clip, endPath } = PDFLib;
        const out = await PDFDocument.create();
        out.setTitle(`Copias por hoja · ${src.name}`);
        out.setCreator('PrintStudio Pro');

        // Fuentes embebidas, una por página usada.
        const embedded = new Map();
        let srcDoc = null;
        async function embedSource(index) {
            if (embedded.has(index)) return embedded.get(index);
            let e;
            if (src.kind === 'pdf') {
                const p = src.pages[index];
                srcDoc = srcDoc || await PDFDocument.load(src.bytes, { ignoreEncryption: true });
                const b = p.box;
                // Se incrusta el tamaño de corte (TrimBox) más el sangrado que se vaya a usar.
                const ex = bleedUse(p);
                const emb = await out.embedPage(srcDoc.getPage(index), { left: b.x - ex, bottom: b.y - ex, right: b.x + b.width + ex, top: b.y + b.height + ex });
                e = { obj: emb, kind: 'page', rotate: p.rotate, rawW: b.width, rawH: b.height, bleed: ex };
            } else {
                let img;
                if (/jpe?g/i.test(src.mime)) img = await out.embedJpg(new Uint8Array(await src.file.arrayBuffer()));
                else if (/png/i.test(src.mime)) img = await out.embedPng(new Uint8Array(await src.file.arrayBuffer()));
                else {
                    const c = document.createElement('canvas');
                    c.width = src.bitmap.width; c.height = src.bitmap.height;
                    c.getContext('2d').drawImage(src.bitmap, 0, 0);
                    img = await out.embedPng(new Uint8Array(await (await K.canvasToBlob(c, 'image/png')).arrayBuffer()));
                }
                e = { obj: img, kind: 'image', rotate: 0, rawW: img.width, rawH: img.height, bleed: 0 };
            }
            embedded.set(index, e);
            return e;
        }

        const cal = K.pdfCalibration(L.orientation);
        const tx = cal ? cal.tx : 0, ty = cal ? cal.ty : 0, sx = cal ? cal.sx : 1, sy = cal ? cal.sy : 1;
        const Wpt = L.sheet.w * K.CM_TO_PT, Hpt = L.sheet.h * K.CM_TO_PT;
        // cm (origen arriba-izquierda) → puntos PDF (origen abajo-izquierda), con calibración.
        const X = xCm => (tx + sx * xCm) * K.CM_TO_PT;
        const Y = yCm => Hpt - (ty + sy * yCm) * K.CM_TO_PT;
        const exact = sameAspect(L);
        const fit = fitMode();

        for (const item of plan) {
            const page = out.addPage([Wpt, Hpt]);
            const e = await embedSource(item.page);
            for (const s of item.slots) {
                const bx = X(s.x), bw = s.w * sx * K.CM_TO_PT;
                const bh = s.h * sy * K.CM_TO_PT, by = Y(s.y) - bh;
                // Giro total (en sentido horario) = giro propio de la página + giro de la pieza.
                const R = (e.rotate + (L.rot ? 90 : 0)) % 360;
                const dispW = (R === 90 || R === 270) ? e.rawH : e.rawW;
                const dispH = (R === 90 || R === 270) ? e.rawW : e.rawH;
                let dw = bw, dh = bh;
                if (!exact && fit !== 'fill') {
                    const k = fit === 'cover' ? Math.max(bw / dispW, bh / dispH) : Math.min(bw / dispW, bh / dispH);
                    dw = dispW * k; dh = dispH * k;
                }
                // Sangrado: se expande igual por los 4 lados (el giro no cambia una expansión uniforme).
                const ePt = exact && e.bleed ? e.bleed * (dw / dispW) : 0;
                const ddw = dw + 2 * ePt, ddh = dh + 2 * ePt;
                const cx = bx + (bw - dw) / 2 - ePt, cy = by + (bh - dh) / 2 - ePt;
                // Origen de dibujo según el giro (pdf-lib gira en sentido antihorario sobre x,y).
                let ox = cx, oy = cy;
                if (R === 90) { oy = cy + ddh; } else if (R === 180) { ox = cx + ddw; oy = cy + ddh; } else if (R === 270) { ox = cx + ddw; }
                const rw = (R === 90 || R === 270) ? ddh : ddw, rh = (R === 90 || R === 270) ? ddw : ddh;
                page.pushOperators(pushGraphicsState(), rectangle(bx - ePt, by - ePt, bw + 2 * ePt, bh + 2 * ePt), clip(), endPath());
                const opts = { x: ox, y: oy, width: rw, height: rh, rotate: degrees(-R) };
                if (e.kind === 'page') page.drawPage(e.obj, opts); else page.drawImage(e.obj, opts);
                page.pushOperators(popGraphicsState());
                if (chkBorder.checked) {
                    page.drawRectangle({ x: bx, y: by, width: bw, height: bh, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.1 * K.MM_TO_PT });
                }
            }
            if (chkMarks.checked) {
                K.cropMarks(item.slots, L.sheet).forEach(m => page.drawLine({
                    start: { x: X(m.x1), y: Y(m.y1) }, end: { x: X(m.x2), y: Y(m.y2) },
                    thickness: 0.1 * K.MM_TO_PT, color: rgb(0, 0, 0)
                }));
            }
        }
        const bytes = await out.save();
        return { blob: new Blob([bytes], { type: 'application/pdf' }), L, cal };
    }

    async function exportPdf(open) {
        if (!src) return;
        btnPdf.disabled = true; btnOpen.disabled = true;
        K.showLoader('Generando PDF con medidas exactas…');
        try {
            const { blob, cal } = await buildPdf();
            if (open) K.openBlob(blob);
            else K.downloadBlob(blob, `copias-${K.baseName(src.name)}-${K.stamp()}.pdf`);
            K.toast('success', `PDF listo${cal ? ` (calibración «${cal.name}»)` : ''}. Imprime en Tamaño real / 100%.`);
        } catch (err) {
            console.error(err);
            K.toast('error', err.message || 'No se pudo generar el PDF.');
        } finally {
            K.hideLoader();
            btnPdf.disabled = false; btnOpen.disabled = false;
        }
    }
    btnPdf.addEventListener('click', () => exportPdf(false));
    btnOpen.addEventListener('click', () => exportPdf(true));

    resetPanel();
})();
