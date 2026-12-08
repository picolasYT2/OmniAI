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

## Actualización de autenticación — 23/10/2026

- 31 pruebas aprobadas (10 previas y 21 casos nuevos, contando parametrizaciones).
- Qwen: intercambio OAuth con refresh_token, renovación antes del vencimiento, rotación conservada y cifrada en la base, recuperación tras reiniciar, un solo refresh ante concurrencia, un reintento ante 401 y rechazo de destinos resource_url no admitidos. No se envían credenciales a destinos arbitrarios ni se muestran errores upstream con secretos.
- DeepSeek: cookie ds_session_id enviada como Cookie, canje de sesión validado por códigos HTTP y de negocio, Bearer userToken opcional, cache, renovación previa a emitir texto y rechazo explícito cuando la cookie sola no permite autenticación.
- Los bridges externos, el método QWEN_ACCOUNT_1 y DEEPSEEK_SESSION_JSON se conservan. No se agregaron credenciales reales.
- Catálogo OAuth consultado al recurso, o IDs configurados explícitamente si no ofrece /models; no se inventan modelos.
- Dependencias verificadas con pip check, sintaxis Python compilada y git diff --check correcto.
- Las pruebas usan transportes HTTP simulados y credenciales ficticias. No se realizaron inferencias ni renovaciones con cuentas reales, ni despliegue en Render. No se verificó PostgreSQL real en esta actualización; el almacenamiento cifrado se probó con SQLite.
- Se corrigió la asociación solicitada: ds_session_id es de DeepSeek; el flujo refresh_token implementado es el OAuth de Qwen Code. No se implementó un OAuth refresh_token de DeepSeek ni ds_session_id para Qwen.
