# PrintStudio Pro: cambios de precisión (diciembre 2026)

## Tamaño por imagen: precisión milimétrica
- Composición con coordenadas absolutas en cm (sin flex-wrap): vista previa, impresión y PDF usan las mismas posiciones.
- El lienzo de cada hoja se maqueta a escala ×10 y se reduce con `transform`. Así se evita que Chrome ajuste los bordes a píxeles enteros (0.26 mm). Medido: 35.01 × 45.02 mm para una foto de 35 × 45.
- Aviso de proporción: si una foto no tiene la proporción de la celda, con «Encajar» sale más chica. El aviso dice cuántos mm de blanco quedan y ofrece «Usar Rellenar».
- Opción «Centrar en la hoja»: reparte el sobrante igual en los cuatro lados.
- Guía de celda centrada sobre el borde exacto, de 0.1 mm al imprimir (igual que en el PDF).
- «Marcas de corte»: prolongan cada línea de corte en el margen, fuera de la foto.
- Recorte en el editor con la proporción exacta de «Tamaño por imagen».
- Medidas con décimas de mm (paso 0.01 cm).

## Calibración de impresora
- Hoja de prueba con líneas en «L» y regla milimétrica. Se miden A, B, C y D, y se corrige la escala y el desfase de la impresora.
- Perfiles por impresora y por orientación, guardados en `localStorage` (clave `printstudio_calibration`, que no se borra al abrir la app).
- Opción para aplicar la calibración también a «Exportar PDF real».

## Errores corregidos
- El PDF usaba la hoja u orientación del selector aunque la vista previa fuera de otra. Ahora la composición se regenera sola y el PDF toma la hoja de lo dibujado.
- «Llenar hoja automáticamente» redondeaba hacia arriba (toFixed) y podía perder una columna. Ahora redondea hacia abajo a 0.1 mm.
- `calcFit` podía perder una columna por ruido de coma flotante (se agregó épsilon).
- Las imágenes de impresión tenían `loading="lazy"`, y las hojas fuera de pantalla podían salir en blanco.
- Póster: imprimía también las miniaturas del panel y su `@page` podía chocar con el de fotos.
- Medidas de papel aproximadas en CURP, Póster e Imágenes a PDF (27.9 → 27.94, 21.6 → 21.59, etc.).
- Nombres de archivo y contenido del QR se insertaban con `innerHTML` sin escapar.
- Script del tema fuera de `<head>`; se quitó html2canvas, que no se usaba.
- Nueva hoja «Oficio México» (21.59 × 34.04 cm).

# Segunda ronda (diciembre 2026)

## Scroll y fluidez
- Las fotos ya no viven en el DOM como base64: pasan a `blob:` URL. Con 6 fotos × 8 copias, el texto en los `<img>` bajó de 232 MB a 7 KB.
- En pantalla se ve una copia ligera (máx. 1600 px) y al imprimir se usa la foto original. Verificado: la impresión usa 4000×3000 y la pantalla 1600×1200.
- Las hojas fuera de pantalla no se pintan (`content-visibility`), y solo las 3 primeras animan su entrada.

## Credencial
- Sin marcas de corte en las esquinas; se mantiene la guía de corte.

## Herramientas nuevas (js/tools/)
- **Copias**: repite un PDF o imagen por hoja en vector (pdf-lib), a la medida de corte real (TrimBox). Escoge sola la orientación y el giro con más piezas, hace frente y vuelta en espejo, usa el sangrado del PDF y aplica la calibración si el perfil lo pide.
- **Escáner**: detecta las esquinas (Otsu + casco convexo + cuadrilátero máximo), con ajuste manual y lupa. Endereza con homografía y ofrece fotocopia B/N, grises, color limpio u original. PDF a tamaño real; INE frente y vuelta en una carta.
- **Fondo**: MediaPipe Selfie Segmentation (Apache-2.0) con filtro guiado, corrección de alfa por color (sin halo), descontaminación del borde, fondos blanco o azul o a elegir, pincel de retoque, deshacer y envío a Imprimir.
- `js/shared.js` (PSKit): utilidades comunes. `window.PrintStudio.addImages()` permite mandar resultados al panel Imprimir.
- README.md con estructura y licencias de terceros.

# Tercera ronda (diciembre 2026)

## Escáner · credenciales INE
- Si el contorno tiene proporción de credencial (ISO ID-1, 85.6 × 53.98 mm), se confirma si es INE:
  - **Reverso**: se busca un QR por zonas, con margen blanco (jsQR). Los patrones del QR indican si está de cabeza.
  - **Anverso**: se busca el rostro (MediaPipe) en la zona de la foto. Se comparan las posiciones derecha y de cabeza, y gana la de mayor confianza.
- Siempre se deja horizontal y derecha. En el PDF va una pareja por carta: anverso a la izquierda y reverso a la derecha, a tamaño real.
- «Enviar a Imprimir» manda las INE en orden anverso → reverso y activa el preset Credencial «Lado a lado».
- Se puede corregir el lado a mano si la detección falla.
- Detector de esquinas más robusto: nuevo candidato por distancia al color de la mesa, con umbral estadístico del fondo. Resuelve documentos con franjas oscuras.

## Fondo · logos y objetos
- Modo «Logo u objeto» para fondos de color sólido: color automático del borde o tomado con gotero, tolerancia, y opción «Solo el fondo exterior» (conserva los blancos internos).
- Alfa por proyección de color y descontaminación exacta: orillas sin filo blanco.
- Fondo transparente (PNG) y trabajo hasta 3000 px.

## Aviso de privacidad
- Sin nombre, domicilio ni teléfono.
- Nueva sección «Responsabilidad del usuario», que cubre también los datos de terceros (clientes).
- El botón dice «ACEPTAR».

## Herramienta nueva · Lote (js/tools/lote.js)
- PDF, Word, PowerPoint, Excel e imágenes mezclados, hasta 60 archivos.
- Cada archivo es una tarjeta con vista previa, elegir páginas (casillas, rangos «1-3, 5», todas, ninguna, pares, impares), copias, congelar, quitar y reordenar arrastrando.
- «Imprimir todo lo activo»: un solo diálogo. Los PDF que caben van a tamaño real y lo demás se ajusta. Solo gira la página cuando eso ayuda.
- «Unir en un PDF»: PDF en vector más imágenes.
- Marca «✓ Impreso» en cada archivo enviado.

# Cuarta ronda (diciembre 2026)

## Scroll de la vista de Imprimir
- El zoom ahora usa la propiedad `zoom` de CSS en vez de `transform: scale()`. Antes la barra de scroll medía el tamaño sin zoom: había 20 % de recorrido vacío al 78 % de zoom y 60 % al 40 %, y cada giro de rueda avanzaba menos de lo que se veía. Ahora el recorrido vacío es de 0–1 %.
- Sombras de hoja ligeras (antes de 50 px de desenfoque) y `contain: layout paint` en cada hoja.
- Se quitó `content-visibility`, que hacía saltar el scroll al dibujar cada hoja.
- Las fotos de ≤ 6 cm usan en pantalla una copia de 480 px; al imprimir se sigue usando la original.

## Escáner · imprimir credenciales
- Al enviar una INE se pregunta «Ambas caras en una hoja» o «Solo esta cara».
- Se envía con el preset Credencial «Lado a lado» (anverso a la izquierda, reverso a la derecha), 1 copia, y se abre el diálogo de impresión.
- Si Imprimir ya tenía imágenes, se ofrece quitarlas para no mezclarlas.

## Fondo
- Zoom (rueda, botones, hasta 1600 %) y desplazamiento (modo Mover, barra espaciadora o botón central). Con zoom el pincel retoca más fino.
- En logos se quita también el fondo atrapado dentro de las letras (A, O, B, R…), activado por defecto.
- 🪄 Varita: un clic quita una zona conectada (p. ej. solo el triángulo de una A), con orilla suavizada y sin halo.
- Deshacer por mosaicos: solo guarda la zona tocada.

## ZIP de WhatsApp
- `PSKit.expandZips`: descomprime y entrega solo los tipos útiles para cada herramienta, en orden por nombre.
- Activo en Imprimir, Convertir, Comprimir, Img→PDF, Copias, Escáner y Lote. No aplica en Fondo, Póster, CURP, PDF ni QR.

## Año
- Pie de página © 2027. Aviso de privacidad: «Última actualización: enero de 2027».

## Iconos profesionales (Tabler Icons)
- Los emojis se reemplazaron por 59 iconos de [Tabler Icons](https://tabler.io/icons) 3.59.0 (MIT), dibujados con el mismo trazo de 1.75 px y tamaños fijos por zona: 21 px en el riel, 17 px en botones redondos, 16 px en botones, 52 px en los estados vacíos.
- Sprite SVG incrustado al inicio de `<body>`: funciona sin internet y al abrir `index.html` con doble clic (`file://`). Copia suelta en `assets/icons/icons.svg` y la licencia en `assets/icons/LICENSE-tabler.txt`.
- Los iconos toman el color del texto (`currentColor`), así que respetan el tema claro y oscuro.
- Uso en HTML: `<svg class="ico"><use href="#i-printer"/></svg>`. En JS: `ico('printer')` devuelve ese mismo marcado (definido en el `<head>`).
- Se quitaron los emojis redundantes de los botones que ya dicen lo que hacen (Limpiar, Duplicar, Detectar de nuevo, Tamaño original, Guardar perfil…), de los títulos de las ventanas y de los mensajes de estado.
- Se conservó el icono solo donde ayuda: el riel, los botones sin texto, las acciones principales (Imprimir, Descargar, PDF), las herramientas de retoque y el visor.
- Los avisos (toasts) ponen su icono según el tipo: éxito, error o información.
- En el Lote, cada tipo de archivo muestra su icono con el color de su programa: PDF rojo, Word azul, PowerPoint naranja, Excel verde, imagen morada.
