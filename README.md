# Mi biblioteca

App (PWA para iPhone) para inventariar los libros de casa y controlar préstamos. Sin dependencias ni build.

- Publicación: GitHub Pages desde la carpeta `/docs`. Al publicar cambios, sube `VERSION` en `docs/sw.js`.
- Datos: IndexedDB en el teléfono. Respaldo manual desde Ajustes.
- Ubicaciones: catálogo propio (crear, renombrar, eliminar), también creable al guardar un libro.
- Ingreso: botón + abre la cámara y pide portada y contraportada, leídas con la API de Claude usando la clave que cada uno pega en Ajustes (nunca va en el código).
- Campos que no están en las fotos: se buscan en Open Library y, si falta algo, con la búsqueda web de Claude. Se indica la fuente de la reseña.
- Probar en local: `python3 -m http.server 8765 --directory docs`.
