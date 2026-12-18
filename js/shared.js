/* ============================================================
   PSKit · utilidades compartidas por las herramientas de js/tools/
   ------------------------------------------------------------
   Cada herramienta nueva vive en su propio archivo y solo depende
   de este módulo (y de las librerías cargadas en index.html).
   ============================================================ */
(function () {
    'use strict';

    // Medidas EXACTAS en cm (Carta = 8.5 × 11 in, Legal = 8.5 × 14 in, Oficio MX = 8.5 × 13.4 in).
    const PAPERS = {
        carta: { w: 21.59, h: 27.94, label: 'Carta' },
        oficio: { w: 21.59, h: 35.56, label: 'Oficio (Legal)' },
        oficiomx: { w: 21.59, h: 34.04, label: 'Oficio México' },
        doble: { w: 27.94, h: 43.18, label: 'Doble carta' },
        a4: { w: 21.0, h: 29.7, label: 'A4' }
    };
    const MM_TO_PT = 72 / 25.4;
    const CM_TO_PT = 72 / 2.54;

    function toast(type, msg) {
        const holder = document.getElementById('toasts');
        if (!holder) return;
        const el = document.createElement('div');
        el.className = `toast ${type}`;
        el.innerHTML = ico({ success: 'circle-check', error: 'alert-circle', warn: 'alert-triangle' }[type] || 'info-circle');
        el.append(String(msg).replace(/^[✓✕✅⚠️\s]+/u, ''));
        holder.appendChild(el);
        setTimeout(() => {
            el.style.transition = 'opacity .3s';
            el.style.opacity = '0';
            setTimeout(() => el.remove(), 300);
        }, 3600);
    }
    function showLoader(msg) {
        const loader = document.getElementById('loader');
        const loaderMsg = document.getElementById('loaderMsg');
        if (loaderMsg) loaderMsg.textContent = msg || '';
        if (loader) loader.classList.add('on');
    }
    function setLoaderMsg(msg) {
        const loaderMsg = document.getElementById('loaderMsg');
        if (loaderMsg) loaderMsg.textContent = msg;
    }
    function hideLoader() {
        const loader = document.getElementById('loader');
        if (loader) loader.classList.remove('on');
    }
    // Cede el hilo principal para que el cargador se pinte antes de un cálculo pesado.
    const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

    function esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
    }
    function fmtBytes(bytes) {
        if (!bytes && bytes !== 0) return '—';
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
    }
    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
    // Abre un PDF en otra pestaña para imprimirlo desde el visor del navegador.
    function openBlob(blob) {
        const url = URL.createObjectURL(blob);
        const win = window.open(url, '_blank');
        if (!win) toast('info', 'Tu navegador bloqueó la ventana nueva: usa «Descargar PDF».');
        setTimeout(() => URL.revokeObjectURL(url), 120000);
    }
    // ---------- ZIP (p. ej. «Exportar chat» o descargas de WhatsApp) ----------
    const EXT_MIME = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
        pdf: 'application/pdf',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12', xls: 'application/vnd.ms-excel',
        csv: 'text/csv', ods: 'application/vnd.oasis.opendocument.spreadsheet',
        svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', ico: 'image/x-icon'
    };
    const ACCEPT = {
        images: n => /\.(jpe?g|png|webp|gif|bmp)$/i.test(n),
        convert: n => /\.(jpe?g|png|webp|gif|bmp|svg|tiff?|ico)$/i.test(n),
        pdfImages: n => /\.(pdf|jpe?g|png|webp|gif|bmp)$/i.test(n),
        batch: n => /\.(pdf|docx|pptx|xlsx|xlsm|xls|csv|ods|jpe?g|png|webp|gif|bmp)$/i.test(n)
    };
    const isZip = f => /\.zip$/i.test(f.name) || /zip/.test(f.type || '');

    // Reemplaza cada .zip por los archivos que contiene y que acepte la herramienta
    // (ignora audios, stickers, textos del chat, carpetas __MACOSX…). Orden por nombre:
    // las fotos de WhatsApp (IMG-AAAAMMDD-WA0001) quedan en orden cronológico.
    async function expandZips(fileList, accept = ACCEPT.images) {
        const files = Array.from(fileList);
        if (!files.some(isZip)) return files;
        if (!window.JSZip) { toast('error', 'No cargó la librería para abrir .zip.'); return files.filter(f => !isZip(f)); }
        const out = [];
        let fromZip = 0, skipped = 0;
        showLoader('Descomprimiendo .zip…');
        try {
            for (const f of files) {
                if (!isZip(f)) { out.push(f); continue; }
                let zip;
                try { zip = await window.JSZip.loadAsync(f); } catch (e) { toast('error', `«${f.name}» no es un .zip válido.`); continue; }
                const entries = Object.values(zip.files)
                    .filter(e => !e.dir && !/(^|\/)(__MACOSX|\.)/.test(e.name))
                    .sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true }));
                for (const e of entries) {
                    const name = e.name.split('/').pop();
                    if (!accept(name)) { skipped++; continue; }
                    setLoaderMsg(`Descomprimiendo ${name}…`);
                    const blob = await e.async('blob');
                    const ext = name.split('.').pop().toLowerCase();
                    out.push(new File([blob], name, { type: EXT_MIME[ext] || '' }));
                    fromZip++;
                }
            }
        } finally { hideLoader(); }
        if (fromZip) toast('success', `${fromZip} archivo(s) extraído(s) del .zip` + (skipped ? ` · ${skipped} ignorado(s) (audios, textos, etc.)` : '') + '.');
        else toast('error', 'El .zip no contiene archivos que esta herramienta pueda usar.');
        return out;
    }

    // opts.zip: función de aceptación (ACCEPT.*) para descomprimir .zip antes de entregar los archivos.
    function setupDropzone(zone, input, onFiles, opts = {}) {
        if (opts.zip) {
            const inner = onFiles;
            onFiles = async files => { const list = await expandZips(files, opts.zip); if (list.length) inner(list); };
        }
        zone.addEventListener('click', () => input.click());
        input.addEventListener('change', () => { if (input.files.length) onFiles(input.files); input.value = ''; });
        ['dragenter', 'dragover'].forEach(ev => zone.addEventListener(ev, e => {
            e.preventDefault(); e.stopPropagation(); zone.classList.add('dragover');
        }));
        ['dragleave', 'drop'].forEach(ev => zone.addEventListener(ev, e => {
            e.preventDefault(); e.stopPropagation(); zone.classList.remove('dragover');
        }));
        zone.addEventListener('drop', e => {
            if (e.dataTransfer.files.length) onFiles(e.dataTransfer.files);
        });
    }
    const stamp = () => new Date().toISOString().slice(0, 10);
    const baseName = name => (name || 'archivo').replace(/\.[^.]+$/, '');

    function paperDims(key, orientation) {
        const p = PAPERS[key] || PAPERS.carta;
        return orientation === 'landscape' ? { w: p.h, h: p.w } : { w: p.w, h: p.h };
    }

    // Carga un <script> externo una sola vez.
    const scriptCache = new Map();
    function loadScript(url) {
        if (scriptCache.has(url)) return scriptCache.get(url);
        const p = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = url;
            s.crossOrigin = 'anonymous';
            s.onload = () => resolve();
            s.onerror = () => { scriptCache.delete(url); reject(new Error('No se pudo descargar ' + url)); };
            document.head.appendChild(s);
        });
        scriptCache.set(url, p);
        return p;
    }

    // Abre un archivo de imagen respetando la orientación EXIF del celular.
    async function fileToBitmap(file) {
        try {
            return await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (e) {
            const url = URL.createObjectURL(file);
            try {
                const img = await new Promise((res, rej) => {
                    const im = new Image();
                    im.onload = () => res(im);
                    im.onerror = () => rej(new Error('No se pudo abrir la imagen.'));
                    im.src = url;
                });
                return await createImageBitmap(img);
            } finally {
                URL.revokeObjectURL(url);
            }
        }
    }

    function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.92) {
        return new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('No se pudo generar la imagen.')), type, quality));
    }

    // Calibración guardada por la herramienta Imprimir (misma clave y mismo modelo):
    // devuelve {sx, sy, tx, ty} en cm, o null si no hay perfil o no aplica al PDF.
    function pdfCalibration(orientation) {
        try {
            const store = JSON.parse(localStorage.getItem('printstudio_calibration'));
            const prof = store && store.profiles && store.profiles.find(p => p.id === store.active);
            if (!prof || !prof.applyPdf) return null;
            const slot = prof[orientation];
            if (slot) return { sx: 1 / slot.kx, sy: 1 / slot.ky, tx: -slot.bx / slot.kx, ty: -slot.by / slot.ky, name: prof.name };
            const other = prof[orientation === 'portrait' ? 'landscape' : 'portrait'];
            if (other) return { sx: 1 / other.ky, sy: 1 / other.kx, tx: 0, ty: 0, name: prof.name };
        } catch (e) {}
        return null;
    }

    // Marcas de corte en el margen exterior (mismo criterio que la herramienta Imprimir).
    // rects y resultado en cm, origen arriba-izquierda.
    function cropMarks(rects, sheet, gap = 0.1, len = 0.5, min = 0.15) {
        if (!rects.length) return [];
        const uniq = arr => Array.from(new Set(arr.map(v => Math.round(v * 1e5) / 1e5))).sort((a, b) => a - b);
        const minX = Math.min(...rects.map(r => r.x)), minY = Math.min(...rects.map(r => r.y));
        const maxX = Math.max(...rects.map(r => r.x + r.w)), maxY = Math.max(...rects.map(r => r.y + r.h));
        const xs = uniq(rects.flatMap(r => [r.x, r.x + r.w]));
        const ys = uniq(rects.flatMap(r => [r.y, r.y + r.h]));
        const out = [];
        const tE = minY - gap, tS = Math.max(0, tE - len);
        const bS = maxY + gap, bE = Math.min(sheet.h, bS + len);
        const lE = minX - gap, lS = Math.max(0, lE - len);
        const rS = maxX + gap, rE = Math.min(sheet.w, rS + len);
        xs.forEach(x => {
            if (tE - tS >= min) out.push({ x1: x, y1: tS, x2: x, y2: tE });
            if (bE - bS >= min) out.push({ x1: x, y1: bS, x2: x, y2: bE });
        });
        ys.forEach(y => {
            if (lE - lS >= min) out.push({ x1: lS, y1: y, x2: lE, y2: y });
            if (rE - rS >= min) out.push({ x1: rS, y1: y, x2: rE, y2: y });
        });
        return out;
    }

    // Promedio móvil de caja separable (bordes replicados). O(n) sin importar el radio.
    function boxBlur(src, w, h, r) {
        if (r < 1) return Float32Array.from(src);
        const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
        const n = 2 * r + 1;
        for (let y = 0; y < h; y++) {
            const row = y * w;
            let acc = 0;
            for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
            for (let x = 0; x < w; x++) {
                tmp[row + x] = acc / n;
                acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
            }
        }
        for (let x = 0; x < w; x++) {
            let acc = 0;
            for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
            for (let y = 0; y < h; y++) {
                out[y * w + x] = acc / n;
                acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
            }
        }
        return out;
    }

    // Manda imágenes al panel Imprimir y cambia a esa herramienta.
    // opts.preset: activa un preset de Imprimir (p. ej. 'credencial');
    // opts.disposition: 'h-side' (lado a lado) o 'v-stack' para credenciales.
    async function sendToPrint(items, opts = {}) {
        if (!window.PrintStudio || typeof window.PrintStudio.addImages !== 'function') {
            toast('error', 'El panel Imprimir no está disponible.');
            return;
        }
        document.querySelector('.rail-btn[data-tool="print"]')?.click();
        if (opts.preset) {
            const chip = document.querySelector(`.preset-chip[data-preset="${opts.preset}"]`);
            if (chip && !chip.classList.contains('active-preset')) chip.click();
            if (opts.disposition) document.querySelector(`.cred-disp[data-disp="${opts.disposition}"]`)?.click();
        }
        const n = await window.PrintStudio.addImages(items, { replace: !!opts.replace, copies: opts.copies });
        toast('success', `${n} imagen(es) enviada(s) a Imprimir.`);
        // opts.print: abrir de inmediato el diálogo de impresión.
        if (opts.print) setTimeout(() => window.PrintStudio.print(), 450);
    }

    window.PSKit = {
        PAPERS, MM_TO_PT, CM_TO_PT,
        toast, showLoader, setLoaderMsg, hideLoader, nextFrame,
        esc, fmtBytes, downloadBlob, openBlob, setupDropzone, expandZips, ZIP_ACCEPT: ACCEPT, stamp, baseName,
        paperDims, loadScript, fileToBitmap, canvasToBlob, pdfCalibration, cropMarks, sendToPrint, boxBlur
    };
})();
