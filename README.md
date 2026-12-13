# Vértice API

Pasarela de chat compatible con OpenAI para DuckAPI, GLM y Qwen. Código de Picolas. Requiere Node.js 22 o posterior.

## Proveedores

| Prefijo | Proxy | URL local habitual | Clave del proxy |
| --- | --- | --- | --- |
| `duck/` | [DuckAPI](https://github.com/hirotomasato/duckapi) | `http://127.0.0.1:8080/v1` | `DUCKAI_API_KEY` |
| `glm/` | [glm-proxy](https://github.com/jubinjacob03/glm-proxy) | `http://127.0.0.1:3007/v1` | `AUTH_TOKEN` |
| `qwen/` | [qwen-proxy](https://github.com/sfiorini/pi-stef/tree/main/packages/qwen-proxy) | `http://127.0.0.1:7790/v1` | `SF_QWEN_API_KEY` |

El repositorio de Qwen marcó su proxy como retirado el 20 de octubre de 2026. En una prueba posterior, la web de Qwen abrió sin iniciar sesión y pidió confirmar la edad al enviar un mensaje. La disponibilidad de esa interfaz web no garantiza que el proxy pueda completar una solicitud. Configurá `QWEN_BASE_URL` cuando el endpoint del proxy supere una prueba de chat.

Levantá DuckAPI y GLM con sus instrucciones originales. Elegí una clave local distinta para cada servicio y copiá la correspondiente a `DUCK_API_KEY`, `GLM_API_KEY` y `QWEN_API_KEY` en Vértice. Usá `DUCKAI_NEW_CHAT=1` para un DuckAPI compartido entre clientes, así cada solicitud arranca con un chat nuevo y toma el historial del cuerpo. Conservá el dashboard de DuckAPI en una red privada.

Vértice descubre los modelos que publica cada proxy y antepone su prefijo. El filtro opcional `GLM_MODELS` incluye `glm-4.7` y `x-preview-l` en el ejemplo porque el catálogo de GLM puede incluir modelos reservados a sesiones autenticadas. Los proxies pueden anunciar modelos aunque una solicitud de chat falle. `/v1/providers` comprueba el catálogo y `npm run smoke` realiza un chat real de prueba por proveedor.

## Inicio local

```bash
cp .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
# Guardá el valor generado como VERTICE_API_KEY en .env.
npm start
```

`VERTICE_API_KEY` es la clave para clientes de Vértice. Las claves de cada proxy quedan en el servidor. Los clientes usan `http://127.0.0.1:8787/v1` como URL base.

| Método | Ruta | Función |
| --- | --- | --- |
| GET | `/health` | Salud del proceso, sin autenticación |
| GET | `/v1/models` | Catálogo de los proxies configurados |
| GET | `/v1/providers` | Estado del catálogo por proveedor |
| POST | `/v1/chat/completions` | Chat JSON o SSE con `"stream": true` |

```bash
curl http://127.0.0.1:8787/v1/models -H "Authorization: Bearer $VERTICE_API_KEY"

curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $VERTICE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"glm/glm-4.7","messages":[{"role":"user","content":"Respondé solamente PONG."}]}'
```

Exportá `VERTICE_API_KEY` en tu shell para los ejemplos con `curl`. El comando `npm run smoke` ya lee el archivo `.env`. Podés verificar un modelo específico con `npm run smoke -- glm/glm-4.7` y probar SSE agregando `--stream`.

## Render

`render.yaml` define un Web Service en el plan **Free** para la pasarela. Los tres proxies tienen que estar accesibles desde Render, en sus propios servicios o en otro servidor que controles. En Render, `127.0.0.1` apunta a la propia instancia. Configurá las URLs completas con `/v1` y las claves de los proxies en **Environment**. Si un proveedor queda sin URL, `/v1/providers` lo indica como `disabled`.

Para probar el despliegue con los proxies ya configurados, ejecutá `VERTICE_URL=https://tu-servicio.onrender.com npm run smoke` con la clave del servicio.
