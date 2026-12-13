# Vértice API

Pasarela de chat compatible con OpenAI para GPT, GLM y Qwen. Código de Picolas. Requiere Node.js 22 o posterior.

## Proveedores

| ID o prefijo | Proxy | URL de ejemplo | Variable de clave interna |
| --- | --- | --- | --- |
| `gpt6` | [ChatGPT Proxy](https://github.com/lordmacu/chatgpt-proxy) | `https://chatgpt-proxy-chi-five.vercel.app/v1` | Opcional (`GPT_API_KEY`) |
| `glm/` | [glm-proxy](https://github.com/jubinjacob03/glm-proxy) | `http://127.0.0.1:3007/v1` | `GLM_API_KEY` |
| `qwen/` | [qwen-proxy](https://github.com/sfiorini/pi-stef/tree/main/packages/qwen-proxy) | `http://127.0.0.1:7790/v1` | `QWEN_API_KEY` |

El repositorio de Qwen marcó su proxy como retirado el 20 de octubre de 2026. En una prueba posterior, la web de Qwen abrió sin iniciar sesión y pidió confirmar la edad al enviar un mensaje. La disponibilidad de esa interfaz web no garantiza que el proxy pueda completar una solicitud. Configurá `QWEN_BASE_URL` cuando el endpoint del proxy supere una prueba de chat.

El catálogo muestra `gpt6` cuando el proxy anuncia `gpt-6`. El chat reenvía ese ID al proxy. Vértice antepone el prefijo del proveedor a los modelos de GLM y Qwen. El filtro opcional `GLM_MODELS` incluye `glm-4.7` y `x-preview-l` en el ejemplo porque el catálogo de GLM puede incluir modelos reservados a sesiones autenticadas. Los proxies pueden anunciar modelos aunque una solicitud de chat falle. `/v1/providers` comprueba el catálogo y `npm run smoke` realiza un chat real de prueba por proveedor.

## Inicio local

```bash
cp .env.example .env
npm start
```

La API de Vértice es pública. Los clientes usan `http://127.0.0.1:8787/v1` y pueden omitir `Authorization`. Si un SDK exige configurar una clave, podés usar un texto cualquiera. Las claves de los proxies, cuando hacen falta, quedan en el servidor.

| Método | Ruta | Función |
| --- | --- | --- |
| GET | `/health` | Salud del proceso, sin autenticación |
| GET | `/v1/models` | Catálogo de los proxies configurados |
| GET | `/v1/providers` | Estado del catálogo por proveedor |
| POST | `/v1/chat/completions` | Chat JSON o SSE con `"stream": true` |

```bash
curl http://127.0.0.1:8787/v1/models

curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt6","messages":[{"role":"user","content":"Respondé solamente PONG."}]}'
```

El comando `npm run smoke` ya lee el archivo `.env`. Podés verificar un modelo específico con `npm run smoke -- gpt6` y probar SSE agregando `--stream`.

## Render

`render.yaml` define un Web Service en el plan **Free** para la pasarela. Los tres proxies tienen que estar accesibles desde Render, en servicios accesibles por HTTP. En Render, `127.0.0.1` apunta a la propia instancia. Configurá las URLs completas con `/v1` y las claves de los proxies en **Environment**. Si un proveedor queda sin URL, `/v1/providers` lo indica como `disabled`.

Para probar el despliegue con los proxies ya configurados, ejecutá `VERTICE_URL=https://tu-servicio.onrender.com npm run smoke`.
