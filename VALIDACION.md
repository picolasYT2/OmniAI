# Verificación de la entrega

OmniAI Hub 1.0 — Picolas — 22/10/2026.

## Comprobado

- 10 pruebas automáticas aprobadas: endpoints públicos y autenticación, permisos de claves de proyecto, creación/revocación, almacenamiento de hashes, cuotas que sobreviven la reapertura de la base, historial de varios turnos, métricas aisladas, SSE, errores parciales sin falso éxito, timeout, validación de entrada, límite de cuerpo y CORS.
- Adaptador HTTP real de Qwen ejecutado contra un transporte simulado: consulta del catálogo, prefijo correcto de modelos, reenvío del Bearer interno y detección de stream incompleto.
- Código Python compilado; JavaScript pasa `node --check`; `pip check` sin incompatibilidades.
- Cliente Gemini importado desde el código incluido.
- Cliente DeepSeek creado con una sesión de prueba sin acceso a la red; módulo WASM inicializado correctamente.
- Backend Qwen de la revisión indicada en `vendor/sources.json` compilado en Linux con Go 1.27.3 y `CGO_ENABLED=0`, aplicando el cambio de escucha a localhost del Dockerfile.
- Binario Qwen iniciado sin cuenta real: `/healthz` respondió 200; `/v1/models` respondió 200 y devolvió 26 entradas del catálogo upstream; una consulta sin autenticación respondió 401. Esto confirma el arranque y protocolo del bridge, no acceso a esos modelos con una cuenta.
- Portada, documentación y navegación al playground revisadas visualmente en el navegador usando la web estática. No se observaron errores de JavaScript de la aplicación en esa navegación.

## Pendiente de verificar en tu entorno

- Una inferencia real en Gemini, Qwen y DeepSeek: no se proporcionaron cuentas, cookies ni sesiones.
- Construcción completa de la imagen Docker: no hay Docker disponible en este entorno. Se compilaron y comprobaron por separado los componentes anteriores.
- Despliegue real en tu cuenta Render y conexión a tu PostgreSQL: no se publicaron servicios ni se crearon bases externas. Las pruebas de persistencia se ejecutaron con SQLite.
- Panel autenticado y generación de chat en un navegador contra un servicio real. Se verificaron sus endpoints a nivel API con pruebas; la vista del navegador usada para QA visual fue estática.
- Dispositivos móviles físicos y navegadores distintos al usado para la revisión visual. Se incluye CSS adaptable.

Los adaptadores dependen de webs no oficiales; sus protocolos, sesiones, cuotas y disponibilidad pueden cambiar. No se incluyen respuestas simuladas en la aplicación entregada.
