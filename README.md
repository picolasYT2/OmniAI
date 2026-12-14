# Vértice API

Pasarela de chat compatible con OpenAI para GPT, Gemini y Qwen. Código de Picolas. Requiere Node.js 22 o posterior.

## Proveedores

| ID o prefijo | Proxy | URL de ejemplo | Variable de clave interna |
| --- | --- | --- | --- |
| `gpt6` | [ChatGPT Proxy](https://github.com/lordmacu/chatgpt-proxy) | `https://chatgpt-proxy-chi-five.vercel.app/v1` | Opcional (`GPT_API_KEY`) |
| `gemini/` | [Gemini Web Proxy](https://github.com/Avasz/gemini-web-to-openai-proxy) | `http://127.0.0.1:8085/v1` | `GEMINI_API_KEY` |
| `qwen/` | [Free.ai](https://free.ai/api/) | `https://api.free.ai/v1` | Opcional (`QWEN_API_KEY`) |

El catálogo muestra `gpt6` cuando el proxy anuncia `gpt-6`. Gemini se conecta en modo invitado y el catálogo oculta los modelos que el proxy declara inaccesibles. Qwen se publica como `qwen/qwen3`. El endpoint identifica el modelo servido en el campo `model` de la respuesta. `/v1/providers` comprueba el catálogo y `npm run smoke` prueba el chat para cada modelo publicado.

## Inicio local

```bash
cp .env.example .env
npm start
```

La API de Vértice es pública. Los clientes usan `http://127.0.0.1:8787/v1` y pueden omitir `Authorization`. Si un SDK exige configurar una clave, podés usar un texto cualquiera. Las claves de los proxies, cuando hacen falta, quedan en el servidor.

En el navegador, visitá `http://127.0.0.1:8787/` y elegí **Abrir chat** para entrar al playground. También está disponible directamente en `/playground`. El historial de conversaciones se guarda en ese navegador.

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
