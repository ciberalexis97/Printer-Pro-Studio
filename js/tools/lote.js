/* ============================================================
   HERRAMIENTA · IMPRESIÓN POR LOTES (varios archivos de una vez)
   ------------------------------------------------------------
   PDF · Word (.docx) · PowerPoint (.pptx) · Excel (.xlsx/.xls/.csv) · imágenes.
   • Cada archivo es una tarjeta: vista previa, editar páginas (casillas y
     rangos «1-3, 5»), copias, congelar (no se imprime todavía), quitar y
     reordenar arrastrando.
   • «Imprimir todo» arma UN solo trabajo y abre UN solo diálogo de impresión.
     Un PDF del tamaño de la hoja se imprime al 100 % exacto; lo demás se
     ajusta a la hoja y, si conviene, se gira.
   • «Unir en un PDF»: PDF (vector) e imágenes en un solo archivo.
   Librerías (se cargan solo cuando hacen falta):
     docx-preview (Apache-2.0) · pptx-preview (ISC) · SheetJS (Apache-2.0)
   Depende de: PSKit (js/shared.js), pdf.js, pdf-lib y JSZip (index.html).
   ============================================================ */
(function () {
    'use strict';
    const K = window.PSKit;
    if (!K) return;
    const $ = id => document.getElementById(id);
    const dz = $('batchDropzone');
    if (!dz) return;

    const LIBS = {
        docx: 'https://cdn.jsdelivr.net/npm/docx-preview@0.4.1/dist/docx-preview.min.js',
        pptx: 'https://cdn.jsdelivr.net/npm/pptx-preview@1.0.7/dist/pptx-preview.umd.js',
        xlsx: 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js'
    };
    const MAX_FILES = 60;
    const KIND_LABEL = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel', image: 'Imagen' };
    const KIND_ICON = { pdf: 'file-type-pdf', docx: 'file-type-docx', pptx: 'file-type-ppt', xlsx: 'file-type-xls', image: 'photo' };
    const kindIco = k => ico(KIND_ICON[k] || 'alert-triangle', 'kind-' + (KIND_ICON[k] ? k : 'err'));

    const input = $('batchFileInput');
    const grid = $('batchGrid');
    const emptyState = $('batchEmptyState');
    const summary = $('batchSummary');
    const selPaper = $('batchPaper');
    const selFit = $('batchFit');
    const chkRotate = $('batchRotate');
    const inMargin = $('batchMargin');
    const selDpi = $('batchDpi');
    const btnPrint = $('btnBatchPrint');
    const btnMerge = $('btnBatchMerge');
    const btnUnfreeze = $('btnBatchUnfreeze');
    const btnClear = $('btnBatchClear');
    const renderHost = $('batchRenderHost');
    const printHost = $('batchPrintPages');

    let items = [];
    let seq = 0;

    // ================= Carga =================
    function kindOf(file) {
        const n = file.name.toLowerCase();
        if (file.type === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
        if (n.endsWith('.docx')) return 'docx';
        if (n.endsWith('.pptx')) return 'pptx';
        if (/\.(xlsx|xlsm|xls|csv|ods)$/.test(n)) return 'xlsx';
        if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp)$/.test(n)) return 'image';
        if (/\.(doc|ppt)$/.test(n)) return 'old';
        return null;
    }

    K.setupDropzone(dz, input, async files => {
        const arr = Array.from(files);
        if (items.length + arr.length > MAX_FILES) { K.toast('error', `Máximo ${MAX_FILES} archivos en el lote.`); return; }
        const bad = [];
        const added = [];
        for (const f of arr) {
            const kind = kindOf(f);
            if (!kind) { bad.push(f.name); continue; }
            const it = { id: ++seq, file: f, name: f.name, kind, status: 'loading', pageCount: 0, sel: null, copies: 1, frozen: false, printed: 0 };
            if (kind === 'old') { it.status = 'error'; it.error = 'Formato antiguo (.doc/.ppt): ábrelo y guárdalo como .docx/.pptx o PDF.'; }
            items.push(it);
            added.push(it);
        }
        if (bad.length) K.toast('error', `Formato no admitido: ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? '…' : ''}`);
        renderGrid();
        // Se abren en orden, uno por uno, para no saturar la memoria.
        for (const it of added) {
            if (it.status !== 'loading') continue;
            try {
                await openItem(it);
                it.status = 'ready';
            } catch (err) {
                console.error(err);
                it.status = 'error';
                it.error = err.message || 'No se pudo abrir el archivo.';
            }
            updateCard(it);
            updateSummary();
        }
    }, { zip: K.ZIP_ACCEPT.batch });

    async function openItem(it) {
        if (it.kind === 'pdf') {
            if (!window.pdfjsLib) throw new Error('No cargó el lector de PDF.');
            const data = new Uint8Array(await it.file.arrayBuffer());
            it.bytes = data;
            try {
                it.pdf = await pdfjsLib.getDocument({ data: data.slice(0) }).promise;
            } catch (e) {
                throw new Error(/password/i.test(String(e)) ? 'PDF protegido con contraseña.' : 'PDF dañado o no válido.');
            }
            it.pageCount = it.pdf.numPages;
            it.sizes = [];
            for (let i = 1; i <= it.pageCount; i++) {
                const vp = (await it.pdf.getPage(i)).getViewport({ scale: 1 });
                it.sizes.push({ wCm: vp.width / 72 * 2.54, hCm: vp.height / 72 * 2.54 });
            }
        } else if (it.kind === 'image') {
            it.url = URL.createObjectURL(it.file);
            it.bitmap = await K.fileToBitmap(it.file);
            it.pageCount = 1;
        } else if (it.kind === 'docx') {
            await K.loadScript(LIBS.docx);
            if (!window.docx || !window.JSZip) throw new Error('No cargó el lector de Word.');
            const box = hostBox(it);
            it.styleHost = document.createElement('div');
            document.head.appendChild(it.styleHost);
            await window.docx.renderAsync(await it.file.arrayBuffer(), box, it.styleHost, {
                className: `bdocx${it.id}`, inWrapper: false, breakPages: true,
                // Usa los saltos de página que Word guardó: paginación casi idéntica a Word.
                ignoreLastRenderedPageBreak: false, experimental: true, renderHeaders: true, renderFooters: true
            });
            it.nodes = Array.from(box.querySelectorAll(`section.bdocx${it.id}`));
            if (!it.nodes.length) throw new Error('El documento no tiene páginas visibles.');
            it.pageCount = it.nodes.length;
            it.approx = true;
            await waitImages(box);
        } else if (it.kind === 'pptx') {
            await K.loadScript(LIBS.pptx);
            if (!window.pptxPreview) throw new Error('No cargó el lector de PowerPoint.');
            const box = hostBox(it);
            const pv = window.pptxPreview.init(box, { width: 1280, height: 720, mode: 'list' });
            await pv.preview(await it.file.arrayBuffer());
            it.nodes = Array.from(box.querySelectorAll('.pptx-preview-slide-wrapper'));
            if (!it.nodes.length) throw new Error('La presentación no tiene diapositivas.');
            it.pageCount = it.nodes.length;
            it.approx = true;
            await waitImages(box);
        } else if (it.kind === 'xlsx') {
            await K.loadScript(LIBS.xlsx);
            if (!window.XLSX) throw new Error('No cargó el lector de Excel.');
            const wb = window.XLSX.read(await it.file.arrayBuffer(), { cellDates: true });
            const box = hostBox(it);
            it.nodes = [];
            it.sheetNames = [];
            wb.SheetNames.forEach(name => {
                const ws = wb.Sheets[name];
                if (!ws['!ref']) return; // hoja vacía
                const wrap = document.createElement('div');
                wrap.className = 'bxlsx';
                const title = document.createElement('div');
                title.className = 'bxlsx-title';
                title.textContent = name;
                wrap.appendChild(title);
                const html = window.XLSX.utils.sheet_to_html(ws, { header: '', footer: '' });
                const tmp = document.createElement('div');
                tmp.innerHTML = html;
                const table = tmp.querySelector('table');
                if (table) wrap.appendChild(table);
                box.appendChild(wrap);
                it.nodes.push(wrap);
                it.sheetNames.push(name);
            });
            if (!it.nodes.length) throw new Error('El libro no tiene hojas con datos.');
            it.pageCount = it.nodes.length;
            it.approx = true;
            it.flow = true; // cada hoja de Excel puede ocupar varias hojas de papel
        }
        it.sel = new Uint8Array(it.pageCount).fill(1);
    }

    // Contenedor fuera de pantalla donde las librerías dibujan (debe tener layout real).
    function hostBox(it) {
        const box = document.createElement('div');
        box.className = 'batch-host-box';
        box.dataset.id = it.id;
        renderHost.appendChild(box);
        it.box = box;
        return box;
    }

    function waitImages(root) {
        const imgs = Array.from(root.querySelectorAll('img'));
        return Promise.all(imgs.map(im => im.complete ? null : new Promise(r => { im.onload = im.onerror = r; setTimeout(r, 4000); })));
    }

    function releaseItem(it) {
        if (it.url) URL.revokeObjectURL(it.url);
        it.bitmap?.close?.();
        it.pdf?.destroy?.();
        it.box?.remove();
        it.styleHost?.remove();
    }

    // ================= Miniaturas =================
    const selectedCount = it => it.sel ? it.sel.reduce((s, v) => s + v, 0) : 0;
    const firstSelected = it => { if (!it.sel) return 0; const i = it.sel.indexOf(1); return i < 0 ? 0 : i; };

    // Devuelve un elemento de máx. W×H px con la página i del archivo.
    async function thumb(it, i, W, H) {
        if (it.kind === 'pdf') {
            const page = await it.pdf.getPage(i + 1);
            const base = page.getViewport({ scale: 1 });
            const s = Math.min(W / base.width, H / base.height) * Math.min(2, window.devicePixelRatio || 1);
            const vp = page.getViewport({ scale: s });
            const c = document.createElement('canvas');
            c.width = Math.round(vp.width); c.height = Math.round(vp.height);
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
            c.className = 'bthumb-canvas';
            return c;
        }
        if (it.kind === 'image') {
            const b = it.bitmap;
            const s = Math.min(1, Math.min(W / b.width, H / b.height) * 2);
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(b.width * s)); c.height = Math.max(1, Math.round(b.height * s));
            c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
            c.className = 'bthumb-canvas';
            return c;
        }
        // Word / PowerPoint / Excel: copia del nodo, reducida con transform.
        const node = it.nodes[i];
        const nw = node.offsetWidth || 800, nh = node.offsetHeight || 600;
        const s = Math.min(W / nw, H / nh);
        const frame = document.createElement('div');
        frame.className = 'bthumb-node';
        frame.style.width = `${Math.round(nw * s)}px`;
        frame.style.height = `${Math.round(nh * s)}px`;
        const clone = node.cloneNode(true);
        clone.style.transform = `scale(${s})`;
        clone.style.transformOrigin = '0 0';
        clone.style.margin = '0';
        frame.appendChild(clone);
        return frame;
    }

    // ================= Tarjetas =================
    function renderGrid() {
        emptyState.style.display = items.length ? 'none' : '';
        Array.from(grid.querySelectorAll('.bcard')).forEach(c => { if (!items.some(it => String(it.id) === c.dataset.id)) c.remove(); });
        items.forEach(it => {
            let card = grid.querySelector(`.bcard[data-id="${it.id}"]`);
            if (!card) { card = buildCard(it); grid.appendChild(card); updateCard(it); }
            grid.appendChild(card); // respeta el orden actual
        });
        updateSummary();
    }

    function buildCard(it) {
        const card = document.createElement('div');
        card.className = 'bcard';
        card.dataset.id = it.id;
        card.draggable = true;
        card.innerHTML = `
            <div class="bcard-thumb"><div class="bcard-spinner"></div></div>
            <div class="bcard-ribbon">${ico('snowflake')} Congelado</div>
            <div class="bcard-printed"></div>
            <div class="bcard-body">
                <div class="bcard-name"></div>
                <div class="bcard-meta"></div>
                <div class="bcard-row">
                    <label class="bcard-copies">Copias <input type="number" min="1" max="99" value="1"></label>
                    <span class="bcard-pages"></span>
                </div>
                <div class="bcard-actions">
                    <button type="button" data-act="preview" title="Vista previa">${ico('eye')}</button>
                    <button type="button" data-act="edit" title="Elegir páginas">${ico('pencil')}</button>
                    <button type="button" data-act="freeze" title="Congelar: no se imprime por ahora">${ico('snowflake')}</button>
                    <button type="button" data-act="remove" title="Quitar del lote">${ico('x')}</button>
                </div>
            </div>`;
        card.querySelector('.bcard-name').textContent = it.name;
        card.querySelector('.bcard-name').title = it.name;
        const copies = card.querySelector('.bcard-copies input');
        copies.addEventListener('input', () => { it.copies = Math.max(1, Math.min(99, parseInt(copies.value, 10) || 1)); updateSummary(); });
        card.querySelector('.bcard-actions').addEventListener('click', e => {
            const act = e.target.closest('button')?.dataset.act;
            if (!act) return;
            if (act === 'remove') {
                items = items.filter(x => x !== it);
                releaseItem(it);
                renderGrid();
            } else if (act === 'freeze') {
                it.frozen = !it.frozen;
                updateCard(it); updateSummary();
            } else if (it.status === 'ready') {
                openPages(it, act);
            }
        });
        card.querySelector('.bcard-thumb').addEventListener('click', () => { if (it.status === 'ready') openPages(it, 'preview'); });
        // Reordenar arrastrando.
        card.addEventListener('dragstart', e => { card.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(it.id)); });
        card.addEventListener('dragend', () => { card.classList.remove('dragging'); grid.querySelectorAll('.drop-before').forEach(c => c.classList.remove('drop-before')); });
        card.addEventListener('dragover', e => { e.preventDefault(); card.classList.add('drop-before'); });
        card.addEventListener('dragleave', () => card.classList.remove('drop-before'));
        card.addEventListener('drop', e => {
            e.preventDefault();
            card.classList.remove('drop-before');
            const from = items.findIndex(x => String(x.id) === e.dataTransfer.getData('text/plain'));
            const to = items.indexOf(it);
            if (from < 0 || from === to) return;
            const [moved] = items.splice(from, 1);
            items.splice(items.indexOf(it), 0, moved);
            renderGrid();
        });
        return card;
    }

    async function updateCard(it) {
        const card = grid.querySelector(`.bcard[data-id="${it.id}"]`);
        if (!card) return;
        card.classList.toggle('frozen', it.frozen);
        card.classList.toggle('error', it.status === 'error');
        card.querySelector('[data-act="freeze"]').title = it.frozen ? 'Descongelar: volver a incluir' : 'Congelar: no se imprime por ahora';
        card.querySelector('[data-act="freeze"]').classList.toggle('on', it.frozen);
        card.querySelector('.bcard-printed').textContent = it.printed ? `Impreso${it.printed > 1 ? ` ×${it.printed}` : ''}` : '';
        const meta = card.querySelector('.bcard-meta');
        const pagesEl = card.querySelector('.bcard-pages');
        if (it.status === 'error') {
            meta.innerHTML = `${kindIco(it.kind)} ${K.esc(it.error)}`;
            pagesEl.textContent = '';
            card.querySelector('.bcard-thumb').innerHTML = `<div class="bcard-err">${ico('alert-triangle')}</div>`;
            return;
        }
        if (it.status === 'loading') { meta.innerHTML = `${kindIco(it.kind)} Abriendo…`; return; }
        const unit = it.kind === 'xlsx' ? 'hoja(s) de cálculo' : (it.kind === 'pptx' ? 'diapositiva(s)' : 'página(s)');
        meta.innerHTML = `${kindIco(it.kind)} ${KIND_LABEL[it.kind]} · ${it.pageCount} ${unit} · ${K.fmtBytes(it.file.size)}`;
        if (it.approx) meta.title = 'Vista aproximada: los archivos de Office se dibujan en el navegador. Para fidelidad total, guárdalos como PDF.';
        const n = selectedCount(it);
        pagesEl.textContent = n === it.pageCount ? 'Todas' : `${n} de ${it.pageCount}`;
        pagesEl.classList.toggle('partial', n !== it.pageCount);
        const box = card.querySelector('.bcard-thumb');
        const key = `${firstSelected(it)}`;
        if (box.dataset.key === key) return;
        box.dataset.key = key;
        try {
            const el = await thumb(it, firstSelected(it), 170, 200);
            box.innerHTML = '';
            box.appendChild(el);
            if (it.approx) {
                const tag = document.createElement('span');
                tag.className = 'bcard-approx';
                tag.textContent = 'vista aprox.';
                box.appendChild(tag);
            }
        } catch (e) {
            box.innerHTML = '<div class="bcard-err">?</div>';
        }
    }

    function sheetsFor(it) {
        return selectedCount(it) * it.copies;
    }
    function updateSummary() {
        const ready = items.filter(it => it.status === 'ready');
        const active = ready.filter(it => !it.frozen && selectedCount(it) > 0);
        const frozen = ready.filter(it => it.frozen).length;
        const sheets = active.reduce((s, it) => s + sheetsFor(it), 0);
        const flow = active.some(it => it.flow);
        const loading = items.some(it => it.status === 'loading');
        summary.className = `viability ${active.length ? 'ok' : 'idle'}`;
        summary.textContent = items.length
            ? `${active.length} archivo(s) a imprimir · ${flow ? '≈ ' : ''}${sheets} hoja(s)` +
              (frozen ? ` · ${frozen} congelado(s)` : '') + (loading ? ' · abriendo…' : '')
            : 'Carga los archivos del cliente';
        btnPrint.disabled = !active.length || loading;
        btnMerge.disabled = !active.some(it => it.kind === 'pdf' || it.kind === 'image') || loading;
        btnUnfreeze.disabled = !frozen;
        btnClear.disabled = !items.length;
    }

    btnUnfreeze.addEventListener('click', () => { items.forEach(it => { it.frozen = false; updateCard(it); }); updateSummary(); });
    btnClear.addEventListener('click', () => {
        if (!items.length || !confirm(`¿Quitar los ${items.length} archivos del lote?`)) return;
        items.forEach(releaseItem);
        items = [];
        renderGrid();
    });
    $('btnResetBatchPanel')?.addEventListener('click', () => btnClear.click());

    // ================= Vista previa / editar páginas =================
    const modal = $('modalBatch');
    const modalBox = modal.querySelector('.batch-modal');
    const mTitle = $('batchModalTitle');
    const mGrid = $('batchModalGrid');
    const mView = $('batchModalView');
    const mRange = $('batchRange');
    let mItem = null, mIndex = 0, mMode = 'preview';

    function parseRange(text, count) {
        const out = new Uint8Array(count);
        const t = text.trim().toLowerCase();
        if (!t || t === 'todas' || t === 'todo') { out.fill(1); return out; }
        for (const part of t.split(/[,;\s]+/)) {
            if (!part) continue;
            const m = part.match(/^(\d+)?\s*-\s*(\d+)?$/);
            if (m) {
                const a = Math.max(1, parseInt(m[1] || '1', 10)), b = Math.min(count, parseInt(m[2] || String(count), 10));
                for (let k = a; k <= b; k++) out[k - 1] = 1;
            } else if (/^\d+$/.test(part)) {
                const k = parseInt(part, 10);
                if (k >= 1 && k <= count) out[k - 1] = 1;
            }
        }
        return out;
    }
    function toRange(sel) {
        const parts = [];
        let i = 0;
        while (i < sel.length) {
            if (!sel[i]) { i++; continue; }
            let j = i;
            while (j + 1 < sel.length && sel[j + 1]) j++;
            parts.push(i === j ? `${i + 1}` : `${i + 1}-${j + 1}`);
            i = j + 1;
        }
        return parts.length === sel.length && sel.length > 1 ? `1-${sel.length}` : parts.join(', ');
    }

    async function openPages(it, mode) {
        mItem = it; mMode = mode; mIndex = firstSelected(it);
        mTitle.textContent = `${mode === 'edit' ? 'Elegir páginas' : 'Vista previa'} · ${it.name}`;
        modal.classList.add('on');
        modalBox.classList.toggle('editing', mode === 'edit');
        mRange.value = toRange(it.sel);
        if (mode === 'edit') await buildModalGrid(); else await showPage(mIndex);
    }

    async function buildModalGrid() {
        mGrid.innerHTML = '';
        const it = mItem;
        for (let i = 0; i < it.pageCount; i++) {
            const cell = document.createElement('div');
            cell.className = 'bpage' + (it.sel[i] ? ' on' : '');
            cell.innerHTML = `<div class="bpage-thumb"></div><div class="bpage-num">${it.kind === 'xlsx' ? K.esc(it.sheetNames[i]) : i + 1}</div><span class="bpage-check">${ico('check')}</span>`;
            cell.addEventListener('click', () => {
                it.sel[i] = it.sel[i] ? 0 : 1;
                cell.classList.toggle('on', !!it.sel[i]);
                mRange.value = toRange(it.sel);
            });
            cell.addEventListener('dblclick', () => { modalBox.classList.remove('editing'); mMode = 'preview'; showPage(i); });
            mGrid.appendChild(cell);
        }
        // Miniaturas en segundo plano, en orden.
        const cells = Array.from(mGrid.children);
        for (let i = 0; i < cells.length; i++) {
            if (mItem !== it || mMode !== 'edit') return;
            try { cells[i].querySelector('.bpage-thumb').appendChild(await thumb(it, i, 130, 165)); } catch (e) {}
        }
    }

    async function showPage(i) {
        const it = mItem;
        mIndex = Math.max(0, Math.min(it.pageCount - 1, i));
        $('batchPageNum').textContent = `${it.kind === 'xlsx' ? it.sheetNames[mIndex] + ' · ' : ''}${mIndex + 1} / ${it.pageCount}`;
        $('batchPageToggle').classList.toggle('on', !!it.sel[mIndex]);
        $('batchPageToggle').innerHTML = it.sel[mIndex] ? ico('check') + ' Se imprime' : ico('x') + ' No se imprime';
        mView.innerHTML = '<div class="bcard-spinner"></div>';
        const W = Math.min(900, window.innerWidth - 120), H = window.innerHeight - 230;
        const el = await thumb(it, mIndex, W, H);
        if (mItem !== it) return;
        mView.innerHTML = '';
        mView.appendChild(el);
    }
    $('batchPrev').addEventListener('click', () => showPage(mIndex - 1));
    $('batchNext').addEventListener('click', () => showPage(mIndex + 1));
    $('batchPageToggle').addEventListener('click', () => {
        mItem.sel[mIndex] = mItem.sel[mIndex] ? 0 : 1;
        mRange.value = toRange(mItem.sel);
        showPage(mIndex);
    });
    $('batchShowGrid').addEventListener('click', () => { mMode = 'edit'; modalBox.classList.add('editing'); buildModalGrid(); });
    mRange.addEventListener('change', () => {
        mItem.sel = parseRange(mRange.value, mItem.pageCount);
        mRange.value = toRange(mItem.sel);
        if (mMode === 'edit') Array.from(mGrid.children).forEach((c, i) => c.classList.toggle('on', !!mItem.sel[i]));
        else showPage(mIndex);
    });
    document.querySelectorAll('[data-batch-sel]').forEach(b => b.addEventListener('click', () => {
        const how = b.dataset.batchSel, n = mItem.pageCount;
        for (let i = 0; i < n; i++) mItem.sel[i] = how === 'all' ? 1 : how === 'none' ? 0 : how === 'odd' ? ((i % 2 === 0) ? 1 : 0) : ((i % 2 === 1) ? 1 : 0);
        mRange.value = toRange(mItem.sel);
        if (mMode === 'edit') Array.from(mGrid.children).forEach((c, i) => c.classList.toggle('on', !!mItem.sel[i]));
        else showPage(mIndex);
    }));
    function closeModal() {
        if (mItem && !selectedCount(mItem)) K.toast('info', `«${mItem.name}» no tiene páginas elegidas: no se imprimirá.`);
        modal.classList.remove('on');
        if (mItem) updateCard(mItem);
        updateSummary();
        mItem = null;
    }
    $('batchModalClose').addEventListener('click', closeModal);
    $('batchModalOk').addEventListener('click', closeModal);
    modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
    document.addEventListener('keydown', e => {
        if (!modal.classList.contains('on')) return;
        if (e.key === 'Escape') closeModal();
        if (mMode === 'preview' && e.key === 'ArrowRight') showPage(mIndex + 1);
        if (mMode === 'preview' && e.key === 'ArrowLeft') showPage(mIndex - 1);
    });

    // ================= Imprimir todo =================
    [selPaper, selFit, chkRotate, inMargin, selDpi].forEach(el => el.addEventListener('change', updateSummary));

    // Coloca un contenido de cw × ch cm en una hoja de papel, según las opciones.
    function placement(cw, ch, paper, exactCapable) {
        const margin = Math.max(0, parseFloat(inMargin.value) || 0) / 10;
        const fit = selFit.value; // 'auto' | 'fit'
        const fits = (w, h) => w <= paper.w + 0.05 && h <= paper.h + 0.05;
        // Tamaño real cuando el contenido cabe en la hoja (p. ej. un PDF carta en hoja carta):
        // sin girar si cabe derecho; girado solo si únicamente así cabe.
        if (exactCapable && fit === 'auto') {
            if (fits(cw, ch)) return { s: 1, rot: false };
            if (chkRotate.checked && fits(ch, cw)) return { s: 1, rot: true };
        }
        // Ajuste a la hoja: se gira solo si así la página sale más grande.
        const aw = paper.w - 2 * margin, ah = paper.h - 2 * margin;
        const s0 = Math.min(aw / cw, ah / ch), s90 = Math.min(aw / ch, ah / cw);
        const rot = chkRotate.checked && s90 > s0 * 1.02;
        return { s: rot ? s90 : s0, rot };
    }

    function sheet(paper) {
        const sh = document.createElement('div');
        sh.className = 'bsheet';
        sh.style.width = `${paper.w}cm`;
        sh.style.height = `${paper.h}cm`;
        return sh;
    }
    // Centra un elemento de cw × ch cm (sin escalar) dentro de la hoja, girado y escalado.
    function centerInto(sh, el, cw, ch, pl) {
        el.style.position = 'absolute';
        el.style.left = '50%';
        el.style.top = '50%';
        el.style.width = `${cw}cm`;
        el.style.height = `${ch}cm`;
        el.style.transformOrigin = 'center center';
        el.style.transform = `translate(-50%, -50%) rotate(${pl.rot ? 90 : 0}deg) scale(${pl.s})`;
        sh.appendChild(el);
    }

    async function pdfPageImage(it, i, dpi, cache) {
        const key = `${it.id}:${i}`;
        if (cache.has(key)) return cache.get(key);
        const page = await it.pdf.getPage(i + 1);
        const vp = page.getViewport({ scale: dpi / 72 });
        const c = document.createElement('canvas');
        c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const url = URL.createObjectURL(await K.canvasToBlob(c, 'image/jpeg', 0.92));
        c.width = c.height = 0;
        cache.set(key, url);
        return url;
    }

    async function buildPrintJob(active) {
        const paper = K.paperDims(selPaper.value, 'portrait');
        const dpi = parseInt(selDpi.value, 10) || 200;
        const cache = new Map();
        const urls = [];
        printHost.innerHTML = '';
        let done = 0;
        const total = active.reduce((s, it) => s + sheetsFor(it), 0);
        for (const it of active) {
            const pages = [];
            it.sel.forEach((v, i) => { if (v) pages.push(i); });
            for (let c = 0; c < it.copies; c++) {
                for (const i of pages) {
                    done++;
                    K.setLoaderMsg(`Preparando ${done} de ${total}: ${it.name}`);
                    if (done % 3 === 0) await K.nextFrame();
                    if (it.kind === 'xlsx') {
                        // Excel fluye en hojas con margen (página con nombre «bflow»).
                        const flow = document.createElement('div');
                        flow.className = 'bflow';
                        const clone = it.nodes[i].cloneNode(true);
                        flow.appendChild(clone);
                        printHost.appendChild(flow);
                        // Ajuste al ancho: zoom si la tabla es más ancha que el papel útil.
                        const availPx = (paper.w - 2) / 2.54 * 96;
                        const wPx = it.nodes[i].scrollWidth || it.nodes[i].offsetWidth;
                        if (wPx > availPx) clone.style.zoom = String(availPx / wPx);
                        continue;
                    }
                    const sh = sheet(paper);
                    if (it.kind === 'pdf') {
                        const { wCm, hCm } = it.sizes[i];
                        const pl = placement(wCm, hCm, paper, true);
                        const img = document.createElement('img');
                        img.src = await pdfPageImage(it, i, dpi, cache);
                        centerInto(sh, img, wCm, hCm, pl);
                    } else if (it.kind === 'image') {
                        const b = it.bitmap;
                        // Imagen: proporción propia, se ajusta al área útil.
                        const cw = 10, ch = 10 * b.height / b.width;
                        const pl = placement(cw, ch, paper, false);
                        const img = document.createElement('img');
                        img.src = it.url;
                        centerInto(sh, img, cw, ch, pl);
                    } else {
                        // Word / PowerPoint: copia del nodo dibujado, a su tamaño (px CSS → cm).
                        const node = it.nodes[i];
                        const cw = node.offsetWidth / 96 * 2.54, ch = node.offsetHeight / 96 * 2.54;
                        const pl = placement(cw, ch, paper, it.kind === 'docx');
                        const wrap = document.createElement('div');
                        wrap.className = 'bnode';
                        const clone = node.cloneNode(true);
                        clone.style.margin = '0';
                        wrap.appendChild(clone);
                        centerInto(sh, wrap, cw, ch, pl);
                    }
                    printHost.appendChild(sh);
                }
            }
        }
        cache.forEach(u => urls.push(u));
        await waitImages(printHost);
        await Promise.all(Array.from(printHost.querySelectorAll('img')).map(im => im.decode?.().catch(() => {})));
        return { paper, urls };
    }

    btnPrint.addEventListener('click', async () => {
        const active = items.filter(it => it.status === 'ready' && !it.frozen && selectedCount(it) > 0);
        if (!active.length) return;
        K.showLoader('Preparando el lote…');
        let job;
        try {
            job = await buildPrintJob(active);
        } catch (err) {
            console.error(err);
            K.hideLoader();
            K.toast('error', 'No se pudo preparar la impresión.');
            return;
        }
        K.hideLoader();
        // @page propio del lote, al final del <head> para que gane; se retira al terminar.
        document.getElementById('batchPageStyle')?.remove();
        const st = document.createElement('style');
        st.id = 'batchPageStyle';
        st.textContent = `@page { size: ${job.paper.w}cm ${job.paper.h}cm; margin: 0; }
            @page bflow { size: ${job.paper.w}cm ${job.paper.h}cm; margin: 1cm; }`;
        document.head.appendChild(st);
        document.body.classList.add('printing-batch');
        let restored = false;
        const restore = () => {
            if (restored) return;
            restored = true;
            document.body.classList.remove('printing-batch');
            st.remove();
            printHost.innerHTML = '';
            job.urls.forEach(u => URL.revokeObjectURL(u));
            active.forEach(it => { it.printed++; updateCard(it); });
        };
        window.addEventListener('afterprint', restore, { once: true });
        K.toast('info', 'En el diálogo usa Escala 100% / Tamaño real y márgenes Ninguno.');
        setTimeout(() => { window.print(); setTimeout(restore, 1500); }, 200);
    });

    // ================= Unir en un PDF (PDF en vector + imágenes) =================
    btnMerge.addEventListener('click', async () => {
        const active = items.filter(it => it.status === 'ready' && !it.frozen && selectedCount(it) > 0);
        const usable = active.filter(it => it.kind === 'pdf' || it.kind === 'image');
        const skipped = active.length - usable.length;
        if (!usable.length) return;
        K.showLoader('Uniendo en un PDF…');
        try {
            const { PDFDocument } = PDFLib;
            const out = await PDFDocument.create();
            const paper = K.paperDims(selPaper.value, 'portrait');
            const Wpt = paper.w * K.CM_TO_PT, Hpt = paper.h * K.CM_TO_PT;
            const margin = Math.max(0, parseFloat(inMargin.value) || 0) / 10 * K.CM_TO_PT;
            for (const it of usable) {
                K.setLoaderMsg(`Agregando ${it.name}…`);
                const pages = [];
                it.sel.forEach((v, i) => { if (v) pages.push(i); });
                if (it.kind === 'pdf') {
                    const src = await PDFDocument.load(it.bytes, { ignoreEncryption: true });
                    for (let c = 0; c < it.copies; c++) {
                        const copied = await out.copyPages(src, pages);
                        copied.forEach(p => out.addPage(p));
                    }
                } else {
                    const bytes = new Uint8Array(await it.file.arrayBuffer());
                    let img;
                    if (/jpe?g/i.test(it.file.type)) img = await out.embedJpg(bytes);
                    else if (/png/i.test(it.file.type)) img = await out.embedPng(bytes);
                    else {
                        const c = document.createElement('canvas');
                        c.width = it.bitmap.width; c.height = it.bitmap.height;
                        c.getContext('2d').drawImage(it.bitmap, 0, 0);
                        img = await out.embedPng(new Uint8Array(await (await K.canvasToBlob(c, 'image/png')).arrayBuffer()));
                    }
                    for (let c = 0; c < it.copies; c++) {
                        const land = img.width > img.height && chkRotate.checked;
                        const pw = land ? Hpt : Wpt, ph = land ? Wpt : Hpt;
                        const page = out.addPage([pw, ph]);
                        const s = Math.min((pw - 2 * margin) / img.width, (ph - 2 * margin) / img.height);
                        page.drawImage(img, { x: (pw - img.width * s) / 2, y: (ph - img.height * s) / 2, width: img.width * s, height: img.height * s });
                    }
                }
            }
            const blob = new Blob([await out.save()], { type: 'application/pdf' });
            K.downloadBlob(blob, `lote-${K.stamp()}.pdf`);
            K.toast('success', `PDF unido · ${out.getPageCount()} página(s).` + (skipped ? ` ${skipped} archivo(s) de Office no se incluyen: imprímelos con «Imprimir todo».` : ''));
        } catch (err) {
            console.error(err);
            K.toast('error', 'No se pudo unir en un PDF.');
        } finally {
            K.hideLoader();
        }
    });

    updateSummary();
    window.PSBatch = { getItems: () => items, parseRange, toRange };
})();
