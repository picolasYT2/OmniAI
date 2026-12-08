# OmniAI Hub · Glass

Chat de texto y API de Picolas. La web, el gateway y el proxy de Gemini corren en la imagen `glass/Dockerfile`. DuckAPI corre aparte en `glass/duck/Dockerfile`, basado en el Dockerfile de GhostBot-WhatsApp. El proxy de Avasz instala la revisión fijada de HanaokaYuzu/Gemini-API y corre en modo invitado en localhost.

## Desarrollo

Desde la raíz del repositorio:

```sh
cd glass
python -m pip install -r requirements.txt
python -m uvicorn hub:app --port 8000 --no-proxy-headers
```

El desarrollo usa SQLite por defecto. Para incluir el proxy local de Gemini: `docker build -f glass/Dockerfile -t omniai-glass .` y `docker run --rm -p 10000:10000 omniai-glass`. Para usar otro proxy Gemini configurá `GEMINI_GUEST_URL` con su URL base terminada en `/v1`.

## Render

Configurá ambos servicios Docker con contexto en la raíz del repositorio. El Blueprint de esta edición está en `glass/render.yaml`. Configurá `GLASS_DATABASE_URL` con una URL PostgreSQL persistente y `GLASS_IP_SALT` con un valor aleatorio estable. La web de Render requiere PostgreSQL para emitir claves y admitir solicitudes.

| Variable | Uso |
| --- | --- |
| `DUCKAPI_URL` | Base de DuckAPI con `/v1` |
| `DUCKAPI_KEY` | Secreto del hub para conectarse a DuckAPI. Mismo valor que `DUCKAI_API_KEY` en el servicio DuckAPI |
| `CHATGPT_PROXY_URL`, `CHATGPT_PROXY_KEY` | Proxy de lordmacu de GhostBot por defecto. La clave es opcional para un proxy que la solicite |
| `CHATGPT_PROXY_MODEL` | ID explícito del catálogo de chatgpt-proxy. Por defecto `gpt-5-6` |
| `GEMINI_GUEST_URL`, `GEMINI_GUEST_KEY` | Proxy externo opcional. Por defecto se ejecuta el proxy local en modo invitado |
| `OVH_API_KEY`, `KILO_API_KEY` | Credenciales opcionales de los endpoints, según el acceso ofrecido por cada proveedor |
| `OVH_BASE_URL`, `KILO_BASE_URL` | Bases API opcionales para esas integraciones |

## API

Generá una clave desde la web y pasala como `Authorization: Bearer TU_CLAVE` a `GET /v1/models` y `POST /v1/chat/completions`. Usá el ID de catálogo en `model` y mensajes de texto en `messages`. La opción `stream: true` devuelve SSE después de recibir y verificar la respuesta completa. El tamaño máximo del cuerpo es 80 KB. Los límites de tokens se envían a OVHcloud y Kilo.

Cada IP tiene un máximo compartido de 5.000 llamadas diarias a la API, el playground, el catálogo de estados y la emisión de claves. Cada clave tiene 250 consultas de chat al día. El chat público tiene 50 consultas y la emisión 10 claves diarias por IP. El reinicio es a medianoche UTC. Las solicitudes de inferencia admitidas que llegan al proveedor consumen cuota incluso si fallan. PostgreSQL conserva los hashes de las claves y los contadores atómicos entre reinicios. El hub no guarda mensajes. Los textos se comparten con el proveedor elegido.

Si DuckAPI no ofrece Haiku 5.5, el hub indica que el modelo no está disponible. Si un proxy devuelve otro ID de modelo, la inferencia se rechaza. La verificación depende de los identificadores expuestos por el proveedor.

El proxy público de ChatGPT puede copiar el ID pedido aunque OpenAI use otro modelo. El hub exige evidencia del modelo real mediante `X-Actual-Model`, `X-Upstream-Model` o `actual_model`. Conectá un despliegue de chatgpt-proxy que exponga esa evidencia para habilitar resultados verificados.
