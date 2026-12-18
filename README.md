# PrintStudio Pro

Suite de herramientas de impresión para cibercafés y papelerías. Funciona **completa en el navegador**: las fotos y documentos de los clientes nunca se suben a un servidor.

## Herramientas

| Herramienta | Para qué sirve |
|---|---|
| **Imprimir** | Fotos a medida exacta (infantil, pasaporte, credencial, 10×15…), con precisión de ±0.02 mm, marcas de corte y calibración de impresora. |
| **Copias** | Repite un PDF o imagen en la hoja (tarjetas, gafetes, invitaciones) en **vector**, con frente y vuelta y sangrado. |
| **Escáner** | Endereza fotos de documentos tomadas con celular y las deja como fotocopia B/N a tamaño real. Detecta las **INE**, las orienta solas y pone el anverso a la izquierda y el reverso a la derecha. |
| **Fondo** | Quita el fondo de fotos de personas (IA en el navegador) o de **logos y objetos** con fondo sólido, incluido el interior de letras (A, O, B…). Zoom, varita y pincel para retoques finos. Blanco, azul, cualquier color o transparente. |
| **Lote** | Carga los archivos del cliente (PDF, Word, PowerPoint, Excel e imágenes): vista previa, elegir páginas, copias, congelar, reordenar, y todo se imprime con un solo diálogo. |
| Convertir · Comprimir · Img→PDF · PDF · QR · CURP · Póster | Utilidades de uso diario. |

**.ZIP de WhatsApp:** Imprimir, Convertir, Comprimir, Img→PDF, Copias, Escáner y Lote aceptan el .zip tal cual; se extraen solo los archivos útiles (se ignoran audios, textos del chat, etc.).

## Cómo usarlo

No requiere instalación ni compilación.

- **En línea:** publícalo con GitHub Pages (Settings → Pages → rama `main`, carpeta `/`).
- **En tu computadora:** abre `index.html` con Chrome o Edge (se necesita internet la primera vez para descargar las librerías).

### Para que las medidas salgan exactas
1. En el diálogo de impresión usa **Escala 100% / Tamaño real** y márgenes **Ninguno**.
2. Calibra cada impresora una vez: *Imprimir → Calibración de impresora → 📏 Calibrar*. Se imprime una hoja de prueba, mides 4 distancias con regla y la app corrige la escala y el desfase de esa impresora.
3. En fotos de credencial y pasaporte usa **Rellenar**: con «Encajar», una foto de otra proporción sale más chica.

## Estructura

```
index.html            Interfaz (todas las herramientas)
css/styles.css        Estilos
js/main.js            Imprimir, Convertir, CURP, Póster, Comprimir, Img→PDF, PDF, QR
js/shared.js          PSKit: utilidades comunes de las herramientas nuevas
js/tools/copias-pdf.js
js/tools/escaner.js
js/tools/fondo.js
js/tools/lote.js
assets/               Logo
```

Cada herramienta nueva vive en su propio archivo de `js/tools/` y solo depende de `PSKit` y de las librerías de `index.html`.

## Datos guardados en el navegador
- `printstudio_theme`: tema claro u oscuro.
- `printstudio_calibration`: perfiles de calibración de impresora.

## Librerías de terceros

Se cargan desde cdnjs.cloudflare.com y cdn.jsdelivr.net:

| Librería | Uso | Licencia |
|---|---|---|
| [jsPDF](https://github.com/parallax/jsPDF) 2.5.1 | Crear PDF | MIT |
| [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1 | Unir, dividir e insertar PDF en vector | MIT |
| [PDF.js](https://github.com/mozilla/pdf.js) 3.11.174 | Leer y mostrar PDF | Apache-2.0 |
| [JSZip](https://github.com/Stuk/jszip) 3.10.1 | Archivos .zip | MIT / GPLv3 |
| [Tesseract.js](https://github.com/naptha/tesseract.js) 4 | OCR (CURP) | Apache-2.0 |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4 | Códigos QR | MIT |
| [MediaPipe Selfie Segmentation](https://www.npmjs.com/package/@mediapipe/selfie_segmentation) | Separar a la persona del fondo | Apache-2.0 |
| [MediaPipe Face Detection](https://www.npmjs.com/package/@mediapipe/face_detection) | Reconocer el anverso de la INE | Apache-2.0 |
| [jsQR](https://github.com/cozmo/jsQR) 1.4.0 | Reconocer y orientar el reverso de la INE | Apache-2.0 |
| [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) 0.4.1 | Mostrar e imprimir Word | Apache-2.0 |
| [pptx-preview](https://www.npmjs.com/package/pptx-preview) 1.0.7 | Mostrar e imprimir PowerPoint | ISC |
| [SheetJS](https://sheetjs.com) 0.18.5 | Mostrar e imprimir Excel | Apache-2.0 |
| [Tabler Icons](https://tabler.io/icons) 3.59.0 | Iconos de la interfaz (sprite SVG incluido en `index.html`; copia en `assets/icons/`) | MIT · ver `assets/icons/LICENSE-tabler.txt` |

**Sin internet:** descarga esos archivos a `assets/vendor/` y cambia las rutas en `index.html` y en las constantes al inicio de `js/tools/fondo.js`, `js/tools/escaner.js` y `js/tools/lote.js`.

## Aviso
Herramienta gratuita, ofrecida «tal cual». Todo uso es responsabilidad del usuario, incluidos los datos personales de terceros que procese (ver el aviso de privacidad dentro de la app).
