# Proveedores públicos en OmniAI Hub

El servidor conserva las rutas, las claves de OmniAI Hub y el streaming SSE. Para el acceso público no se necesitan cookies exportadas, cuentas de proveedor ni otro Web Service. La clave de la app y PostgreSQL se configuran como antes en Render. El Blueprint conserva Docker, `python run.py` y `/healthz`. El lanzador Python lee `PORT` del entorno y escucha en `0.0.0.0`. Ni el arranque ni `/healthz` necesitan contactar a los proveedores.

| Modelo de OmniAI Hub | Servicio | Resultado de la prueba real |
| --- | --- | --- |
| `gemini/guest` | Gemini en modo invitado, con el flujo anónimo descrito por [Avasz](https://github.com/Avasz/gemini-web-to-openai-proxy) | Respondió sin cookies de cuenta. |
| `chatgpt/auto` | [lordmacu/chatgpt-proxy](https://github.com/lordmacu/chatgpt-proxy), [instancia pública](https://chatgpt-proxy-chi-five.vercel.app/health) | Respondió a una solicitud SSE sin credenciales. El panel muestra el estado de las pruebas más recientes. |
| `deepseek/DeepSeek-V4.1-Flash-1017` | OVH AI Endpoints | Respondió y `model` identificó a la familia DeepSeek. |
| `nvidia/nemotron-3.5-lightning:free` | Kilo Gateway | Respondió sin clave personal. |
| `claude/claude-haiku-4-5` | Beta pública de [OpenAPIs](https://github.com/IngARodriguez/openapis) | El proveedor informó mantenimiento. Volvé a probarlo desde **Proveedores**. |
| Imágenes | [AI Horde](https://aihorde.net/api/), acceso invitado | El endpoint de generación no devolvió el ID antes del límite. La cola y entrega se verificaron en pruebas simuladas; no se obtuvo una imagen real. |

Seleccioná **Automático** en el Playground o enviá `"model":"auto"` a `POST /v1/chat/completions`. El servidor prueba los proveedores públicos habilitados y puede cambiar ante un fallo temporal antes de emitir texto. La respuesta incluye `provider` y `resolved_model`, también en los fragmentos SSE. Después de emitir texto, se muestra el error si se interrumpe el stream. Si elegís un modelo manualmente, la consulta queda en ese proveedor.

En **Imágenes**, ingresá un prompt y esperá el progreso de la cola. Con una clave válida de OmniAI Hub podés usar los mismos endpoints del panel:

1. `POST /api/images` con `{"prompt":"Un círculo azul sobre fondo blanco"}` crea un trabajo.
2. `GET /api/images/{id}` devuelve el estado con la posición y la espera informadas por AI Horde.
3. Cuando el estado trae `image_url`, descargá el archivo en esa ruta con la misma clave. Los trabajos y archivos temporales vencen a los 15 minutos o si el proceso reinicia.

Los textos se envían al proveedor seleccionado; los prompts de imagen se envían a AI Horde. Usá datos de prueba al verificar servicios públicos.

Desde la raíz del proyecto, con sus dependencias instaladas, `python scripts/check_public.py` ejecuta las verificaciones reales sin usar credenciales de la app. `python scripts/check_public.py --image-only` comprueba solo AI Horde y, si termina correctamente, guarda `horde-probe.webp`, `.png` o `.jpg` y muestra su SHA-256. Ejecutá `python -m pytest -q` con las dependencias de desarrollo para las pruebas locales.
