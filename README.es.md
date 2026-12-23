# Canvas Floating Editor

[English](README.md) | [简体中文](README.zh.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | Español

Edita cualquier nodo de un lienzo en un editor flotante y nativo.

![Demo: selecciona un nodo de nota, edítalo en el editor flotante y vuelve al lienzo](docs/assets/demo.gif)

## Por qué Canvas Floating Editor

Un nodo de texto de un lienzo se puede editar en el sitio con doble clic, pero la zona de edición es tan grande como el nodo. En cuanto escribes un poco más, o pones una tabla o un bloque de código, ya queda estrecha.

Este complemento lo hace de otra forma: selecciona un nodo y haz clic en **Edición flotante** en la barra de herramientas. El contenido se abre en una ventana flotante, con el propio editor de Obsidian. Al cerrar la ventana, los cambios ya están guardados.

- Los nodos de texto y las notas de Markdown usan el editor de Obsidian: vista previa en vivo, modo fuente, enlaces, deshacer, entrada con IME, igual que al escribir cualquier nota. Los nodos de archivo van a su propia vista nativa.
- Casi todo lo que se puede poner en un lienzo se abre: nodos de texto, enlace y grupo, notas de Markdown (con subpath de encabezado y de bloque), archivos de Canvas y Bases, imágenes, PDF, audio, vídeo y otros tipos de archivo.
- Al abrir la ventana, el cursor ya está en el editor: escribe y se guarda sobre la marcha. Los menús emergentes nativos, como el filtro y el orden de Bases o las sugerencias de enlaces, aparecen encima de la ventana. La ventana recuerda su tamaño (escritorio).
- La interfaz sigue el idioma de la aplicación Obsidian: English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский. Cualquier otro idioma usa inglés.
- Solo hace una cosa: editar el nodo seleccionado en una ventana flotante. Sin paneles nuevos, sin otro editor que aprender, y en los ajustes solo hay el ancho y el alto de la ventana y cómo se abren los nodos de archivo.

Selecciona un solo nodo del lienzo y haz clic en **Edición flotante** en la barra de herramientas del nodo, elígelo en el menú contextual del nodo o ejecuta el comando **Abrir el editor flotante del nodo de lienzo seleccionado** (también puedes asignarle un atajo).

| Tipo de nodo | Qué se abre | Dónde se guarda |
| --- | --- | --- |
| Texto | Editor nativo de Markdown (vista previa en vivo) con el Markdown original del nodo | El `text` del nodo en el archivo `.canvas` |
| Archivo — nota de Markdown | La nota real en el editor nativo: vista previa en vivo, modo fuente, propiedades, enlaces, deshacer y `subpath` de encabezado/bloque, todo con comportamiento nativo | El propio archivo de la nota, con el guardado nativo |
| Archivo — Canvas / Bases | El editor nativo de Canvas o Bases, totalmente editable | Ese archivo, a través de su vista nativa |
| Archivo — imagen, PDF, audio, vídeo, otro | El visor nativo de ese tipo de archivo (**Abrir flotante**) | — (solo visualización; las anotaciones de PDF funcionan como admite el formato) |
| Enlace | Editor de URL con validación y **Abrir en el navegador** | El `url` del nodo |
| Grupo | Editor de etiqueta + los seis colores predefinidos del lienzo | El `label` / `color` del nodo |

![Editor flotante sobre un lienzo](docs/assets/screenshot.png)

## Detalles

- Guarda mientras escribes (con debounce) y una vez más al cerrar la ventana
- Arrastra la esquina inferior derecha para cambiar el tamaño; se recuerda (escritorio)
- Los menús de filtro, orden, grupo y propiedades de Bases, las sugerencias de enlaces y los menús contextuales se muestran por encima de la ventana flotante
- Al abrir la ventana, el cursor ya está en el editor
- Con varios nodos seleccionados no se abre el editor
- Si no se encuentra el archivo al que apunta un nodo, verás un mensaje claro en lugar de un fallo silencioso
- Los campos desconocidos del nodo escritos por otros complementos se conservan tal cual

## Ajustes

- **Ancho / alto del editor**: tamaño en píxeles de la ventana flotante (también se puede arrastrar la ventana)
- **Modo de apertura de nodos de archivo**: seguir el valor predeterminado de la aplicación, o abrir siempre los nodos de archivo Markdown en vista previa en vivo / modo fuente / vista de lectura

## Notas y limitaciones

- Los nodos de enlace solo editan la URL y no incrustan una vista previa web: cargar páginas arbitrarias dentro del editor supone un riesgo de seguridad y privacidad, y la mayoría de los sitios no permiten incrustarse. La vista previa de enlace del propio lienzo sigue viéndose detrás de la ventana flotante. Por seguridad, solo se pueden guardar o abrir enlaces `http:`, `https:`, `mailto:` y `tel:`.
- La imagen de fondo de un grupo no se puede editar aquí; la etiqueta y el color sí.
- El botón de la barra de herramientas y el elemento del menú se inyectan en la interfaz del lienzo, así que un cambio futuro de Obsidian puede requerir una actualización del complemento.
- Requiere Obsidian **1.9.0+**, en escritorio y móvil.
- **Móvil** tiene las mismas funciones que escritorio: todos los tipos de nodo, barra de herramientas y entradas del menú de pulsación larga, comando, ajustes y guardado automático. El editor se adapta a la ventana y las áreas seguras del móvil o tableta y se mantiene por encima del teclado en pantalla; arrastra la esquina inferior derecha para cambiar el tamaño.

## Privacidad

El complemento se ejecuta del todo en local: sin conexiones de red, sin telemetría, sin cuenta y sin funciones de pago. Solo lee y escribe los lienzos y archivos que abres con él, además de sus propios ajustes.

## Instalación

### Complementos comunitarios

Cuando esté publicado: Ajustes → Complementos comunitarios → Explorar → busca "Canvas Floating Editor" → Instalar → Activar.

### BRAT

Puedes añadir `https://github.com/lambda23kimi/canvas-floating-editor` en [BRAT](https://github.com/TfTHacker/obsidian42-brat) para instalar versiones preliminares.

### Instalación manual

1. Descarga `main.js`, `manifest.json` y `styles.css` de la última versión (Release).
2. Colócalos en `<bóveda>/.obsidian/plugins/canvas-floating-editor/`.
3. Abre Ajustes → Complementos comunitarios y activa **Canvas Floating Editor**.

## Desarrollo

```bash
npm install
npm run dev     # esbuild watch → genera main.js en este directorio
npm run build   # comprobación de tipos + compilación de producción
npm run lint    # reglas oficiales de eslint de obsidianmd
npm test        # pruebas unitarias de los ayudantes de node-data
```

## Licencia

Copyright (C) 2026 lambda23kimi. GPL-3.0-only. Texto completo en [LICENSE](LICENSE).
