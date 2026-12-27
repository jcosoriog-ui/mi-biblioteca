# Mi biblioteca

App (PWA para iPhone) para inventariar los libros de casa y controlar préstamos. Sin dependencias ni build.

- Publicación: GitHub Pages desde la carpeta `/docs`. Al publicar cambios, sube `VERSION` en `docs/sw.js`.
- Datos: IndexedDB en el teléfono. Respaldo manual desde Ajustes.
- Ingreso: foto de portada y contraportada, leídas con la API de Claude usando la clave que cada uno pega en Ajustes (nunca va en el código).
- Reseña: resumen del texto de la contraportada; si no hay, descripción de Open Library. Se indica la fuente.
- Probar en local: `python3 -m http.server 8765 --directory docs`.
